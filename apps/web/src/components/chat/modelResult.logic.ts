import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import type {
  MessageId,
  OrchestrationV2RunStatus,
  OrchestrationV2ThreadProjection,
  RunId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { isCheckCommand } from "./liveTimeline.logic";

type TurnItem = OrchestrationV2ThreadProjection["turnItems"][number];
type UserItem = Extract<TurnItem, { type: "user_message" }>;
type AssistantItem = Extract<TurnItem, { type: "assistant_message" }>;
type CommandItem = Extract<TurnItem, { type: "command_execution" }>;

export interface ModelResultFile {
  readonly path: string;
  readonly additions: number | null;
  readonly deletions: number | null;
}

export interface ModelResultCheck {
  readonly name: string;
  readonly status: "passed" | "failed" | "unknown";
}

export interface ModelResult {
  /** Extra: the run that answered the message. */
  readonly runId: RunId;
  readonly status: OrchestrationV2RunStatus;
  readonly prompt: string;
  readonly answer: string;
  /** Extra: ISO time the run started, for a live clock while it works. */
  readonly startedAt: string | null;
  readonly elapsedMs: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly filesReported: boolean;
  readonly files: readonly ModelResultFile[];
  /** Extra: changed files the transport left out of `files` (it caps long lists). */
  readonly moreFiles: number;
  readonly checks: readonly ModelResultCheck[];
}

const LIVE_COMMAND_STATUSES: ReadonlySet<CommandItem["status"]> = new Set([
  "idle",
  "pending",
  "running",
  "waiting",
]);
// SIGINT's 130, and Windows' STATUS_CONTROL_C_EXIT read as signed and as unsigned.
const INTERRUPT_EXIT_CODES: ReadonlySet<number> = new Set([130, -1073741510, 3221225786]);

/** The result of the run one user message started; null until that run is in the projection. */
export function modelResult(
  projection: OrchestrationV2ThreadProjection | null | undefined,
  messageId: MessageId,
): ModelResult | null {
  const run = projection?.runs.find((entry) => entry.userMessageId === messageId);
  if (!projection || !run) return null;
  const threadId = projection.thread.id;
  const ownItems = projection.turnItems.filter(
    (item) => item.threadId === threadId && item.runId === run.id,
  );
  const prompt =
    projection.messages.find((message) => message.id === messageId)?.text ??
    ownItems.find(
      (item): item is UserItem => item.type === "user_message" && item.messageId === messageId,
    )?.text ??
    "";
  const checkpoint = projection.checkpoints.find(
    (entry) =>
      entry.id === run.checkpointId && (entry.status === "ready" || entry.status === "stale"),
  );
  const files = checkpoint?.files ?? [];
  const startedAt = run.startedAt === null ? null : DateTime.toEpochMillis(run.startedAt);
  const elapsedMs =
    startedAt === null || run.completedAt === null
      ? null
      : DateTime.toEpochMillis(run.completedAt) - startedAt;
  const usage = runUsage(projection, run.id);
  return {
    runId: run.id,
    status: run.status,
    prompt,
    answer: finalAnswer(ownItems, projection.messages),
    startedAt: run.startedAt === null ? null : DateTime.formatIso(run.startedAt),
    elapsedMs: elapsedMs !== null && elapsedMs >= 0 ? elapsedMs : null,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    filesReported: checkpoint !== undefined,
    files: files.map(({ path, additions, deletions }) => ({ path, additions, deletions })),
    moreFiles: Math.max(0, (checkpoint?.filesTotal?.count ?? 0) - files.length),
    checks: observedChecks(ownItems),
  };
}

// The lead agent's reply: an explicit final answer wins; commentary is never the answer.
function finalAnswer(
  items: readonly TurnItem[],
  messages: OrchestrationV2ThreadProjection["messages"],
): string {
  let final: AssistantItem | undefined;
  let last: AssistantItem | undefined;
  for (const item of items) {
    if (item.type !== "assistant_message" || item.parentItemId !== null || item.streaming) continue;
    if (item.phase === "final_answer" && (!final || item.ordinal > final.ordinal)) final = item;
    if (item.phase !== "commentary" && (!last || item.ordinal > last.ordinal)) last = item;
  }
  const reply = final ?? last;
  if (!reply) return "";
  // A deduplicated item leaves its text on the message.
  return reply.text || messages.find((message) => message.id === reply.messageId)?.text || "";
}

// Only a provider-reported exit code proves an outcome; output text can mislead.
function checkStatus(item: CommandItem): ModelResultCheck["status"] {
  if (LIVE_COMMAND_STATUSES.has(item.status) || item.exitCode === undefined) return "unknown";
  if (item.status === "cancelled" || item.status === "interrupted") return "unknown";
  if (INTERRUPT_EXIT_CODES.has(item.exitCode)) return "unknown";
  if (item.exitCode !== 0) return "failed";
  return item.status === "completed" ? "passed" : "unknown";
}

// The latest run of each check command decides its outcome, in first-seen order.
function observedChecks(items: readonly TurnItem[]): ModelResultCheck[] {
  const latest = new Map<string, CommandItem>();
  for (const item of items) {
    if (item.type !== "command_execution" || item.toolNonExecutionKind || item.monitor) continue;
    if (!isCheckCommand(item.input)) continue;
    const name = commandDisplayText(item.input).trim();
    const previous = latest.get(name);
    if (!previous || item.ordinal >= previous.ordinal) latest.set(name, item);
  }
  return [...latest].map(([name, item]) => ({ name, status: checkStatus(item) }));
}

// Main-agent counts from every attempt of the run; a count is known only if every turn gave it.
function runUsage(projection: OrchestrationV2ThreadProjection, runId: RunId) {
  const roots = new Map<string, string>();
  for (const attempt of projection.attempts) {
    if (attempt.runId === runId) roots.set(attempt.id, attempt.rootNodeId);
  }
  const usages = projection.providerTurns.flatMap((turn) =>
    turn.runAttemptId !== null &&
    roots.get(turn.runAttemptId) === turn.nodeId &&
    turn.turnTokenUsage?.localCommand !== true
      ? [turn.turnTokenUsage]
      : [],
  );
  const total = (field: "inputTokens" | "outputTokens") => {
    if (usages.length === 0) return null;
    let sum = 0;
    for (const usage of usages) {
      const value = usage?.[field];
      if (value === undefined) return null;
      sum += value;
    }
    return sum;
  };
  return { inputTokens: total("inputTokens"), outputTokens: total("outputTokens") };
}
