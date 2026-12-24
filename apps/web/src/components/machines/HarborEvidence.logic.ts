import type {
  EnvironmentThreadShell,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { KnownTerminalSession } from "@t3tools/client-runtime/state/terminal";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import {
  derivePendingThreadRequests,
  type ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type EnvironmentId,
  type OrchestrationV2ThreadProjection,
  type ProviderApprovalOption,
  type ServerProvider,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import { terminalOutputPlainText } from "@t3tools/shared/terminalOutput";
import * as DateTime from "effect/DateTime";

import {
  brandProviderInstanceEntries,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { approvalBackground } from "../sidebar/InboxApproval.logic";
import { decisionKey } from "../sidebar/InboxHistory.logic";
import type { HarborEvidence, HarborFile } from "./HarborTypes";
import {
  formatTerminalTail,
  resolveDeckTargetRun,
  selectDeckChangedFiles,
  selectDeckCommandSource,
  type DeckChangedFile,
  type DeckCommandItem,
  type DeckFileChangeItem,
} from "./MachineWorkDeck.logic";
import { normalizeWorkspaceFilePath } from "./MachineWorkspace.logic";

const MAX_SIMPLE_APPROVAL_COMMAND_LENGTH = 56;
const PRINTABLE_ASCII_PATTERN = /^[ -~]+$/;
const TERMINAL_COMMAND_ID_PREFIX = "terminal:";

export interface HarborApprovalDescriptor {
  readonly id: ThreadPendingApproval["requestId"];
  readonly requestKind: ThreadPendingApproval["requestKind"];
  readonly hasCommand: boolean;
  readonly detail: string;
  readonly atMs: number | null;
  readonly canDecide: boolean;
}

export interface HarborEvidenceSnapshot {
  readonly scopeKey: string;
  readonly sequence: number;
  readonly agent: string;
  readonly lastFile: HarborFile | null;
  readonly messages: HarborEvidence["messages"];
  readonly command: HarborEvidence["command"];
  readonly approval: HarborEvidence["approval"];
}

export function harborThreadScopeKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return JSON.stringify([environmentId, threadId]);
}

export function harborApprovalDecisionKey(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: string,
): string {
  return decisionKey({ environmentId, threadId }, requestId as ThreadPendingApproval["requestId"]);
}

export function terminalCommandId(terminalId: string): string {
  return `${TERMINAL_COMMAND_ID_PREFIX}${terminalId}`;
}

export function toEpochMs(value: DateTime.Utc | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const ms = typeof value === "string" ? Date.parse(value) : DateTime.toEpochMillis(value);
  return Number.isFinite(ms) ? ms : null;
}

export function resolveHarborAgentName(input: {
  readonly thread: Pick<EnvironmentThreadShell, "providerInstanceId" | "latestRun" | "runtime">;
  readonly projection: Pick<OrchestrationV2ThreadProjection, "runs"> | null;
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly settings: Pick<ServerSettings, "providerInstances"> | null | undefined;
}): string {
  const targetRunId = resolveDeckTargetRun(input.thread, input.projection);
  const targetRun = input.projection?.runs.find((run) => run.id === targetRunId) ?? null;
  const providerInstanceId = targetRun?.providerInstanceId ?? input.thread.providerInstanceId;
  const entries = deriveProviderInstanceEntries(input.providers ?? []).filter(
    (candidate) => candidate.instanceId === providerInstanceId,
  );
  const providerEntry = (
    input.settings ? brandProviderInstanceEntries(entries, input.settings) : entries
  )[0];
  const driverKind = providerEntry?.driverKind ?? ProviderDriverKind.make(providerInstanceId);
  return (
    providerEntry?.displayName ??
    PROVIDER_DISPLAY_NAMES[driverKind] ??
    input.thread.runtime?.providerName ??
    providerInstanceId
  );
}

function normalizeHarborFilePath(
  rawPath: string | undefined,
  cwd: string,
  workspaceRoot: string,
): string | null {
  if (!rawPath) return null;
  return (
    normalizeWorkspaceFilePath(rawPath, cwd) ?? normalizeWorkspaceFilePath(rawPath, workspaceRoot)
  );
}

function pickEditFilePath(
  item: Pick<DeckFileChangeItem, "changes" | "fileName">,
  cwd: string,
  workspaceRoot: string,
): string | null {
  if (item.changes?.length) {
    for (let index = item.changes.length - 1; index >= 0; index -= 1) {
      const normalized = normalizeHarborFilePath(item.changes[index]?.path, cwd, workspaceRoot);
      if (normalized !== null) return normalized;
    }
  }
  return normalizeHarborFilePath(item.fileName, cwd, workspaceRoot);
}

export function selectHarborLastFile(input: {
  readonly threadId: ThreadId;
  readonly activityEdits: ReadonlyArray<DeckFileChangeItem>;
  readonly checkpointFiles: ReadonlyArray<DeckChangedFile>;
  readonly visibleTurnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>;
  readonly cwd: string;
  readonly workspaceRoot: string;
}): HarborFile | null {
  for (let index = input.activityEdits.length - 1; index >= 0; index -= 1) {
    const edit = input.activityEdits[index]!;
    if (edit.status !== "running") continue;
    const path = pickEditFilePath(edit, input.cwd, input.workspaceRoot);
    if (path !== null) return { path, line: null };
  }

  for (let index = input.activityEdits.length - 1; index >= 0; index -= 1) {
    const path = pickEditFilePath(input.activityEdits[index]!, input.cwd, input.workspaceRoot);
    if (path !== null) return { path, line: null };
  }

  for (let index = input.visibleTurnItems.length - 1; index >= 0; index -= 1) {
    const entry = input.visibleTurnItems[index]!;
    if (
      entry.visibility !== "local" ||
      entry.sourceThreadId !== input.threadId ||
      entry.item.threadId !== input.threadId ||
      entry.item.type !== "file_change" ||
      entry.item.toolNonExecutionKind
    ) {
      continue;
    }
    const path = pickEditFilePath(entry.item, input.cwd, input.workspaceRoot);
    if (path !== null) return { path, line: null };
  }

  for (let index = input.checkpointFiles.length - 1; index >= 0; index -= 1) {
    const path = normalizeHarborFilePath(
      input.checkpointFiles[index]?.path,
      input.cwd,
      input.workspaceRoot,
    );
    if (path !== null) return { path, line: null };
  }

  return null;
}

export function selectHarborAssistantMessages(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "visibleTurnItems">,
  threadId: ThreadId,
  sinceMs: number,
): HarborEvidence["messages"] {
  if (!Number.isFinite(sinceMs)) return [];
  const byId = new Map<
    string,
    { readonly id: string; readonly atMs: number; readonly text: string }
  >();

  for (const message of projection.messages) {
    if (
      message.threadId !== threadId ||
      message.role !== "assistant" ||
      message.notification ||
      message.workflowScript
    ) {
      continue;
    }
    const text = message.text.trim();
    if (!text) continue;
    const createdAtMs = toEpochMs(message.createdAt);
    const updatedAtMs = toEpochMs(message.updatedAt);
    const atMs =
      createdAtMs !== null && updatedAtMs !== null
        ? Math.max(createdAtMs, updatedAtMs)
        : (updatedAtMs ?? createdAtMs);
    if (atMs === null || atMs < sinceMs) continue;
    byId.set(message.id, { id: message.id, atMs, text });
  }

  // Bounded projections can retain a reply's text only on its timeline turn item.
  for (const entry of projection.visibleTurnItems) {
    const item = entry.item;
    if (
      entry.visibility !== "local" ||
      entry.sourceThreadId !== threadId ||
      item.threadId !== threadId ||
      item.type !== "assistant_message"
    ) {
      continue;
    }
    if (byId.has(item.messageId)) continue;
    const text = item.text.trim();
    if (!text) continue;
    const atMs = toEpochMs(item.updatedAt ?? item.startedAt);
    if (atMs === null || atMs < sinceMs) continue;
    byId.set(item.messageId, { id: item.messageId, atMs, text });
  }

  return [...byId.values()].toSorted((left, right) => left.atMs - right.atMs);
}

export function formatHarborCommandOutput(rawOutput: string, normalize: boolean): string {
  const tail = formatTerminalTail(rawOutput, { normalize });
  return tail.length > 0 ? terminalOutputPlainText(tail) : "";
}

export function commandItemTimestampMs(item: DeckCommandItem): number | null {
  if (item.status === "running" || item.status === "pending") {
    return toEpochMs(item.startedAt ?? item.updatedAt);
  }
  return toEpochMs(item.completedAt ?? item.updatedAt ?? item.startedAt);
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

function formatApprovalDetail(input: {
  readonly approval: ThreadPendingApproval;
  readonly command: string | null;
}): string {
  const parts: string[] = [];
  const pushUnique = (value: string | undefined | null) => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    if (!parts.includes(trimmed)) parts.push(trimmed);
  };
  if (input.approval.requestKind === "command") {
    pushUnique(input.command);
  }
  pushUnique(input.approval.detail);
  pushUnique(input.approval.reason);
  if (parts.length === 0) pushUnique(input.approval.appName);
  return parts.join("\n");
}

export function selectHarborPendingApproval(input: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly pendingRuntimeRequest: EnvironmentThreadShell["source"]["pendingRuntimeRequest"];
  readonly connected: boolean;
  readonly threadLive: boolean;
  readonly scopeMatches: boolean;
  readonly grantKnown: boolean;
  readonly canOperate: boolean;
  readonly drafting: boolean;
  readonly lockedKeys: ReadonlySet<string>;
}): HarborApprovalDescriptor | null {
  const requests = derivePendingThreadRequests(input.projection);
  if (requests.approvals.length === 0) return null;

  const preferred =
    input.pendingRuntimeRequest !== null &&
    input.pendingRuntimeRequest.kind !== "user_input" &&
    input.pendingRuntimeRequest.kind !== "auth_refresh"
      ? requests.approvals.find(
          (candidate) =>
            candidate.requestId === input.pendingRuntimeRequest!.id &&
            candidate.requestKind === input.pendingRuntimeRequest!.kind,
        )
      : undefined;
  const approval = preferred ?? requests.approvals[0]!;
  const background = approvalBackground(input.projection, approval.requestId);
  const command = approval.requestKind === "command" ? background.command : null;
  const key = harborApprovalDecisionKey(input.environmentId, input.threadId, approval.requestId);

  const canDecide =
    input.connected &&
    input.threadLive &&
    input.scopeMatches &&
    input.grantKnown &&
    input.canOperate &&
    !input.drafting &&
    !input.lockedKeys.has(key) &&
    approval.responseCapability === "live" &&
    !approval.fullAccessOverride &&
    approval.requestKind === "command" &&
    isSimpleApprovalCommand(command) &&
    hasSafeSimpleOptions(approval.options);

  return {
    id: approval.requestId,
    requestKind: approval.requestKind,
    hasCommand: command !== null && command.trim().length > 0,
    detail: formatApprovalDetail({ approval, command }),
    atMs: toEpochMs(approval.createdAt),
    canDecide,
  };
}

export function canExecuteHarborApprovalDecision(input: {
  readonly requestedId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly refEnvironmentId: EnvironmentId;
  readonly refThreadId: ThreadId;
  readonly connected: boolean;
  readonly threadLive: boolean;
  readonly hasOperateScope: boolean;
  readonly drafting: boolean;
  readonly freshProjection: OrchestrationV2ThreadProjection | null;
  readonly pendingRuntimeRequest: EnvironmentThreadShell["source"]["pendingRuntimeRequest"];
  readonly lockedKeys: ReadonlySet<string>;
}): HarborApprovalDescriptor | null {
  const scopeMatches =
    input.refEnvironmentId === input.environmentId && input.refThreadId === input.threadId;
  if (
    !input.requestedId ||
    !scopeMatches ||
    !input.connected ||
    !input.threadLive ||
    !input.hasOperateScope ||
    input.freshProjection === null ||
    input.freshProjection.thread.id !== input.threadId
  ) {
    return null;
  }

  const descriptor = selectHarborPendingApproval({
    projection: input.freshProjection,
    environmentId: input.environmentId,
    threadId: input.threadId,
    pendingRuntimeRequest: input.pendingRuntimeRequest,
    connected: input.connected,
    threadLive: input.threadLive,
    scopeMatches,
    grantKnown: input.hasOperateScope,
    canOperate: input.hasOperateScope,
    drafting: input.drafting,
    lockedKeys: input.lockedKeys,
  });

  if (!descriptor || descriptor.id !== input.requestedId || !descriptor.canDecide) {
    return null;
  }
  return descriptor;
}

export function isHarborCommandPending(status: DeckCommandItem["status"]): boolean {
  return status === "pending" || status === "waiting";
}

export function selectHarborCommandSource(input: {
  readonly activityCommands: ReadonlyArray<DeckCommandItem>;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly terminalSessions: ReadonlyArray<KnownTerminalSession> | null;
}) {
  const source = selectDeckCommandSource(input);
  return source?.kind === "command" && isHarborCommandPending(source.item.status)
    ? { ...source, tone: "pending" as const }
    : source;
}

export function selectHarborChangedFiles(input: {
  readonly activityEdits: ReadonlyArray<DeckFileChangeItem>;
  readonly checkpointSummaries: ReadonlyArray<ThreadCheckpointSummary>;
  readonly targetRunId: ReturnType<typeof resolveDeckTargetRun>;
}) {
  return selectDeckChangedFiles({
    activityEdits: input.activityEdits,
    checkpointSummaries: input.checkpointSummaries,
    targetRunId: input.targetRunId,
    maxFiles: 12,
  });
}

function sameMessages(
  left: HarborEvidence["messages"],
  right: HarborEvidence["messages"],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (a.id !== b.id || a.atMs !== b.atMs || a.text !== b.text) return false;
  }
  return true;
}

function sameCommand(left: HarborEvidence["command"], right: HarborEvidence["command"]): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.id === right.id &&
    left.title === right.title &&
    left.output === right.output &&
    left.status === right.status &&
    left.finished === right.finished &&
    left.atMs === right.atMs
  );
}

function sameApproval(
  left: HarborEvidence["approval"],
  right: HarborEvidence["approval"],
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.id === right.id &&
    left.title === right.title &&
    left.detail === right.detail &&
    left.atMs === right.atMs &&
    left.canDecide === right.canDecide
  );
}

export function sameHarborSnapshot(
  left: HarborEvidenceSnapshot | null,
  right: HarborEvidenceSnapshot | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.scopeKey === right.scopeKey &&
    left.sequence === right.sequence &&
    left.agent === right.agent &&
    left.lastFile?.path === right.lastFile?.path &&
    left.lastFile?.line === right.lastFile?.line &&
    sameMessages(left.messages, right.messages) &&
    sameCommand(left.command, right.command) &&
    sameApproval(left.approval, right.approval)
  );
}

export function filterMessagesSince(
  messages: HarborEvidence["messages"],
  sinceMs: number,
): HarborEvidence["messages"] {
  if (!Number.isFinite(sinceMs)) return [];
  return messages.every((message) => message.atMs >= sinceMs)
    ? messages
    : messages.filter((message) => message.atMs >= sinceMs);
}
