import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ScheduledTaskRunSummary,
  type ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { msg, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { useStableCallback } from "../../hooks/useStableCallback";
import { usePendingUserInputAnswers } from "../../questionAttachments";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import {
  environmentSession,
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentSessionState,
} from "../../state/session";
import {
  environmentThreadDetails,
  readThreadForPlan,
  threadEnvironment,
  useEnvironmentThread,
} from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useCommandOutputStreaming } from "../chat/CommandOutputPanel";
import { useRequestHandled } from "../chat/RequestFrame";
import { useInboxDecisionLog } from "../sidebar/InboxDecisions";
import {
  almanacApprovalDecisionKey,
  almanacRunScopeKey,
  evaluateAlmanacApprovalDecision,
  evaluateAlmanacStopRequest,
  isAlmanacRunInterruptible,
  resolveAlmanacRunMatch,
  selectAlmanacLatestCommandItem,
  selectAlmanacRunApproval,
  selectAlmanacRunResult,
  selectAlmanacRunSteps,
  type AlmanacApprovalDescriptor,
  type AlmanacGuardFailureReason,
  type AlmanacStepLabels,
} from "./AlmanacEvidence.logic";
import type { AlmanacEvidence, AlmanacTask } from "./AlmanacTypes";

const NO_STEPS: AlmanacEvidence["steps"] = [];

function approvalTitle(
  descriptor: AlmanacApprovalDescriptor,
  gt: ReturnType<typeof useGT>,
): string {
  switch (descriptor.requestKind) {
    case "command":
      return descriptor.hasCommand ? gt`Run this command?` : gt`Command approval`;
    case "file-change":
      return gt`Allow these file changes?`;
    case "file-read":
      return gt`Allow file access?`;
    case "permission":
      return gt`Grant this permission?`;
    case "mcp-elicitation":
      return gt`Allow this app access?`;
  }
}

function approvalFallbackDetail(
  descriptor: AlmanacApprovalDescriptor,
  gt: ReturnType<typeof useGT>,
): string {
  switch (descriptor.requestKind) {
    case "command":
      return gt`Command approval`;
    case "file-change":
      return gt`File change approval`;
    case "file-read":
      return gt`File read approval`;
    case "permission":
      return gt`App permission approval`;
    case "mcp-elicitation":
      return gt`App access approval`;
  }
}

function guardFailureMessage(
  reason: AlmanacGuardFailureReason,
  messages: ReturnType<typeof useMessages>,
): string {
  switch (reason) {
    case "target_mismatch":
      return messages(msg("The selected run changed. Try again."));
    case "offline":
      return messages(msg("This machine is offline. Reconnect and try again."));
    case "permission_denied":
      return messages(msg("This connection no longer has permission for this action."));
    case "thread_not_live":
      return messages(msg("This run is not synced right now. Wait for it to reconnect."));
    case "ownership_unverified":
      return messages(msg("Could not verify that this run belongs to the selected automation."));
    case "already_handled":
      return messages(msg("This approval was already handled."));
    case "drafting":
      return messages(msg("Finish or clear your draft in the conversation first."));
    case "request_mismatch":
      return messages(msg("This approval is no longer pending for the selected run."));
    case "not_safe_simple":
      return messages(msg("Review this approval in the original conversation."));
    case "not_stoppable":
      return messages(msg("This run is no longer active or cannot be stopped."));
  }
}

function isEnvironmentConnected(environmentId: EnvironmentId): boolean {
  return Option.exists(
    AsyncResult.value(appAtomRegistry.get(environmentCatalog.stateAtom(environmentId))),
    (state) => state.phase === "connected",
  );
}

function readGrantKnown(environmentId: EnvironmentId): boolean {
  const result = appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId));
  return result._tag !== "Failure" && AsyncResult.getOrElse(result, () => null) !== null;
}

function isRequestDrafting(
  drafts: ReturnType<typeof usePendingUserInputAnswers.getState>,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: string | null,
): boolean {
  if (!requestId) return false;
  const target = userInputDraftKey(environmentId, threadId, requestId);
  return Object.values(drafts[target] ?? {}).some((answer) => answer.customAnswer?.trim());
}

export function useAlmanacEvidence(
  selected: AlmanacTask,
  run: ScheduledTaskRunSummary | null,
  refresh: () => void,
): AlmanacEvidence {
  const gt = useGT();
  const messages = useMessages();
  const environmentId = selected.environmentId;
  const taskId = selected.task.id;
  const taskMismatch = run !== null && run.taskId !== taskId;
  const matchesTarget = run !== null && run.taskId === taskId;
  const targetThreadId = matchesTarget ? run.threadId : null;
  const targetRunId = matchesTarget ? run.runId : null;
  const scopeKey =
    targetThreadId !== null && targetRunId !== null
      ? almanacRunScopeKey(environmentId, taskId, targetThreadId, targetRunId)
      : null;

  const connectionResult = useAtomValue(environmentCatalog.stateAtom(environmentId));
  const connected = Option.exists(
    AsyncResult.value(connectionResult),
    (state) => state.phase === "connected",
  );
  const sessionState = useEnvironmentSessionState(environmentId);
  const grantKnown = sessionState.data !== null && !sessionState.hasError;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const subscribeThread = matchesTarget && grantKnown && canRead;
  const threadState = useEnvironmentThread(
    subscribeThread ? environmentId : null,
    subscribeThread ? targetThreadId : null,
  );
  const rawProjection = subscribeThread ? Option.getOrNull(threadState.data) : null;
  const threadLive = subscribeThread && connected && threadState.status === "live";
  const verifiedRun =
    subscribeThread && threadState.status !== "deleted"
      ? resolveAlmanacRunMatch({
          taskId,
          run,
          projection: rawProjection,
        })
      : null;

  const supportsCommandOutput = useCommandOutputStreaming(environmentId);
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const recordHandled = useRequestHandled();
  const inboxDecisions = useInboxDecisionLog();

  const inFlightDecisionKeysRef = useRef(new Set<string>());
  const settledDecisionKeysRef = useRef(new Set<string>());
  const inFlightStopScopesRef = useRef(new Set<string>());
  const [decidingScope, setDecidingScope] = useState<{
    readonly scopeKey: string;
    readonly key: string;
  } | null>(null);
  const [stoppingScopeKey, setStoppingScopeKey] = useState<string | null>(null);
  const [settledDecisionKeys, setSettledDecisionKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [actionError, setActionError] = useState<{
    readonly scopeKey: string;
    readonly requestId: string | null;
    readonly message: string;
  } | null>(null);

  const lockedKeys = new Set<string>(settledDecisionKeys);
  if (decidingScope !== null) lockedKeys.add(decidingScope.key);
  for (const entry of inboxDecisions) {
    if (entry.state === "sending" || entry.state === "sent") {
      lockedKeys.add(entry.key);
    }
  }

  const commandItem =
    rawProjection !== null && verifiedRun !== null
      ? selectAlmanacLatestCommandItem(rawProjection, verifiedRun)
      : null;
  const shouldQueryCommand =
    commandItem !== null &&
    verifiedRun !== null &&
    threadLive &&
    canRead &&
    supportsCommandOutput &&
    (commandItem.outputOmitted === true || commandItem.status === "running" || !commandItem.output);
  const commandQuery = useEnvironmentQuery<CommandOutputView, unknown>(
    shouldQueryCommand && targetThreadId !== null
      ? orchestrationEnvironment.v2.commandOutput({
          environmentId,
          input: { threadId: targetThreadId, itemId: commandItem.id },
        })
      : null,
  );

  const approvalDescriptor =
    rawProjection !== null && verifiedRun !== null
      ? selectAlmanacRunApproval({
          projection: rawProjection,
          verifiedRun,
          environmentId,
          connected,
          threadLive,
          grantKnown,
          canRead,
          canOperate,
          drafting: false,
          lockedKeys,
        })
      : null;
  const drafting = usePendingUserInputAnswers((drafts) =>
    matchesTarget && targetThreadId !== null
      ? isRequestDrafting(drafts, environmentId, targetThreadId, approvalDescriptor?.id ?? null)
      : false,
  );
  const approval: AlmanacEvidence["approval"] =
    approvalDescriptor !== null
      ? {
          id: approvalDescriptor.id,
          title: approvalTitle(approvalDescriptor, gt),
          detail: approvalDescriptor.detail || approvalFallbackDetail(approvalDescriptor, gt),
          at: approvalDescriptor.at,
          canDecide: approvalDescriptor.canDecide && !drafting,
          unavailableReason: approvalDescriptor.blockReason
            ? guardFailureMessage(approvalDescriptor.blockReason, messages)
            : null,
        }
      : null;

  const stepLabels: AlmanacStepLabels = {
    command: gt`Command`,
    fileChange: gt`File change`,
    fileSearch: gt`File search`,
    webSearch: gt`Web search`,
    toolCall: gt`Tool call`,
    subagent: gt`Subagent`,
    error: gt`Error`,
    stopped: gt`Stopped`,
    approvalCommand: gt`Command approval`,
    approvalFileChange: gt`File change approval`,
    approvalFileRead: gt`File access approval`,
    approvalPermission: gt`Permission approval`,
    approvalMcp: gt`App access approval`,
  };

  const streamedCommand =
    commandItem !== null && (commandQuery.data?.output.text.length ?? 0) > 0
      ? { itemId: commandItem.id, text: commandQuery.data!.output.text }
      : null;
  const steps =
    rawProjection !== null && verifiedRun !== null
      ? selectAlmanacRunSteps({
          projection: rawProjection,
          verifiedRun,
          streamedCommand,
          labels: stepLabels,
        })
      : NO_STEPS;
  const result =
    rawProjection !== null && verifiedRun !== null
      ? selectAlmanacRunResult(rawProjection, verifiedRun)
      : null;

  const canStop =
    verifiedRun !== null &&
    connected &&
    threadLive &&
    grantKnown &&
    canRead &&
    canOperate &&
    isAlmanacRunInterruptible(verifiedRun.run);

  const busy =
    scopeKey !== null &&
    ((decidingScope !== null && decidingScope.scopeKey === scopeKey) ||
      stoppingScopeKey === scopeKey);

  const decide = useStableCallback((id: string, allow: boolean) => {
    const liveEnvironmentId = selected.environmentId;
    const liveTaskId = selected.task.id;
    const liveRun = run;
    if (liveRun === null || liveRun.taskId !== liveTaskId) {
      setActionError({
        scopeKey: scopeKey ?? "",
        requestId: id,
        message: guardFailureMessage("target_mismatch", messages),
      });
      return;
    }

    const ref = { environmentId: liveEnvironmentId, threadId: liveRun.threadId };
    const currentScopeKey = almanacRunScopeKey(
      liveEnvironmentId,
      liveTaskId,
      liveRun.threadId,
      liveRun.runId,
    );
    const key = almanacApprovalDecisionKey(liveEnvironmentId, liveRun.threadId, id);
    if (inFlightDecisionKeysRef.current.has(key)) return;

    const lockedNow = new Set<string>(settledDecisionKeysRef.current);
    for (const activeKey of inFlightDecisionKeysRef.current) lockedNow.add(activeKey);
    for (const entry of inboxDecisions) {
      if (entry.state === "sending" || entry.state === "sent") {
        lockedNow.add(entry.key);
      }
    }

    const check = evaluateAlmanacApprovalDecision({
      requestedId: id,
      environmentId: liveEnvironmentId,
      taskId: liveTaskId,
      run: liveRun,
      connected: isEnvironmentConnected(liveEnvironmentId),
      threadLive: appAtomRegistry.get(environmentThreadDetails.statusAtom(ref)) === "live",
      grantKnown: readGrantKnown(liveEnvironmentId),
      hasReadScope: readEnvironmentScope(liveEnvironmentId, AuthOrchestrationReadScope),
      hasOperateScope: readEnvironmentScope(liveEnvironmentId, AuthOrchestrationOperateScope),
      drafting: isRequestDrafting(
        usePendingUserInputAnswers.getState(),
        liveEnvironmentId,
        liveRun.threadId,
        id,
      ),
      freshProjection: readThreadForPlan(ref),
      lockedKeys: lockedNow,
    });
    if (!check.ok) {
      setActionError({
        scopeKey: currentScopeKey,
        requestId: id,
        message: guardFailureMessage(check.reason, messages),
      });
      return;
    }

    inFlightDecisionKeysRef.current.add(key);
    setDecidingScope({ scopeKey: currentScopeKey, key });
    setActionError((existing) =>
      existing !== null && existing.scopeKey === currentScopeKey ? null : existing,
    );

    const submit = async () => {
      try {
        const outcome = await respondToApproval({
          environmentId: ref.environmentId,
          input: {
            threadId: check.threadId,
            requestId: check.approval.id,
            decision: allow ? "accept" : "decline",
          },
        });
        if (outcome._tag === "Success") {
          settledDecisionKeysRef.current.add(key);
          setSettledDecisionKeys((existing) => {
            const next = new Set(existing);
            next.add(key);
            return next;
          });
          recordHandled({ thread: ref, requestId: check.approval.id, kind: "approval" });
          refresh();
          return;
        }
        setActionError({
          scopeKey: currentScopeKey,
          requestId: check.approval.id,
          message: isAtomCommandInterrupted(outcome)
            ? messages(msg("Approval decision was interrupted. Check the conversation."))
            : (thrownErrorMessage(squashAtomCommandFailure(outcome), messages) ??
              messages(msg("Could not submit approval decision."))),
        });
      } catch {
        setActionError({
          scopeKey: currentScopeKey,
          requestId: check.approval.id,
          message: messages(msg("Could not submit approval decision.")),
        });
      }
    };
    void submit().finally(() => {
      inFlightDecisionKeysRef.current.delete(key);
      setDecidingScope((existing) => (existing?.key === key ? null : existing));
    });
  });

  const stop = useStableCallback(() => {
    const liveEnvironmentId = selected.environmentId;
    const liveTaskId = selected.task.id;
    const liveRun = run;
    if (liveRun === null || liveRun.taskId !== liveTaskId) {
      setActionError({
        scopeKey: scopeKey ?? "",
        requestId: null,
        message: guardFailureMessage("target_mismatch", messages),
      });
      return;
    }

    const ref = { environmentId: liveEnvironmentId, threadId: liveRun.threadId };
    const currentScopeKey = almanacRunScopeKey(
      liveEnvironmentId,
      liveTaskId,
      liveRun.threadId,
      liveRun.runId,
    );
    if (inFlightStopScopesRef.current.has(currentScopeKey)) return;

    const check = evaluateAlmanacStopRequest({
      taskId: liveTaskId,
      run: liveRun,
      connected: isEnvironmentConnected(liveEnvironmentId),
      threadLive: appAtomRegistry.get(environmentThreadDetails.statusAtom(ref)) === "live",
      grantKnown: readGrantKnown(liveEnvironmentId),
      hasReadScope: readEnvironmentScope(liveEnvironmentId, AuthOrchestrationReadScope),
      hasOperateScope: readEnvironmentScope(liveEnvironmentId, AuthOrchestrationOperateScope),
      freshProjection: readThreadForPlan(ref),
    });
    if (!check.ok) {
      setActionError({
        scopeKey: currentScopeKey,
        requestId: null,
        message: guardFailureMessage(check.reason, messages),
      });
      return;
    }

    inFlightStopScopesRef.current.add(currentScopeKey);
    setStoppingScopeKey(currentScopeKey);
    setActionError((existing) =>
      existing !== null && existing.scopeKey === currentScopeKey ? null : existing,
    );

    const submit = async () => {
      try {
        // Always pass the exact runId so interruptTurn dispatches run.interrupt, never global thread.stop.
        const outcome = await interruptTurn({
          environmentId: ref.environmentId,
          input: {
            threadId: check.threadId,
            runId: check.runId,
          },
        });
        if (outcome._tag === "Success") {
          refresh();
          return;
        }
        setActionError({
          scopeKey: currentScopeKey,
          requestId: null,
          message: isAtomCommandInterrupted(outcome)
            ? messages(msg("Stopping this run was interrupted. Check the conversation."))
            : (thrownErrorMessage(squashAtomCommandFailure(outcome), messages) ??
              messages(msg("Could not stop this run."))),
        });
      } catch {
        setActionError({
          scopeKey: currentScopeKey,
          requestId: null,
          message: messages(msg("Could not stop this run.")),
        });
      }
    };
    void submit().finally(() => {
      inFlightStopScopesRef.current.delete(currentScopeKey);
      setStoppingScopeKey((existing) => (existing === currentScopeKey ? null : existing));
    });
  });

  const activeActionError =
    actionError !== null &&
    (scopeKey === null
      ? actionError.scopeKey === ""
      : actionError.scopeKey === scopeKey &&
        (actionError.requestId === null ||
          approval === null ||
          actionError.requestId === approval.id))
      ? actionError.message
      : null;
  const permissionError =
    matchesTarget && grantKnown && !canRead
      ? gt`This connection cannot view run details.`
      : matchesTarget && sessionState.hasError
        ? gt`Could not verify permissions for this machine.`
        : null;
  const threadError =
    subscribeThread && threadState.status !== "deleted"
      ? Option.getOrNull(threadState.error)
      : null;
  const outputError = shouldQueryCommand ? commandQuery.error : null;
  const mismatchError = taskMismatch
    ? gt`This run does not belong to the selected automation.`
    : null;

  const loading =
    matchesTarget &&
    !sessionState.hasError &&
    (!grantKnown ||
      (canRead &&
        connected &&
        threadState.status !== "deleted" &&
        !threadError &&
        (threadState.status !== "live" || rawProjection === null)));

  return {
    loading,
    error:
      activeActionError ??
      mismatchError ??
      permissionError ??
      (threadError === null ? null : threadErrorText(threadError, messages)) ??
      outputError,
    approval,
    steps,
    result,
    canStop,
    busy,
    decide,
    stop,
  };
}
