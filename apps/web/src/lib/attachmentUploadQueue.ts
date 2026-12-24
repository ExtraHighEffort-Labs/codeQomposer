import { deletePendingAttachmentUpload } from "@t3tools/client-runtime/state/attachments";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { create } from "zustand";

import type {
  ComposerFileAttachment,
  ComposerImageAttachment,
  ComposerThreadTarget,
} from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentScope } from "../state/session";
import { attachmentEnvironment } from "../state/attachments";
import type { AttachmentUploadState, ReadyAttachmentUpload } from "./attachmentUploadState";
import { forgetVoiceRecording } from "./voiceRecordingStore";

interface AttachmentUploadStore {
  readonly uploadsByImageId: Readonly<Record<string, AttachmentUploadState>>;
}

export const useAttachmentUploadStore = create<AttachmentUploadStore>(() => ({
  uploadsByImageId: {},
}));

export interface UploadJob {
  readonly image: ComposerImageAttachment | ComposerFileAttachment;
  readonly environmentId: EnvironmentId;
  /** Original owner; completion resolves the current owner because uploads can outlive draft moves. */
  readonly draftTarget?: ComposerThreadTarget;
  readonly previous?: ReadyAttachmentUpload;
  /** Draft-owned; delete only through releasePersistedAttachmentUpload, never queue cancel/retry. */
  readonly persistedAttachmentId?: string;
}

/** The upload each image holds; a failed one stays held for its retry. */
interface HeldUpload {
  readonly job: UploadJob;
  readonly release: () => void;
  readonly stopWatchingConnection: () => void;
}

const heldUploads = new Map<string, HeldUpload>();

export function setUploadState(imageId: string, upload: AttachmentUploadState): void {
  useAttachmentUploadStore.setState((state) => ({
    uploadsByImageId: { ...state.uploadsByImageId, [imageId]: upload },
  }));
}

export function clearUploadState(imageId: string): void {
  useAttachmentUploadStore.setState((state) => {
    if (!(imageId in state.uploadsByImageId)) {
      return state;
    }
    const uploadsByImageId = { ...state.uploadsByImageId };
    delete uploadsByImageId[imageId];
    return { uploadsByImageId };
  });
}

export function readAttachmentUpload(imageId: string): AttachmentUploadState | undefined {
  return useAttachmentUploadStore.getState().uploadsByImageId[imageId];
}

export function readHeldUploadJob(imageId: string): UploadJob | undefined {
  return heldUploads.get(imageId)?.job;
}

export function registerUploadHold(held: HeldUpload): void {
  heldUploads.set(held.job.image.id, held);
}

export function releaseUploadHold(imageId: string): UploadJob | undefined {
  const held = heldUploads.get(imageId);
  if (!held) return;
  heldUploads.delete(imageId);
  held.stopWatchingConnection();
  // Releasing interrupts a running upload, which aborts its transfer and deletes its mint.
  held.release();
  return held.job;
}

export const canOperate = (environmentId: EnvironmentId) =>
  readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

export function deletePendingUpload(environmentId: EnvironmentId, attachmentId: string): void {
  if (!canOperate(environmentId)) return;
  deletePendingAttachmentUpload({
    registry: appAtomRegistry,
    remove: attachmentEnvironment.remove,
    environmentId,
    attachmentId,
  });
}

export function releaseAttachmentUpload(
  imageId: string,
  options?: { preservePending: boolean },
): void {
  const upload = readAttachmentUpload(imageId);
  releaseUploadHold(imageId);
  if (upload?.status === "ready") {
    if (!options?.preservePending) deletePendingUpload(upload.environmentId, upload.attachmentId);
  } else if (upload) {
    if (upload.status === "failed" && upload.attachmentId) {
      deletePendingUpload(upload.environmentId, upload.attachmentId);
    }
    if (upload.previous) {
      deletePendingUpload(upload.previous.environmentId, upload.previous.attachmentId);
    }
  }
  clearUploadState(imageId);
}

export function releasePersistedAttachmentUpload(input: {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly attachmentId: string;
}): void {
  const upload = readAttachmentUpload(input.id);
  if (
    upload?.status === "ready" &&
    upload.environmentId === input.environmentId &&
    upload.attachmentId === input.attachmentId
  ) {
    releaseAttachmentUpload(input.id);
    return;
  }
  const held = heldUploads.get(input.id);
  if (
    held?.job.environmentId === input.environmentId &&
    held.job.persistedAttachmentId === input.attachmentId
  ) {
    releaseAttachmentUpload(input.id);
  }
  deletePendingUpload(input.environmentId, input.attachmentId);
}

/** In-memory queue releases miss uploads after reload; every draft discard must use this path. */
export function releaseDraftAttachment(
  attachment: ComposerImageAttachment | ComposerFileAttachment,
): void {
  if (attachment.type === "file") forgetVoiceRecording(attachment.name);
  if (
    attachment.type === "file" &&
    attachment.uploadedAttachmentId !== undefined &&
    attachment.uploadEnvironmentId !== undefined
  ) {
    releasePersistedAttachmentUpload({
      id: attachment.id,
      environmentId: attachment.uploadEnvironmentId,
      attachmentId: attachment.uploadedAttachmentId,
    });
    if (heldUploads.has(attachment.id) || readAttachmentUpload(attachment.id)) {
      releaseAttachmentUpload(attachment.id);
    }
    return;
  }
  releaseAttachmentUpload(attachment.id);
}

export function releaseDraftAttachments(
  attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>,
): void {
  for (const attachment of attachments) {
    releaseDraftAttachment(attachment);
  }
}
