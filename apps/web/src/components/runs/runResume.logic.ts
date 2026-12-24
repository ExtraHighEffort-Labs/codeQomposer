import {
  isPlanProposalMessage,
  isPlannedTaskMessage,
  isProviderNativeSubagentThread,
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2ThreadProjection,
  type RunId,
} from "@t3tools/contracts";
import type { EnvironmentThreadStatus } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  canResumeThread,
  deriveResumableRunId,
  deriveThreadStructureRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import { threadSupportsProviderHandoff } from "@t3tools/client-runtime/state/thread-workflows";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { getAntigravitySendBlockReason } from "../ChatView.logic";
import { runtimeModeDenial } from "../chat/runtimeModeConfig";
import { isClosedBySettling, UNSETTLE_FIRST } from "../chat/settledComposer.logic";
import type { RetryChoice, RunItem } from "./types";

const ACTIVE_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);

export interface RunResumeStateInput {
  readonly item: RunItem;
  readonly canOperate: boolean;
  readonly environmentConnected: boolean;
  readonly threadState: {
    readonly status: EnvironmentThreadStatus;
    readonly error: string | null;
    readonly projection: OrchestrationV2ThreadProjection | null;
  };
  readonly liveShell: EnvironmentThreadShell | null;
  readonly sendInFlight: boolean;
  readonly isRevertingCheckpoint: boolean;
  readonly isFreshSessionArmed: boolean;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
  readonly expected?: RunId | undefined;
  readonly resolve?: MessageResolver;
}

export interface RunResumeChoiceInput extends RunResumeStateInput {
  readonly expected: RunId;
  readonly choice: RetryChoice;
  readonly liveEntries: readonly ProviderInstanceEntry[];
  readonly isChoiceAvailable: (
    choice: RetryChoice,
    entries: readonly ProviderInstanceEntry[],
  ) => boolean;
}

export type RunResumeEvaluation =
  | {
      readonly ok: true;
      readonly resumableRunId: RunId;
      readonly projection: OrchestrationV2ThreadProjection;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

export type RunResumeChoiceEvaluation =
  | {
      readonly ok: true;
      readonly resumableRunId: RunId;
      readonly projection: OrchestrationV2ThreadProjection;
      readonly selection: ModelSelection;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

function isScheduledRun(
  projection: Pick<OrchestrationV2ThreadProjection, "messages">,
  run: OrchestrationV2ThreadProjection["runs"][number],
): boolean {
  return projection.messages.some(
    (message) => message.id === run.userMessageId && message.scheduledTaskId !== undefined,
  );
}

function worktreeSetupPending(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
): boolean {
  return (
    projection.thread.worktreePath === null &&
    projection.runs.some(
      (run) =>
        (run.status === "failed" || run.status === "interrupted") &&
        run.workspacePreparation?.type === "worktree",
    )
  );
}

export function shouldWatchFinishedSite(
  projection: Pick<OrchestrationV2ThreadProjection, "thread">,
): boolean {
  return !isProviderNativeSubagentThread(projection.thread);
}

export function evaluateRunResume(input: RunResumeStateInput): RunResumeEvaluation {
  const resolve = input.resolve ?? mSource;
  const { item, liveShell, threadState } = input;
  if (!input.canOperate) {
    return {
      ok: false,
      reason: resolve(msg("This connection cannot change threads or projects.")),
    };
  }
  if (!input.environmentConnected) {
    return {
      ok: false,
      reason: resolve(msg("Connect to this environment before resuming the run.")),
    };
  }
  if (input.sendInFlight) {
    return {
      ok: false,
      reason: resolve(msg("Another message or resume is already being sent in this conversation.")),
    };
  }
  if (input.isRevertingCheckpoint) {
    return {
      ok: false,
      reason: resolve(msg("Wait for the conversation rewind to finish before resuming.")),
    };
  }
  if (input.isFreshSessionArmed) {
    return {
      ok: false,
      reason: resolve(msg("Clear the pending fresh session command before resuming.")),
    };
  }
  if (
    item.current !== null &&
    (item.current.row.ref.environmentId !== item.shell.environmentId ||
      item.current.row.ref.threadId !== item.shell.id)
  ) {
    return {
      ok: false,
      reason: resolve(msg("This run no longer matches the selected conversation.")),
    };
  }
  if (
    liveShell === null ||
    liveShell.environmentId !== item.shell.environmentId ||
    liveShell.id !== item.shell.id ||
    liveShell.projectId !== item.shell.projectId ||
    liveShell.deletedAt !== null ||
    liveShell.archivedAt !== null
  ) {
    return {
      ok: false,
      reason: resolve(msg("This run no longer matches the selected environment.")),
    };
  }
  if (isClosedBySettling(liveShell)) {
    return { ok: false, reason: resolve(UNSETTLE_FIRST) };
  }
  if (threadState.status === "deleted") {
    return { ok: false, reason: resolve(msg("This conversation has been deleted.")) };
  }
  const projection = threadState.projection;
  if (projection === null) {
    return {
      ok: false,
      reason:
        threadState.error !== null
          ? resolve(msg("Could not load this conversation. Reopen it and try again."))
          : resolve(msg("Wait for this conversation to finish loading before resuming.")),
    };
  }
  if (threadState.status !== "live") {
    return {
      ok: false,
      reason: resolve(msg("Wait for this conversation to finish syncing before resuming.")),
    };
  }
  if (
    projection.thread.id !== item.shell.id ||
    projection.thread.projectId !== item.shell.projectId
  ) {
    return {
      ok: false,
      reason: resolve(msg("This run no longer matches the selected conversation.")),
    };
  }
  if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
    return {
      ok: false,
      reason: resolve(msg("This conversation is no longer active and cannot be resumed.")),
    };
  }
  if (isProviderNativeSubagentThread(projection.thread)) {
    return {
      ok: false,
      reason: resolve(msg("Subagent conversations cannot be resumed here.")),
    };
  }
  if (
    projection.thread.worktreePath !== item.shell.worktreePath ||
    liveShell.worktreePath !== projection.thread.worktreePath ||
    projection.thread.branch !== item.shell.branch ||
    liveShell.branch !== projection.thread.branch
  ) {
    return {
      ok: false,
      reason: resolve(
        msg("This conversation's workspace changed. Review the run before resuming."),
      ),
    };
  }
  if (
    projection.thread.providerInstanceId !== item.shell.providerInstanceId ||
    projection.thread.modelSelection.instanceId !== item.shell.modelSelection.instanceId ||
    (liveShell !== null &&
      (liveShell.providerInstanceId !== projection.thread.providerInstanceId ||
        liveShell.modelSelection.instanceId !== projection.thread.modelSelection.instanceId))
  ) {
    return {
      ok: false,
      reason: resolve(
        msg("This conversation's provider changed. Refresh and review the run before resuming."),
      ),
    };
  }

  const modeDenial = runtimeModeDenial(input.managedPolicy, projection.thread.runtimeMode, resolve);
  if (modeDenial !== undefined) {
    return { ok: false, reason: modeDenial };
  }
  if (projection.runtimeRequests.some((request) => request.status === "pending")) {
    return {
      ok: false,
      reason: resolve(msg("Respond to the pending approval or request before resuming.")),
    };
  }
  const pendingSubagentRequest =
    liveShell !== null ? liveShell.pendingSubagentRequest : item.shell.pendingSubagentRequest;
  if (pendingSubagentRequest != null) {
    return {
      ok: false,
      reason: resolve(msg("Respond to the pending subagent request before resuming.")),
    };
  }
  if (
    projection.runs.some(
      (run) =>
        (run.status === "queued" || ACTIVE_RUN_STATUSES.has(run.status)) &&
        isScheduledRun(projection, run),
    )
  ) {
    return {
      ok: false,
      reason: resolve(
        msg("This conversation has scheduled work waiting. Open chat before resuming."),
      ),
    };
  }
  if (projection.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status))) {
    return {
      ok: false,
      reason: resolve(msg("Wait for the current run to finish before resuming.")),
    };
  }
  // Client start_immediately dispatches release held queues on the server (Orchestrator.ts:7947).
  const queuedRuns = projection.runs.filter((run) => run.status === "queued");
  if (queuedRuns.length > 0) {
    return {
      ok: false,
      reason: queuedRuns.some((run) => run.queueHeld === true)
        ? resolve(
            msg(
              "Queued messages are held on this conversation. Open chat to resume without releasing them.",
            ),
          )
        : resolve(
            msg("This conversation has queued messages. Open chat to handle them before resuming."),
          ),
    };
  }
  if (worktreeSetupPending(projection)) {
    return {
      ok: false,
      reason: resolve(msg("Finish preparing this conversation's worktree before resuming.")),
    };
  }

  const latestRun = latestExecutedRun(projection.runs);
  if (latestRun !== null && isPlannedTaskMessage(latestRun.userMessageId)) {
    return {
      ok: false,
      reason: resolve(msg("Continuing a planned task requires a new approval.")),
    };
  }
  if (latestRun !== null && isPlanProposalMessage(latestRun.userMessageId)) {
    return {
      ok: false,
      reason: resolve(msg("Send a new planning request to continue a proposal.")),
    };
  }

  const runtime = deriveThreadStructureRuntime(projection);
  const resumableRunId = deriveResumableRunId(projection, runtime);
  if (resumableRunId === null || !canResumeThread(projection, resumableRunId, false)) {
    return { ok: false, reason: resolve(msg("This run can no longer be resumed.")) };
  }
  if (
    item.shell.latestRun?.runId !== resumableRunId ||
    liveShell.latestRun?.runId !== resumableRunId
  ) {
    return {
      ok: false,
      reason: resolve(msg("A newer run exists or this run changed. Review the latest run first.")),
    };
  }
  if (input.expected !== undefined && resumableRunId !== input.expected) {
    return {
      ok: false,
      reason: resolve(
        msg("A newer run exists or this run changed. Review the latest run before resuming."),
      ),
    };
  }

  return { ok: true, resumableRunId, projection };
}

export function evaluateRunResumeChoice(input: RunResumeChoiceInput): RunResumeChoiceEvaluation {
  const resolve = input.resolve ?? mSource;
  const base = evaluateRunResume(input);
  if (!base.ok) return base;

  const { choice, liveEntries } = input;
  if (choice.entry.instanceId !== choice.selection.instanceId) {
    return {
      ok: false,
      reason: resolve(msg("The selected account does not match the selected model.")),
    };
  }
  if (choice.selection.model.trim().length === 0) {
    return { ok: false, reason: resolve(msg("Choose a model before resuming.")) };
  }

  const liveEntry = liveEntries.find((entry) => entry.instanceId === choice.selection.instanceId);
  if (
    liveEntry === undefined ||
    !liveEntry.enabled ||
    !liveEntry.isAvailable ||
    liveEntry.driverKind !== choice.entry.driverKind
  ) {
    return {
      ok: false,
      reason: resolve(msg("The selected account is no longer available on this environment.")),
    };
  }

  const liveChoice: RetryChoice = { entry: liveEntry, selection: choice.selection };
  if (!input.isChoiceAvailable(liveChoice, liveEntries)) {
    return {
      ok: false,
      reason: resolve(msg("That account or model is no longer available to resume this run.")),
    };
  }

  const antigravityBlock = getAntigravitySendBlockReason(
    liveEntry.snapshot,
    choice.selection.model,
    resolve,
  );
  if (antigravityBlock !== null) {
    return { ok: false, reason: antigravityBlock };
  }

  const activeProviderThread = base.projection.providerThreads.find(
    (thread) => thread.id === base.projection.thread.activeProviderThreadId,
  );
  const sourceInstanceId =
    activeProviderThread?.providerInstanceId ?? base.projection.thread.providerInstanceId;
  if (sourceInstanceId !== choice.selection.instanceId) {
    const sourceEntry = liveEntries.find((entry) => entry.instanceId === sourceInstanceId);
    const sourceGroupKey =
      sourceEntry?.continuationGroupKey ?? sourceEntry?.snapshot.continuation?.groupKey;
    const targetGroupKey =
      liveEntry.continuationGroupKey ?? liveEntry.snapshot.continuation?.groupKey;
    const sameContinuation =
      sourceEntry !== undefined &&
      sourceGroupKey !== undefined &&
      sourceEntry.driverKind === liveEntry.driverKind &&
      sourceGroupKey === targetGroupKey;
    if (!sameContinuation && !threadSupportsProviderHandoff(base.projection)) {
      return {
        ok: false,
        reason: resolve(
          msg("This thread does not support switching providers after it has started."),
        ),
      };
    }
  }

  return {
    ok: true,
    resumableRunId: base.resumableRunId,
    projection: base.projection,
    selection: choice.selection,
  };
}
