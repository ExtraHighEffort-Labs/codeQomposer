import {
  clampFileAttachmentUploadBytes,
  fileAttachmentTooLargeMessage,
} from "@t3tools/client-runtime/state/attachments";
import {
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { getMessages, msg } from "gt-react";
import { type ComposerImageAttachment, useComposerDraftStore } from "~/composerDraftStore";
import { randomUUID } from "~/lib/utils";
import {
  changeQuestionAttachmentPreparation,
  countQuestionAttachments,
  openQuestionAttachmentDraft,
  type OpenQuestionAttachmentDraft,
} from "~/questionAttachments";

const FRAME_SLOTS = 2;

async function attachmentLimit() {
  const m = await getMessages();
  return {
    error: m(
      msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} files per message.`,
    ),
  };
}

export async function addFrameToQuestion({
  threadRef,
  target,
  canWrite,
  prepare,
}: {
  threadRef: ScopedThreadRef;
  target: OpenQuestionAttachmentDraft;
  canWrite: () => boolean;
  prepare: () => Promise<{
    attachment: ComposerImageAttachment;
    annotation: { readonly comment: string };
  } | null>;
}) {
  const { draftId, requestKeys, maxFileAttachmentBytes } = target;
  const active = () => canWrite() && openQuestionAttachmentDraft(threadRef) === target;
  if (!active() || !maxFileAttachmentBytes || !requestKeys.includes(draftId)) {
    throw new Error("Question unavailable");
  }
  if (countQuestionAttachments(requestKeys) + FRAME_SLOTS > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
    return await attachmentLimit();
  }
  changeQuestionAttachmentPreparation(draftId, FRAME_SLOTS);
  try {
    const frame = await prepare();
    if (!frame || !active()) throw new Error("Frame or question unavailable");
    if (countQuestionAttachments(requestKeys) > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
      return await attachmentLimit();
    }
    const { attachment, annotation } = frame;
    // A custom answer would replace the user's selected options.
    const file = new File([annotation.comment], attachment.name.replace(/\.png$/iu, ".txt"), {
      type: "text/plain",
    });
    const limit = clampFileAttachmentUploadBytes(maxFileAttachmentBytes);
    if (file.size > limit)
      return { error: fileAttachmentTooLargeMessage(file.name, limit, await getMessages()) };
    const store = useComposerDraftStore.getState();
    const existing = requestKeys.flatMap((key) => {
      const draft = store.getComposerDraft(key);
      return draft ? [...draft.images, ...draft.files] : [];
    });
    if (getProviderAttachmentLimitError([...existing, attachment])) {
      return {
        error: (await getMessages())(msg("Remove an attachment, then try this capture again.")),
      };
    }
    const id = randomUUID();
    if (
      !store.addImages(draftId, [attachment], { allowDuplicates: true }).includes(attachment.id)
    ) {
      throw new Error("Frame rejected");
    }
    try {
      const accepted = store.addFiles(
        draftId,
        [{ type: "file", id, name: file.name, mimeType: file.type, sizeBytes: file.size, file }],
        { allowDuplicates: true, appendReference: false },
      );
      if (!accepted.addedIds.includes(id)) throw new Error("Notes rejected");
    } catch (error) {
      store.removeImage(draftId, attachment.id);
      throw error;
    }
    return { imageId: attachment.id };
  } finally {
    changeQuestionAttachmentPreparation(draftId, -FRAME_SLOTS);
  }
}
