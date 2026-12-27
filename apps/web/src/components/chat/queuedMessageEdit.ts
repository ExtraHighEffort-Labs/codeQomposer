import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  RunId,
  type ChatAttachment,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type ComposerContextId,
  type ComposerContextRecord,
  type EnvironmentId,
  type KnownComposerContextRecord,
  type KnowledgeSelection,
  type MessageId,
  type ModelSelection,
  type OrchestrationMessageContext,
  type ResponseContextRecord,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import {
  composerFileLinksToPlainText,
  restoreTrailingTokenSpace,
} from "@t3tools/shared/composerInlineTokens";
import { trimMessageText } from "@t3tools/shared/model";
import * as Equal from "effect/Equal";
import {
  composerDraftHasUserContent,
  queuedRunEditDraftId,
  composerTargetKey,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { collectComposerPromptInlineTokens } from "@t3tools/client-runtime/composer-editor/mentions";
import { msg, getMessages } from "gt-react";
import { movePendingKeys } from "./pendingKeys";
import { discardComposerDraftContent } from "../../lib/discardComposerDraft";
import {
  asKnownContextRecord,
  attachmentContextRecord,
  isResponseContextRecord,
  isSameComposerContextPayload,
  resolveUserMessageContext,
} from "../../lib/composerContextRecords";
import { restoreComposerDraft } from "./chatViewSend";
import {
  collectInlineContextIds,
  removeInlineContextReference,
} from "@t3tools/client-runtime/composer-editor/inline-context-references";

export function isQueuedImageAttachment(
  attachment: ChatAttachment,
): attachment is ChatImageAttachment {
  return attachment.type === "image";
}

export function isQueuedFileAttachment(
  attachment: ChatAttachment,
): attachment is ChatFileAttachment {
  return attachment.type === "file";
}

export function attachmentContextIdsForRecord(
  context: OrchestrationMessageContext | undefined,
  attachment: Pick<ChatAttachment, "id" | "type">,
): ComposerContextId[] {
  return (context?.records ?? []).flatMap((record) =>
    record.kind === attachment.type &&
    "attachmentId" in record &&
    record.attachmentId === attachment.id
      ? [record.contextId]
      : [],
  );
}

export function matchRestorableQueuedAttachment(input: {
  readonly environmentId: EnvironmentId;
  readonly sourceEnvironmentId: EnvironmentId | null;
  readonly record: Extract<ComposerContextRecord, { kind: "image" | "file" }>;
  readonly removedQueuedAttachments: ReadonlyArray<{
    readonly attachment: ChatAttachment;
    readonly contextIds: ReadonlyArray<ComposerContextId>;
  }>;
}): { readonly attachment: ChatAttachment; readonly contextId: ComposerContextId } | null {
  if (input.sourceEnvironmentId !== input.environmentId) return null;
  const match = input.removedQueuedAttachments.find(
    ({ attachment, contextIds }) =>
      (isQueuedImageAttachment(attachment) || isQueuedFileAttachment(attachment)) &&
      attachment.type === input.record.kind &&
      contextIds.some((contextId) =>
        isSameComposerContextPayload(
          attachmentContextRecord({
            attachment,
            attachmentId: attachment.id,
            contextId,
          }),
          input.record,
        ),
      ),
  );
  if (!match || match.contextIds.length === 0) return null;
  const contextId =
    match.contextIds.find((candidate) => candidate === input.record.contextId) ??
    match.contextIds[0]!;
  return { attachment: match.attachment, contextId };
}

/** A queued message with the names of what it refers to; its citations are still links. */
export function queuedMessageBody(text: string): string {
  return isAttachmentOnlyBootstrapPrompt(text)
    ? ""
    : trimMessageText(
        composerFileLinksToPlainText(
          replaceComposerContextReferences(text, (reference) => reference.label),
        ),
      );
}

/** A queued message as plain text, for one line. */
export function queuedMessagePreview(text: string): string {
  return trimMessageText(assistantCitationsToPlainText(queuedMessageBody(text)));
}

/** What a message refers to besides its attachments, in the order it mentions them. */
export function messageReferences(message: {
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
}): ReadonlyArray<KnownComposerContextRecord> {
  const { text, recordsById } = resolveUserMessageContext(message);
  return collectInlineContextIds(text).flatMap((id) => {
    const record = asKnownContextRecord(recordsById.get(id as ComposerContextId));
    return record && record.kind !== "image" && record.kind !== "file" ? [record] : [];
  });
}

/** A queued message as the composer edits it: a reply shows above the text, not as a chip in it. */
export function editableQueuedMessage(message: {
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
}) {
  const text = stripAttachmentOnlyBootstrapPrompt(message.text);
  const referenced = new Set(collectInlineContextIds(text));
  const records = (message.context?.records ?? []).filter((record) =>
    referenced.has(record.contextId),
  );
  // Only the reply the text still points at: a removed or replaced one stays behind as a record.
  const reply = records.find(isResponseContextRecord);
  return {
    text: restoreTrailingTokenSpace(
      reply ? removeInlineContextReference(text, reply.contextId).prompt : text,
      collectComposerPromptInlineTokens,
    ),
    records,
    reply,
  };
}

function revokePreviews(images: ReadonlyArray<ComposerImageAttachment>) {
  for (const image of images) {
    if (image.previewUrl.startsWith("blob:")) URL.revokeObjectURL(image.previewUrl);
  }
}

/** Staged attachments upload as soon as they are added, so a dropped edit must release them. */
export function discardQueuedEditDraft(target: ComposerThreadTarget): void {
  discardComposerDraftContent(target);
  useComposerDraftStore.getState().clearDraftThread(target);
}

/**
 * Settles an open edit whose message left the queue. Changes move to the composer when it is
 * empty ("kept"). Otherwise they stay under the edit's own key ("aside"), so neither text is lost.
 */
export function recoverQueuedMessageEdit(input: {
  readonly editTarget: ComposerThreadTarget;
  readonly threadTarget: ComposerThreadTarget;
  readonly originalText: string;
  readonly originalModelSelection?: ModelSelection | undefined;
  readonly originalReplyTo: ResponseContextRecord | null;
  readonly originalKnowledge?: KnowledgeSelection | undefined;
  readonly deliveredKnowledge?: KnowledgeSelection | undefined;
  /** What the queue held when the message left. An edit that matches it was saved after all. */
  readonly deliveredText?: string | undefined;
  readonly deliveredReplyTo?: ResponseContextRecord | null | undefined;
  readonly deliveredModelSelection?: ModelSelection | undefined;
  readonly removedExistingAttachment?: boolean;
  /** Chips of the message's own attachments, which a recovered draft cannot resolve. */
  readonly existingAttachmentContextIds?: ReadonlyArray<string>;
}): "kept" | "aside" | "discarded" | "clean" {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(input.editTarget);
  const changedModel = changedQueuedEditModel(draft, input);
  const isUnsent = (value: unknown, original: unknown, delivered: unknown) =>
    !Equal.equals(value, original) && (delivered === undefined || !Equal.equals(value, delivered));
  const changed =
    changedModel !== null ||
    input.removedExistingAttachment === true ||
    isUnsent(draft?.knowledge?.selection, input.originalKnowledge, input.deliveredKnowledge) ||
    isUnsent(draft?.replyTo ?? null, input.originalReplyTo, input.deliveredReplyTo) ||
    (draft !== null &&
      (isUnsent(draft.prompt, input.originalText, input.deliveredText) ||
        draft.images.length > 0 ||
        draft.files.length > 0));
  const recoveredDraft = draft && {
    ...draft,
    prompt: (input.existingAttachmentContextIds ?? []).reduce(
      (prompt, contextId) => removeInlineContextReference(prompt, contextId).prompt,
      draft.prompt,
    ),
  };
  // Keys can join an occupied draft without copying the original queued message back into it.
  const movedKeys = movePendingKeys(
    composerTargetKey(input.editTarget),
    composerTargetKey(input.threadTarget),
  );
  // A cleared edit has nothing to put back, so it can only be discarded.
  if (!changed || !recoveredDraft || !composerDraftHasUserContent(recoveredDraft)) {
    discardQueuedEditDraft(input.editTarget);
    return changed ? "discarded" : movedKeys ? "kept" : "clean";
  }
  store.setPrompt(input.editTarget, recoveredDraft.prompt);
  if (composerDraftHasUserContent(store.getComposerDraft(input.threadTarget))) return "aside";
  moveQueuedEditDraft(input.editTarget, input.threadTarget, changedModel);
  return "kept";
}

/** The model an edit chose for its message, or null when the message already runs on it. */
export function changedQueuedEditModel(
  draft: ComposerThreadDraftState | null,
  message: {
    readonly originalModelSelection?: ModelSelection | undefined;
    readonly deliveredModelSelection?: ModelSelection | undefined;
  },
): ModelSelection | null {
  const selection = draft?.activeProvider
    ? draft.modelSelectionByProvider[draft.activeProvider]
    : undefined;
  return selection === undefined ||
    Equal.equals(selection, message.originalModelSelection) ||
    Equal.equals(selection, message.deliveredModelSelection)
    ? null
    : selection;
}

function moveQueuedEditDraft(
  editTarget: ComposerThreadTarget,
  threadTarget: ComposerThreadTarget,
  modelSelection: ModelSelection | null,
) {
  const store = useComposerDraftStore.getState();
  store.moveComposerContent(editTarget, threadTarget);
  if (modelSelection !== null) {
    store.setModelSelection(threadTarget, modelSelection, { explicit: true, replaceOptions: true });
  }
  store.clearComposerContent(editTarget);
  store.clearDraftThread(editTarget);
}

/**
 * Adds an edit that was set aside to the composer, after anything already written there. A model
 * the edit chose applies only to an empty composer, whose own choice it cannot override.
 */
export function restoreQueuedEditDraft(
  editTarget: ComposerThreadTarget,
  threadTarget: ComposerThreadTarget,
  modelSelection: ModelSelection | null = null,
): void {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(editTarget);
  if (!draft) return;
  if (!composerDraftHasUserContent(store.getComposerDraft(threadTarget))) {
    moveQueuedEditDraft(editTarget, threadTarget, modelSelection);
    return;
  }
  // Adding text to a newer draft must not change how that draft dispatches.
  const { tickets: _tickets, ...content } = draft;
  restoreComposerDraft(threadTarget, {
    ...content,
    knowledge: draft.knowledge,
    attachments: [...draft.images, ...draft.files],
    messageText: draft.prompt,
    draftText: draft.prompt,
  });
  // The composer now shows its own copies of these previews and owns the uploads.
  revokePreviews(draft.images);
  store.clearComposerContent(editTarget);
  store.clearDraftThread(editTarget);
}

export type QueuedMessageOutcome =
  | "turn"
  | "steer"
  | "unconfirmed"
  | "failed"
  | "removed"
  | "queued"
  | "unknown";

type QueueProjection = Pick<ThreadStructure, "runs" | "messages" | "turnItems">;

/**
 * What became of a message that left the queue. Steering cancels the queued run exactly as
 * removing it does and moves the message a moment later, so read this from the live projection
 * and never keep the answer.
 */
export function resolveQueuedMessageOutcome(
  projection: QueueProjection | null,
  departure: { readonly runId: RunId; readonly messageId: MessageId | null },
): QueuedMessageOutcome {
  if (projection === null) return "unknown";
  const { messageId } = departure;
  const message = projection.messages.find(({ id }) => id === messageId);
  const runId = message?.runId ?? departure.runId;
  const run = projection.runs.find(({ id }) => id === runId);
  if (run === undefined ? runId !== departure.runId : run.userMessageId !== messageId) {
    const unread = projection.turnItems.some(
      (item) =>
        item.type === "user_message" && item.messageId === messageId && item.status === "cancelled",
    );
    return unread ? "unconfirmed" : "steer";
  }
  switch (run?.status) {
    case undefined:
      return "unknown";
    case "queued":
      return "queued";
    case "cancelled":
      // Without the message there is no telling a removal from a steer.
      return message === undefined ? "unknown" : "removed";
    case "failed":
      return run.startedAt === null ? "failed" : "turn";
    default:
      return "turn";
  }
}

/** An edit whose message left the queue, as it stood at that moment. */
export interface QueuedEditDeparture {
  readonly runId: RunId;
  readonly messageId: MessageId | null;
  /** What the edit opened with, shown only while the thread's messages are not loaded. */
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  /** Attachments the edit had taken out. */
  readonly removedAttachments: ReadonlyArray<ChatAttachment>;
  readonly movedToComposer: boolean;
  /** A model the edit chose that the message did not run on. */
  readonly modelSelection: ModelSelection | null;
}

export interface DepartedQueuedEdit {
  readonly runId: RunId;
  readonly outcome: QueuedMessageOutcome;
  /** The message the queue held when it left, whichever window wrote it. */
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  /** Attachments the edit had taken out but the message still carried. */
  readonly removedAttachments: ReadonlyArray<ChatAttachment>;
  /** The changes that were not in it: in the composer, set aside here, or none. */
  readonly unsent:
    | "composer"
    | { readonly text: string; readonly attachmentNames: ReadonlyArray<string> }
    | null;
}

/** The thread's set-aside edits by run, without the one open in the composer. */
export function heldQueuedEditDrafts(
  drafts: Readonly<Record<string, ComposerThreadDraftState>>,
  threadRef: ScopedThreadRef,
  editingRunId: RunId | null,
): Record<string, ComposerThreadDraftState> {
  const prefix = queuedRunEditDraftId(threadRef, "");
  const held: Record<string, ComposerThreadDraftState> = {};
  for (const [key, draft] of Object.entries(drafts)) {
    if (!key.startsWith(prefix)) continue;
    const encodedRunId = key.slice(prefix.length);
    // A colon means a longer thread id that starts like this one; run ids are encoded.
    if (encodedRunId.includes(":") || !composerDraftHasUserContent(draft)) continue;
    const runId = decodeURIComponent(encodedRunId);
    if (runId !== editingRunId) held[runId] = draft;
  }
  return held;
}

const NO_DEPARTED_EDITS: ReadonlyArray<DepartedQueuedEdit> = [];

/**
 * The edits to account for above the composer. A reload forgets departures but not set-aside
 * drafts, so a changed draft whose run is no longer queued counts as one too.
 */
export function describeDepartedEdits(input: {
  readonly projection: QueueProjection | null;
  readonly departures: ReadonlyArray<QueuedEditDeparture>;
  readonly heldDrafts: Readonly<Record<string, ComposerThreadDraftState>>;
}): ReadonlyArray<DepartedQueuedEdit> {
  const { projection, departures, heldDrafts } = input;
  if (departures.length === 0 && Object.keys(heldDrafts).length === 0) return NO_DEPARTED_EDITS;
  const forgotten = Object.entries(heldDrafts).flatMap<QueuedEditDeparture>(([id, draft]) => {
    if (projection === null || departures.some(({ runId }) => runId === id)) return [];
    const run = projection.runs.find((candidate) => candidate.id === id);
    if (run?.status === "queued") return [];
    const message = projection.messages.find((candidate) => candidate.id === run?.userMessageId);
    const unchanged =
      message !== undefined &&
      draft.images.length === 0 &&
      draft.files.length === 0 &&
      Equal.equals(draft.knowledge?.selection, message.context?.knowledge) &&
      draft.prompt === editableQueuedMessage(message).text;
    if (unchanged) return [];
    return [
      {
        runId: RunId.make(id),
        messageId: run?.userMessageId ?? null,
        text: "",
        attachments: [],
        removedAttachments: [],
        movedToComposer: false,
        modelSelection: null,
      },
    ];
  });
  return [...departures, ...forgotten].map((departure) => {
    const message = projection?.messages.find(({ id }) => id === departure.messageId);
    const attachments = message?.attachments ?? departure.attachments;
    const held = heldDrafts[departure.runId];
    return {
      runId: departure.runId,
      outcome: resolveQueuedMessageOutcome(projection, departure),
      text: message?.text ?? departure.text,
      attachments,
      removedAttachments: departure.removedAttachments.filter((removed) =>
        attachments.some(({ id }) => id === removed.id),
      ),
      unsent: held
        ? {
            text: held.prompt,
            attachmentNames: [...held.images, ...held.files].map(({ name }) => name),
          }
        : departure.movedToComposer
          ? "composer"
          : null,
    };
  });
}

export async function prepareQueuedEditAttachments(input: {
  readonly existingAttachments: ReadonlyArray<ChatAttachment>;
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly files: ReadonlyArray<ComposerFileAttachment>;
  readonly uploadFiles: (
    files: ReadonlyArray<ComposerFileAttachment>,
  ) => Promise<ReadonlyArray<ChatAttachment>>;
  readonly readImage: (file: File) => Promise<string>;
}) {
  const files = input.files.length === 0 ? [] : await input.uploadFiles(input.files);
  if (files.length !== input.files.length)
    throw new Error((await getMessages())(msg("Retry or remove failed uploads before saving.")));
  const images = await Promise.all(
    input.images.map(async (image) => ({
      type: "image" as const,
      id: image.id,
      name: image.name,
      mimeType: image.mimeType,
      sizeBytes: image.sizeBytes,
      dataUrl: await input.readImage(image.file),
      ...(image.source ? { source: image.source } : {}),
    })),
  );
  return [...input.existingAttachments, ...images, ...files];
}
