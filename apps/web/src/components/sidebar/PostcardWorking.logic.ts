import { parseThreadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell, ThreadStructure } from "@t3tools/client-runtime/state/models";
import { presentPendingBackgroundWork } from "@t3tools/client-runtime/state/thread-execution";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { isCompleteTurnItemRow } from "@t3tools/client-runtime/state/threads";
import { commandProgramName } from "@t3tools/client-runtime/work-log/command-label";
import {
  contextCompactionLabel,
  liveThoughtLine,
  toolGroupAction,
  type ToolGroupAction,
} from "@t3tools/client-runtime/work-log/presentation";
import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type OrchestrationV2TurnItem,
  type RunId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import { liveRunActivity } from "../chat/LiveRunDetails.logic";
import { isCheckCommand } from "../chat/liveTimeline.logic";

/**
 * A conversation's detail while the app already holds it open, else null. Reading one it does not
 * hold would load that conversation and start a live stream, once per working row.
 */
export function createHeldThreadAtom<Detail>({
  heldAtom,
  detailAtom,
}: {
  readonly heldAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ReadonlyMap<ThreadId, unknown>>>;
  readonly detailAtom: (ref: ScopedThreadRef) => Atom.Atom<Detail | null>;
}) {
  return Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) =>
      get(heldAtom).get(ref.environmentId)?.has(ref.threadId) ? get(detailAtom(ref)) : null,
    ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`web-postcard-working:${key}`));
  });
}

/** Padded after the first unit, so the time keeps its width while it counts. */
export function runElapsed(elapsedMs: number, resolve: MessageResolver = mSource): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(seconds / 60);
  const padded = (value: number) => String(value % 60).padStart(2, "0");
  if (minutes === 0) return resolve(msg({ context: "elapsed time, seconds" })`${{ seconds }}s`);
  if (minutes < 60)
    return resolve(
      msg({
        context: "elapsed time, minutes and seconds",
      })`${{ minutes }}m ${{ seconds: padded(seconds) }}s`,
    );
  return resolve(
    msg({
      context: "elapsed time, hours and minutes",
    })`${{ hours: Math.floor(minutes / 60) }}h ${{ minutes: padded(minutes) }}m`,
  );
}

const WORKING = msg({ context: "thread status" })`Working`;

/** Why the agent is not at work itself, from the thread list alone. Null while it is. */
function holdLabel(thread: EnvironmentThreadShell, resolve: MessageResolver): string | null {
  // A guest's message waits on the owner; it does not hold up the run.
  const status = resolveThreadListStatus({ ...thread, pendingGuestMessageCount: 0 });
  if (status === "preparing") return resolve(msg("Setting up"));
  if (status !== "waiting") return null;
  // A task's description can be its whole command, so the row only counts tasks by kind.
  const tasks =
    thread.runtime?.status === "idle"
      ? thread.pendingBackgroundTasks.map(({ description: _description, ...task }) => task)
      : [];
  return (
    presentPendingBackgroundWork(tasks, resolve)?.title ??
    resolve(msg({ context: "thread status" })`Waiting`)
  );
}

/** Changes only when the run's state does, so a focused row is not read out again at every step. */
export function workingStatus(
  thread: EnvironmentThreadShell,
  resolve: MessageResolver = mSource,
): string {
  return holdLabel(thread, resolve) ?? resolve(WORKING);
}

const STEP_TYPES: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "assistant_message",
  "reasoning",
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
  "compaction",
]);

const TOOL_LABELS: Partial<Record<ToolGroupAction, string>> = {
  read: msg("Reading files"),
  edit: msg("Editing files"),
  command: msg("Running a command"),
  "code-search": msg("Searching the code"),
  search: msg("Searching the web"),
  browser: msg("Using the browser"),
  device: msg("Using a device"),
};

/**
 * The kind of the run's newest step. Commands, paths, queries and replies can hold secrets, so they
 * stay in the chat. As there, a finished step counts as current until the next one starts.
 */
function newestStepLabel(
  projection: ThreadStructure,
  runId: RunId,
  resolve: MessageResolver,
): string | null {
  const row = projection.visibleTurnItems.findLast(
    ({ item, visibility }) =>
      visibility === "local" && item.runId === runId && STEP_TYPES.has(item.type),
  );
  if (row === undefined) return null;
  const { item } = row;
  const active = isOrchestrationV2WorkActive(item.status);
  if (item.toolNonExecutionKind || (!active && item.status !== "completed")) return null;
  if (item.type === "assistant_message")
    return item.streaming ? resolve(msg("Writing a reply")) : null;
  if (item.type === "reasoning") return resolve(msg("Thinking"));
  if (item.type === "subagent") return resolve(msg("Running a subagent"));
  if (item.type === "compaction") return active ? contextCompactionLabel(item, resolve) : null;
  if (item.type === "command_execution") {
    if (isCheckCommand(item.input)) return resolve(msg("Running checks"));
    const program = commandProgramName(item.input);
    if (program !== null) return resolve(msg`Running ${{ program }}`);
  }
  if (!isCompleteTurnItemRow(row)) return null;
  const [entry] = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [row],
    optimisticMessages: [],
  });
  const label = entry?.kind === "work" ? TOOL_LABELS[toolGroupAction(entry.entry)] : undefined;
  return label === undefined ? null : resolve(label);
}

export interface WorkingActivity {
  readonly label: string;
  /** Steps of the plan the agent keeps for this run. Both are 0 when it keeps none. */
  readonly completed: number;
  readonly total: number;
}

/** `projection` is null while the app does not hold the conversation; the thread list answers then. */
export function workingActivity(
  thread: EnvironmentThreadShell,
  projection: ThreadStructure | null,
  resolve: MessageResolver = mSource,
): WorkingActivity {
  const runId = thread.runtime?.activeRunId ?? thread.latestRun?.runId ?? null;
  const { steps } = liveRunActivity(projection, runId);
  const current = steps.find((step) => step.status === "running");
  return {
    label:
      holdLabel(thread, resolve) ??
      ((current && liveThoughtLine(current.text)) ||
        (projection && runId && newestStepLabel(projection, runId, resolve)) ||
        resolve(WORKING)),
    completed: steps.filter((step) => step.status === "completed").length,
    total: steps.length,
  };
}
