import {
  memo,
  use,
  useEffect,
  useImperativeHandle,
  useState,
  type ComponentProps,
  type MouseEventHandler,
  type PointerEventHandler,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { msg, useGT, useMessages, plural, part, n } from "gt-react";
import {
  ArrowUpIcon,
  Columns2Icon,
  CheckIcon,
  ChevronLeftIcon,
  Minimize2Icon,
  PlayIcon,
  SquareIcon,
} from "lucide-react";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useEnvironmentIdentificationMode } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import type { MessageResolver } from "~/i18n/messages";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { cn, isMacPlatform } from "~/lib/utils";
import { useShortcutModifierState } from "../../shortcutModifierState";
import { StageBackdropButtonArt, useSidebarStageBackdropVariant } from "../SidebarStageBackdrop";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerDockContext, STOP_LANDED_CLICK_GUARD_MS } from "./ComposerDockContext";
import { resolveComposerSendKind } from "./ComposerPrimaryActions.logic";
import "./ComposerPrimaryActions.css";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  alternateComposerDispatchAction,
  resolveComposerDispatchMode,
} from "@t3tools/client-runtime/state/composer-dispatch";

interface PendingActionState {
  questionIndex: number;
  isLastQuestion: boolean;
  canAdvance: boolean;
  isResponding: boolean;
  isComplete: boolean;
}

interface ComposerPrimaryActionsProps {
  agentRun?: boolean;
  /** Footer controls (dictation) that always sit right before the primary button. */
  children?: ReactNode;
  compact: boolean;
  canOperateThread: boolean;
  pendingAction: PendingActionState | null;
  isRunning: boolean;
  canInterrupt: boolean;
  runId?: string | null;
  followUpBehavior?: "queue" | "steer";
  canSteer?: boolean;
  alternateShortcutLabel?: string | null;
  stopShortcutLabel?: string | null;
  /** Dictation is running; Send finishes it and submits once the transcript lands. */
  voiceInputActive?: boolean;
  isSendBusy: boolean;
  /** A send is armed and waiting for its attachments to finish preparing or uploading. */
  isSendHeld?: boolean;
  sendDisabledReason: string | null;
  isEnvironmentUnavailable: boolean;
  isPreparingWorktree: boolean;
  hasSendableContent: boolean;
  canResume?: boolean;
  preserveComposerFocusOnPointerDown?: boolean;
  isEditingQueuedMessage?: boolean;
  onSubmitMessage?: MouseEventHandler<HTMLButtonElement>;
  /** An approval is waiting, and a message declines it. */
  redirectingApproval?: boolean;
  onResume?: () => void;
  onPreviousPendingQuestion: () => void;
  onInterrupt: () => void;
  stopRef?: Ref<ComposerStopHandle | null>;
  compactBeforeSendTokens?: number | null;
  hideCompactToggle?: boolean;
  keepFullHistory?: boolean;
  onToggleKeepFullHistory?: () => void;
  /** Models one send starts, each in its own worktree; null when one agent receives it. */
  modelCount?: number | null;
}

const formatPendingPrimaryActionLabel = (
  input: {
    compact: boolean;
    isLastQuestion: boolean;
    isResponding: boolean;
    questionIndex: number;
  },
  resolve: MessageResolver,
) => {
  if (input.isResponding) {
    return resolve(msg("Submitting..."));
  }
  if (input.compact) {
    return input.isLastQuestion
      ? resolve(msg({ context: "verb, submits answers" })`Submit`)
      : resolve(msg({ context: "button that goes to the next question" })`Next`);
  }
  if (!input.isLastQuestion) {
    return resolve(msg("Next question"));
  }
  return input.questionIndex > 0 ? resolve(msg("Submit answers")) : resolve(msg("Submit answer"));
};

const STOP_PENDING_MAX_MS = 10_000;

const SEND_FOCUS =
  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-foreground focus-visible:ring-offset-2 focus-visible:ring-offset-primary focus-visible:outline-none";

const preventPointerFocus: PointerEventHandler<HTMLElement> = (event) => {
  event.preventDefault();
};

type StopPhase = "pending" | "timedOut" | "landed" | null;

/** Lets the stop shortcut go through the same pending Stop state as a click. */
export interface ComposerStopHandle {
  requestStop: () => void;
}

function useStopPhase(input: {
  runId: string | null;
  canInterrupt: boolean;
  canOperateThread: boolean;
  onInterrupt: () => void;
  stopRef: Ref<ComposerStopHandle | null> | undefined;
}) {
  const { runId, canInterrupt, canOperateThread, onInterrupt, stopRef } = input;
  const [stopPhase, setStopPhase] = useState<StopPhase>(null);
  // Only a clicked Stop needs the landed guard; a shortcut leaves no pointer over the swapped-in action.
  const [stopClicked, setStopClicked] = useState(false);
  const [stopRunId, setStopRunId] = useState(runId);
  if (runId !== null && stopRunId !== runId) {
    setStopRunId(runId);
    setStopPhase(null);
  } else if (canOperateThread) {
    // Losing permission also clears canInterrupt; it does not acknowledge the stop.
    if ((stopPhase === "pending" || stopPhase === "timedOut") && !canInterrupt)
      setStopPhase(stopClicked ? "landed" : null);
    else if (stopPhase === "landed" && canInterrupt) setStopPhase(null);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timers that re-enable an unsettled Stop and end the landed click guard
  useEffect(() => {
    if (stopPhase === "pending") {
      const timeout = setTimeout(() => setStopPhase("timedOut"), STOP_PENDING_MAX_MS);
      return () => clearTimeout(timeout);
    }
    if (stopPhase === "landed") {
      const timeout = setTimeout(() => setStopPhase(null), STOP_LANDED_CLICK_GUARD_MS);
      return () => clearTimeout(timeout);
    }
  }, [stopPhase]);
  const requestStop = (clicked: boolean) => {
    if (!canOperateThread || stopPhase === "pending") return;
    setStopPhase("pending");
    setStopClicked(clicked);
    onInterrupt();
  };
  useImperativeHandle(stopRef, () => ({ requestStop: () => requestStop(false) }));
  return [stopPhase, requestStop] as const;
}

function StopGenerationButton({
  agentRun,
  docked,
  stopPhase,
  canOperateThread,
  stopShortcutLabel,
  preserveComposerFocusOnPointerDown,
  onStop,
}: {
  agentRun: boolean;
  docked: boolean;
  stopPhase: StopPhase;
  canOperateThread: boolean;
  stopShortcutLabel: string | null;
  preserveComposerFocusOnPointerDown: boolean;
  onStop: () => void;
}) {
  const gt = useGT();
  const isStopDisabled = stopPhase === "pending";
  const stopLabel = agentRun ? gt`Stop this run` : gt`Stop`;
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          className={docked ? undefined : cn("mh-send cq-live-stop", SEND_FOCUS)}
          data-stop
          data-agent-run-stop={agentRun || undefined}
          data-dock-stop={docked || undefined}
          onPointerDown={preserveComposerFocusOnPointerDown ? preventPointerFocus : undefined}
          disabled={!canOperateThread || isStopDisabled}
          onClick={onStop}
          aria-label={isStopDisabled ? gt`Stopping` : agentRun ? stopLabel : gt`Stop generation`}
        />
      }
      label={
        stopPhase === "pending"
          ? gt`Stopping…`
          : stopShortcutLabel
            ? gt`Interrupt (${{ shortcut: stopShortcutLabel }})`
            : gt({ context: "verb, stops the running agent" })`Interrupt`
      }
    >
      <SquareIcon size={11} fill="currentColor" aria-hidden />
      <span data-conversation-stop={docked ? undefined : ""}>
        {isStopDisabled ? gt`Stopping…` : stopLabel}
      </span>
    </SharedTooltipTrigger>
  );
}

/** The collapsed mobile composer's Stop, shown in place of `children` while a turn can be stopped. */
export function CollapsedComposerStopAction({
  agentRun = false,
  children,
  stopShortcutLabel = null,
  canOperateThread,
  canInterrupt,
  runId,
  isEditingQueuedMessage,
  onInterrupt,
  stopRef,
}: {
  children: ReactNode;
  agentRun?: boolean;
  stopShortcutLabel?: string | null;
  canOperateThread: boolean;
  canInterrupt: boolean;
  runId: string | null;
  isEditingQueuedMessage: boolean;
  onInterrupt: () => void;
  stopRef?: Ref<ComposerStopHandle | null>;
}) {
  const [stopPhase, requestStop] = useStopPhase({
    runId,
    canInterrupt,
    canOperateThread,
    onInterrupt,
    stopRef,
  });
  const guardLandedClick: MouseEventHandler = (event) => {
    if (stopPhase === "landed") event.stopPropagation();
  };
  if (
    !(canInterrupt || stopPhase === "pending" || stopPhase === "timedOut") ||
    isEditingQueuedMessage
  ) {
    return (
      <span className="contents" onClickCapture={guardLandedClick}>
        {children}
      </span>
    );
  }
  return (
    <span
      data-chat-composer-transition-actions="true"
      data-chat-composer-collapsed-controls="true"
      className="flex shrink-0"
    >
      <StopGenerationButton
        agentRun={agentRun}
        docked={false}
        stopPhase={stopPhase}
        canOperateThread={canOperateThread}
        stopShortcutLabel={stopShortcutLabel}
        preserveComposerFocusOnPointerDown
        onStop={() => requestStop(true)}
      />
    </span>
  );
}

export const ComposerPrimaryActions = memo(function ComposerPrimaryActions({
  agentRun = false,
  children,
  compact,
  canOperateThread,
  pendingAction,
  isRunning,
  canInterrupt,
  runId = null,
  followUpBehavior = "steer",
  canSteer = true,
  alternateShortcutLabel = null,
  stopShortcutLabel = null,
  voiceInputActive = false,
  isSendBusy,
  isSendHeld = false,
  sendDisabledReason,
  isEnvironmentUnavailable,
  isPreparingWorktree,
  hasSendableContent,
  canResume = false,
  preserveComposerFocusOnPointerDown = false,
  isEditingQueuedMessage = false,
  onSubmitMessage,
  redirectingApproval = false,
  onResume,
  onPreviousPendingQuestion,
  onInterrupt,
  stopRef,
  compactBeforeSendTokens = null,
  hideCompactToggle = false,
  keepFullHistory = false,
  onToggleKeepFullHistory,
  modelCount = null,
}: ComposerPrimaryActionsProps) {
  const gt = useGT();
  const m = useMessages();
  const formattingLocale = useFormattingLocale();
  const dock = use(ComposerDockContext);
  const touch = useMediaQuery({ pointer: "coarse" });
  const stopHost = dock?.stopHost ?? null;
  const [stopPhase, requestStop] = useStopPhase({
    runId,
    canInterrupt,
    canOperateThread,
    onInterrupt,
    stopRef,
  });
  const pointerFocusProps = preserveComposerFocusOnPointerDown
    ? { onPointerDown: preventPointerFocus }
    : undefined;
  const stageBackdropVariant = useSidebarStageBackdropVariant(useEnvironmentIdentificationMode());
  const isMac = isMacPlatform(navigator.platform);
  const key = isMac ? "metaKey" : "ctrlKey";
  const keyboard = useShortcutModifierState()[key];
  const [pointer, setPointer] = useState<boolean | null>(null);

  // Paste clears shortcut hints for dictation. Over Send, preview what a click would do.
  const syncPointer: PointerEventHandler<HTMLButtonElement> = (event) => {
    const override = event[key] === keyboard ? null : event[key];
    if (override !== pointer) setPointer(override);
  };

  // Send can be replaced by Stop without a pointerleave or a change to the keyboard snapshot.
  const watchModifier = useStableCallback((button: HTMLButtonElement | null) => {
    const view = button?.ownerDocument.defaultView;
    if (!view) return;
    const controller = new AbortController();
    const capture = { capture: true, signal: controller.signal };
    const clear = () => setPointer(null);
    const onKey = (event: KeyboardEvent) => {
      setPointer((current) => (event[key] === current ? current : null));
    };
    view.addEventListener("keydown", onKey, capture);
    view.addEventListener("keyup", onKey, capture);
    view.addEventListener("paste", clear, capture);
    view.addEventListener("blur", clear, { signal: controller.signal });
    return () => {
      controller.abort();
      clear();
    };
  });
  const isQueuing =
    !isEditingQueuedMessage &&
    resolveComposerDispatchMode({
      running: isRunning,
      activeTurnDefault: followUpBehavior,
      canSteer,
      alternateModifier: pointer ?? keyboard,
    }) === "queue";
  const alternateAction = alternateComposerDispatchAction(followUpBehavior);
  const isSendDisabled = !canOperateThread || sendDisabledReason !== null;

  const stopButton = (
    <StopGenerationButton
      agentRun={agentRun}
      key="interrupt"
      docked={stopHost !== null}
      stopPhase={stopPhase}
      canOperateThread={canOperateThread}
      stopShortcutLabel={stopShortcutLabel}
      preserveComposerFocusOnPointerDown={stopHost !== null || preserveComposerFocusOnPointerDown}
      onStop={() => requestStop(true)}
    />
  );

  const stopping = stopPhase === "pending" || stopPhase === "timedOut";
  const showStop = canInterrupt || stopping;
  const stop = !showStop ? null : stopHost ? createPortal(stopButton, stopHost) : stopButton;

  const showResume =
    !showStop && canResume && !dock?.resumeInDock && !hasSendableContent && !isEditingQueuedMessage;
  const compactTokens =
    compactBeforeSendTokens !== null && !showResume && !isEditingQueuedMessage
      ? formatContextWindowTokens(compactBeforeSendTokens, formattingLocale)
      : null;
  const compactsBeforeSend = compactTokens !== null && !keepFullHistory;

  if (pendingAction) {
    return (
      <div className={cn("flex items-center justify-end", compact ? "gap-1.5" : "gap-2")}>
        {pendingAction.questionIndex > 0 ? (
          compact ? (
            <Button
              size="icon-sm"
              variant="outline"
              {...pointerFocusProps}
              onClick={onPreviousPendingQuestion}
              disabled={pendingAction.isResponding}
              aria-label={gt`Previous question`}
            >
              <ChevronLeftIcon className="size-3.5" />
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              {...pointerFocusProps}
              onClick={onPreviousPendingQuestion}
              disabled={pendingAction.isResponding}
            >
              {gt({ context: "button that goes to the previous question" })`Previous`}
            </Button>
          )
        ) : null}
        {children}
        <Button
          type="submit"
          size="sm"
          variant="you"
          {...pointerFocusProps}
          onClick={(event) => {
            if (stopPhase === "landed") event.preventDefault();
          }}
          disabled={
            !canOperateThread ||
            isEnvironmentUnavailable ||
            isSendDisabled ||
            pendingAction.isResponding ||
            (!voiceInputActive &&
              (pendingAction.isLastQuestion
                ? !pendingAction.isComplete
                : !pendingAction.canAdvance))
          }
        >
          {formatPendingPrimaryActionLabel(
            {
              compact,
              isLastQuestion: pendingAction.isLastQuestion,
              isResponding: pendingAction.isResponding,
              questionIndex: pendingAction.questionIndex,
            },
            m,
          )}
        </Button>
        {stop}
      </div>
    );
  }

  const sendKind = resolveComposerSendKind({
    resume: showResume,
    editingQueued: isEditingQueuedMessage,
    compactsFirst: compactsBeforeSend,
    running: isRunning,
    queuing: isQueuing,
    modelCount,
  });
  const followUp = sendKind === "queue" || sendKind === "steer";
  // Enter sends to a working agent, but touch keyboards keep Enter for line breaks.
  const touchCanSend =
    touch &&
    hasSendableContent &&
    !isSendDisabled &&
    !isSendBusy &&
    !isEnvironmentUnavailable &&
    !isPreparingWorktree;
  if (
    (showStop || (isRunning && !canOperateThread)) &&
    !isEditingQueuedMessage &&
    (stopping ||
      !canOperateThread ||
      !(touchCanSend || redirectingApproval || (touch && isSendHeld)))
  ) {
    return (
      <>
        {children}
        {stop}
      </>
    );
  }
  const modelsLabel = gt`${plural(
    { count: modelCount ?? 0 },
    {
      one: part`Start ${n} run`,
      other: part`Start ${n} runs`,
    },
  )}`;
  const submitLabel =
    sendKind === "resume"
      ? gt`Resume thread`
      : sendKind === "edit"
        ? gt`Update queued message`
        : sendKind === "compact"
          ? gt`Compact and send`
          : sendKind === "models"
            ? modelsLabel
            : redirectingApproval
              ? gt`Send a message to decline and redirect the agent`
              : sendKind === "queue"
                ? gt`Queue message`
                : sendKind === "steer"
                  ? dock
                    ? gt`Steer now`
                    : gt`Steer message`
                  : gt`Send message`;
  const submitWord =
    sendKind === "resume"
      ? gt`Resume thread`
      : sendKind === "edit"
        ? gt({ context: "verb" })`Update`
        : sendKind === "compact" || followUp
          ? null
          : sendKind === "models"
            ? modelsLabel
            : gt({ context: "verb, sends the message" })`Send`;
  const submitStatus = isEnvironmentUnavailable
    ? gt`Environment disconnected`
    : isSendHeld
      ? gt`Sending when ready`
      : (sendDisabledReason ??
        (isPreparingWorktree
          ? gt`Preparing worktree`
          : isSendBusy
            ? isEditingQueuedMessage
              ? gt`Updating queued message`
              : gt`Submitting message`
            : null));
  const modifier = isMac ? "⌘" : "Ctrl";
  const dispatchTooltip =
    alternateAction === "queue"
      ? alternateShortcutLabel
        ? gt`Click to steer, ${{ modifier }}-click or ${{ shortcut: alternateShortcutLabel }} to queue`
        : gt`Click to steer, ${{ modifier }}-click to queue`
      : alternateShortcutLabel
        ? gt`Click to queue, ${{ modifier }}-click or ${{ shortcut: alternateShortcutLabel }} to steer`
        : gt`Click to queue, ${{ modifier }}-click to steer`;
  const submitTooltip =
    submitStatus ??
    (compactsBeforeSend
      ? gt`Summarize ${{ tokens: compactTokens }} tokens of history, then send`
      : isRunning && !isEditingQueuedMessage && !redirectingApproval && canSteer
        ? dispatchTooltip
        : submitLabel);

  const isBusyOrHeld = isSendBusy || isSendHeld;
  const sendButtonProps = {
    type: showResume ? "button" : "submit",
    ...pointerFocusProps,
    onClick: (event) => {
      if (stopPhase === "landed") {
        event.preventDefault();
        return;
      }
      if (showResume) onResume?.();
      else onSubmitMessage?.(event);
    },
    disabled:
      isBusyOrHeld ||
      isSendDisabled ||
      isEnvironmentUnavailable ||
      (!hasSendableContent && !showResume),
    "aria-label": submitStatus ?? submitLabel,
    "aria-busy": isBusyOrHeld || undefined,
  } satisfies ComponentProps<"button">;
  const sendButton = (
    <button
      {...sendButtonProps}
      ref={pointer === null ? undefined : watchModifier}
      onPointerEnter={syncPointer}
      onPointerMove={syncPointer}
      onPointerDownCapture={syncPointer}
      onPointerLeave={() => setPointer(null)}
      className={cn("mh-send disabled:pointer-events-none", SEND_FOCUS)}
      data-wide={submitWord !== null || undefined}
      data-resume={showResume || undefined}
      data-models={sendKind === "models" || undefined}
      data-art={stageBackdropVariant ?? undefined}
    >
      {stageBackdropVariant ? (
        <span className="mh-send-art" aria-hidden="true">
          <StageBackdropButtonArt variant={stageBackdropVariant} />
        </span>
      ) : null}
      {isBusyOrHeld ? (
        <Spinner size="sm" aria-hidden="true" />
      ) : showResume ? (
        <PlayIcon className="size-4 fill-current" aria-hidden="true" />
      ) : isEditingQueuedMessage ? (
        <CheckIcon className="size-4" aria-hidden="true" />
      ) : sendKind === "models" ? (
        <Columns2Icon size={15} aria-hidden />
      ) : (
        <ArrowUpIcon size={18} aria-hidden />
      )}
      {submitWord === null ? null : <span className="mh-send-word">{submitWord}</span>}
    </button>
  );

  const submitButton = (
    <Tooltip key="submit">
      <TooltipTrigger render={<span className="inline-flex" />}>{sendButton}</TooltipTrigger>
      <TooltipPopup>{submitTooltip}</TooltipPopup>
    </Tooltip>
  );
  const submit =
    followUp || (showStop && !isEditingQueuedMessage) ? (
      <div className="cq-live-send-tools">
        {stop}
        {submitButton}
      </div>
    ) : (
      <>
        {submitButton}
        {stopHost || stopping ? stop : null}
      </>
    );
  if (compactTokens === null || hideCompactToggle) {
    return (
      <>
        {children}
        {submit}
      </>
    );
  }

  return (
    <div data-chat-composer-compact-send="true" className="flex items-center gap-2">
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            className="flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-(--control-radius) px-2 font-medium text-base text-foreground/80 tabular-nums outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64 sm:text-sm aria-pressed:bg-accent/60 aria-pressed:text-foreground [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:text-muted-foreground"
            {...pointerFocusProps}
            aria-pressed={!keepFullHistory}
            aria-label={gt`Compact ${{ tokens: compactTokens }} tokens of history before sending`}
            disabled={!canOperateThread}
            onClick={onToggleKeepFullHistory}
          />
        }
        label={
          <>
            <div>
              {keepFullHistory
                ? gt`Next send keeps all ${{ tokens: compactTokens }} tokens.`
                : gt`Next send compacts ${{ tokens: compactTokens }} tokens first.`}
            </div>
            <div>
              {keepFullHistory ? gt`Click to compact first` : gt`Click to keep full history`}
            </div>
          </>
        }
      >
        <Minimize2Icon aria-hidden="true" />
        <span className="@max-[480px]/composer-surface:hidden">
          {keepFullHistory
            ? gt({ context: "keep full history instead of compacting" })`Keep`
            : gt({ context: "verb, compact history before sending" })`Compact`}
        </span>
        <span className="text-muted-foreground">{compactTokens}</span>
      </SharedTooltipTrigger>
      {children}
      {submit}
    </div>
  );
});
