import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { msg, useGT, useMessages } from "gt-react";
import { type ClipboardEvent, useEffect, useState } from "react";

import {
  composerFileNeedsReattach,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "~/composerDraftStore";
import {
  releaseAttachmentUpload,
  releaseDraftAttachment,
  retryAttachmentUpload,
  startAttachmentUpload,
} from "~/lib/attachmentUploads";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import {
  clipboardHtmlImageContent,
  clipboardImageNotReady,
  environmentFileUploadLimit,
  fileAttachmentCapabilityBlockReason,
  fileFitsUploadLimit,
  imagesToAttachBesidePastedText,
  shouldHandleComposerAttachmentPaste,
} from "../chat/composerAttachmentFiles";
import { serializeComposerImages } from "../chat/composerImagePersistence";
import {
  type PreparingComposerImage,
  usePreparingComposerImages,
} from "../chat/preparingComposerImages";
import { useComposerAttachmentIntake } from "../chat/useComposerAttachmentIntake";
import { makeWorkspaceFileDropHandlers, splitTransferredFiles } from "../chat/workspaceFileDrop";
import { readStudioDraft, type StudioDraftFiles, studioDraftKey } from "./studioComposerDraft";
import {
  collectStudioFiles,
  countStudioFiles,
  releaseStudioFiles,
  type StudioFile,
  studioFilesDraftId,
} from "./studioFiles";

const NO_EDITOR = { current: null };
const NOT_REVERTING = { current: false };
const NO_QUESTIONS: [] = [];

export type StudioFiles = ReturnType<typeof useStudioFiles>;

/** The files of the Team chat message being written: taking them in, uploading and sending them. */
export function useStudioFiles({
  environmentId,
  projectId,
  supported,
  disabled,
  onError,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** An older host drops a post's files without a word. */
  readonly supported: boolean;
  readonly disabled: boolean;
  /** Null once a new file makes the last reason stale. */
  readonly onError: (message: string | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const target = studioFilesDraftId(environmentId, projectId);
  const draftKey = studioDraftKey(environmentId, projectId);
  const { images, files } = useComposerThreadDraft(target);
  const preparing = usePreparingComposerImages(target);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const { maxFileAttachmentBytes, indirectRoute } = environmentFileUploadLimit(
    config,
    Option.getOrNull(usePreparedConnection(environmentId)),
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canUpload = supported && canOperate && config !== null;
  const addImages = useComposerDraftStore((store) => store.addImages);
  const addFiles = useComposerDraftStore((store) => store.addFiles);
  const removeImage = useComposerDraftStore((store) => store.removeImage);
  const removeFile = useComposerDraftStore((store) => store.removeFile);
  const [dropping, setDropping] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts server uploads for what the draft holds, also after a reload or a reconnect
  useEffect(() => {
    if (!canUpload) return;
    for (const file of [...images, ...files]) {
      if (
        file.type === "file" &&
        (composerFileNeedsReattach(file) ||
          !fileFitsUploadLimit(file, maxFileAttachmentBytes, environmentId))
      ) {
        continue;
      }
      startAttachmentUpload({ environmentId, image: file, draftTarget: target });
    }
  }, [canUpload, environmentId, files, images, maxFileAttachmentBytes, target]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves attached pictures with the draft so a reload keeps them
  useEffect(() => {
    const store = useComposerDraftStore.getState();
    if (images.length === 0) {
      store.clearPersistedAttachments(target);
      return;
    }
    let stale = false;
    const saved = store.getComposerDraft(target)?.persistedAttachments ?? [];
    void serializeComposerImages(images, saved).then((next) => {
      if (!stale) void store.syncPersistedAttachments(target, next);
    });
    return () => {
      stale = true;
    };
  }, [images, target]);

  const { addComposerAttachments, removeComposerImage } = useComposerAttachmentIntake({
    // Team chat has no thread of its own. This only names where a refusal is reported.
    activeThreadId: ThreadId.make(target),
    activePendingProgress: null,
    activePendingIsResponding: false,
    pendingUserInputs: NO_QUESTIONS,
    supportsQuestionAttachments: false,
    isLiteralPendingAnswer: false,
    projectSelectionRequired: false,
    questionAttachmentTarget: null,
    attachmentTargetKey: target,
    attachmentDraftTarget: target,
    fileStagingLimit: maxFileAttachmentBytes,
    indirectUploadRoute: indirectRoute,
    promptRef: { current: "" },
    composerImagesRef: { current: images },
    composerFilesRef: { current: files },
    composerEditorRef: NO_EDITOR,
    isRevertingCheckpointRef: NOT_REVERTING,
    setThreadError: (_, message) => onError(message),
    countReservedAttachments: () => countStudioFiles(target),
    addComposerImage: (image) => addImages(target, [image]),
    addComposerImagesToDraft: (next) => addImages(target, next),
    addComposerFilesToDraft: (next, options) =>
      addFiles(target, next, { ...options, appendReference: false }),
    removeComposerImageFromDraft: (id) => {
      releaseAttachmentUpload(id);
      removeImage(target, id);
    },
    // A post carries its files beside the text.
    insertAttachmentReferences: () => false,
  });

  const attached: readonly StudioFile[] = [...images, ...files];
  const missing = files.filter(composerFileNeedsReattach).length;
  const unsupported = () =>
    m(msg("This server does not accept file attachments right now. Remove the files to send."));
  const problem =
    attached.length === 0
      ? null
      : !supported
        ? unsupported()
        : (fileAttachmentCapabilityBlockReason(
            {
              files,
              environmentId,
              attachmentUploadsCapabilityKnown: config !== null,
              supportsAttachmentUploads: supported,
              maxFileAttachmentBytes,
              indirectRoute,
            },
            m,
          ) ??
          (missing === 0
            ? null
            : missing === 1
              ? gt`Attach the interrupted file again or remove it`
              : gt`Attach the interrupted files again or remove them`));

  const add = (next: File[]) => {
    if (next.length === 0 || disabled || readStudioDraft(draftKey).sending) return;
    if (!supported) return onError(m(msg("This server does not support file attachments.")));
    if (canUpload) void addComposerAttachments(next);
  };

  /** Takes the files of a paste. Text beside them still goes into the field. */
  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const { clipboardData } = event;
    const transferred = splitTransferredFiles(clipboardData);
    if (clipboardImageNotReady({ types: clipboardData.types, ...transferred })) {
      event.preventDefault();
      onError(m(msg("The pasted image has not finished copying. Paste again in a moment.")));
      return;
    }
    const pasted = transferred.files;
    if (pasted.length === 0) return;
    const plainText = clipboardData.getData("text/plain");
    const html = plainText ? clipboardHtmlImageContent(clipboardData.getData("text/html")) : "none";
    if (
      shouldHandleComposerAttachmentPaste({
        files: pasted,
        plainText,
        htmlIsOnlyImage: html === "only-image",
      })
    ) {
      event.preventDefault();
      add(pasted);
      return;
    }
    add(
      imagesToAttachBesidePastedText({
        files: pasted,
        plainText,
        htmlHasImageAndText: html === "image-and-text",
      }),
    );
  };

  const outgoing: StudioDraftFiles = {
    collect: () =>
      collectStudioFiles(environmentId, target).catch((error: unknown) => {
        onError(error instanceof Error ? error.message : m(msg("Upload failed")));
        return "failed" as const;
      }),
    sent: (ids) => releaseStudioFiles(target, ids),
  };

  return {
    supported,
    canAttach: canUpload && !disabled,
    attached,
    preparing: preparing.filter((image) => !image.hidden),
    /** Why the files hold the message back. */
    problem,
    dropping: dropping && canUpload && !disabled,
    drop: makeWorkspaceFileDropHandlers({
      setDragActive: setDropping,
      addFiles: add,
      addFolders: () => onError(gt`Folders can't go into a message. Drop files instead.`),
    }),
    add,
    paste,
    retry: (image: StudioFile) =>
      retryAttachmentUpload({ environmentId, image, draftTarget: target }),
    /** Takes out a file, or a picture that is still being prepared. */
    remove: (file: StudioFile | PreparingComposerImage) => {
      if ("type" in file && file.type === "file") {
        releaseDraftAttachment(file);
        removeFile(target, file.id);
      } else removeComposerImage(file.id);
    },
    outgoing,
  };
}
