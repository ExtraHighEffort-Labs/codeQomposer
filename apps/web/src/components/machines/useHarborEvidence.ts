import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  terminalOutputText,
  type TerminalBufferState,
} from "@t3tools/client-runtime/state/terminal";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalReadScope,
  type TerminalObserveInput,
} from "@t3tools/contracts";
import { commandItemOutput } from "@t3tools/shared/commandOutput";
import { projectScriptCwd } from "@t3tools/shared/projectScripts";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import * as Option from "effect/Option";
import { msg, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { usePendingUserInputAnswers } from "../../questionAttachments";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useThreadCheckpointSummaries } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentSessionState,
} from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { useKnownTerminalSessions } from "../../state/terminalSessions";
import {
  environmentThreadDetails,
  readThreadForPlan,
  threadEnvironment,
  useEnvironmentThread,
} from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useCommandOutputStreaming } from "../chat/CommandOutputPanel";
import { liveRunActivity } from "../chat/LiveRunDetails.logic";
import { useRequestHandled } from "../chat/RequestFrame";
import { useInboxDecisionLog } from "../sidebar/InboxDecisions";
import {
  canExecuteHarborApprovalDecision,
  commandItemTimestampMs,
  filterMessagesSince,
  formatHarborCommandOutput,
  harborApprovalDecisionKey,
  harborThreadScopeKey,
  resolveHarborAgentName,
  sameHarborSnapshot,
  selectHarborAssistantMessages,
  selectHarborChangedFiles,
  selectHarborCommandSource,
  selectHarborLastFile,
  selectHarborPendingApproval,
  terminalCommandId,
  toEpochMs,
  type HarborApprovalDescriptor,
  type HarborEvidenceSnapshot,
} from "./HarborEvidence.logic";
import type { HarborEvidence } from "./HarborTypes";
import { resolveDeckActivityState, resolveDeckTargetRun } from "./MachineWorkDeck.logic";
import type { MachineWorkspaceProps } from "./types";

const NO_MESSAGES: HarborEvidence["messages"] = [];

function approvalTitle(descriptor: HarborApprovalDescriptor, gt: ReturnType<typeof useGT>): string {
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
  descriptor: HarborApprovalDescriptor,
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

function isRequestDrafting(
  drafts: ReturnType<typeof usePendingUserInputAnswers.getState>,
  environmentId: MachineWorkspaceProps["machine"]["id"],
  threadId: MachineWorkspaceProps["thread"]["id"],
  requestId: string | null,
): boolean {
  if (!requestId) return false;
  const target = userInputDraftKey(environmentId, threadId, requestId);
  return Object.values(drafts[target] ?? {}).some((answer) => answer.customAnswer?.trim());
}

export function useHarborEvidence(props: MachineWorkspaceProps, sinceMs: number): HarborEvidence {
  const gt = useGT();
  const messages = useMessages();
  const { machine, project, thread, threadRef } = props;
  const matchesTarget = threadRef.environmentId === machine.id && threadRef.threadId === thread.id;
  const scopeKey = harborThreadScopeKey(machine.id, thread.id);

  const threadState = useEnvironmentThread(
    matchesTarget ? threadRef.environmentId : null,
    matchesTarget ? threadRef.threadId : null,
  );
  const rawProjection = matchesTarget ? Option.getOrNull(threadState.data) : null;
  const liveProjection =
    rawProjection !== null && rawProjection.thread.id === thread.id ? rawProjection : null;
  const threadLive = matchesTarget && machine.connected && threadState.status === "live";
  const loaded = threadLive && liveProjection !== null;

  const checkpointSummaries = useThreadCheckpointSummaries(matchesTarget ? threadRef : null);
  const terminalSessions = useKnownTerminalSessions({
    environmentId: matchesTarget ? machine.id : null,
    threadId: matchesTarget ? thread.id : null,
  });
  const providers = useAtomValue(serverEnvironment.providersValueAtom(machine.id));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(machine.id));
  const canReadOrchestration = useEnvironmentScope(machine.id, AuthOrchestrationReadScope);
  const canReadTerminal = useEnvironmentScope(machine.id, AuthTerminalReadScope);
  const sessionState = useEnvironmentSessionState(machine.id);
  const grantKnown = sessionState.data !== null && !sessionState.hasError;
  const canOperate = useEnvironmentScope(machine.id, AuthOrchestrationOperateScope);
  const supportsCommandOutput = useCommandOutputStreaming(machine.id);
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const recordHandled = useRequestHandled();
  const inboxDecisions = useInboxDecisionLog();

  const inFlightKeysRef = useRef(new Set<string>());
  const settledKeysRef = useRef(new Set<string>());
  const [decidingKey, setDecidingKey] = useState<string | null>(null);
  const [settledKeys, setSettledKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [decisionError, setDecisionError] = useState<{
    readonly scopeKey: string;
    readonly requestId: string;
    readonly message: string;
  } | null>(null);
  const [snapshot, setSnapshot] = useState<HarborEvidenceSnapshot | null>(null);

  const lockedKeys = new Set<string>(settledKeys);
  if (decidingKey !== null) lockedKeys.add(decidingKey);
  for (const entry of inboxDecisions) {
    if (entry.state === "sending" || entry.state === "sent") {
      lockedKeys.add(entry.key);
    }
  }

  const pendingRequestId =
    thread.source.pendingRuntimeRequest !== null &&
    thread.source.pendingRuntimeRequest.kind !== "user_input" &&
    thread.source.pendingRuntimeRequest.kind !== "auth_refresh" &&
    thread.source.pendingRuntimeRequest.kind !== "dynamic_tool_call"
      ? thread.source.pendingRuntimeRequest.id
      : null;
  const liveApprovalRequest = liveProjection?.runtimeRequests.find(
    (request) =>
      request.status === "pending" &&
      request.kind !== "user_input" &&
      request.kind !== "auth_refresh" &&
      request.kind !== "dynamic_tool_call" &&
      (pendingRequestId === null || request.id === pendingRequestId),
  );
  const liveApprovalId =
    liveApprovalRequest?.id ??
    liveProjection?.runtimeRequests.find(
      (request) =>
        request.status === "pending" &&
        request.kind !== "user_input" &&
        request.kind !== "auth_refresh" &&
        request.kind !== "dynamic_tool_call",
    )?.id ??
    pendingRequestId;
  const drafting = usePendingUserInputAnswers((drafts) =>
    matchesTarget ? isRequestDrafting(drafts, machine.id, thread.id, liveApprovalId) : false,
  );

  const targetRunId = resolveDeckTargetRun(thread, liveProjection);
  const activity = liveRunActivity(liveProjection, targetRunId);
  const changedFiles = selectHarborChangedFiles({
    activityEdits: activity.edits,
    checkpointSummaries,
    targetRunId,
  });
  const commandSource = selectHarborCommandSource({
    activityCommands: activity.commands,
    projection: liveProjection,
    terminalSessions: matchesTarget ? terminalSessions : null,
  });

  const commandItem = commandSource?.kind === "command" ? commandSource.item : null;
  const shouldQueryCommand =
    commandItem !== null &&
    matchesTarget &&
    machine.connected &&
    threadState.status === "live" &&
    canReadOrchestration &&
    supportsCommandOutput &&
    (commandItem.outputOmitted === true || commandItem.status === "running" || !commandItem.output);
  const commandQuery = useEnvironmentQuery<CommandOutputView, unknown>(
    shouldQueryCommand
      ? orchestrationEnvironment.v2.commandOutput({
          environmentId: machine.id,
          input: { threadId: thread.id, itemId: commandItem.id },
        })
      : null,
  );

  const observedSession = commandSource?.kind === "terminal" ? commandSource.session : null;
  const observeInput: TerminalObserveInput | null =
    observedSession !== null && matchesTarget && canReadTerminal && machine.connected
      ? {
          threadId: observedSession.target.threadId,
          terminalId: observedSession.target.terminalId,
        }
      : null;
  const observeQuery = useEnvironmentQuery<TerminalBufferState, unknown>(
    observeInput !== null
      ? terminalEnvironment.observe({ environmentId: machine.id, input: observeInput })
      : null,
  );

  const liveAgent = resolveHarborAgentName({
    thread,
    projection: liveProjection,
    providers,
    settings,
  });

  const scopedSnapshot =
    matchesTarget && threadState.status !== "deleted" && snapshot?.scopeKey === scopeKey
      ? snapshot
      : null;
  const agent =
    !machine.connected &&
    (providers === null || providers === undefined || providers.length === 0) &&
    scopedSnapshot
      ? scopedSnapshot.agent
      : liveAgent;

  let nextCommand: HarborEvidence["command"] = null;
  let outputError: string | null = null;
  if (commandSource?.kind === "command") {
    const item = commandSource.item;
    const title = item.input.replace(/\s+/g, " ").trim() || item.title || gt`Command`;
    let status = gt`Idle`;
    if (commandSource.tone === "pending") {
      status = gt`Pending`;
    } else if (commandSource.tone === "running") {
      status = gt`Running`;
    } else if (commandSource.tone === "error") {
      status = item.exitCode !== undefined ? gt`Exit ${{ code: item.exitCode }}` : gt`Failed`;
    } else if (commandSource.tone === "stopped") {
      status = gt`Stopped`;
    } else if (commandSource.tone === "ok") {
      status = item.exitCode !== undefined ? gt`Exit ${{ code: item.exitCode }}` : gt`Done`;
    }
    const streamedText = commandQuery.data?.output.text ?? "";
    const inlineOutput = commandItemOutput(item);
    let output = "";
    if (streamedText.length > 0) {
      output = formatHarborCommandOutput(streamedText, false);
    } else if (inlineOutput) {
      output = formatHarborCommandOutput(inlineOutput, true);
    } else if (shouldQueryCommand && commandQuery.error) {
      outputError = commandQuery.error;
    }
    const waitingForOutput =
      shouldQueryCommand && commandQuery.data === null && !commandQuery.error;
    if (
      output.length === 0 &&
      scopedSnapshot?.command?.id === item.id &&
      (!machine.connected || waitingForOutput)
    ) {
      output = scopedSnapshot.command.output;
    }
    nextCommand = {
      id: item.id,
      title,
      output,
      status,
      finished: commandSource.tone === "ok" || commandSource.tone === "error",
      atMs: commandItemTimestampMs(item),
    };
  } else if (commandSource?.kind === "terminal") {
    const session = commandSource.session;
    const id = terminalCommandId(session.target.terminalId);
    const title = resolveTerminalSessionLabel(
      session.target.terminalId,
      session.state.summary,
      messages,
    );
    const status =
      commandSource.tone === "running"
        ? gt`Running`
        : commandSource.tone === "error"
          ? gt`Error`
          : commandSource.tone === "ok"
            ? gt`Open`
            : gt`Closed`;
    let output = "";
    if (observeQuery.data) {
      output = formatHarborCommandOutput(terminalOutputText(observeQuery.data.output), true);
    } else {
      const localText = terminalOutputText(session.state.output);
      if (localText.length > 0) {
        output = formatHarborCommandOutput(localText, true);
      } else if (observeQuery.error) {
        outputError = observeQuery.error;
      }
    }
    const waitingForOutput = observeInput !== null && observeQuery.isPending && !observeQuery.error;
    if (
      output.length === 0 &&
      scopedSnapshot?.command?.id === id &&
      (!machine.connected || waitingForOutput)
    ) {
      output = scopedSnapshot.command.output;
    }
    nextCommand = {
      id,
      finished: false,
      title,
      output,
      status,
      atMs: toEpochMs(session.state.updatedAt ?? session.state.summary?.updatedAt ?? null),
    };
  }

  const cwd = projectScriptCwd({
    project: { cwd: project.workspaceRoot },
    worktreePath: thread.worktreePath ?? null,
  });

  const liveLastFile =
    liveProjection !== null
      ? selectHarborLastFile({
          threadId: thread.id,
          activityEdits: activity.edits,
          checkpointFiles: changedFiles.files,
          visibleTurnItems: liveProjection.visibleTurnItems,
          cwd,
          workspaceRoot: project.workspaceRoot,
        })
      : null;

  const liveMessages =
    liveProjection !== null
      ? selectHarborAssistantMessages(liveProjection, thread.id, sinceMs)
      : NO_MESSAGES;

  const approvalDescriptor =
    liveProjection !== null
      ? selectHarborPendingApproval({
          projection: liveProjection,
          environmentId: machine.id,
          threadId: thread.id,
          pendingRuntimeRequest: thread.source.pendingRuntimeRequest,
          connected: machine.connected,
          threadLive,
          scopeMatches: matchesTarget,
          grantKnown,
          canOperate,
          drafting,
          lockedKeys,
        })
      : null;

  const liveApproval: HarborEvidence["approval"] =
    approvalDescriptor !== null
      ? {
          id: approvalDescriptor.id,
          title: approvalTitle(approvalDescriptor, gt),
          detail: approvalDescriptor.detail || approvalFallbackDetail(approvalDescriptor, gt),
          atMs: approvalDescriptor.atMs,
          canDecide: approvalDescriptor.canDecide,
        }
      : null;

  const shouldUpdateSnapshot =
    liveProjection !== null &&
    matchesTarget &&
    threadState.status !== "deleted" &&
    (scopedSnapshot === null || loaded || threadState.sequence >= scopedSnapshot.sequence);
  const nextSnapshot: HarborEvidenceSnapshot | null =
    !matchesTarget || threadState.status === "deleted"
      ? null
      : shouldUpdateSnapshot
        ? {
            scopeKey,
            sequence: threadState.sequence,
            agent,
            lastFile: liveLastFile,
            messages: liveMessages,
            command: nextCommand,
            approval: liveApproval,
          }
        : scopedSnapshot;

  if (!sameHarborSnapshot(snapshot, nextSnapshot)) {
    setSnapshot(nextSnapshot);
  }

  const effectiveSnapshot = liveProjection !== null ? nextSnapshot : scopedSnapshot;
  const effectiveAgent = liveProjection !== null ? agent : (effectiveSnapshot?.agent ?? agent);
  const effectiveLastFile =
    liveProjection !== null ? liveLastFile : (effectiveSnapshot?.lastFile ?? null);
  const effectiveMessages =
    liveProjection !== null
      ? liveMessages
      : effectiveSnapshot !== null
        ? filterMessagesSince(effectiveSnapshot.messages, sinceMs)
        : NO_MESSAGES;
  const effectiveCommand =
    liveProjection !== null ? nextCommand : (effectiveSnapshot?.command ?? null);
  const effectiveApproval: HarborEvidence["approval"] =
    liveProjection !== null
      ? liveApproval
      : effectiveSnapshot?.approval !== null && effectiveSnapshot?.approval !== undefined
        ? { ...effectiveSnapshot.approval, canDecide: false }
        : null;

  const activityState = resolveDeckActivityState({
    connected: machine.connected,
    thread,
    activeFileName: changedFiles.activeFileName,
    commandSource: commandSource?.tone === "pending" ? null : commandSource,
  });

  let activityLabel = "";
  switch (activityState.kind) {
    case "offline":
      activityLabel = gt`Offline`;
      break;
    case "approval":
      activityLabel = gt`Waiting for approval`;
      break;
    case "question":
      activityLabel = gt`Waiting for answer`;
      break;
    case "editing":
      activityLabel = gt`Editing ${{ file: activityState.fileName }}`;
      break;
    case "running_command":
      activityLabel = gt`Running ${{ command: activityState.command }}`;
      break;
    case "working":
      activityLabel = gt`Working`;
      break;
    case "preparing":
      activityLabel = gt`Preparing`;
      break;
    case "queued":
      activityLabel = gt`Queued`;
      break;
    case "failed":
      activityLabel = gt`Failed`;
      break;
    case "stopped":
      activityLabel = gt`Stopped`;
      break;
    case "done":
      activityLabel = gt`Done`;
      break;
    case "idle":
      activityLabel = gt`Idle`;
      break;
  }

  const deciding =
    effectiveApproval !== null &&
    decidingKey === harborApprovalDecisionKey(machine.id, thread.id, effectiveApproval.id);

  const decide = useStableCallback((id: string, allow: boolean) => {
    const ref = { environmentId: machine.id, threadId: thread.id };
    const freshProjection = readThreadForPlan(ref);
    const freshStatus = appAtomRegistry.get(environmentThreadDetails.statusAtom(ref));
    const hasOperateScope = readEnvironmentScope(machine.id, AuthOrchestrationOperateScope);
    const draftingNow = isRequestDrafting(
      usePendingUserInputAnswers.getState(),
      machine.id,
      thread.id,
      id,
    );
    const lockedNow = new Set<string>(settledKeysRef.current);
    for (const key of inFlightKeysRef.current) lockedNow.add(key);
    for (const entry of inboxDecisions) {
      if (entry.state === "sending" || entry.state === "sent") {
        lockedNow.add(entry.key);
      }
    }

    const verified = canExecuteHarborApprovalDecision({
      requestedId: id,
      environmentId: machine.id,
      threadId: thread.id,
      refEnvironmentId: threadRef.environmentId,
      refThreadId: threadRef.threadId,
      connected: machine.connected,
      threadLive: freshStatus === "live",
      hasOperateScope,
      drafting: draftingNow,
      freshProjection,
      pendingRuntimeRequest: thread.source.pendingRuntimeRequest,
      lockedKeys: lockedNow,
    });
    if (!verified) return;

    const key = harborApprovalDecisionKey(ref.environmentId, ref.threadId, verified.id);
    inFlightKeysRef.current.add(key);
    setDecidingKey(key);
    setDecisionError((existing) =>
      existing !== null && existing.scopeKey === scopeKey && existing.requestId === verified.id
        ? null
        : existing,
    );

    const submit = async () => {
      try {
        const result = await respondToApproval({
          environmentId: ref.environmentId,
          input: {
            threadId: ref.threadId,
            requestId: verified.id,
            decision: allow ? "accept" : "decline",
          },
        });
        if (result._tag === "Success") {
          settledKeysRef.current.add(key);
          setSettledKeys((existing) => {
            const next = new Set(existing);
            next.add(key);
            return next;
          });
          recordHandled({ thread: ref, requestId: verified.id, kind: "approval" });
          return;
        }
        if (!isAtomCommandInterrupted(result)) {
          const failure = squashAtomCommandFailure(result);
          setDecisionError({
            scopeKey,
            requestId: verified.id,
            message:
              thrownErrorMessage(failure, messages) ??
              messages(msg("Could not submit approval decision.")),
          });
        }
      } catch {
        setDecisionError({
          scopeKey,
          requestId: verified.id,
          message: messages(msg("Could not submit approval decision.")),
        });
      }
    };
    void submit().finally(() => {
      inFlightKeysRef.current.delete(key);
      setDecidingKey((existing) => (existing === key ? null : existing));
    });
  });

  const activeDecisionError =
    decisionError !== null &&
    decisionError.scopeKey === scopeKey &&
    decisionError.requestId === effectiveApproval?.id
      ? decisionError.message
      : null;
  const threadError =
    matchesTarget && threadState.status !== "deleted" ? Option.getOrNull(threadState.error) : null;

  return {
    agent: effectiveAgent,
    activity: activityLabel,
    lastFile: effectiveLastFile,
    messages: effectiveMessages,
    command: effectiveCommand,
    approval: effectiveApproval,
    decide,
    deciding,
    error:
      activeDecisionError ??
      (threadError === null ? null : threadErrorText(threadError, messages)) ??
      outputError,
    loaded,
  };
}
