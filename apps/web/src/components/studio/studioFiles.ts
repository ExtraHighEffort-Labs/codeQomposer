import type { StudioSentFile } from "@t3tools/client-runtime/state/studio-draft";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  composerTargetKey,
  DraftId,
  questionAttachmentDraftEnvironmentPrefix,
  useComposerDraftStore,
} from "~/composerDraftStore";
import {
  readAttachmentUpload,
  releaseDraftAttachments,
  retryAttachmentUpload,
  startAttachmentUpload,
} from "~/lib/attachmentUploads";
import { prepareTurnAttachments } from "../chat/chatViewSend";
import { pendingDraftWork } from "../chat/pendingDraftWork";
import { countPreparingComposerImages, holdComposerSend } from "../chat/preparingComposerImages";

export type StudioFile = ComposerImageAttachment | ComposerFileAttachment;

/**
 * The files of a Team chat message live where the chats keep theirs, so they upload, survive a
 * reload and hold back a restart the same way. This prefix also removes them with their environment.
 */
export const studioFilesDraftId = (environmentId: EnvironmentId, projectId: ProjectId): DraftId =>
  DraftId.make(
    `${questionAttachmentDraftEnvironmentPrefix(environmentId)}studio-${encodeURIComponent(projectId)}`,
  );

const heldFiles = (target: DraftId): readonly StudioFile[] => {
  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  return draft ? [...draft.images, ...draft.files] : [];
};

export const countStudioFiles = (target: DraftId): number =>
  heldFiles(target).length + countPreparingComposerImages(composerTargetKey(target));

/**
 * Waits until the host holds every file of the draft. `cancelled` when one was taken out or could
 * not be read. Throws with the reason when an upload fails.
 */
export async function collectStudioFiles(
  environmentId: EnvironmentId,
  target: DraftId,
): Promise<readonly StudioSentFile[] | "cancelled"> {
  await pendingDraftWork.wait(composerTargetKey(target), new AbortController().signal);
  const prepared = await holdComposerSend(target);
  if (prepared?.status === "cancelled") return "cancelled";
  const files = heldFiles(target);
  for (const image of files) {
    const upload =
      readAttachmentUpload(image.id)?.status === "failed"
        ? retryAttachmentUpload
        : startAttachmentUpload;
    upload({ environmentId, image, draftTarget: target });
  }
  const allHeld = () => {
    const ids = new Set(heldFiles(target).map(({ id }) => id));
    return files.every(({ id }) => ids.has(id));
  };
  try {
    const attachments = await prepareTurnAttachments({
      environmentId,
      attachments: files,
      usesAttachmentUploads: true,
      draftTarget: target,
    });
    if (!allHeld()) return "cancelled";
    return files.map(({ id }, index) => ({ draftId: id, attachment: attachments[index]! }));
  } catch (error) {
    // Taking a file out stops its upload, which is not a failure.
    if (!allHeld()) return "cancelled";
    throw error;
  }
}

/** The host made its own copies, so the uploads and the draft's tiles can go. */
export function releaseStudioFiles(target: DraftId, draftIds: readonly string[]): void {
  const store = useComposerDraftStore.getState();
  for (const file of heldFiles(target).filter(({ id }) => draftIds.includes(id))) {
    releaseDraftAttachments([file]);
    if (file.type === "image") store.removeImage(target, file.id);
    else store.removeFile(target, file.id);
  }
}
