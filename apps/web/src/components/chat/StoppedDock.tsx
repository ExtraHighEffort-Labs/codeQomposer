import "./StoppedDock.css";

import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  turnItemNeedsDetailFetch,
  turnItemOutputText,
} from "@t3tools/client-runtime/work-log/item-detail";
import type {
  EnvironmentId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProjectedTurnItem,
  RunId,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg, useGT, useMessages, plural, part, n } from "gt-react";
import {
  ArrowRightLeft,
  ChevronDown,
  CircleAlert,
  CircleStop,
  Eraser,
  Gauge,
  History,
  Play,
  RotateCcw,
  type LucideIcon,
} from "lucide-react";
import { useId, useState, type PointerEvent } from "react";

import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import { useClientSettings } from "../../hooks/useSettings";
import { dockActionLabel } from "./LiveComposerDock.logic";
import {
  replyContinuation,
  stoppedReply,
  type StoppedReply,
  type StoppedReplyAttempt,
  type StoppedReplyOutcome,
} from "./StoppedDock.logic";
import { getThreadErrorBannerMessage } from "./ThreadErrorBanner";
import { V2ItemInspector } from "./V2ItemInspector";

const OUTCOMES: Record<StoppedReplyOutcome, { icon: LucideIcon; title: string }> = {
  stopped: { icon: CircleStop, title: msg("You stopped this reply") },
  interrupted: { icon: CircleStop, title: msg("This reply was interrupted") },
  limited: { icon: Gauge, title: msg("Usage limit reached") },
  setup: { icon: CircleAlert, title: msg("Workspace setup failed") },
  failed: { icon: CircleAlert, title: msg("This reply failed") },
};

const ENDS: Record<StoppedReplyAttempt["end"], string> = {
  stopped: msg("Stopped"),
  failed: msg("Failed"),
  replaced: msg("Replaced"),
  finished: msg("Finished"),
};

const SHOWN_FILES = 6;

/** Keeps the caret, and a phone's keyboard, in the composer while its dock is used. */
function keepFocus(event: PointerEvent) {
  event.preventDefault();
}

function NextStep({
  outcome,
  continuation,
  canRetry,
  queueHeld,
}: {
  outcome: StoppedReplyOutcome;
  continuation: ReturnType<typeof replyContinuation>;
  canRetry: boolean;
  queueHeld: boolean;
}) {
  const gt = useGT();
  if (outcome === "setup")
    return canRetry
      ? gt`Your prompt is saved. Retry the setup to send it.`
      : gt`Your prompt is saved.`;
  if (continuation === "request") return gt`Answer the open request first.`;
  if (continuation === "queue")
    return canRetry
      ? gt`Retry the last prompt or send your queued messages.`
      : gt`Your queued messages are still waiting.`;
  if (continuation === "none")
    return canRetry
      ? gt`This reply can't pick up where it stopped. Retry the last prompt or send a new message.`
      : gt`This reply can't pick up where it stopped. Send a new message to go on.`;
  const limited = outcome === "limited";
  return (
    <>
      {canRetry
        ? limited
          ? gt`Continue once the limit resets or retry the last prompt.`
          : gt`Continue with the current files or retry the last prompt.`
        : limited
          ? gt`Continue once the limit resets.`
          : gt`Continue with the current files.`}
      {queueHeld && <> {gt`Your queued messages follow.`}</>}
    </>
  );
}

function UnfinishedStep({
  row,
  environmentId,
  workspaceRoot,
}: {
  row: OrchestrationV2ProjectedTurnItem;
  environmentId: EnvironmentId;
  workspaceRoot: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [open, setOpen] = useState(false);
  const { label, state } = dockActionLabel(row, m);
  const failed = state === "failed";
  const hasOutput =
    (failed &&
      (row.item.type === "command_execution" ||
        row.item.type === "file_change" ||
        row.item.type === "dynamic_tool")) ||
    turnItemNeedsDetailFetch(row.item) ||
    turnItemOutputText(row.item) !== null;
  return (
    <li data-part="step">
      {failed ? <CircleAlert size={14} aria-hidden /> : <CircleStop size={14} aria-hidden />}
      <span id={`${id}-label`} dir="auto">
        {label}
      </span>
      <small>{failed ? gt`Failed` : gt`Stopped`}</small>
      {hasOutput && (
        <button
          type="button"
          id={`${id}-toggle`}
          data-part="toggle"
          aria-labelledby={`${id}-toggle ${id}-label`}
          aria-expanded={open}
          aria-controls={open ? `${id}-output` : undefined}
          onPointerDown={keepFocus}
          onClick={() => setOpen(!open)}
        >
          {failed ? gt`View output` : gt`Partial output`}
          <ChevronDown size={13} aria-hidden />
        </button>
      )}
      {hasOutput && open && (
        <div id={`${id}-output`} data-part="output">
          <V2ItemInspector
            projectedItem={row}
            environmentId={environmentId}
            workspaceRoot={workspaceRoot}
          />
        </div>
      )}
    </li>
  );
}

function Details({
  id,
  reply,
  canRetry,
  blocked,
  environmentId,
  workspaceRoot,
  onRestart,
  onSwitch,
}: {
  id: string;
  reply: StoppedReply;
  canRetry: boolean;
  blocked: boolean;
  environmentId: EnvironmentId;
  workspaceRoot: string | undefined;
  onRestart: (() => void) | undefined;
  onSwitch: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { attempts, complete, failure, files, partialReply, prompt } = reply;
  const shownPaths = files.paths.slice(0, SHOWN_FILES);
  return (
    <div id={id} data-part="details" role="group" aria-label={gt`Reply details`} tabIndex={0}>
      <dl>
        {failure !== null && (
          <div>
            <dt>{gt`Error`}</dt>
            <dd dir="auto" data-tone="bad">
              {getThreadErrorBannerMessage(failure)}
            </dd>
          </div>
        )}
        {attempts
          .map((attempt, index) => (
            <div key={attempt.id}>
              <dt>
                {complete
                  ? gt`Attempt ${{ number: index + 1 }}`
                  : index === attempts.length - 1
                    ? gt`Latest attempt`
                    : gt`Earlier attempt`}
              </dt>
              <dd>
                {m(ENDS[attempt.end])}
                {attempt.elapsedMs !== null && ` · ${formatDuration(attempt.elapsedMs, m)}`}
                {(attempt.cutOff.length > 0 || attempt.failures.length > 0) && (
                  <ul role="list">
                    {[...attempt.failures, ...attempt.cutOff].map((row) => (
                      <UnfinishedStep
                        key={row.item.id}
                        row={row}
                        environmentId={environmentId}
                        workspaceRoot={workspaceRoot}
                      />
                    ))}
                  </ul>
                )}
              </dd>
            </div>
          ))
          .toReversed()}
        {(partialReply || files.count > 0) && (
          <div>
            <dt>{gt`Kept`}</dt>
            <dd>
              {partialReply && <p>{gt`The partial reply stays in this conversation.`}</p>}
              {files.count > 0 && (
                <p>
                  {gt`${plural(
                    { count: files.count },
                    {
                      one: part`${{ formatted: files.count.toLocaleString() }} changed file stays in place.`,
                      other: part`${{ formatted: files.count.toLocaleString() }} changed files stay in place.`,
                    },
                  )}`}
                </p>
              )}
              {shownPaths.length > 0 && (
                <ul role="list" data-part="files">
                  {shownPaths.map((path) => (
                    <li key={path}>
                      <code dir="ltr">{formatWorkspaceRelativePath(path, workspaceRoot)}</code>
                    </li>
                  ))}
                  {files.count > shownPaths.length && (
                    <li>
                      {gt`${plural(
                        { count: files.count - shownPaths.length },
                        {
                          one: part`${n} more file`,
                          other: part`${n} more files`,
                        },
                      )}`}
                    </li>
                  )}
                </ul>
              )}
            </dd>
          </div>
        )}
        {canRetry && prompt !== null && (
          <div>
            <dt>{gt`Retry`}</dt>
            <dd>
              {prompt.attachments.length > 0
                ? gt`${plural(
                    { count: prompt.attachments.length },
                    {
                      one: "Puts your prompt and its attachment back in the composer. Nothing is sent until you send it.",
                      other: part`Puts your prompt and its ${{ count: prompt.attachments.length }} attachments back in the composer. Nothing is sent until you send it.`,
                    },
                  )}`
                : gt`Puts your prompt back in the composer. Nothing is sent until you send it.`}
              {reply.followedUp && <> {gt`Messages you added while it worked are not included.`}</>}
            </dd>
          </div>
        )}
      </dl>
      {onRestart && (
        <div data-part="option">
          <p id={`${id}-restart`}>
            {gt`Keeps this conversation. The agent starts fresh with your next message and won't see earlier ones. A new conversation starts empty.`}
          </p>
          <button
            type="button"
            data-part="button"
            aria-describedby={`${id}-restart`}
            disabled={blocked}
            onPointerDown={keepFocus}
            onClick={onRestart}
          >
            <Eraser size={15} aria-hidden />
            {gt`Restart agent session`}
          </button>
        </div>
      )}
      {onSwitch && (
        <div data-part="option">
          <p id={`${id}-switch`}>
            {gt`Keeps this conversation. Another agent takes over and gets its messages, but not their attachments.`}
          </p>
          <button
            type="button"
            data-part="button"
            aria-describedby={`${id}-switch`}
            disabled={blocked}
            onClick={onSwitch}
          >
            <ArrowRightLeft size={15} aria-hidden />
            {gt`Switch agent`}
          </button>
        </div>
      )}
    </div>
  );
}

/** What a stopped or failed reply left behind, and the ways on from it. */
export function StoppedDock({
  projection,
  environmentId,
  runId,
  canResume,
  hasHeldQueuedRuns,
  busy,
  disabled,
  onResume,
  onRetryPrompt,
  onRetrySetup,
  onRestart,
  onSwitch,
}: {
  projection: ThreadStructure;
  /** Loads the partial output of steps that were cut off. */
  environmentId: EnvironmentId;
  runId: RunId;
  canResume: boolean;
  hasHeldQueuedRuns: boolean;
  busy: boolean;
  disabled: boolean;
  onResume: () => void;
  /** Puts the prompt and all its files in the composer, or changes nothing. Never sends. */
  onRetryPrompt?: ((prompt: OrchestrationV2ConversationMessage) => void) | undefined;
  /** Runs the failed workspace setup again for the same prompt. */
  onRetrySetup?: ((runId: RunId) => void) | undefined;
  /** Arms a fresh agent session for the next message. */
  onRestart?: (() => void) | undefined;
  /** Opens the agent picker for this conversation. */
  onSwitch?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const visibility = useClientSettings((settings) => settings.toolCallVisibility);
  const [open, setOpen] = useState(false);
  // `busy` also covers other sends, which must not read as continuing.
  const [pressed, setPressed] = useState(false);
  if (pressed && !busy) setPressed(false);

  const reply = stoppedReply(projection, runId, visibility);
  if (reply === null) return null;

  const { outcome, prompt, files } = reply;
  const { icon: Icon, title } = OUTCOMES[outcome];
  const continuation = replyContinuation(projection, runId, hasHeldQueuedRuns);
  const canContinue = continuation === "reply" || continuation === "queue";
  // While a request is open, the composer's text answers it.
  const blocked = busy || disabled || continuation === "request";
  const retry =
    outcome === "setup"
      ? onRetrySetup && (() => onRetrySetup(runId))
      : prompt !== null && onRetryPrompt && (() => onRetryPrompt(prompt));
  const canRetry = Boolean(retry);
  const kept =
    files.count > 0
      ? gt`${plural(
          { count: files.count },
          {
            one: part`${{ formatted: files.count.toLocaleString() }} changed file kept`,
            other: part`${{ formatted: files.count.toLocaleString() }} changed files kept`,
          },
        )}`
      : reply.partialReply && gt`partial reply kept`;
  const elapsed = reply.elapsedMs !== null && formatDuration(reply.elapsedMs, m);
  const meta = [elapsed, kept].filter(Boolean).join(" · ");

  return (
    <div data-stopped-dock="" data-outcome={outcome} role="group" aria-labelledby={`${id}-title`}>
      <div data-part="head">
        <span data-part="symbol" aria-hidden>
          <Icon size={18} />
        </span>
        <div data-part="title">
          <b id={`${id}-title`}>{m(title)}</b>
          {meta && <span>{meta}</span>}
        </div>
        <button
          type="button"
          data-part="toggle"
          aria-expanded={open}
          aria-controls={open ? `${id}-details` : undefined}
          onPointerDown={keepFocus}
          onClick={() => setOpen(!open)}
        >
          <History size={14} aria-hidden />
          {reply.attempts.some((attempt) => attempt.failures.length)
            ? gt`Failed actions`
            : reply.complete
              ? gt`Attempt ${{ number: reply.attempts.length }}`
              : gt`Details`}
          <ChevronDown size={13} aria-hidden />
        </button>
      </div>
      <div data-part="next">
        <p id={`${id}-next`}>
          <NextStep
            outcome={outcome}
            continuation={continuation}
            canRetry={canRetry}
            queueHeld={hasHeldQueuedRuns}
          />
          {canRetry && reply.losesContext && (
            <>
              {" "}
              {gt`Retry won't bring back attached context, such as terminal output or comments.`}
            </>
          )}
        </p>
        {(retry || canContinue) && (
          <div data-part="actions">
            {retry && (
              <button
                type="button"
                data-part="button"
                data-main={canContinue ? undefined : ""}
                aria-describedby={`${id}-next`}
                disabled={blocked}
                onPointerDown={keepFocus}
                onClick={retry}
              >
                <RotateCcw size={15} aria-hidden />
                {outcome === "setup" ? gt`Retry setup` : gt`Retry`}
              </button>
            )}
            {canContinue && (
              <button
                type="button"
                data-part="button"
                data-main=""
                aria-describedby={`${id}-next`}
                disabled={blocked || !canResume}
                onPointerDown={keepFocus}
                onClick={() => {
                  setPressed(true);
                  onResume();
                }}
              >
                <Play size={15} aria-hidden />
                {pressed
                  ? gt`Continuing…`
                  : continuation === "queue"
                    ? gt`Resume thread`
                    : gt`Continue`}
              </button>
            )}
          </div>
        )}
      </div>
      {open && (
        <Details
          id={`${id}-details`}
          reply={reply}
          canRetry={canRetry}
          blocked={blocked}
          environmentId={environmentId}
          workspaceRoot={projection.thread.worktreePath ?? undefined}
          onRestart={onRestart}
          onSwitch={onSwitch}
        />
      )}
    </div>
  );
}
