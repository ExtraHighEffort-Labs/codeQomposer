import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  deriveResumableRunId,
  deriveThreadStructureRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import { workspacePreparationRetryRunIds } from "@t3tools/client-runtime/state/turn-item-presentation";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import {
  isPlannedTaskMessage,
  isPlanProposalMessage,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type RunId,
} from "@t3tools/contracts";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";

import { recallComposerMessage } from "./composerPromptHistory";
import { liveDockWork, workState } from "./LiveComposerDock.logic";
import { messageReferences } from "./queuedMessageEdit";

/** The server's reason for a Stop that a person pressed. Every other stop names its own. */
const PERSON_STOPPED = "Stopped by user";

export type StoppedReplyOutcome = "stopped" | "interrupted" | "limited" | "setup" | "failed";

export interface StoppedReplyAttempt {
  readonly id: string;
  readonly end: "stopped" | "failed" | "replaced" | "finished";
  readonly elapsedMs: number | null;
  readonly failures: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly cutOff: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
}

export interface StoppedReply {
  readonly outcome: StoppedReplyOutcome;
  readonly elapsedMs: number | null;
  readonly failure: string | null;
  /** Oldest first. Continuing a reply adds an attempt to it. */
  readonly attempts: ReadonlyArray<StoppedReplyAttempt>;
  /** False while the thread holds only the later attempts, so they cannot be numbered. */
  readonly complete: boolean;
  readonly partialReply: boolean;
  /** `paths` may be a prefix; `count` covers all of them. */
  readonly files: { readonly paths: ReadonlyArray<string>; readonly count: number };
  /** The prompt the person can send again. Null when it is not loaded, or not theirs to send. */
  readonly prompt: OrchestrationV2ConversationMessage | null;
  /** The prompt holds context the composer cannot take back, such as terminal output. */
  readonly losesContext: boolean;
  /** The person added messages while it worked, which the prompt does not include. */
  readonly followedUp: boolean;
}

type Timed = Pick<OrchestrationV2Run, "startedAt" | "completedAt">;

function elapsedMs({ startedAt, completedAt }: Timed): number | null {
  return startedAt && completedAt
    ? Math.max(0, DateTime.toEpochMillis(completedAt) - DateTime.toEpochMillis(startedAt))
    : null;
}

function endedEarly({ status }: OrchestrationV2Run): boolean {
  return status === "interrupted" || status === "cancelled" || status === "failed";
}

/** The thread's latest reply, if it ended before it was done and nothing has run since. */
export function stoppedReplyRunId(projection: Pick<ThreadStructure, "runs">): RunId | null {
  const run = latestExecutedRun(projection.runs);
  return run && endedEarly(run) ? run.id : null;
}

function continuedRunId(run: OrchestrationV2Run): RunId | undefined {
  return (
    run.manualContinuationOfRunId ??
    run.restartContinuationOfRunId ??
    run.usageLimitContinuationOfRunId
  );
}

/** The runs behind one reply, oldest first: each continuation is a run that names the one before. */
function replyRuns(projection: ThreadStructure, last: OrchestrationV2Run) {
  const byId = new Map(projection.runs.map((run) => [run.id, run]));
  const runs = [last];
  let earlierId = continuedRunId(last);
  while (earlierId !== undefined) {
    const earlier = byId.get(earlierId);
    if (earlier === undefined) break;
    byId.delete(earlierId);
    runs.unshift(earlier);
    earlierId = continuedRunId(earlier);
  }
  return { runs, complete: earlierId === undefined };
}

function outcomeOf(projection: ThreadStructure, run: OrchestrationV2Run): StoppedReplyOutcome {
  if (run.status !== "failed") {
    const byPerson = projection.turnItems.some(
      (item) =>
        item.type === "run_interrupt_request" &&
        item.runId === run.id &&
        item.message === PERSON_STOPPED,
    );
    return byPerson ? "stopped" : "interrupted";
  }
  if (workspacePreparationRetryRunIds(projection.runs, projection.turnItems).has(run.id))
    return "setup";
  return latestRootProviderFailure(run, projection.turnItems)?.class === "usage_limit"
    ? "limited"
    : "failed";
}

function attemptEnd(
  status: OrchestrationV2Run["status"] | OrchestrationV2RunAttempt["status"],
): StoppedReplyAttempt["end"] {
  if (status === "failed") return "failed";
  if (status === "superseded") return "replaced";
  return status === "completed" ? "finished" : "stopped";
}

function runAttempts(
  projection: ThreadStructure,
  run: OrchestrationV2Run,
  visibility: ToolCallVisibility,
): StoppedReplyAttempt[] {
  const attempts = projection.attempts
    .filter((attempt) => attempt.runId === run.id)
    .toSorted((left, right) => left.attemptOrdinal - right.attemptOrdinal);
  const { rows } = liveDockWork(projection, run.id, visibility);
  const failures = rows.filter((row) => workState(row) === "failed");
  const cutOff = rows.filter(
    ({ item }) => item.status === "interrupted" || item.status === "cancelled",
  );
  // A run that ended before its agent started has no attempt of its own.
  const tries: ReadonlyArray<OrchestrationV2Run | OrchestrationV2RunAttempt> =
    attempts.length > 0 ? attempts : [run];
  return tries.map((attempt, index) => ({
    id: attempt.id,
    end: attemptEnd(attempt.status),
    elapsedMs: elapsedMs(attempt),
    failures: index === tries.length - 1 ? failures : [],
    cutOff: index === tries.length - 1 ? cutOff : [],
  }));
}

function keptFiles(
  projection: ThreadStructure,
  runs: ReadonlyArray<OrchestrationV2Run>,
): StoppedReply["files"] {
  const checkpoints = runs.flatMap((run) =>
    projection.checkpoints.filter(
      ({ id, status }) => id === run.checkpointId && (status === "ready" || status === "stale"),
    ),
  );
  if (checkpoints.length === runs.length) {
    const paths = new Set(checkpoints.flatMap(({ files }) => files.map(({ path }) => path)));
    const totals = checkpoints.map(({ filesTotal }) => filesTotal?.count ?? 0);
    return { paths: [...paths], count: Math.max(paths.size, ...totals) };
  }
  // Failed runs and folders without Git have no checkpoint, so only reported edits are known.
  const ids = new Set(runs.map(({ id }) => id));
  const paths = new Set(
    projection.visibleTurnItems.flatMap(({ item, visibility }) => {
      if (visibility !== "local" || item.type !== "file_change" || item.status !== "completed")
        return [];
      if (item.runId === null || !ids.has(item.runId)) return [];
      return item.changes?.length ? item.changes.map(({ path }) => path) : [item.fileName];
    }),
  );
  return { paths: [...paths], count: paths.size };
}

/** A message the person wrote. Plan messages are sent only from their plan. */
function isOwnMessage(message: OrchestrationV2ConversationMessage): boolean {
  return (
    message.role === "user" &&
    resolveUserMessagePresentation(message).attribution === null &&
    !isPlannedTaskMessage(message.id) &&
    !isPlanProposalMessage(message.id)
  );
}

/** Whether anything is left of a message once the composer takes back what it can. */
function canRecall(message: OrchestrationV2ConversationMessage): boolean {
  return message.attachments.length > 0 || recallComposerMessage(message).prompt !== "";
}

/** What a reply that ended early left behind. Null for a run that is active, done or rewound. */
export function stoppedReply(
  projection: ThreadStructure,
  runId: RunId,
  visibility: ToolCallVisibility,
): StoppedReply | null {
  const run = projection.runs.find(({ id }) => id === runId);
  if (!run || !endedEarly(run)) return null;
  const outcome = outcomeOf(projection, run);
  const { runs, complete } = replyRuns(projection, run);
  const ids = new Set(runs.map(({ id }) => id));
  const texts = new Map(projection.messages.map(({ id, text }) => [id, text]));
  const own = projection.messages.filter(isOwnMessage);
  const original = own.find(({ id }) => id === runs[0]!.userMessageId);
  // A setup retry sends the prompt itself.
  const prompt =
    complete && outcome !== "setup" && original && canRecall(original) ? original : null;
  return {
    outcome,
    elapsedMs: elapsedMs(run),
    failure: latestRootProviderFailure(run, projection.turnItems)?.message ?? null,
    attempts: runs.flatMap((entry) => runAttempts(projection, entry, visibility)),
    complete,
    partialReply: projection.visibleTurnItems.some(
      ({ item, visibility: source }) =>
        source === "local" &&
        item.type === "assistant_message" &&
        item.parentItemId === null &&
        item.runId !== null &&
        ids.has(item.runId) &&
        // A paged thread can hold a reply's text only on its row, which omits it here.
        texts.get(item.messageId)?.trim() !== "",
    ),
    files: keptFiles(projection, runs),
    prompt,
    losesContext:
      prompt !== null &&
      messageReferences(prompt).some(({ kind }) => kind !== "thread" && kind !== "environment"),
    followedUp:
      prompt !== null &&
      own.some(({ id, runId: sentTo }) => id !== prompt.id && sentTo !== null && ids.has(sentTo)),
  };
}

/**
 * What the thread's Resume does for this reply: picks it up, only releases the held queue, or waits
 * for an open request. `none` when the agent or the server cannot pick it up. Whether this
 * connection may do it now is for the caller to check.
 */
export function replyContinuation(
  projection: ThreadStructure,
  runId: RunId,
  queueHeld: boolean,
): "reply" | "queue" | "request" | "none" {
  if (projection.runtimeRequests.some(({ status }) => status === "pending")) return "request";
  if (deriveResumableRunId(projection, deriveThreadStructureRuntime(projection)) !== runId)
    return queueHeld ? "queue" : "none";
  // The server refuses to continue these; each needs a new approval or request from its plan.
  const promptId = projection.runs.find(({ id }) => id === runId)?.userMessageId;
  return isPlannedTaskMessage(promptId) || isPlanProposalMessage(promptId) ? "none" : "reply";
}
