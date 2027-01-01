import type {
  DesignFileName,
  DesignState,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2Run,
  RunId,
  ThreadDesign,
  TicketState,
} from "@t3tools/contracts";
import {
  isOrchestrationV2WorkActive,
  isSwarmOpen,
  latestProviderTurnForAttempt,
} from "@t3tools/contracts";
import type {
  ThreadStructure,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import {
  backgroundWorkHoldsCompletion,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";

export type DesignDraftStep = "project" | "style" | "page";

interface Implementation {
  readonly snapshotId: string;
  readonly swarm: boolean;
  latest: OrchestrationV2Run;
  stopped: boolean;
  waiting: boolean;
}

/** A completed foreground turn can still owe a reply after a shell check or a restart. */
export function designBuildState(
  projection: Pick<ThreadStructure, "runs" | "messages" | "turnItems">,
  tasks: readonly OrchestrationV2PendingBackgroundTask[],
  executingId: RunId | null,
  /** The chat's own Swarm, or null while it is unknown. */
  board: Pick<
    TicketState,
    "runId" | "spec" | "tickets" | "reconciliation" | "closedAt"
  > | null = null,
) {
  const { runs, messages, turnItems } = projection;
  const triggers = new Map(messages.map((message) => [message.id, message]));
  const byRun = new Map<RunId, Implementation>();
  const recovery = new Map<RunId, Implementation>();
  const builds: Implementation[] = [];
  let previous: OrchestrationV2Run | undefined;
  for (const run of runs) {
    if (run.status === "rolled_back") continue;
    const message = triggers.get(run.userMessageId);
    const notice = message?.notification;
    const background =
      notice !== undefined &&
      ["command", "background_task", "subagent", "delegated_task"].includes(notice.source.kind);
    const source =
      run.restartContinuationOfRunId ??
      run.manualContinuationOfRunId ??
      run.usageLimitContinuationOfRunId ??
      message?.delegatedCompletion?.parentRunId ??
      (background ? notice.sourceRunId : undefined);
    const snapshotId = run.design?.mode === "code" ? run.design.referenceSnapshotId : null;
    let build = source === undefined ? undefined : byRun.get(source);
    if (run.restartContinuationOfRunId !== undefined) {
      build = recovery.get(run.restartContinuationOfRunId) ?? build;
    }
    // Buffered provider wakes inherit the last turn's design, without a source run id.
    if (
      source === undefined &&
      previous &&
      message?.creationSource === "provider" &&
      background &&
      (run.providerThreadId === null || previous.providerThreadId === run.providerThreadId)
    ) {
      build = byRun.get(previous.id);
    }
    if (build && (snapshotId === null || snapshotId === build.snapshotId)) {
      build.latest = run;
      build.stopped =
        run.status === "completed" &&
        background &&
        (notice.outcome === "failed" || notice.outcome === "cancelled");
    } else if (snapshotId !== null && notice?.source.kind !== "monitor") {
      const swarm = run.design?.mode === "code" && run.design.swarm === true;
      build = { snapshotId, swarm, latest: run, stopped: false, waiting: false };
      builds.push(build);
    }
    if (build) byRun.set(run.id, build);
    // Recovery records lost work on the most recent turn, which need not be its owner.
    for (const work of run.restartCancelledBackgroundWork ?? []) {
      if (!work.awaited && (work.kind === "shell" || work.kind === "monitor")) continue;
      const owner = byRun.get(work.runId ?? run.id);
      if (owner) {
        owner.stopped = true;
        recovery.set(run.id, owner);
      }
    }
    if (run.status !== "queued") previous = run;
  }
  for (const task of tasks) {
    if (isPullRequestWatchTask(task) || !backgroundWorkHoldsCompletion([task])) continue;
    let ownerId = task.runId;
    if (ownerId === undefined) {
      const key = task.nativeItemId ?? task.taskId;
      const item = turnItems.findLast((row) =>
        task.itemId === undefined
          ? row.id === key || row.nativeItemRef?.nativeId === key
          : row.id === task.itemId,
      );
      ownerId = item?.runId ?? previous?.id;
    }
    const owner = ownerId === undefined ? undefined : byRun.get(ownerId);
    if (owner) owner.waiting = true;
  }
  for (const item of turnItems) {
    if (item.type !== "run_interrupt_request" || item.status === "cancelled" || !item.runId)
      continue;
    const owner = byRun.get(item.runId);
    if (owner?.latest.id === item.runId) owner.stopped = true;
  }
  const boardStart = runs.findIndex(({ id }) => id === board?.runId);
  const boardBuilt =
    board !== null &&
    boardStart !== -1 &&
    board.closedAt === undefined &&
    !isSwarmOpen(board) &&
    board.tickets.some(({ status }) => status !== "cancelled");
  // The turn that writes a Swarm's spec completes before anything is built. The chat keeps only its
  // latest board, so a build from before that board started stays unconfirmed.
  const finished = (build: Implementation) =>
    build.latest.status === "completed" &&
    !build.stopped &&
    !build.waiting &&
    (!build.swarm || (boardBuilt && runs.indexOf(build.latest) >= boardStart));
  const current = (executingId === null ? undefined : byRun.get(executingId)) ?? builds.at(-1);
  if (!current) return null;
  const { latest, snapshotId } = current;
  const stopped = current.stopped || ["failed", "interrupted", "cancelled"].includes(latest.status);
  return {
    build: {
      runId: latest.id,
      snapshotId,
      running: latest.id === executingId,
      finished: finished(current),
      stopped: stopped && latest === previous && !current.waiting,
    },
    pending: current.waiting || (!stopped && latest.status !== "completed"),
    builtSnapshotId: builds.findLast(finished)?.snapshotId ?? null,
  };
}

/** Hiding Design never hides a chat's own: one designing now, or with a design to go back to. */
export const designAvailable = (input: {
  readonly enabled: boolean;
  readonly stored: ThreadDesign | undefined;
  readonly runs: readonly Pick<OrchestrationV2Run, "design">[] | undefined;
  readonly state: Pick<DesignState, "files" | "snapshots"> | null;
}) =>
  input.enabled ||
  input.stored?.mode === "design" ||
  input.runs?.some((run) => run.design !== undefined) === true ||
  (input.state !== null && input.state.files.length + input.state.snapshots.length > 0);

export function designActivity(
  run: Pick<OrchestrationV2Run, "id" | "status" | "design" | "activeAttemptId"> | undefined,
  projection: Pick<ThreadStructure, "providerTurns" | "runtimeRequests" | "turnItems"> | undefined,
) {
  const idle = { running: null, designing: false };
  if (!projection || run?.status !== "running") return idle;
  // The run can outlive its provider turn or keep its id across a restart.
  const turn = latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId);
  if (turn?.status !== "running") return idle;
  if (
    projection.runtimeRequests.some(
      (request) =>
        request.status === "pending" &&
        request.kind !== "dynamic_tool_call" &&
        request.kind !== "auth_refresh",
    )
  )
    return idle;
  const designing =
    run.design?.mode !== "code" &&
    projection.turnItems.some(
      (item) =>
        item.runId === run.id &&
        item.providerTurnId === turn.id &&
        item.status === "running" &&
        item.type === "dynamic_tool" &&
        resolveT3McpToolId(item.toolName)?.startsWith("design_"),
    );
  return { running: run.design?.mode ?? ("code" as const), designing };
}

const PROJECT_READS = new Set(["Read", "Glob", "Grep"]);
// Long input reaches the client cut short and as text, with its first field still readable.
const FILE = /\\?"file\\?":\\?"(index\.html|tokens\.css|DESIGN\.md)/;

const fileOf = (input: unknown) =>
  FILE.exec((JSON.stringify(input) ?? "").slice(0, 600))?.[1] as DesignFileName | undefined;

const stepOf = (item: ThreadStructureTurnItem): DesignDraftStep | null => {
  if (item.type === "command_execution" || item.type === "file_search") return "project";
  if (item.type !== "dynamic_tool") return null;
  if (item.toolName !== null && PROJECT_READS.has(item.toolName)) return "project";
  switch (resolveT3McpToolId(item.toolName)) {
    case "design_write_artifact":
    case "design_update": {
      const file = fileOf(item.input);
      return file === "tokens.css" || file === "DESIGN.md" ? "style" : "page";
    }
    case "design_open":
      return JSON.stringify(item.input ?? null).includes('"starter"') ? "page" : null;
    default:
      return null;
  }
};

/** What a turn's own steps say about a design that has no page yet. */
export function designDraftProgress(
  items: ReadonlyArray<{ readonly item: ThreadStructureTurnItem }>,
  runId: RunId,
) {
  let now: DesignDraftStep | null = null;
  let readProject = false;
  let wrotePage = false;
  let opened = false;
  for (const { item } of items) {
    if (item.runId !== runId) continue;
    const step = stepOf(item);
    if (step !== null && isOrchestrationV2WorkActive(item.status)) now = step;
    if (step === "project") readProject = true;
    if (item.status !== "completed") continue;
    if (step === "page") wrotePage = true;
    if (item.type === "dynamic_tool" && resolveT3McpToolId(item.toolName) === "design_open")
      opened = true;
  }
  return { now, readProject, wrotePage, opened };
}
