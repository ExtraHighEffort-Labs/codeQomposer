import "./QueuedRunsControl.css";

import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { arrayMove, SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  deriveThreadQueueWorkflowState,
  type QueuedThreadRun,
} from "@t3tools/client-runtime/state/thread-workflows";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import {
  AuthOrchestrationOperateScope,
  parseGoalCommand,
  type ChatAttachment as ContractChatAttachment,
  type EnvironmentId,
  type KeybindingShortcut,
  type MessageId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { isSvgAttachment } from "@t3tools/shared/image";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import { ChevronUpIcon, ListOrderedIcon, PlayIcon } from "lucide-react";
import { useId, useImperativeHandle, useRef, useState, type Ref } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { formatShortcutKeyParts, formatShortcutLabel } from "../../keybindings";
import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadProjection } from "../../state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  isFileAttachment,
  isImageAttachment,
  type ChatAttachment,
  type ChatFileAttachment,
  type ChatMessage,
} from "../../types";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import {
  queuedMessageBody,
  queuedMessagePreview,
  type DepartedQueuedEdit,
} from "./queuedMessageEdit";
import {
  DepartedEditNotice,
  DockedQueuedRunRow,
  QueuedRunRow,
  QueueFailureLine,
  type QueueFailure,
} from "./QueuedRunRow";

export interface EditQueuedRunRequest {
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ContractChatAttachment>;
}

export interface QueuedRunsControlHandle {
  steerNext: (repeat: boolean) => boolean;
  editLatest: (repeat: boolean) => boolean;
}

function pictureResource(attachment: ChatAttachment) {
  if (isImageAttachment(attachment)) {
    return { _tag: "attachment" as const, attachmentId: attachment.id };
  }
  return isFileAttachment(attachment) && isSvgAttachment(attachment)
    ? {
        _tag: "attachment" as const,
        attachmentId: attachment.id,
        fileName: attachment.name,
        mimeType: "image/svg+xml",
        disposition: "inline" as const,
      }
    : null;
}

const NO_DEPARTED_EDITS: ReadonlyArray<DepartedQueuedEdit> = [];

export function QueuedRunsControl({
  ref,
  ...props
}: {
  readonly ref?: Ref<QueuedRunsControlHandle>;
  /** Inside the composer dock, which frames, counts, folds and scrolls the queue itself. */
  readonly docked?: boolean;
  readonly sideChat?: boolean;
  readonly defaultExpanded?: boolean;
  readonly steerShortcut?: KeybindingShortcut | null;
  readonly editShortcutLabel?: string | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly optimisticMessages: ReadonlyArray<
    Pick<ChatMessage, "id" | "inputIntent" | "text" | "attachments">
  >;
  readonly editingRunId: RunId | null;
  readonly isSavingEdit?: boolean;
  readonly workspaceMissing?: boolean;
  /** Set while something else holds the composer, such as an open question. */
  readonly editBlockedReason: string | null;
  readonly onEditQueuedRun: (request: EditQueuedRunRequest) => void;
  readonly onCancelEdit: () => void;
  /** Edits whose message left the queue, shown until the user settles each one. */
  readonly departedEdits?: ReadonlyArray<DepartedQueuedEdit>;
  readonly onRestoreDepartedEdit?: (runId: RunId) => void;
  readonly onDismissDepartedEdit?: (runId: RunId) => void;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const { environmentId, threadId, docked = false, departedEdits = NO_DEPARTED_EDITS } = props;
  const gt = useGT();
  const messages = useMessages();
  const steerShortcutLabel = props.steerShortcut ? formatShortcutLabel(props.steerShortcut) : null;
  const steerShortcutKeyParts = props.steerShortcut
    ? formatShortcutKeyParts(props.steerShortcut)
    : null;
  const threadRef = scopeThreadRef(environmentId, threadId);
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const promote = useAtomCommand(threadEnvironment.promoteQueuedRun);
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue);
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun);
  const reorder = useAtomCommand(threadEnvironment.reorderQueuedRun);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const mayAct = () => readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [open, setOpen] = useState(props.defaultExpanded ?? true);
  const queueListId = useId();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const dockRef = useRef<HTMLDivElement>(null);
  // Null stands for the whole queue.
  const [failure, setFailure] = useState<(QueueFailure & { runId: RunId | null }) | null>(null);
  const [pendingMove, setPendingMove] = useState<{
    ids: RunId[];
    from: number;
    to: number;
  } | null>(null);
  const workflow = projection ? deriveThreadQueueWorkflowState(projection, messages) : null;
  const queued = workflow?.queuedRuns ?? [];
  const savingEdit = props.isSavingEdit === true;
  const locked = !canOperate || busy || savingEdit || props.editingRunId !== null;
  const canSendNow = workflow?.canSendNow === true && !props.workspaceMissing;
  const canSendRun = (entry: QueuedThreadRun) =>
    canSendNow ||
    (!props.workspaceMissing &&
      workflow?.canPromoteToSteer === true &&
      !entry.stopBlocksPromotion &&
      (!entry.startsOwnTurn || workflow.promoteSkipsCompaction));
  // Only preview a move until the server publishes a different queue.
  const displayed =
    pendingMove &&
    pendingMove.ids.length === queued.length &&
    pendingMove.ids.every((id, index) => queued[index]?.run.id === id)
      ? arrayMove([...queued], pendingMove.from, pendingMove.to)
      : queued;
  const resources = [
    ...queued.flatMap(({ attachments }) =>
      docked ? attachments : attachments.filter(isImageAttachment),
    ),
    ...departedEdits.flatMap(({ attachments }) => attachments),
  ]
    .map(pictureResource)
    .filter((resource) => resource !== null);
  const urls = useAssetUrls(environmentId, resources);
  const previewUrls = new Map(
    resources.map(({ attachmentId }, index) => [attachmentId, urls[index]]),
  );
  // Run-only acknowledgements can resurrect pending rows after cancellation or startup.
  const acknowledged = new Set((projection?.messages ?? []).map((message) => message.id));
  const items = [
    ...displayed.map((entry) => {
      const text = entry.context?.roleHandoff?.summary ?? entry.text;
      return {
        key: entry.run.id,
        entry,
        body: queuedMessageBody(text),
        preview: queuedMessagePreview(text),
        attachments: entry.attachments,
      };
    }),
    ...props.optimisticMessages
      .filter((message) => message.inputIntent === "queued_turn" && !acknowledged.has(message.id))
      .map((message) => ({
        key: message.id,
        entry: null,
        body: queuedMessageBody(message.text),
        preview: queuedMessagePreview(message.text),
        attachments: message.attachments ?? [],
      })),
  ];

  const perform = async (
    runId: RunId | null,
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
    title: string,
  ) => {
    if (locked || inFlight.current || !mayAct()) return false;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    const dispatch = async () => {
      const result = await command();
      if (result._tag === "Success") return true;
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        const reason =
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : messages(msg("An error occurred."));
        // A dock that closed meanwhile would keep the reason to itself.
        if (dockRef.current?.checkVisibility()) setFailure({ runId, title, reason });
        else toastManager.add({ type: "error", title, description: reason });
      }
      return false;
    };
    return dispatch().finally(() => {
      inFlight.current = false;
      setBusy(false);
    });
  };
  const send = (entry?: QueuedThreadRun) => {
    const target = workflow?.activeRun;
    if (!canSendNow && (!entry || !target || !canSendRun(entry))) return;
    void perform(
      entry?.run.id ?? null,
      () =>
        entry && target
          ? promote({
              environmentId,
              input: { threadId, queuedRunId: entry.run.id, targetRunId: target.id },
            })
          : resume({
              environmentId,
              input: { threadId, ...(entry ? { runId: entry.run.id } : {}) },
            }),
      gt`Could not send queued message`,
    );
  };
  // Unlike sending, this also works during a turn: the queue then follows it again.
  const release = () => {
    void perform(
      null,
      () => resume({ environmentId, input: { threadId } }),
      gt`Could not resume queue`,
    );
  };
  const remove = (runId: RunId) => {
    void perform(
      runId,
      () => cancel({ environmentId, input: { threadId, runId } }),
      gt`Could not remove queued message`,
    );
  };
  const move = async (runId: RunId, to: number) => {
    const ids = queued.map(({ run }) => run.id);
    const from = ids.indexOf(runId);
    if (locked || inFlight.current || from < 0 || to < 0 || to >= ids.length || from === to) return;
    const beforeRunId = ids[to > from ? to + 1 : to] ?? null;
    const saved = await perform(
      runId,
      () => {
        setPendingMove({ ids, from, to });
        setAnnouncement("");
        return reorder({ environmentId, input: { threadId, runId, beforeRunId } });
      },
      gt`Could not reorder queued message`,
    );
    setPendingMove(null);
    if (saved) {
      setAnnouncement(gt`Moved to position ${{ position: to + 1 }} of ${{ total: ids.length }}`);
    }
  };
  const canEdit = (entry: QueuedThreadRun) =>
    !locked &&
    entry.context?.guest === undefined &&
    entry.context?.roleHandoff === undefined &&
    props.editBlockedReason === null;
  const edit = (entry: QueuedThreadRun) => {
    if (!canEdit(entry) || !mayAct()) return;
    setOpen(true);
    props.onEditQueuedRun({
      runId: entry.run.id,
      messageId: entry.run.userMessageId,
      text: entry.text,
      attachments: entry.attachments,
    });
  };

  useImperativeHandle(ref, () => ({
    steerNext(repeat) {
      const next = queued[0];
      if (!next) return items.length > 0;
      // A queued message keeps the chord even while it cannot go out, or the composer would send
      // its draft or add a line break.
      if (!repeat && canSendRun(next)) send(next);
      return true;
    },
    editLatest(repeat) {
      const latest = queued.at(-1);
      if (!latest || !canEdit(latest)) return false;
      if (!repeat) edit(latest);
      return true;
    },
  }));

  const openFile = (file: ChatFileAttachment) =>
    useRightPanelStore.getState().openAttachment(threadRef, file);
  const notices =
    departedEdits.length === 0 ? null : (
      <div data-queue="notices">
        {departedEdits.map((edit) => (
          <DepartedEditNotice
            key={edit.runId}
            edit={edit}
            previewUrls={previewUrls}
            restoreBlocked={props.editingRunId !== null || props.editBlockedReason !== null}
            onRestore={() => props.onRestoreDepartedEdit?.(edit.runId)}
            onDismiss={() => props.onDismissDepartedEdit?.(edit.runId)}
            onImageExpand={props.onImageExpand}
            onFileOpen={openFile}
          />
        ))}
      </div>
    );
  if (items.length === 0 && (!docked || notices === null)) return notices;

  const sendTitle = (shortcut: string | null | undefined, movesCommandFirst: boolean) => {
    if (workflow?.canSendNow) {
      return shortcut
        ? gt`Start a turn with this message (${{ shortcut }})`
        : gt`Start a turn with this message`;
    }
    if (workflow?.promoteSkipsCompaction) {
      return shortcut
        ? gt`Skip compaction and send this message (${{ shortcut }})`
        : gt`Skip compaction and send this message`;
    }
    if (movesCommandFirst) {
      return shortcut
        ? gt`Move this command to the front of the queue (${{ shortcut }})`
        : gt`Move this command to the front of the queue`;
    }
    return shortcut
      ? gt`Send into the current turn (${{ shortcut }})`
      : gt`Send into the current turn`;
  };
  const instructions = gt`Drag or use the arrow keys`;
  const rows = items.map(({ key, entry, body, preview, attachments }, index) => {
    // The server decides on the agent's text, and a goal command can stop the turn.
    const sentText = { text: entry?.message?.text ?? entry?.text ?? preview, attachments };
    const movesCommandFirst = isSlashCommand(sentText) && parseGoalCommand(sentText) === null;
    const row = {
      id: key,
      index,
      count: items.length,
      queuedCount: queued.length,
      environmentId,
      entry,
      selection: entry?.message?.followsThreadSelection
        ? projection?.thread.modelSelection
        : entry?.run.modelSelection,
      body,
      preview,
      attachments,
      previewUrls,
      locked,
      editing: entry?.run.id === props.editingRunId,
      timestampFormat: props.timestampFormat,
      onImageExpand: props.onImageExpand,
      onOpenThread: props.onOpenThread,
      savingEdit,
      onCancelEdit: props.onCancelEdit,
      onEdit: entry && canEdit(entry) ? () => edit(entry) : null,
      editTitle:
        props.editBlockedReason ??
        (index === queued.length - 1 && props.editShortcutLabel
          ? gt`Edit in the composer (${{ shortcut: props.editShortcutLabel }})`
          : gt`Edit in the composer`),
      onRemove: entry ? () => remove(entry.run.id) : null,
      onSend: entry && canSendRun(entry) ? () => send(entry) : null,
      steer: !!workflow?.activeRun && !workflow.promoteSkipsCompaction && !movesCommandFirst,
      sendTitle: sendTitle(index === 0 ? steerShortcutLabel : null, movesCommandFirst),
      sendKeys: index === 0 ? steerShortcutKeyParts : null,
      onMove: entry ? (to: number) => void move(entry.run.id, to) : null,
      moveTitle: instructions,
    };
    const rowKey = entry?.run.userMessageId ?? key;
    return docked ? (
      <DockedQueuedRunRow
        key={rowKey}
        {...row}
        threadRef={threadRef}
        failure={entry && failure?.runId === entry.run.id ? failure : null}
        onFileOpen={openFile}
      />
    ) : (
      <QueuedRunRow key={rowKey} {...row} sideChat={props.sideChat === true} />
    );
  });
  const list = (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis]}
      accessibility={{
        screenReaderInstructions: { draggable: instructions },
        announcements: {
          onDragStart: () => undefined,
          onDragOver: () => undefined,
          onDragEnd: () => undefined,
          onDragCancel: () => undefined,
        },
      }}
      onDragEnd={({ active, over }) => {
        if (!over) return;
        const entry = queued.find(({ run }) => run.id === active.id);
        if (entry)
          void move(
            entry.run.id,
            queued.findIndex(({ run }) => run.id === over.id),
          );
      }}
    >
      <SortableContext
        items={displayed.map(({ run }) => run.id)}
        strategy={verticalListSortingStrategy}
      >
        {docked ? (
          <ol data-queue="list" aria-label={gt`Message queue`}>
            {rows}
          </ol>
        ) : (
          <ol className="lv-q-list" id={queueListId}>
            {rows}
          </ol>
        )}
      </SortableContext>
    </DndContext>
  );
  const moved = (
    <span className="sr-only" aria-live="polite">
      {announcement}
    </span>
  );
  if (docked) {
    const held = workflow?.isHeld === true && queued.length > 0;
    return (
      <div ref={dockRef} data-queue="dock" data-thread-queue="true">
        {notices}
        {queued.length > 0 && (held || !canOperate) ? (
          <div data-queue="note">
            {canOperate ? (
              <>
                <p>
                  <T>The queue waits until you resume it.</T>
                </p>
                <Button variant="outline" size="sm" disabled={locked} onClick={release}>
                  <PlayIcon aria-hidden />
                  <T>Resume queue</T>
                </Button>
              </>
            ) : (
              <p>
                <T>This connection cannot change threads.</T>
              </p>
            )}
            <QueueFailureLine failure={failure?.runId === null ? failure : null} />
          </div>
        ) : null}
        {items.length > 0 ? list : null}
        {moved}
      </div>
    );
  }
  return (
    <>
      {notices}
      <section
        aria-label={gt`${plural(
          { count: items.length },
          {
            one: part`${{ count: items.length }} queued message`,
            other: part`${{ count: items.length }} queued messages`,
          },
        )}`}
        data-thread-queue="true"
        className="lv-queue"
      >
        <div className="lv-q-head">
          <button
            type="button"
            className="lv-q-toggle"
            aria-expanded={open}
            aria-controls={queueListId}
            aria-label={gt`Message queue`}
            aria-description={workflow?.isHeld ? gt`On hold` : gt`Runs in order`}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setOpen((value) => !value)}
          >
            <ListOrderedIcon aria-hidden size={16} />
            <strong>{workflow?.isHeld ? gt`On hold` : gt`Queued`}</strong>
            <b>{items.length}</b>
            {open ? (
              workflow?.isHeld ? null : (
                <span>
                  <T>Runs in order</T>
                </span>
              )
            ) : (
              <span>{items[0]?.preview || gt`Review attachment`}</span>
            )}
            <ChevronUpIcon aria-hidden size={15} />
          </button>
          {canSendNow && queued.length > 0 ? (
            <Button variant="ghost" size="compact" disabled={locked} onClick={() => send()}>
              <PlayIcon aria-hidden />
              <T>Run next</T>
            </Button>
          ) : null}
        </div>
        <div className="lv-q-roll" inert={!open} data-open={open}>
          <div>{list}</div>
        </div>
        <span className="sr-only" aria-live="polite">
          {gt`${plural(
            { count: items.length },
            {
              one: part`${{ count: items.length }} queued`,
              other: part`${{ count: items.length }} queued`,
            },
          )}`}
        </span>
        {moved}
      </section>
    </>
  );
}
