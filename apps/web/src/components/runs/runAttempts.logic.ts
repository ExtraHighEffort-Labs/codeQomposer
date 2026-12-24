import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  canResumeThread,
  deriveResumableRunId,
  deriveThreadStructureRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import { workspacePreparationRetryRunIds } from "@t3tools/client-runtime/state/turn-item-presentation";
import {
  commandDisplayText,
  commandProgramName,
} from "@t3tools/client-runtime/work-log/command-label";
import {
  isPlanProposalMessage,
  isPlannedTaskMessage,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2PlanStep,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadProjection,
  type PreviewVersion,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  latestRootProviderFailure,
  usageLimitRunPresentedAsLatest,
} from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-react";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { isCheckCommand } from "../chat/liveTimeline.logic";
import { agentBesideModel, type ComparisonRun } from "../chat/modelComparison.logic";
import type { ComparisonRow, ComparisonShell } from "../chat/modelComparisonTypes";
import { modelResult, type ModelResult, type ModelResultCheck } from "../chat/modelResult.logic";
import { getDisplayModelName } from "../chat/providerIconUtils";
import type { RunAttempt, RunStatus, RunStep } from "./types";

type TurnItem = OrchestrationV2ThreadProjection["turnItems"][number];
type CommandItem = Extract<TurnItem, { type: "command_execution" }>;
type FileChangeItem = Extract<TurnItem, { type: "file_change" }>;
type TodoListItem = Extract<TurnItem, { type: "todo_list" }>;
type TodoListPlan = Extract<OrchestrationV2PlanArtifact, { kind: "todo_list" }>;

const PERSON_STOPPED = "Stopped by user";
const MAX_CHECK_LABEL_LENGTH = 80;
const INTERRUPT_EXIT_CODES: ReadonlySet<number> = new Set([130, -1073741510, 3221225786]);
const LIVE_COMMAND_STATUSES: ReadonlySet<CommandItem["status"]> = new Set([
  "idle",
  "pending",
  "running",
  "waiting",
]);
const SENSITIVE_COMMAND_TEXT =
  /(?:api[_-]?key|token|secret|password|passwd|authorization|bearer|credential)\s*(?:=|:|\s|$)|https?:\/\/[^\s/]+:[^\s/@]+@|\bsk-[a-z0-9_-]{8,}|\bgh[pousr]_[a-z0-9]{10,}/iu;

export function runAttempts(
  shell: ComparisonShell,
  projection: OrchestrationV2ThreadProjection,
  seed: ComparisonRun | null,
  entries: readonly ProviderInstanceEntry[],
  versions: readonly PreviewVersion[],
): readonly RunAttempt[] {
  const threadId = shell.id;
  if (projection.thread.id !== threadId || projection.thread.projectId !== shell.projectId) {
    return [];
  }
  if (seed !== null && seed.threadId !== threadId) return [];

  const ownRuns = projection.runs
    .filter((run) => run.threadId === threadId)
    .sort(compareRunsOldestFirst);
  if (ownRuns.length === 0) return [];

  const ownTurnItems = projection.turnItems.filter((item) => item.threadId === threadId);
  const ownMessages = projection.messages.filter((message) => message.threadId === threadId);
  const ownCheckpoints = projection.checkpoints.filter(
    (checkpoint) => checkpoint.threadId === threadId,
  );
  const ownPlans = projection.plans.filter((plan) => plan.threadId === threadId);
  const ownProjection: OrchestrationV2ThreadProjection = {
    ...projection,
    runs: ownRuns,
    turnItems: ownTurnItems,
    messages: ownMessages,
    checkpoints: ownCheckpoints,
    plans: ownPlans,
  };

  const chain = selectRunChain(ownProjection, seed);
  if (chain.length === 0) return [];

  const checkpointsById = new Map(ownCheckpoints.map((checkpoint) => [checkpoint.id, checkpoint]));
  const workspaceFailureRunIds = workspacePreparationRetryRunIds(ownRuns, ownTurnItems);
  const runtime = deriveThreadStructureRuntime(ownProjection);
  const resumableRunId = deriveResumableRunId(ownProjection, runtime);
  const ref = scopeThreadRef(shell.environmentId, threadId);

  const ownResults: ModelResult[] = [];
  for (const run of chain) {
    const result = modelResult({ ...ownProjection, runs: [run] }, run.userMessageId);
    if (result !== null) ownResults.push(result);
  }
  if (ownResults.length !== chain.length) return [];

  const originalPrompt = ownResults.find((result) => result.prompt.trim().length > 0)?.prompt ?? "";

  return chain.map((attemptRun, index): RunAttempt => {
    const sliceRuns = chain.slice(0, index + 1);
    const sliceResults = ownResults.slice(0, index + 1);
    const ownResult = ownResults[index]!;
    const entry = entries.find(
      (candidate) => candidate.instanceId === attemptRun.providerInstanceId,
    );
    const modelMeta = entry?.models.find(
      (candidate) => candidate.slug === attemptRun.modelSelection.model,
    );
    const agent = entry?.displayName ?? attemptRun.providerInstanceId;
    const model = modelMeta ? getDisplayModelName(modelMeta) : attemptRun.modelSelection.model;
    const beside = agentBesideModel(agent, model);
    const row: ComparisonRow = {
      run: {
        threadId,
        messageId: attemptRun.userMessageId,
        instanceId: attemptRun.providerInstanceId,
        model: attemptRun.modelSelection.model,
      },
      ref,
      result: aggregateResult(ownProjection, sliceRuns, sliceResults, ownResult, originalPrompt),
      shell,
      entry,
      label: beside === null ? model : mSource(msg`${{ model }} · ${{ agent: beside }}`),
      agent,
      model,
      version: latestRunVersion(versions, threadId, attemptRun.id),
    };

    const runItems = ownTurnItems
      .filter((item) => item.runId === attemptRun.id && item.parentItemId === null)
      .sort(compareTurnItemsChronologically);
    const checkpoint = savedCheckpointForRun(attemptRun, checkpointsById);
    const state = deriveAttemptState(
      ownProjection,
      attemptRun,
      runItems,
      workspaceFailureRunIds.has(attemptRun.id),
    );
    const canResume =
      resumableRunId === attemptRun.id &&
      !isPlannedTaskMessage(attemptRun.userMessageId) &&
      !isPlanProposalMessage(attemptRun.userMessageId) &&
      canResumeThread(ownProjection, resumableRunId, false);

    return {
      row,
      status: state.status,
      reason: state.reason,
      limited: state.limited,
      resetAt: state.resetAt,
      canResume,
      checkpointAt: checkpoint === null ? null : DateTime.formatIso(checkpoint.capturedAt),
      lastFile: deriveLastFile(runItems, checkpoint),
      steps: deriveSteps(runItems, attemptRun.rootNodeId, checkpointsById),
      pending: derivePendingPlanSteps(sliceRuns, ownPlans, ownTurnItems),
    };
  });
}

function compareRunsOldestFirst(left: OrchestrationV2Run, right: OrchestrationV2Run): number {
  if (left.ordinal !== right.ordinal) return left.ordinal - right.ordinal;
  const timeDelta =
    DateTime.toEpochMillis(left.requestedAt) - DateTime.toEpochMillis(right.requestedAt);
  return timeDelta !== 0 ? timeDelta : left.id.localeCompare(right.id);
}

function continuationParentIds(run: OrchestrationV2Run): readonly RunId[] {
  const parents: RunId[] = [];
  for (const id of [
    run.manualContinuationOfRunId,
    run.usageLimitContinuationOfRunId,
    run.restartContinuationOfRunId,
  ]) {
    if (id !== undefined && !parents.includes(id)) parents.push(id);
  }
  return parents;
}

function selectRunChain(
  projection: OrchestrationV2ThreadProjection,
  seed: ComparisonRun | null,
): readonly OrchestrationV2Run[] {
  const runsById = new Map(projection.runs.map((run) => [run.id, run]));
  const root =
    seed !== null
      ? projection.runs.find((run) => run.userMessageId === seed.messageId)
      : latestRootRun(projection, runsById);
  if (root === undefined) return [];

  const childrenByParent = new Map<RunId, OrchestrationV2Run[]>();
  for (const run of projection.runs) {
    if (run.status === "rolled_back") continue;
    for (const parentId of continuationParentIds(run)) {
      const existing = childrenByParent.get(parentId);
      if (existing) existing.push(run);
      else childrenByParent.set(parentId, [run]);
    }
  }

  const visited = new Set<RunId>([root.id]);
  const queue: OrchestrationV2Run[] = [root];
  const chain: OrchestrationV2Run[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    chain.push(current);
    for (const child of childrenByParent.get(current.id) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      queue.push(child);
    }
  }
  return chain.sort(compareRunsOldestFirst);
}

function latestRootRun(
  projection: OrchestrationV2ThreadProjection,
  runsById: ReadonlyMap<RunId, OrchestrationV2Run>,
): OrchestrationV2Run | undefined {
  const sessionError =
    projection.providerSessions.findLast(
      (session) => session.providerInstanceId === projection.thread.providerInstanceId,
    )?.lastError ?? null;
  const blocked = usageLimitRunPresentedAsLatest(
    projection.runs,
    projection.turnItems,
    sessionError,
  );
  const candidate =
    blocked ??
    projection.runs.findLast(
      (run) => run.status !== "rolled_back" && !(run.status === "queued" && run.queueHeld === true),
    );
  if (candidate === undefined) return undefined;

  let current = candidate;
  const visited = new Set<RunId>([current.id]);
  while (true) {
    const parentId = continuationParentIds(current).find((id) => {
      const parent = runsById.get(id);
      return parent !== undefined && parent.status !== "rolled_back" && !visited.has(id);
    });
    if (parentId === undefined) return current;
    visited.add(parentId);
    current = runsById.get(parentId)!;
  }
}

function aggregateResult(
  projection: OrchestrationV2ThreadProjection,
  sliceRuns: readonly OrchestrationV2Run[],
  sliceResults: readonly ModelResult[],
  ownResult: ModelResult,
  originalPrompt: string,
): ModelResult {
  const prompt = ownResult.prompt.trim().length > 0 ? ownResult.prompt : originalPrompt;
  const elapsedMs = sliceResults.every((result) => result.elapsedMs !== null)
    ? sliceResults.reduce((total, result) => total + (result.elapsedMs ?? 0), 0)
    : null;
  const usage = aggregateTokenUsage(projection, sliceRuns);
  const files = aggregateFiles(sliceResults);
  return {
    ...ownResult,
    prompt,
    elapsedMs,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    filesReported: files.filesReported,
    files: files.files,
    moreFiles: files.moreFiles,
    checks: aggregateChecks(sliceResults),
  };
}

function aggregateTokenUsage(
  projection: OrchestrationV2ThreadProjection,
  runs: readonly OrchestrationV2Run[],
): { readonly inputTokens: number | null; readonly outputTokens: number | null } {
  const runIds = new Set(runs.map((run) => run.id));
  const roots = new Map<string, string>();
  for (const attempt of projection.attempts) {
    if (runIds.has(attempt.runId)) roots.set(attempt.id, attempt.rootNodeId);
  }
  const usages = projection.providerTurns.flatMap((turn) =>
    turn.runAttemptId !== null &&
    roots.get(turn.runAttemptId) === turn.nodeId &&
    turn.turnTokenUsage?.localCommand !== true
      ? [turn.turnTokenUsage]
      : [],
  );
  const sumField = (field: "inputTokens" | "outputTokens") => {
    if (usages.length === 0) return null;
    let sum = 0;
    for (const usage of usages) {
      const value = usage?.[field];
      if (value === undefined) return null;
      sum += value;
    }
    return sum;
  };
  return { inputTokens: sumField("inputTokens"), outputTokens: sumField("outputTokens") };
}

function aggregateFiles(sliceResults: readonly ModelResult[]): {
  readonly filesReported: boolean;
  readonly files: ModelResult["files"];
  readonly moreFiles: number;
} {
  if (!sliceResults.every((result) => result.filesReported)) {
    return { filesReported: false, files: [], moreFiles: 0 };
  }
  const byPath = new Map<
    string,
    { path: string; additions: number | null; deletions: number | null; seen: number }
  >();
  let maxTotal = 0;
  for (const result of sliceResults) {
    maxTotal = Math.max(maxTotal, result.files.length + result.moreFiles);
    for (const file of result.files) {
      const existing = byPath.get(file.path);
      if (existing) {
        // Sequential checkpoint diffs can overlap on the same path, so net line deltas are unknown.
        existing.additions = null;
        existing.deletions = null;
        existing.seen += 1;
      } else {
        byPath.set(file.path, {
          path: file.path,
          additions: file.additions,
          deletions: file.deletions,
          seen: 1,
        });
      }
    }
  }
  const files = Array.from(byPath.values(), ({ path, additions, deletions }) => ({
    path,
    additions,
    deletions,
  }));
  return {
    filesReported: true,
    files,
    moreFiles: Math.max(0, maxTotal - files.length),
  };
}

function aggregateChecks(sliceResults: readonly ModelResult[]): readonly ModelResultCheck[] {
  const latest = new Map<string, ModelResultCheck["status"]>();
  for (const result of sliceResults) {
    for (const check of result.checks) {
      latest.set(
        SENSITIVE_COMMAND_TEXT.test(check.name)
          ? (commandProgramName(check.name) ?? mSource(msg("check")))
          : check.name,
        check.status,
      );
    }
  }
  return Array.from(latest, ([name, status]) => ({ name, status }));
}

function savedCheckpointForRun(
  run: OrchestrationV2Run,
  checkpointsById: ReadonlyMap<OrchestrationV2Checkpoint["id"], OrchestrationV2Checkpoint>,
): OrchestrationV2Checkpoint | null {
  if (run.checkpointId === null) return null;
  const checkpoint = checkpointsById.get(run.checkpointId);
  if (
    checkpoint === undefined ||
    (checkpoint.status !== "ready" && checkpoint.status !== "stale")
  ) {
    return null;
  }
  return checkpoint;
}

function latestRunVersion(
  versions: readonly PreviewVersion[],
  threadId: ThreadId,
  runId: RunId,
): PreviewVersion | null {
  let latest: PreviewVersion | null = null;
  for (const candidate of versions) {
    if (candidate.threadId !== threadId || candidate.runId !== runId) continue;
    if (
      latest === null ||
      candidate.version > latest.version ||
      (candidate.version === latest.version &&
        Date.parse(candidate.createdAt) > Date.parse(latest.createdAt))
    ) {
      latest = candidate;
    }
  }
  return latest;
}

function deriveAttemptState(
  projection: OrchestrationV2ThreadProjection,
  run: OrchestrationV2Run,
  runItems: readonly TurnItem[],
  isWorkspaceSetupFailure: boolean,
): {
  readonly status: RunStatus;
  readonly reason: string | null;
  readonly limited: boolean;
  readonly resetAt: string | null;
} {
  const pendingReason = pendingRequestReason(projection, run, runItems);
  if (pendingReason !== null) {
    return { status: "needs", reason: pendingReason, limited: false, resetAt: null };
  }

  switch (run.status) {
    case "preparing":
      return {
        status: "working",
        reason: mSource(msg("Preparing workspace")),
        limited: false,
        resetAt: null,
      };
    case "queued":
      return run.queueHeld === true
        ? { status: "needs", reason: mSource(msg("Queue paused")), limited: false, resetAt: null }
        : { status: "working", reason: mSource(msg("Queued")), limited: false, resetAt: null };
    case "starting":
      return { status: "working", reason: mSource(msg("Starting")), limited: false, resetAt: null };
    case "running":
      return { status: "working", reason: null, limited: false, resetAt: null };
    case "waiting":
      return {
        status: "needs",
        reason: mSource(msg("Waiting for you")),
        limited: false,
        resetAt: null,
      };
    case "completed":
      return { status: "ready", reason: null, limited: false, resetAt: null };
    case "interrupted":
      return {
        status: "stopped",
        reason: isPersonStopped(runItems)
          ? mSource(msg("Stopped by you"))
          : mSource(msg("Interrupted")),
        limited: false,
        resetAt: null,
      };
    case "cancelled":
      return {
        status: "stopped",
        reason: isPersonStopped(runItems)
          ? mSource(msg("Stopped by you"))
          : mSource(msg("Cancelled")),
        limited: false,
        resetAt: null,
      };
    case "rolled_back":
      return {
        status: "stopped",
        reason: mSource(msg("Rolled back")),
        limited: false,
        resetAt: null,
      };
    case "failed": {
      if (isWorkspaceSetupFailure) {
        return {
          status: "stopped",
          reason: mSource(msg("Workspace setup failed")),
          limited: false,
          resetAt: null,
        };
      }
      const failure = latestRootProviderFailure(run, projection.turnItems);
      if (failure?.class === "usage_limit") {
        return {
          status: "needs",
          reason: failureReason(failure),
          limited: true,
          resetAt: validIso(failure.resetAt ?? null),
        };
      }
      return {
        status: "stopped",
        reason: failureReason(failure),
        limited: false,
        resetAt: null,
      };
    }
  }
}

function pendingRequestReason(
  projection: OrchestrationV2ThreadProjection,
  run: OrchestrationV2Run,
  runItems: readonly TurnItem[],
): string | null {
  const nodeIds = new Set<string>();
  if (run.rootNodeId !== null) nodeIds.add(run.rootNodeId);
  for (const attempt of projection.attempts) {
    if (attempt.runId === run.id) nodeIds.add(attempt.rootNodeId);
  }
  for (const node of projection.nodes) {
    if (node.runId === run.id) nodeIds.add(node.id);
  }
  const latestRequest = projection.runtimeRequests
    .filter((request) => request.status === "pending" && nodeIds.has(request.nodeId))
    .sort(compareRequestsLatestFirst)[0];
  if (latestRequest !== undefined) return runtimeRequestReason(latestRequest.kind);

  for (let index = runItems.length - 1; index >= 0; index -= 1) {
    const item = runItems[index]!;
    if (item.type === "secret_request" && item.secretStatus === "pending") {
      return mSource(msg("Waiting for a secret"));
    }
    if (item.type === "link_request" && item.linkStatus === "pending") {
      return mSource(msg("Waiting for an environment link"));
    }
    if (
      item.type === "user_input_request" &&
      (item.status === "pending" || item.status === "waiting")
    ) {
      return mSource(msg("Waiting for your answer"));
    }
    if (
      item.type === "approval_request" &&
      (item.status === "pending" || item.status === "waiting")
    ) {
      return mSource(msg("Waiting for approval"));
    }
  }
  return null;
}

function compareRequestsLatestFirst(
  left: OrchestrationV2RuntimeRequest,
  right: OrchestrationV2RuntimeRequest,
): number {
  const delta = DateTime.toEpochMillis(right.createdAt) - DateTime.toEpochMillis(left.createdAt);
  return delta !== 0 ? delta : right.id.localeCompare(left.id);
}

function runtimeRequestReason(kind: OrchestrationV2RuntimeRequest["kind"]): string {
  switch (kind) {
    case "command":
      return mSource(msg("Waiting for command approval"));
    case "file-read":
      return mSource(msg("Waiting for file read approval"));
    case "file-change":
      return mSource(msg("Waiting for file change approval"));
    case "mcp-elicitation":
      return mSource(msg("Waiting for tool input"));
    case "permission":
      return mSource(msg("Waiting for permission"));
    case "dynamic_tool_call":
      return mSource(msg("Waiting for a tool decision"));
    case "user_input":
      return mSource(msg("Waiting for your answer"));
    case "auth_refresh":
      return mSource(msg("Sign-in needs to be refreshed"));
  }
}

function failureReason(failure: OrchestrationV2ProviderFailure | null): string {
  switch (failure?.class) {
    case "usage_limit":
      return mSource(msg("Reached usage limit"));
    case "permission_error":
      return mSource(msg("Permission denied"));
    case "transport_error":
      return mSource(msg("Connection interrupted"));
    case "validation_error":
      return mSource(msg("Request could not start"));
    case "provider_error":
      return mSource(msg("Provider error"));
    case "unknown":
    case undefined:
      return mSource(msg("Run failed"));
  }
}

function isPersonStopped(runItems: readonly TurnItem[]): boolean {
  return runItems.some(
    (item) => item.type === "run_interrupt_request" && item.message === PERSON_STOPPED,
  );
}

function validIso(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function compareTurnItemsChronologically(left: TurnItem, right: TurnItem): number {
  if (left.ordinal !== right.ordinal) return left.ordinal - right.ordinal;
  const leftMs = turnItemTimeMs(left) ?? 0;
  const rightMs = turnItemTimeMs(right) ?? 0;
  if (leftMs !== rightMs) return leftMs - rightMs;
  return left.id.localeCompare(right.id);
}

function turnItemTimeMs(item: TurnItem): number | null {
  const value = item.completedAt ?? item.startedAt;
  return value === null ? null : DateTime.toEpochMillis(value);
}

function turnItemTimestampIso(item: TurnItem): string | null {
  const value =
    item.status === "completed" ||
    item.status === "failed" ||
    item.status === "cancelled" ||
    item.status === "interrupted"
      ? (item.completedAt ?? item.startedAt)
      : item.startedAt;
  return value === null ? null : DateTime.formatIso(value);
}

function deriveLastFile(
  runItems: readonly TurnItem[],
  checkpoint: OrchestrationV2Checkpoint | null,
): string | null {
  for (let index = runItems.length - 1; index >= 0; index -= 1) {
    const item = runItems[index]!;
    if (item.type !== "file_change" || item.toolNonExecutionKind) continue;
    if (item.status === "failed" || item.status === "cancelled" || item.status === "interrupted") {
      continue;
    }
    const path = lastFilePath(item);
    if (path !== null) return path;
  }
  const lastCheckpointFile = checkpoint?.files.at(-1);
  return lastCheckpointFile?.path ?? null;
}

function lastFilePath(item: FileChangeItem): string | null {
  if (item.changes && item.changes.length > 0) return item.changes.at(-1)!.path;
  return item.fileName || null;
}

function deriveSteps(
  runItems: readonly TurnItem[],
  rootNodeId: OrchestrationV2Run["rootNodeId"],
  checkpointsById: ReadonlyMap<OrchestrationV2Checkpoint["id"], OrchestrationV2Checkpoint>,
): readonly RunStep[] {
  const steps: RunStep[] = [];
  for (const item of runItems) {
    switch (item.type) {
      case "file_change": {
        if (item.toolNonExecutionKind) break;
        const first = item.changes?.[0]?.path ?? item.fileName;
        const extraCount = item.changes && item.changes.length > 1 ? item.changes.length - 1 : 0;
        const title =
          extraCount > 0
            ? mSource(msg`Edited ${{ file: first }} (+${{ count: extraCount }} more)`)
            : mSource(msg`Edited ${{ file: first }}`);
        steps.push({
          title,
          at: turnItemTimestampIso(item),
          status: mapTurnItemStatus(item.status),
        });
        break;
      }
      case "command_execution": {
        if (item.toolNonExecutionKind) break;
        steps.push(commandStep(item));
        break;
      }
      case "secret_request": {
        steps.push({
          title:
            item.secretStatus === "saved"
              ? mSource(msg("Secret provided"))
              : item.secretStatus === "declined"
                ? mSource(msg("Secret request declined"))
                : item.secretStatus === "cancelled"
                  ? mSource(msg("Secret request cancelled"))
                  : mSource(msg("Waiting for a secret")),
          at: turnItemTimestampIso(item),
          status:
            item.secretStatus === "saved"
              ? "done"
              : item.secretStatus === "pending"
                ? "pending"
                : "failed",
        });
        break;
      }
      case "link_request": {
        steps.push({
          title:
            item.linkStatus === "linked"
              ? mSource(msg("Environment linked"))
              : item.linkStatus === "pending"
                ? mSource(msg("Waiting for an environment link"))
                : mSource(msg("Environment link not completed")),
          at: turnItemTimestampIso(item),
          status:
            item.linkStatus === "linked"
              ? "done"
              : item.linkStatus === "pending"
                ? "pending"
                : "failed",
        });
        break;
      }
      case "approval_request": {
        steps.push({
          title:
            item.status === "completed"
              ? mSource(msg("Approval answered"))
              : item.status === "failed" ||
                  item.status === "cancelled" ||
                  item.status === "interrupted"
                ? mSource(msg("Approval not granted"))
                : mSource(msg("Waiting for approval")),
          at: turnItemTimestampIso(item),
          status: mapRequestStepStatus(item.status),
        });
        break;
      }
      case "user_input_request": {
        steps.push({
          title:
            item.status === "completed"
              ? mSource(msg("Answer received"))
              : item.status === "failed" ||
                  item.status === "cancelled" ||
                  item.status === "interrupted"
                ? mSource(msg("Question unanswered"))
                : mSource(msg("Waiting for your answer")),
          at: turnItemTimestampIso(item),
          status: mapRequestStepStatus(item.status),
        });
        break;
      }
      case "checkpoint": {
        const checkpoint = checkpointsById.get(item.checkpointId);
        if (checkpoint && (checkpoint.status === "ready" || checkpoint.status === "stale")) {
          steps.push({
            title: mSource(msg("Checkpoint saved")),
            at: DateTime.formatIso(checkpoint.capturedAt),
            status: "done",
          });
        }
        break;
      }
      case "error": {
        if (item.status === "failed" && item.nodeId === rootNodeId) {
          steps.push({
            title: failureReason(item.failure),
            at: DateTime.formatIso(item.completedAt ?? item.startedAt ?? item.updatedAt),
            status: "failed",
          });
        }
        break;
      }
      default:
        break;
    }
  }
  return steps;
}

function commandStep(item: CommandItem): RunStep {
  const at = turnItemTimestampIso(item);
  if (!item.monitor && isCheckCommand(item.input)) {
    const name = safeCheckLabel(item.input);
    if (LIVE_COMMAND_STATUSES.has(item.status)) {
      const working = item.status === "running" || item.status === "waiting";
      return {
        title: working
          ? mSource(msg`Running check: ${{ name }}`)
          : mSource(msg`Check: ${{ name }}`),
        at,
        status: working ? "working" : "pending",
      };
    }
    if (
      item.status === "cancelled" ||
      item.status === "interrupted" ||
      item.exitCode === undefined ||
      INTERRUPT_EXIT_CODES.has(item.exitCode)
    ) {
      return {
        title: mSource(msg`Check result unknown: ${{ name }}`),
        at,
        status: "pending",
      };
    }
    if (item.exitCode !== 0) {
      return {
        title: mSource(msg`Check failed: ${{ name }}`),
        at,
        status: "failed",
      };
    }
    return item.status === "completed"
      ? { title: mSource(msg`Check passed: ${{ name }}`), at, status: "done" }
      : { title: mSource(msg`Check result unknown: ${{ name }}`), at, status: "pending" };
  }

  const command = commandProgramName(item.input);
  const status = mapTurnItemStatus(item.status);
  if (command === null) {
    return {
      title:
        status === "working"
          ? mSource(msg("Running command"))
          : status === "pending"
            ? mSource(msg("Command"))
            : status === "failed"
              ? mSource(msg("Command failed"))
              : mSource(msg("Ran command")),
      at,
      status,
    };
  }
  return {
    title:
      status === "working"
        ? mSource(msg`Running ${{ command }}`)
        : status === "pending"
          ? mSource(msg`Command: ${{ command }}`)
          : status === "failed"
            ? mSource(msg`Command failed: ${{ command }}`)
            : mSource(msg`Ran ${{ command }}`),
    at,
    status,
  };
}

function safeCheckLabel(input: string): string {
  const firstLine = commandDisplayText(input).split(/\r?\n/u, 1)[0]?.trim() ?? "";
  if (firstLine.length === 0 || SENSITIVE_COMMAND_TEXT.test(firstLine)) {
    return commandProgramName(input) ?? mSource(msg("check"));
  }
  return firstLine.length > MAX_CHECK_LABEL_LENGTH
    ? `${firstLine.slice(0, MAX_CHECK_LABEL_LENGTH - 1)}…`
    : firstLine;
}

function mapTurnItemStatus(status: TurnItem["status"]): RunStep["status"] {
  switch (status) {
    case "completed":
      return "done";
    case "running":
    case "waiting":
      return "working";
    case "idle":
    case "pending":
      return "pending";
    case "failed":
    case "cancelled":
    case "interrupted":
      return "failed";
  }
}

function mapRequestStepStatus(status: TurnItem["status"]): RunStep["status"] {
  switch (status) {
    case "completed":
      return "done";
    case "failed":
    case "cancelled":
    case "interrupted":
      return "failed";
    case "idle":
    case "pending":
    case "running":
    case "waiting":
      return "pending";
  }
}

function derivePendingPlanSteps(
  sliceRuns: readonly OrchestrationV2Run[],
  plans: readonly OrchestrationV2PlanArtifact[],
  turnItems: readonly TurnItem[],
): readonly string[] {
  const currentRun = sliceRuns.at(-1)!;
  const todoPlans = plans.filter(
    (plan): plan is TodoListPlan => plan.kind === "todo_list" && plan.runId === currentRun.id,
  );
  const currentPlan =
    todoPlans.findLast((plan) => plan.status === "active") ??
    todoPlans.findLast((plan) => plan.status === "draft");
  if (currentPlan !== undefined) {
    return pendingFromSteps(planStepsForArtifact(currentPlan, currentRun.id, turnItems));
  }
  if (todoPlans.some((plan) => plan.status === "completed")) return [];

  const currentTodoItem = turnItems
    .filter(
      (item): item is TodoListItem =>
        item.type === "todo_list" && item.runId === currentRun.id && item.parentItemId === null,
    )
    .sort(compareTurnItemsChronologically)
    .at(-1);
  if (currentTodoItem !== undefined) {
    const linked = plans.find((plan) => plan.id === currentTodoItem.planId);
    if (linked?.status === "superseded" || linked?.status === "completed") return [];
    return pendingFromSteps(currentTodoItem.steps);
  }

  for (let index = sliceRuns.length - 2; index >= 0; index -= 1) {
    const earlierRun = sliceRuns[index]!;
    const earlierActive = plans.findLast(
      (plan): plan is TodoListPlan =>
        plan.kind === "todo_list" && plan.runId === earlierRun.id && plan.status === "active",
    );
    if (earlierActive !== undefined) {
      return pendingFromSteps(planStepsForArtifact(earlierActive, earlierRun.id, turnItems));
    }
  }
  return [];
}

function planStepsForArtifact(
  plan: TodoListPlan,
  runId: RunId,
  turnItems: readonly TurnItem[],
): readonly OrchestrationV2PlanStep[] {
  const item = turnItems
    .filter(
      (candidate): candidate is TodoListItem =>
        candidate.type === "todo_list" && candidate.runId === runId && candidate.planId === plan.id,
    )
    .sort(compareTurnItemsChronologically)
    .at(-1);
  if (item !== undefined && (plan.detailInTurnItem === true || item.steps.length > 0)) {
    return item.steps;
  }
  return plan.steps;
}

function pendingFromSteps(steps: readonly OrchestrationV2PlanStep[]): readonly string[] {
  return steps
    .filter((step) => step.status !== "completed")
    .map((step) => step.text.trim())
    .filter((text) => text.length > 0);
}
