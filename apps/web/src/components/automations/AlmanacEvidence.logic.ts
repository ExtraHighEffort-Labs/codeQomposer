import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ProviderApprovalOption,
  ProviderRequestKind,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ScheduledTaskRunSummary,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { commandItemOutput } from "@t3tools/shared/commandOutput";
import * as DateTime from "effect/DateTime";

import { createTurnAttemptResolver } from "../../session-logic";
import { formatHarborCommandOutput } from "../machines/HarborEvidence.logic";
import { approvalBackground } from "../sidebar/InboxApproval.logic";
import { decisionKey } from "../sidebar/InboxHistory.logic";
import type { AlmanacEvidence } from "./AlmanacTypes";

const MAX_SIMPLE_APPROVAL_COMMAND_LENGTH = 56;
const PRINTABLE_ASCII_PATTERN = /^[ -~]+$/;
const MAX_STEP_OUTPUT_CHARS = 2_000;
const MAX_RESULT_CHARS = 4_000;

export type AlmanacGuardFailureReason =
  | "target_mismatch"
  | "offline"
  | "permission_denied"
  | "thread_not_live"
  | "ownership_unverified"
  | "already_handled"
  | "drafting"
  | "request_mismatch"
  | "not_safe_simple"
  | "not_stoppable";

export interface AlmanacVerifiedRun {
  readonly taskId: ScheduledTaskId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly run: OrchestrationV2Run;
  readonly ownRows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
}

export interface AlmanacApprovalDescriptor {
  readonly id: RuntimeRequestId;
  readonly requestKind: ProviderRequestKind;
  readonly hasCommand: boolean;
  readonly detail: string;
  readonly at: string | null;
  readonly canDecide: boolean;
  readonly blockReason: Exclude<
    AlmanacGuardFailureReason,
    "target_mismatch" | "request_mismatch" | "not_stoppable"
  > | null;
}

export interface AlmanacStepLabels {
  readonly command: string;
  readonly fileChange: string;
  readonly fileSearch: string;
  readonly webSearch: string;
  readonly toolCall: string;
  readonly subagent: string;
  readonly error: string;
  readonly stopped: string;
  readonly approvalCommand: string;
  readonly approvalFileChange: string;
  readonly approvalFileRead: string;
  readonly approvalPermission: string;
  readonly approvalMcp: string;
}

type AlmanacCommandItem = Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
type AlmanacApprovalItem = Extract<OrchestrationV2TurnItem, { type: "approval_request" }>;

export function almanacRunScopeKey(
  environmentId: EnvironmentId,
  taskId: ScheduledTaskId,
  threadId: ThreadId,
  runId: RunId,
): string {
  return JSON.stringify([environmentId, taskId, threadId, runId]);
}

export function almanacApprovalDecisionKey(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: string,
): string {
  return decisionKey({ environmentId, threadId }, requestId as RuntimeRequestId);
}

export function isAlmanacRunInterruptible(
  run: Pick<OrchestrationV2Run, "status" | "rootNodeId" | "providerThreadId">,
): boolean {
  return (
    (run.status === "preparing" ||
      run.status === "starting" ||
      run.status === "running" ||
      run.status === "waiting") &&
    run.rootNodeId !== null &&
    run.providerThreadId !== null
  );
}

function isSimpleApprovalCommand(command: string | null): boolean {
  return (
    command !== null &&
    command.length > 0 &&
    command.length <= MAX_SIMPLE_APPROVAL_COMMAND_LENGTH &&
    PRINTABLE_ASCII_PATTERN.test(command) &&
    command.trim().length > 0
  );
}

function hasSafeSimpleOptions(options: ReadonlyArray<ProviderApprovalOption> | undefined): boolean {
  if (options === undefined) return true;
  const accepts = options.filter((option) => option.decision === "accept");
  const declines = options.filter((option) => option.decision === "decline");
  return (
    accepts.length === 1 && declines.length === 1 && !accepts[0]!.warning && !declines[0]!.warning
  );
}

function isApprovalRuntimeRequest(
  request: OrchestrationV2RuntimeRequest,
): request is OrchestrationV2RuntimeRequest & { readonly kind: ProviderRequestKind } {
  return (
    request.kind !== "user_input" &&
    request.kind !== "auth_refresh" &&
    request.kind !== "dynamic_tool_call"
  );
}

function formatBoundedText(value: string, maxChars: number): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1).trimEnd()}…`;
}

function formatApprovalDetail(input: {
  readonly requestKind: ProviderRequestKind;
  readonly command: string | null;
  readonly prompt: string | undefined;
  readonly reason: string | undefined;
  readonly appName: string | undefined;
}): string {
  const parts: string[] = [];
  const pushUnique = (value: string | undefined | null) => {
    const trimmed = value?.trim();
    if (!trimmed || parts.includes(trimmed)) return;
    parts.push(trimmed);
  };
  if (input.requestKind === "command") {
    pushUnique(input.command);
  }
  pushUnique(input.prompt);
  pushUnique(input.reason);
  if (parts.length === 0) pushUnique(input.appName);
  return parts.join("\n");
}

function toIsoString(value: DateTime.Utc | null | undefined): string | null {
  return value === null || value === undefined ? null : DateTime.formatIso(value);
}

function durationMsBetween(
  startedAt: DateTime.Utc | null | undefined,
  completedAt: DateTime.Utc | null | undefined,
): number | null {
  if (!startedAt || !completedAt) return null;
  const delta = DateTime.toEpochMillis(completedAt) - DateTime.toEpochMillis(startedAt);
  return Number.isFinite(delta) && delta >= 0 ? delta : null;
}

function sortRowsChronologically(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  return rows.toSorted(
    (left, right) => left.position - right.position || left.item.ordinal - right.item.ordinal,
  );
}

/** The automation that sent a run's first prompt owns it; later messages and restarts do not. */
function hasScheduledTaskOwnership(input: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly taskId: ScheduledTaskId;
  readonly threadId: ThreadId;
  readonly run: OrchestrationV2Run;
}): boolean {
  const { projection, threadId } = input;
  // A server restart continues a run as a new one.
  let origin = input.run;
  const seen = new Set([origin.id]);
  while (origin.restartContinuationOfRunId !== undefined) {
    const sourceId = origin.restartContinuationOfRunId;
    const source = projection.runs.find(
      (candidate) => candidate.id === sourceId && candidate.threadId === threadId,
    );
    if (source === undefined || seen.has(source.id)) break;
    seen.add(source.id);
    origin = source;
  }
  const prompts = projection.visibleTurnItems.flatMap((row) =>
    row.visibility === "local" &&
    row.sourceThreadId === threadId &&
    row.item.threadId === threadId &&
    row.item.runId === origin.id &&
    row.item.type === "user_message"
      ? [row.item]
      : [],
  );
  const [first] = prompts
    .filter((item) => item.inputIntent === "turn_start" || item.inputIntent === "queued_turn")
    .toSorted((left, right) => left.ordinal - right.ordinal);
  // Without a loaded first prompt, userMessageId still names it unless that message was a steer.
  const messageId =
    first?.messageId ??
    (prompts.some((item) => item.messageId === origin.userMessageId)
      ? undefined
      : origin.userMessageId);

  let hasProof = false;
  for (const message of projection.messages) {
    if (message.id !== messageId || message.threadId !== threadId) continue;
    if (
      message.role !== "user" ||
      message.scheduledTaskId !== input.taskId ||
      (message.runId !== null && message.runId !== origin.id)
    ) {
      return false;
    }
    hasProof = true;
  }
  for (const item of prompts) {
    if (item.messageId !== messageId) continue;
    if (item.scheduledTaskId !== input.taskId) {
      return false;
    }
    hasProof = true;
  }
  return hasProof;
}

export function resolveAlmanacRunMatch(input: {
  readonly taskId: ScheduledTaskId;
  readonly run: ScheduledTaskRunSummary | null;
  readonly projection: OrchestrationV2ThreadProjection | null;
}): AlmanacVerifiedRun | null {
  const { taskId, run, projection } = input;
  if (run === null || run.taskId !== taskId || projection === null) return null;
  if (projection.thread.id !== run.threadId || projection.thread.deletedAt !== null) return null;

  const projectionRun = projection.runs.find(
    (candidate) => candidate.id === run.runId && candidate.threadId === run.threadId,
  );
  if (!projectionRun || projectionRun.status === "rolled_back") return null;

  // Exclude inherited and cross-thread rows before checking ownership or collecting evidence.
  const ownRows = sortRowsChronologically(
    projection.visibleTurnItems.filter(
      (row) =>
        row.visibility === "local" &&
        row.sourceThreadId === run.threadId &&
        row.item.threadId === run.threadId &&
        row.item.runId === run.runId,
    ),
  );

  if (
    !hasScheduledTaskOwnership({ projection, taskId, threadId: run.threadId, run: projectionRun })
  ) {
    return null;
  }

  return {
    taskId,
    threadId: run.threadId,
    runId: run.runId,
    run: projectionRun,
    ownRows,
  };
}

function findMatchingApprovalRequest(
  runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>,
  item: AlmanacApprovalItem,
): (OrchestrationV2RuntimeRequest & { readonly kind: ProviderRequestKind }) | null {
  for (const request of runtimeRequests) {
    if (request.id !== item.requestId) continue;
    if (!isApprovalRuntimeRequest(request) || request.kind !== item.requestKind) return null;
    if (item.nodeId !== null && request.nodeId !== item.nodeId) return null;
    return request;
  }
  return null;
}

function currentAttemptRows(
  projection: OrchestrationV2ThreadProjection,
  { run, ownRows }: AlmanacVerifiedRun,
  requireMatch = false,
) {
  if (!run.activeAttemptId) return ownRows;
  const resolve = createTurnAttemptResolver(projection);
  return ownRows.filter(({ item }) => {
    const attempt = resolve(item);
    return attempt === undefined ? !requireMatch : attempt.id === run.activeAttemptId;
  });
}

export function selectAlmanacRunApproval(input: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly verifiedRun: AlmanacVerifiedRun;
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly threadLive: boolean;
  readonly grantKnown: boolean;
  readonly canRead: boolean;
  readonly canOperate: boolean;
  readonly drafting: boolean;
  readonly lockedKeys: ReadonlySet<string>;
}): AlmanacApprovalDescriptor | null {
  const { projection, verifiedRun } = input;
  // A restart can leave both requests pending and reuse the native command id.
  const restarted = projection.attempts.some(
    (attempt) =>
      attempt.runId === verifiedRun.runId && attempt.id !== verifiedRun.run.activeAttemptId,
  );
  const rows = currentAttemptRows(projection, verifiedRun, restarted);
  const latestItemByRequestId = new Map<RuntimeRequestId, AlmanacApprovalItem>();
  for (const row of rows) {
    if (row.item.type !== "approval_request") continue;
    latestItemByRequestId.set(row.item.requestId, row.item);
  }

  let selectedItem: AlmanacApprovalItem | null = null;
  let selectedRequest:
    | (OrchestrationV2RuntimeRequest & { readonly kind: ProviderRequestKind })
    | null = null;
  for (const item of latestItemByRequestId.values()) {
    const request = findMatchingApprovalRequest(projection.runtimeRequests, item);
    if (!request || request.status !== "pending") continue;
    selectedItem = item;
    selectedRequest = request;
    break;
  }
  if (!selectedItem || !selectedRequest) return null;

  const background = approvalBackground(
    {
      visibleTurnItems: rows,
      runtimeRequests: projection.runtimeRequests,
      providerSessions: projection.providerSessions,
    },
    selectedRequest.id,
  );
  const command = selectedRequest.kind === "command" ? background.command : null;
  const key = almanacApprovalDecisionKey(
    input.environmentId,
    verifiedRun.threadId,
    selectedRequest.id,
  );

  let blockReason: AlmanacApprovalDescriptor["blockReason"] = null;
  if (!input.connected) {
    blockReason = "offline";
  } else if (!input.grantKnown || !input.canRead || !input.canOperate) {
    blockReason = "permission_denied";
  } else if (!input.threadLive) {
    blockReason = "thread_not_live";
  } else if (input.lockedKeys.has(key)) {
    blockReason = "already_handled";
  } else if (input.drafting) {
    blockReason = "drafting";
  } else if (
    selectedRequest.responseCapability.type !== "live" ||
    selectedItem.fullAccessOverride !== undefined ||
    selectedRequest.kind !== "command" ||
    !isSimpleApprovalCommand(command) ||
    !hasSafeSimpleOptions(selectedItem.options)
  ) {
    blockReason = "not_safe_simple";
  }

  return {
    id: selectedRequest.id,
    requestKind: selectedRequest.kind,
    hasCommand: command !== null && command.trim().length > 0,
    detail: formatApprovalDetail({
      requestKind: selectedRequest.kind,
      command,
      prompt: selectedItem.prompt,
      reason: selectedItem.reason,
      appName: selectedItem.appName,
    }),
    at: toIsoString(selectedRequest.createdAt),
    canDecide: blockReason === null,
    blockReason,
  };
}

export function evaluateAlmanacApprovalDecision(input: {
  readonly requestedId: string;
  readonly environmentId: EnvironmentId;
  readonly taskId: ScheduledTaskId;
  readonly run: ScheduledTaskRunSummary | null;
  readonly connected: boolean;
  readonly threadLive: boolean;
  readonly grantKnown: boolean;
  readonly hasReadScope: boolean;
  readonly hasOperateScope: boolean;
  readonly drafting: boolean;
  readonly freshProjection: OrchestrationV2ThreadProjection | null;
  readonly lockedKeys: ReadonlySet<string>;
}):
  | {
      readonly ok: true;
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly approval: AlmanacApprovalDescriptor;
    }
  | { readonly ok: false; readonly reason: AlmanacGuardFailureReason } {
  if (!input.requestedId || input.run === null || input.run.taskId !== input.taskId) {
    return { ok: false, reason: "target_mismatch" };
  }
  if (!input.connected) {
    return { ok: false, reason: "offline" };
  }
  if (!input.grantKnown || !input.hasReadScope || !input.hasOperateScope) {
    return { ok: false, reason: "permission_denied" };
  }
  if (!input.threadLive) {
    return { ok: false, reason: "thread_not_live" };
  }

  const verifiedRun = resolveAlmanacRunMatch({
    taskId: input.taskId,
    run: input.run,
    projection: input.freshProjection,
  });
  if (!verifiedRun || !input.freshProjection) {
    return { ok: false, reason: "ownership_unverified" };
  }

  const key = almanacApprovalDecisionKey(
    input.environmentId,
    verifiedRun.threadId,
    input.requestedId,
  );
  if (input.lockedKeys.has(key)) {
    return { ok: false, reason: "already_handled" };
  }

  const approval = selectAlmanacRunApproval({
    projection: input.freshProjection,
    verifiedRun,
    environmentId: input.environmentId,
    connected: input.connected,
    threadLive: input.threadLive,
    grantKnown: input.grantKnown,
    canRead: input.hasReadScope,
    canOperate: input.hasOperateScope,
    drafting: input.drafting,
    lockedKeys: input.lockedKeys,
  });
  if (!approval || approval.id !== input.requestedId) {
    return { ok: false, reason: "request_mismatch" };
  }
  if (!approval.canDecide) {
    return { ok: false, reason: approval.blockReason ?? "not_safe_simple" };
  }

  return {
    ok: true,
    threadId: verifiedRun.threadId,
    runId: verifiedRun.runId,
    approval,
  };
}

export function evaluateAlmanacStopRequest(input: {
  readonly taskId: ScheduledTaskId;
  readonly run: ScheduledTaskRunSummary | null;
  readonly connected: boolean;
  readonly threadLive: boolean;
  readonly grantKnown: boolean;
  readonly hasReadScope: boolean;
  readonly hasOperateScope: boolean;
  readonly freshProjection: OrchestrationV2ThreadProjection | null;
}):
  | { readonly ok: true; readonly threadId: ThreadId; readonly runId: RunId }
  | { readonly ok: false; readonly reason: AlmanacGuardFailureReason } {
  if (input.run === null || input.run.taskId !== input.taskId) {
    return { ok: false, reason: "target_mismatch" };
  }
  if (!input.connected) {
    return { ok: false, reason: "offline" };
  }
  if (!input.grantKnown || !input.hasReadScope || !input.hasOperateScope) {
    return { ok: false, reason: "permission_denied" };
  }
  if (!input.threadLive) {
    return { ok: false, reason: "thread_not_live" };
  }

  const verifiedRun = resolveAlmanacRunMatch({
    taskId: input.taskId,
    run: input.run,
    projection: input.freshProjection,
  });
  if (!verifiedRun) {
    return { ok: false, reason: "ownership_unverified" };
  }
  if (!isAlmanacRunInterruptible(verifiedRun.run)) {
    return { ok: false, reason: "not_stoppable" };
  }

  return {
    ok: true,
    threadId: verifiedRun.threadId,
    runId: verifiedRun.runId,
  };
}

export function selectAlmanacLatestCommandItem(
  projection: OrchestrationV2ThreadProjection,
  verifiedRun: AlmanacVerifiedRun,
): AlmanacCommandItem | null {
  let latestRunning: AlmanacCommandItem | null = null;
  let latestAny: AlmanacCommandItem | null = null;
  for (const row of currentAttemptRows(projection, verifiedRun)) {
    const item = row.item;
    if (item.type !== "command_execution" || item.toolNonExecutionKind) {
      continue;
    }
    latestAny = item;
    if (item.status === "running" || item.status === "pending") {
      latestRunning = item;
    }
  }
  return latestRunning ?? latestAny;
}

function formatDynamicToolOutput(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    return formatBoundedText(value, MAX_STEP_OUTPUT_CHARS);
  }
  try {
    return formatBoundedText(JSON.stringify(value, null, 2), MAX_STEP_OUTPUT_CHARS);
  } catch {
    return null;
  }
}

function approvalKindTitle(kind: ProviderRequestKind, labels: AlmanacStepLabels): string {
  switch (kind) {
    case "command":
      return labels.approvalCommand;
    case "file-change":
      return labels.approvalFileChange;
    case "file-read":
      return labels.approvalFileRead;
    case "permission":
      return labels.approvalPermission;
    case "mcp-elicitation":
      return labels.approvalMcp;
  }
}

function compactCommandTitle(input: string, title: string | null, fallback: string): string {
  const command = input.replace(/\s+/g, " ").trim();
  return command || title?.trim() || fallback;
}

export function selectAlmanacRunSteps(input: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly verifiedRun: AlmanacVerifiedRun;
  readonly streamedCommand: { readonly itemId: TurnItemId; readonly text: string } | null;
  readonly labels: AlmanacStepLabels;
}): AlmanacEvidence["steps"] {
  const { projection, verifiedRun, streamedCommand, labels } = input;
  const rows = currentAttemptRows(projection, verifiedRun);
  const steps: Array<AlmanacEvidence["steps"][number]> = [];

  for (const row of rows) {
    const item = row.item;
    const at = toIsoString(item.startedAt ?? item.completedAt ?? item.updatedAt);
    const durationMs = durationMsBetween(item.startedAt, item.completedAt);

    switch (item.type) {
      case "command_execution": {
        if (item.toolNonExecutionKind) continue;
        const streamedText =
          streamedCommand !== null && streamedCommand.itemId === item.id
            ? streamedCommand.text
            : "";
        const rawOutput = streamedText.length > 0 ? streamedText : (commandItemOutput(item) ?? "");
        const formatted =
          rawOutput.length > 0
            ? formatHarborCommandOutput(rawOutput, streamedText.length === 0)
            : "";
        const failed =
          item.status === "failed" ||
          (item.status === "completed" &&
            (item.outputIndicatesFailure === true ||
              (item.exitCode !== undefined && item.exitCode !== 0)));
        steps.push({
          title: compactCommandTitle(item.input, item.title, labels.command),
          output: formatted.length > 0 ? formatted : null,
          status: failed ? "failed" : item.status,
          at,
          durationMs,
        });
        break;
      }
      case "file_change": {
        if (item.toolNonExecutionKind) continue;
        const output = item.diffStr ? formatBoundedText(item.diffStr, MAX_STEP_OUTPUT_CHARS) : null;
        steps.push({
          title: item.title?.trim() || item.fileName || labels.fileChange,
          output,
          status: item.status,
          at,
          durationMs,
        });
        break;
      }
      case "file_search": {
        if (item.toolNonExecutionKind) continue;
        const paths = item.results
          ? [...new Set(item.results.map((result) => result.fileName).filter(Boolean))].join("\n")
          : "";
        steps.push({
          title: item.pattern?.trim() || item.title?.trim() || labels.fileSearch,
          output: formatBoundedText(paths, MAX_STEP_OUTPUT_CHARS),
          status: item.status,
          at,
          durationMs,
        });
        break;
      }
      case "web_search": {
        if (item.toolNonExecutionKind) continue;
        const results = item.results
          ? item.results
              .map((result) => result.title?.trim() || result.url?.trim() || "")
              .filter(Boolean)
              .join("\n")
          : "";
        steps.push({
          title:
            item.patterns
              ?.map((pattern) => pattern.trim())
              .filter(Boolean)
              .join(", ") ||
            item.title?.trim() ||
            labels.webSearch,
          output: formatBoundedText(results, MAX_STEP_OUTPUT_CHARS),
          status: item.status,
          at,
          durationMs,
        });
        break;
      }
      case "dynamic_tool": {
        if (item.toolNonExecutionKind) continue;
        steps.push({
          title: item.title?.trim() || item.toolName?.trim() || labels.toolCall,
          output: item.outputOmitted ? null : formatDynamicToolOutput(item.output),
          status: item.status,
          at,
          durationMs,
        });
        break;
      }
      case "approval_request": {
        const request = findMatchingApprovalRequest(projection.runtimeRequests, item);
        const background = approvalBackground(
          {
            visibleTurnItems: rows,
            runtimeRequests: projection.runtimeRequests,
            providerSessions: projection.providerSessions,
          },
          item.requestId,
        );
        const approved =
          request?.status === "resolved" &&
          (request.decision === "accept" ||
            request.decision === "acceptForSession" ||
            request.decision === "acceptAlways");
        const status = request
          ? request.status === "pending"
            ? "waiting"
            : request.status === "resolved"
              ? request.decision === "decline" || request.decision === "cancel"
                ? "stopped"
                : "completed"
              : request.status
          : item.status;
        const detail = formatApprovalDetail({
          requestKind: item.requestKind,
          command: item.requestKind === "command" ? background.command : null,
          prompt: item.prompt,
          reason: item.reason,
          appName: item.appName,
        });
        steps.push({
          approvalId: item.requestId,
          approved,
          title: item.title?.trim() || approvalKindTitle(item.requestKind, labels),
          output: formatBoundedText(detail, MAX_STEP_OUTPUT_CHARS),
          status,
          at: toIsoString(
            (approved ? request.resolvedAt : request?.createdAt) ??
              item.startedAt ??
              item.updatedAt,
          ),
          durationMs,
        });
        break;
      }
      case "subagent": {
        if (item.toolNonExecutionKind) continue;
        const text = item.result?.trim() || item.progress?.trim() || "";
        steps.push({
          title: item.title?.trim() || item.remoteChild?.title?.trim() || labels.subagent,
          output: formatBoundedText(text, MAX_STEP_OUTPUT_CHARS),
          status: item.status,
          at,
          durationMs,
        });
        break;
      }
      case "error": {
        steps.push({
          title: item.title?.trim() || labels.error,
          output: formatBoundedText(item.failure.message, MAX_STEP_OUTPUT_CHARS),
          status: "failed",
          at,
          durationMs,
        });
        break;
      }
      case "run_interrupt_result": {
        steps.push({
          title: item.title?.trim() || labels.stopped,
          output: formatBoundedText(item.message, MAX_STEP_OUTPUT_CHARS),
          status: "stopped",
          at,
          durationMs,
        });
        break;
      }
      default:
        break;
    }
  }

  return steps;
}

export function selectAlmanacRunResult(
  projection: OrchestrationV2ThreadProjection,
  verifiedRun: AlmanacVerifiedRun,
): string | null {
  const { threadId, runId, run, ownRows } = verifiedRun;
  const messageTextById = new Map<string, string>();
  for (const message of projection.messages) {
    if (
      message.threadId !== threadId ||
      message.runId !== runId ||
      message.role !== "assistant" ||
      message.notification ||
      message.workflowScript ||
      message.streaming
    ) {
      continue;
    }
    const text = message.text.trim();
    if (text) messageTextById.set(message.id, text);
  }

  let latestReply: string | null = null;
  for (const row of ownRows) {
    if (row.item.type !== "assistant_message" || row.item.streaming) continue;
    // Bounded projections can withhold the text on either the message record or the turn item.
    const text = messageTextById.get(row.item.messageId) ?? row.item.text.trim();
    if (text) latestReply = text;
  }
  if (latestReply === null) {
    for (const text of messageTextById.values()) {
      latestReply = text;
    }
  }
  if (latestReply !== null) {
    return formatBoundedText(latestReply, MAX_RESULT_CHARS);
  }

  if (run.status === "failed") {
    for (let index = ownRows.length - 1; index >= 0; index -= 1) {
      const item = ownRows[index]!.item;
      if (item.type === "error") {
        return formatBoundedText(item.failure.message, MAX_RESULT_CHARS);
      }
    }
  }
  if (run.status === "interrupted" || run.status === "cancelled") {
    for (let index = ownRows.length - 1; index >= 0; index -= 1) {
      const item = ownRows[index]!.item;
      if (item.type === "run_interrupt_result") {
        return formatBoundedText(item.message, MAX_RESULT_CHARS);
      }
    }
  }
  return null;
}
