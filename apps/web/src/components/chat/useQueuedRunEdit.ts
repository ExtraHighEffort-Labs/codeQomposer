import { getMessages, type M, useMessages, msg } from "gt-react";
import { trimMessageText } from "@t3tools/shared/model";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { useAtomValue } from "@effect/atom-react";
import {
  makeQueuedRunEditStore,
  makeQueuedRunsAtom,
  queuedRunEditBlockedReason,
} from "@t3tools/client-runtime/queued-run-edit";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { ComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { deriveThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ChatAttachment,
  type ComposerContextRecord,
  type EnvironmentContextRecord,
  type KnowledgeSelection,
  type ResponseContextRecord,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type OrchestrationMessageContext,
  type PreviewAnnotationPayload,
  type RunId,
  type ScopedThreadRef,
  type ThreadContextRecord,
  type ThreadId,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { restoreAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import { Atom } from "effect/reactivity";
import { useShallow } from "zustand/react/shallow";
import { useEffect, type RefObject } from "react";
import { useAssetUrls } from "../../assets/assetUrls";
import {
  composerDraftHasUserContent,
  isQueuedEditOfAnotherTab,
  queuedRunEditDraftId,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  releaseDraftAttachments,
  startAttachmentUpload,
} from "../../lib/attachmentUploads";
import { buildMessageContext } from "../../lib/composerContextRecords";
import {
  collectInlineContextIds,
  removeInlineContextReference,
} from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { readFileAsDataUrl } from "../../lib/imageCompression";
import type { TerminalContextDraft } from "../../lib/terminalContext";
import type { ComposerSubmissionIntent } from "../../composer-logic";
import type { ReviewCommentContext } from "../../reviewCommentContext";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../../state/server";
import { readPreparedConnection } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ChatComposerHandle } from "./ChatComposer";
import {
  environmentFileUploadLimit,
  fileAttachmentCapabilityBlockReason,
} from "./composerAttachmentFiles";
import { composerDraftContentChanged } from "./composerSend.logic";
import {
  attachmentContextIdsForRecord,
  changedQueuedEditModel,
  describeDepartedEdits,
  discardQueuedEditDraft,
  editableQueuedMessage,
  heldQueuedEditDrafts,
  isQueuedFileAttachment,
  prepareQueuedEditAttachments,
  recoverQueuedMessageEdit,
  restoreQueuedEditDraft,
  type QueuedEditDeparture,
} from "./queuedMessageEdit";
import type { EditQueuedRunRequest } from "./QueuedRunsControl";
import type { QueuedMessageStashMove } from "./useComposerStash";

interface EditingQueuedRun {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly originalText: string;
  readonly originalModelSelection?: ModelSelection;
  readonly followsThreadSelection: boolean;
  readonly originalAttachments: ReadonlyArray<ChatAttachment>;
  readonly existingAttachments: ReadonlyArray<ChatAttachment>;
  readonly context?: OrchestrationMessageContext | undefined;
  readonly originalReplyContextId?: ResponseContextRecord["contextId"] | undefined;
}

/** Attachments the edit takes out: the message changes even when its draft looks untouched. */
function removedEditAttachments(
  edit: Pick<EditingQueuedRun, "originalAttachments" | "existingAttachments">,
): ReadonlyArray<ChatAttachment> {
  const kept = new Set(edit.existingAttachments.map(({ id }) => id));
  return edit.originalAttachments.filter(({ id }) => !kept.has(id));
}

// Keyed by the route thread, so an edit survives navigating away and back.
const queuedRunEdits = makeQueuedRunEditStore<EditingQueuedRun>({
  registry: appAtomRegistry,
  label: "web-queued-run-edits",
});

// Keyed like the edits, so a message that left while the user was elsewhere is still accounted for.
const queuedEditDepartures = Atom.make<
  Readonly<Record<string, ReadonlyArray<QueuedEditDeparture>>>
>({}).pipe(Atom.keepAlive, Atom.withLabel("web-queued-edit-departures"));
const NO_DEPARTURES: ReadonlyArray<QueuedEditDeparture> = [];

function settleDeparture(threadKey: string, runId: RunId) {
  const { [threadKey]: departures = NO_DEPARTURES, ...others } =
    appAtomRegistry.get(queuedEditDepartures);
  const rest = departures.filter((departure) => departure.runId !== runId);
  if (rest.length === departures.length) return;
  appAtomRegistry.set(
    queuedEditDepartures,
    rest.length === 0 ? others : { ...others, [threadKey]: rest },
  );
}

function recordDeparture(threadKey: string, departure: QueuedEditDeparture) {
  settleDeparture(threadKey, departure.runId);
  const departures = appAtomRegistry.get(queuedEditDepartures);
  appAtomRegistry.set(queuedEditDepartures, {
    ...departures,
    [threadKey]: [...(departures[threadKey] ?? NO_DEPARTURES), departure],
  });
}

/**
 * Settles a departure that set nothing aside once the user moves on in the composer: when the
 * recovered text is sent or cleared, or after a clean exit when anything else is written.
 */
function settleWhenComposerMovesOn(
  threadKey: string,
  departure: QueuedEditDeparture,
  threadTarget: ComposerThreadTarget,
) {
  const written = () => {
    const draft = useComposerDraftStore.getState().getComposerDraft(threadTarget);
    return composerDraftHasUserContent(draft) ? draft : null;
  };
  const before = written();
  const stop = useComposerDraftStore.subscribe(() => {
    const now = written();
    if (departure.movedToComposer ? now !== null : !composerDraftContentChanged(before, now)) {
      return;
    }
    stop();
    settleDeparture(threadKey, departure.runId);
  });
}

/** Whether the conversation's composer shows a queued message instead of its own draft. */
export const isEditingQueuedRun = (threadRef: ScopedThreadRef): boolean =>
  appAtomRegistry.get(queuedRunEdits.atom)[scopedThreadKey(threadRef)] !== undefined;

interface QueuedRunEditContent {
  readonly modelSelection: ModelSelection;
  readonly prompt: string;
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly files: ReadonlyArray<ComposerFileAttachment>;
  readonly terminalContexts: ReadonlyArray<TerminalContextDraft>;
  readonly reviewComments: ReadonlyArray<ReviewCommentContext>;
  readonly previewAnnotations: ReadonlyArray<PreviewAnnotationPayload>;
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
  readonly environmentContexts: ReadonlyArray<EnvironmentContextRecord>;
  readonly knowledge?: KnowledgeSelection | undefined;
  readonly replyTo?: ResponseContextRecord | null;
}

const isDraftOwnedRecord = (record: ComposerContextRecord) =>
  record.kind === "thread" || record.kind === "environment";

async function submitQueuedRunEdit(input: {
  readonly environmentId: EnvironmentId;
  readonly draftTarget: ComposerThreadTarget;
  readonly editing: EditingQueuedRun;
  readonly content: QueuedRunEditContent;
  readonly modelSelection?: ModelSelection;
  readonly editQueuedRun: ReturnType<typeof useEditQueuedRunCommand>;
  readonly draftChanged: () => boolean;
}): Promise<string | null> {
  const m = await getMessages();
  const { environmentId, draftTarget, editing, content } = input;
  const editText = trimMessageText(content.prompt);
  const newAttachments = [...content.images, ...content.files];
  const uploadFiles = async (files: ReadonlyArray<ComposerFileAttachment>) => {
    const m = await getMessages();
    const validateFiles = () => {
      const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId) ?? null;
      const reason = fileAttachmentCapabilityBlockReason(
        {
          files,
          environmentId,
          attachmentUploadsCapabilityKnown: config !== null,
          supportsAttachmentUploads: config !== null,
          ...environmentFileUploadLimit(config, readPreparedConnection(environmentId)),
        },
        m,
      );
      if (reason !== null) throw new Error(reason);
    };
    validateFiles();
    for (const file of files) startAttachmentUpload({ environmentId, image: file, draftTarget });
    await awaitAttachmentUploads(files.map((file) => file.id));
    await refreshExpiredAttachmentUploads({ environmentId, images: files, draftTarget });
    validateFiles();
    const uploaded = getUploadedAttachments({ environmentId, images: files });
    if (uploaded === null) throw new Error(m(msg("Retry or remove failed uploads before saving.")));
    return uploaded;
  };
  try {
    const uploads = await prepareQueuedEditAttachments({
      existingAttachments: editing.existingAttachments,
      images: content.images,
      files: content.files,
      readImage: readFileAsDataUrl,
      uploadFiles,
    });
    if (input.draftChanged())
      return m(msg("Draft changed while preparing this message. Review it and save again."));
    // The edit draft owns thread and machine mentions, so a chip removed while editing is dropped.
    const keptRecords = (editing.context?.records ?? []).filter(
      (record) =>
        !isDraftOwnedRecord(record) &&
        (!("attachmentId" in record) ||
          editing.existingAttachments.some((attachment) => attachment.id === record.attachmentId)),
    );
    const newRecords =
      buildMessageContext({
        terminalContexts: content.terminalContexts.filter(
          (context) => context.text.trim().length > 0,
        ),
        reviewComments: content.reviewComments,
        previewAnnotations: content.previewAnnotations,
        threadContexts: content.threadContexts,
        environmentContexts: content.environmentContexts,
        replyTo: content.replyTo ?? null,
        attachments: newAttachments.map((attachment, index) => ({
          attachment,
          attachmentId: uploads[editing.existingAttachments.length + index]?.id ?? attachment.id,
        })),
      })?.records ?? [];
    const result = await input.editQueuedRun({
      environmentId,
      input: {
        threadId: editing.threadId,
        runId: editing.runId,
        text: restoreAttachmentOnlyBootstrapPrompt(editText, uploads.length > 0),
        ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
        edit: {
          messageId: editing.messageId,
          attachments: uploads,
          context: {
            ...editing.context,
            version: 1,
            ...(content.knowledge ? { knowledge: content.knowledge } : {}),
            records: [
              ...new Map(
                [...keptRecords, ...newRecords].map(
                  (record) => [record.contextId, record] as const,
                ),
              ).values(),
            ],
          },
        },
      },
    });
    return result._tag === "Failure" ? m(msg("Could not save the edited queued message.")) : null;
  } catch (error) {
    return thrownErrorMessage(error, m) ?? m(msg("Could not save the edited queued message."));
  }
}

function departedEditNotice(
  recovery: "kept" | "aside" | "discarded",
  title: string | undefined,
  m: M,
): string {
  if (title === undefined) {
    return recovery === "kept"
      ? m(msg("Your unsaved edit was kept in the composer."))
      : recovery === "aside"
        ? m(msg("Your unsaved edit is waiting above the composer."))
        : m(msg("Your unsaved edit was discarded."));
  }
  return recovery === "kept"
    ? m(msg`Your unsaved edit in “${{ title }}” was kept in the composer.`)
    : recovery === "aside"
      ? m(msg`Your unsaved edit in “${{ title }}” is waiting above the composer.`)
      : m(msg`Your unsaved edit in “${{ title }}” was discarded.`);
}

function useEditQueuedRunCommand() {
  return useAtomCommand(threadEnvironment.editQueuedRun, { reportFailure: false });
}

/** Edits preserve the thread draft; attachment removals stay local until save. */
export function useQueuedRunEdit(input: {
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly threadDraftTarget: ComposerThreadTarget;
  readonly activeThreadId: ThreadId | null;
  readonly serverProjection: ThreadStructure | null;
  readonly promptRef: { current: string };
  readonly composerRef: RefObject<ChatComposerHandle | null>;
}) {
  const m = useMessages();
  const {
    environmentId,
    routeThreadRef,
    currentRouteThreadKeyRef,
    threadDraftTarget,
    activeThreadId,
    serverProjection,
    promptRef,
    composerRef,
  } = input;
  const editQueuedRunCommand = useEditQueuedRunCommand();
  const promoteQueuedRun = useAtomCommand(threadEnvironment.promoteQueuedRun);
  const cancelQueuedRun = useAtomCommand(threadEnvironment.cancelQueuedRun);
  const editKey = scopedThreadKey(routeThreadRef);
  const storedEdit = useAtomValue(queuedRunEdits.atom)[editKey] ?? null;
  const editing = activeThreadId === null ? null : storedEdit;
  const isSaving = useAtomValue(queuedRunEdits.savingAtom)[editKey] === true;
  const draftTarget =
    editing === null ? threadDraftTarget : queuedRunEditDraftId(routeThreadRef, editing.runId);
  const departures = useAtomValue(queuedEditDepartures)[editKey] ?? NO_DEPARTURES;
  const editingRunId = storedEdit?.runId ?? null;
  const heldDrafts = useComposerDraftStore(
    useShallow((state) =>
      heldQueuedEditDrafts(state.draftsByThreadKey, routeThreadRef, editingRunId),
    ),
  );
  const departedEdits = describeDepartedEdits({
    projection: serverProjection,
    departures,
    heldDrafts,
  });

  const imageResources = (editing?.existingAttachments ?? [])
    .filter((attachment) => attachment.type === "image")
    .map((attachment) => ({ _tag: "attachment" as const, attachmentId: attachment.id }));
  const imageUrls = useAssetUrls(environmentId, imageResources);
  const urlByAttachmentId = new Map(
    imageResources.map((resource, index) => [resource.attachmentId, imageUrls[index] ?? null]),
  );
  const originalReferencedContextIds =
    editing === null ? null : new Set(collectInlineContextIds(editing.originalText));
  const attachmentContextIds = (attachment: ChatAttachment) =>
    editing === null
      ? []
      : attachmentContextIdsForRecord(editing.context, attachment).filter((contextId) =>
          originalReferencedContextIds!.has(contextId),
        );
  // A stash entry holds only the draft, so it must hold everything a save would keep: thread and
  // machine records and the referenced reply live in the draft; any other kept record does not.
  const canMoveEditToStash =
    editing !== null &&
    editing.existingAttachments.length === 0 &&
    (editing.context?.records ?? []).every(
      (record) =>
        isDraftOwnedRecord(record) ||
        "attachmentId" in record ||
        (record.kind === "response" && record.contextId === editing.originalReplyContextId),
    );
  const editingAttachments =
    editing === null
      ? null
      : editing.existingAttachments.map((attachment) => ({
          attachment,
          url: urlByAttachmentId.get(attachment.id) ?? null,
          contextIds: attachmentContextIds(attachment),
        }));
  const removedEditingAttachments =
    editing === null
      ? []
      : removedEditAttachments(editing).map((attachment) => ({
          attachment,
          contextIds: attachmentContextIds(attachment),
        }));

  const focusComposerSoon = () => {
    window.requestAnimationFrame(() => {
      if (currentRouteThreadKeyRef.current === editKey) composerRef.current?.focusAtEnd();
    });
  };
  const clearEditDraft = (runId: RunId) => {
    const target = queuedRunEditDraftId(routeThreadRef, runId);
    // A save in flight still sends these uploads.
    if (isSaving) {
      const store = useComposerDraftStore.getState();
      store.clearComposerContent(target);
      store.clearDraftThread(target);
    } else discardQueuedEditDraft(target);
  };

  const isSaveInFlight = () => editKey in appAtomRegistry.get(queuedRunEdits.savingAtom);

  // `resume` reopens an edit whose draft outlived it, keeping what the draft holds.
  const openEdit = (request: EditQueuedRunRequest, resume: boolean) => {
    if (activeThreadId === null || isSaveInFlight()) return;
    const target = queuedRunEditDraftId(routeThreadRef, request.runId);
    const savedDraft = useComposerDraftStore.getState().getComposerDraft(target);
    // Another mount of the thread, or a StrictMode replay, may have reopened or settled it already.
    if (
      resume &&
      (queuedRunEdits.get(editKey) !== null || !composerDraftHasUserContent(savedDraft))
    )
      return;
    if (editing !== null && editing.runId !== request.runId) clearEditDraft(editing.runId);
    settleDeparture(editKey, request.runId);
    const message = serverProjection?.messages.find((message) => message.id === request.messageId);
    const context = message?.context;
    const { text, records, reply } = editableQueuedMessage({ text: request.text, context });
    const run = serverProjection?.runs.find((run) => run.id === request.runId);
    const followsThreadSelection = message?.followsThreadSelection === true;
    const originalModelSelection = followsThreadSelection
      ? serverProjection?.thread.modelSelection
      : run?.modelSelection;
    if (!resume) {
      const store = useComposerDraftStore.getState();
      store.clearComposerContent(target);
      store.clearDraftThread(target);
      store.setPrompt(target, text);
      if (context?.knowledge && serverProjection) {
        store.setKnowledge(target, {
          environmentId,
          projectId: serverProjection.thread.projectId,
          selection: context.knowledge,
        });
      }
      if (run && !followsThreadSelection)
        store.setModelSelection(target, run.modelSelection, {
          explicit: true,
          replaceOptions: true,
        });
      store.setThreadContexts(
        target,
        records.filter((record): record is ThreadContextRecord => record.kind === "thread"),
      );
      store.setEnvironmentContexts(
        target,
        records.filter(
          (record): record is EnvironmentContextRecord => record.kind === "environment",
        ),
      );
      if (reply) store.setReplyTo(target, reply);
    }
    // Only the prompt was saved. As in the composer, a file goes with its last chip; an image stays.
    const referenced = new Set<string>(records.map((record) => record.contextId));
    const savedChipIds = resume ? new Set(collectInlineContextIds(savedDraft?.prompt ?? "")) : null;
    const existingAttachments =
      savedChipIds === null
        ? request.attachments
        : request.attachments.filter((attachment) => {
            if (!isQueuedFileAttachment(attachment)) return true;
            const chips = attachmentContextIdsForRecord(context, attachment).filter((contextId) =>
              referenced.has(contextId),
            );
            return chips.length === 0 || chips.some((contextId) => savedChipIds.has(contextId));
          });
    const threadRef = { environmentId, threadId: activeThreadId };
    queuedRunEdits.begin(
      editKey,
      {
        threadId: activeThreadId,
        runId: request.runId,
        messageId: request.messageId,
        originalText: text,
        followsThreadSelection,
        ...(originalModelSelection ? { originalModelSelection } : {}),
        originalAttachments: request.attachments,
        existingAttachments,
        context,
        originalReplyContextId: reply?.contextId,
      },
      {
        runs: makeQueuedRunsAtom({
          threadId: activeThreadId,
          snapshot: threadEnvironment.snapshotAtom(environmentId),
          detailStatus: environmentThreadDetails.statusAtom(threadRef),
          runs: Atom.make(
            (get) =>
              get(environmentThreadDetails.quietThreadAtom(threadRef))?.projection.runs ?? null,
          ),
        }),
        // The message was sent, steered or removed from elsewhere. Edits outlive navigation,
        // so the toast is unscoped and names the thread: the user may be anywhere by now. It
        // claims no outcome, which the projection may still be receiving.
        onRunLeftQueue: (_, edit) => {
          const projection = appAtomRegistry.get(
            environmentThreadDetails.quietThreadAtom(threadRef),
          )?.projection;
          const message = projection?.messages.find(({ id }) => id === edit.messageId);
          const delivered = message && editableQueuedMessage(message);
          const left = message?.attachments ?? edit.originalAttachments;
          const removedAttachments = removedEditAttachments(edit).filter((removed) =>
            left.some(({ id }) => id === removed.id),
          );
          const editTarget = queuedRunEditDraftId(routeThreadRef, edit.runId);
          const models = {
            originalModelSelection: edit.originalModelSelection,
            deliveredModelSelection: projection?.runs.find(({ id }) => id === edit.runId)
              ?.modelSelection,
          };
          const modelSelection = changedQueuedEditModel(
            useComposerDraftStore.getState().getComposerDraft(editTarget),
            models,
          );
          const recovery = recoverQueuedMessageEdit({
            editTarget,
            threadTarget: threadDraftTarget,
            originalText: edit.originalText,
            deliveredText: delivered?.text,
            originalKnowledge: edit.context?.knowledge,
            deliveredKnowledge: message?.context?.knowledge,
            originalReplyTo: reply ?? null,
            deliveredReplyTo: delivered && (delivered.reply ?? null),
            ...models,
            removedExistingAttachment: removedAttachments.length > 0,
            existingAttachmentContextIds: (edit.context?.records ?? []).flatMap((record) =>
              (record.kind === "image" || record.kind === "file") && "attachmentId" in record
                ? [record.contextId]
                : [],
            ),
          });
          const departure: QueuedEditDeparture = {
            runId: edit.runId,
            messageId: edit.messageId,
            text: edit.originalText,
            attachments: left,
            removedAttachments,
            movedToComposer: recovery === "kept",
            modelSelection,
          };
          recordDeparture(editKey, departure);
          if (recovery !== "aside") {
            settleWhenComposerMovesOn(editKey, departure, threadDraftTarget);
          }
          if (recovery === "clean") return;
          const title = appAtomRegistry.get(
            environmentThreadShells.threadShellAtom(threadRef),
          )?.title;
          toastManager.add(
            stackedThreadToast({
              type: recovery === "discarded" ? "warning" : "info",
              title: m(msg("Queued message is no longer queued")),
              description: departedEditNotice(recovery, title, m),
            }),
          );
        },
      },
    );
    if (!resume) focusComposerSoon();
  };
  const beginEdit = useStableCallback((request: EditQueuedRunRequest) => openEdit(request, false));
  const resumeEdit = useStableCallback((request: EditQueuedRunRequest) => openEdit(request, true));

  // The open edit lives in memory but its draft is saved, so after a reload or crash only the
  // draft is left. Reopen its edit; `departedEdits` accounts for a run that left the queue meanwhile.
  const findMessage = (run: { readonly userMessageId: MessageId }) =>
    serverProjection?.messages.find((message) => message.id === run.userMessageId);
  // Only runs whose message is loaded: one that is not cannot reopen and must not hide one that can.
  const savedEditRun = useComposerDraftStore((store) =>
    storedEdit === null
      ? serverProjection?.runs.find(
          (run) =>
            run.status === "queued" &&
            composerDraftHasUserContent(
              store.draftsByThreadKey[queuedRunEditDraftId(routeThreadRef, run.id)],
            ) &&
            !isQueuedEditOfAnotherTab(queuedRunEditDraftId(routeThreadRef, run.id)) &&
            findMessage(run) !== undefined,
        )
      : undefined,
  );
  const savedEditMessage = savedEditRun && findMessage(savedEditRun);
  // Edit refuses to open while a question owns the composer, so the resume waits for its answer.
  const resumeBlocked =
    savedEditRun !== undefined &&
    serverProjection !== null &&
    queuedRunEditBlockedReason({
      openQuestionCount: derivePendingThreadRequests(serverProjection).userInputs.length,
    }) !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the saved draft and its message load from outside React
  useEffect(() => {
    if (savedEditRun === undefined || savedEditMessage === undefined) return;
    if (activeThreadId === null || resumeBlocked) return;
    resumeEdit({
      runId: savedEditRun.id,
      messageId: savedEditMessage.id,
      text: savedEditMessage.text,
      attachments: savedEditMessage.attachments,
    });
  }, [savedEditRun, savedEditMessage, activeThreadId, resumeBlocked, resumeEdit]);

  const cancelEdit = useStableCallback(() => {
    if (editing === null || isSaveInFlight()) return;
    clearEditDraft(editing.runId);
    queuedRunEdits.end(editKey);
    focusComposerSoon();
  });
  /** Cancels the queued run of an edit already written to the stash. */
  const removeEditedRun = useStableCallback(async (move: QueuedMessageStashMove) => {
    // Keeps the edit open, and out of the run-left-queue recovery, until the cancel settles.
    const finishRemoval = editing === null ? null : queuedRunEdits.startSave(editKey);
    if (editing === null || finishRemoval === null) {
      move.unstash();
      return false;
    }
    const { threadId, runId } = editing;
    const draftBeforeCancel = useComposerDraftStore.getState().getComposerDraft(draftTarget);
    const result = await cancelQueuedRun({ environmentId, input: { threadId, runId } });
    if (result._tag !== "Success") {
      move.unstash();
      finishRemoval(false);
      toastManager.add({
        type: "error",
        title: m(msg("Could not move the queued message to the stash")),
        description: m(msg("The message is still queued.")),
      });
      return false;
    }
    // Typing during the cancel is not in the stash entry; the run-left-queue recovery keeps it.
    const changedDuringCancel = composerDraftContentChanged(
      draftBeforeCancel,
      useComposerDraftStore.getState().getComposerDraft(draftTarget),
    );
    if (changedDuringCancel) {
      // The stash entry holds these uploads, so the recovery must not release them.
      for (const file of draftBeforeCancel?.files ?? []) {
        useComposerDraftStore.getState().removeFile(draftTarget, file.id);
      }
    }
    if (finishRemoval(!changedDuringCancel) && !changedDuringCancel) {
      // Clears the draft without releasing the uploads the stash entry now holds.
      move.clearComposer();
      discardQueuedEditDraft(queuedRunEditDraftId(routeThreadRef, runId));
      focusComposerSoon();
    }
    return true;
  });
  const removeEditingAttachment = useStableCallback((attachmentId: string) => {
    const removed = editing?.existingAttachments.find(
      (attachment) => attachment.id === attachmentId,
    );
    const contextIds = removed ? attachmentContextIdsForRecord(editing?.context, removed) : [];
    queuedRunEdits.update(editKey, (current) => ({
      ...current,
      existingAttachments: current.existingAttachments.filter(
        (attachment) => attachment.id !== attachmentId,
      ),
    }));
    if (editing !== null && contextIds.length > 0) {
      const target = queuedRunEditDraftId(routeThreadRef, editing.runId);
      const store = useComposerDraftStore.getState();
      const currentPrompt = store.getComposerDraft(target)?.prompt ?? "";
      const nextPrompt = contextIds.reduce(
        (prompt, contextId) => removeInlineContextReference(prompt, contextId).prompt,
        currentPrompt,
      );
      if (nextPrompt !== currentPrompt) store.setPrompt(target, nextPrompt);
    }
  });
  const restoreEditingAttachment = useStableCallback((attachment: ChatAttachment) => {
    queuedRunEdits.update(editKey, (current) => {
      const keptIds = new Set([
        ...current.existingAttachments.map((entry) => entry.id),
        attachment.id,
      ]);
      // Filtering the originals keeps the restored attachment in its original position.
      return {
        ...current,
        existingAttachments: current.originalAttachments.filter((entry) => keptIds.has(entry.id)),
      };
    });
  });
  const restoreDepartedEdit = useStableCallback((runId: RunId) => {
    restoreQueuedEditDraft(
      queuedRunEditDraftId(routeThreadRef, runId),
      threadDraftTarget,
      departures.find((departure) => departure.runId === runId)?.modelSelection,
    );
    settleDeparture(editKey, runId);
    focusComposerSoon();
  });
  const dismissDepartedEdit = useStableCallback((runId: RunId) => {
    discardQueuedEditDraft(queuedRunEditDraftId(routeThreadRef, runId));
    settleDeparture(editKey, runId);
    focusComposerSoon();
  });

  // The same move as the queued row's "Send now" while a turn runs.
  const steerSavedRun = async (edited: EditingQueuedRun) => {
    const projection = appAtomRegistry.get(
      environmentThreadDetails.quietThreadAtom({ environmentId, threadId: edited.threadId }),
    )?.projection;
    if (!projection) return;
    const workflow = deriveThreadQueueWorkflowState(projection);
    const queued = workflow.queuedRuns.find(({ run }) => run.id === edited.runId);
    if (
      queued === undefined ||
      workflow.activeRun === null ||
      !workflow.canPromoteToSteer ||
      queued.stopBlocksPromotion ||
      (queued.startsOwnTurn && !workflow.promoteSkipsCompaction)
    ) {
      return;
    }
    await promoteQueuedRun({
      environmentId,
      input: {
        threadId: edited.threadId,
        queuedRunId: edited.runId,
        targetRunId: workflow.activeRun.id,
      },
    });
  };

  const saveEdit = async (
    content: QueuedRunEditContent,
    setThreadError: (threadId: ThreadId, error: string | null) => void,
    submission?: {
      readonly dispatchMode: ComposerDispatchMode;
      readonly submissionIntent: ComposerSubmissionIntent;
    },
  ) => {
    if (editing === null || isSaving) return;
    const newAttachments = [...content.images, ...content.files];
    if (
      editing.existingAttachments.length + newAttachments.length >
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS
    ) {
      setThreadError(
        editing.threadId,
        m(
          msg`A message can have at most ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments.`,
        ),
      );
      return;
    }
    // `onSend` puts the reply's reference before the text; a reply with no text is not a message.
    const promptWithoutReply = content.replyTo
      ? removeInlineContextReference(content.prompt, content.replyTo.contextId).prompt
      : content.prompt;
    if (
      promptWithoutReply.trim().length === 0 &&
      editing.existingAttachments.length === 0 &&
      newAttachments.length === 0
    ) {
      return;
    }
    // The save's result decides the edit's fate, even if the run starts meanwhile.
    const finishSave = queuedRunEdits.startSave(editKey);
    if (finishSave === null) return;
    const draftBeforeSave = useComposerDraftStore.getState().getComposerDraft(draftTarget);
    const draftChanged = () =>
      appAtomRegistry.get(queuedRunEdits.atom)[editKey] !== editing ||
      draftBeforeSave?.modelSelectionByProvider !==
        useComposerDraftStore.getState().getComposerDraft(draftTarget)?.modelSelectionByProvider ||
      composerDraftContentChanged(
        draftBeforeSave,
        useComposerDraftStore.getState().getComposerDraft(draftTarget),
      );
    const error = await submitQueuedRunEdit({
      environmentId,
      draftTarget,
      editing,
      content,
      ...(!editing.followsThreadSelection || draftBeforeSave?.modelSelectionExplicit
        ? { modelSelection: content.modelSelection }
        : {}),
      editQueuedRun: editQueuedRunCommand,
      draftChanged,
    });
    const changedAfterSave = error === null && draftChanged();
    const current = finishSave(error === null && !changedAfterSave);
    const activeEdit = appAtomRegistry.get(queuedRunEdits.atom)[editKey];
    const replacedByAnotherEdit = activeEdit !== undefined && activeEdit !== editing;
    // Once the edit has closed, there are no newer changes left to save again.
    // Nor should a settled save overwrite a different edit's error state.
    if (!replacedByAnotherEdit && (current || !changedAfterSave)) {
      setThreadError(
        editing.threadId,
        changedAfterSave
          ? m(msg("The earlier edit was saved. Review your newer changes and save again."))
          : error,
      );
    }
    if (!current) {
      // A failed save can recover into the thread draft; a newer edit can also retain resources.
      const drafts = Object.values(useComposerDraftStore.getState().draftsByThreadKey);
      const retainedIds = new Set(
        drafts.flatMap((draft) =>
          [...draft.images, ...draft.files].map((attachment) => attachment.id),
        ),
      );
      releaseDraftAttachments(
        newAttachments.filter((attachment) => !retainedIds.has(attachment.id)),
      );
      const retainedPreviews = new Set(
        drafts.flatMap((draft) => draft.images.map((image) => image.previewUrl)),
      );
      for (const image of content.images) {
        if (image.previewUrl.startsWith("blob:") && !retainedPreviews.has(image.previewUrl)) {
          URL.revokeObjectURL(image.previewUrl);
        }
      }
      return;
    }
    if (error !== null) return;
    if (changedAfterSave) return;
    releaseDraftAttachments(newAttachments);
    clearEditDraft(editing.runId);
    if (currentRouteThreadKeyRef.current === editKey) {
      promptRef.current = "";
      composerRef.current?.resetCursorState();
    }
    // A plain submit means "Update queued message"; only the opposite-action shortcut or
    // modifier-click asks to steer, as it does for a new follow-up.
    if (submission?.submissionIntent === "alternate" && submission.dispatchMode === "steer") {
      await steerSavedRun(editing);
    }
  };

  return {
    editingRunId: editing?.runId ?? null,
    isEditing: editing !== null,
    isSaving,
    draftTarget,
    editingAttachments,
    /** Messages that left the queue mid-edit, until the user settles each one. */
    departedEdits,
    removedEditingAttachments,
    beginEdit,
    cancelEdit,
    canMoveEditToStash,
    removeEditedRun,
    removeEditingAttachment,
    restoreEditingAttachment,
    saveEdit,
    /** Adds a set-aside edit to the composer. */
    restoreDepartedEdit,
    /** Closes a departed edit, deleting whatever was set aside. */
    dismissDepartedEdit,
  };
}
