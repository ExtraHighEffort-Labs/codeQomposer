import {
  compactionBlocksSteering,
  resolveComposerDispatchMode,
} from "@t3tools/client-runtime/state/composer-dispatch";
import type { EnvironmentThreadShell, ThreadStructure } from "@t3tools/client-runtime/state/models";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  threadSteersDuringCompaction,
  threadSupportsSteering,
} from "@t3tools/client-runtime/state/thread-workflows";
import type {
  MachineHandoff,
  ModelSelection,
  ProviderInstanceId,
  ProviderInteractionMode,
  RunId,
  RuntimeMode,
} from "@t3tools/contracts";

import { deriveCanInterruptRunningThread, derivePhase } from "../../session-logic";
import { toEpochMs } from "../machines/HarborEvidence.logic";
import { summarizeDraftExtras } from "../machines/MachineWorkDeck.logic";
import type { PocketLayout } from "./PocketTypes";

const ACTIVE_INTERRUPTIBLE_STATUSES = new Set(["preparing", "starting", "running"]);
const ACTIVE_OR_QUEUED_STATUSES = new Set(["queued", "preparing", "starting", "running"]);
const COMPOSITION_ENTER_GUARD_MS = 50;

export interface PocketDraftLike {
  readonly prompt: string;
  readonly images: ReadonlyArray<unknown>;
  readonly files: ReadonlyArray<unknown>;
  readonly persistedAttachments: ReadonlyArray<unknown>;
  readonly terminalContexts: ReadonlyArray<unknown>;
  readonly previewAnnotations: ReadonlyArray<unknown>;
  readonly reviewComments: ReadonlyArray<unknown>;
  readonly threadContexts: ReadonlyArray<unknown>;
  readonly environmentContexts: ReadonlyArray<unknown>;
  readonly replyTo: unknown | null;
  readonly modelSelectionByProvider?: Partial<Record<ProviderInstanceId, ModelSelection>>;
  readonly activeProvider: ProviderInstanceId | null;
  readonly modelSelectionExplicit?: boolean;
  readonly runtimeMode: RuntimeMode | null;
  readonly interactionMode: ProviderInteractionMode | null;
}

export type PocketDraftExtraSummary = "none" | "attachments" | "context" | "mixed";

export interface PocketDraftClassification {
  readonly attachmentCount: number;
  readonly contextCount: number;
  readonly hasRichExtras: boolean;
  readonly isSlashCommand: boolean;
  readonly hasProviderOverride: boolean;
  readonly hasModelOverride: boolean;
  readonly hasModeOverride: boolean;
  readonly hasComplexDraft: boolean;
  readonly extraSummary: PocketDraftExtraSummary;
}

export type PocketPendingKind = "approval" | "question" | null;

export type PocketBlockedReason =
  | "offline"
  | "read_only"
  | "permission_unknown"
  | "pending_approval"
  | "pending_question"
  | "loading_thread"
  | "complex_draft"
  | "slash_command"
  | "provider_override"
  | "model_override"
  | "mode_override"
  | "empty"
  | null;

export type PocketComposerActionKind =
  | "blocked_pending"
  | "open_chat"
  | "send"
  | "steer"
  | "queue"
  | "disabled";

export type PocketDraftLabelKind =
  | { readonly kind: "none" }
  | { readonly kind: "read_only" }
  | { readonly kind: "offline_draft" }
  | { readonly kind: "offline" }
  | { readonly kind: "received_exact"; readonly sourceLabel: string }
  | { readonly kind: "received_edited"; readonly sourceLabel: string }
  | { readonly kind: "tablet_draft" }
  | { readonly kind: "desktop_draft" };

export type PocketComposerProjection = Pick<
  ThreadStructure,
  | "runs"
  | "messages"
  | "providerThreads"
  | "providerSessions"
  | "runtimeRequests"
  | "turnItems"
  | "visibleTurnItems"
> & {
  readonly thread: Pick<
    ThreadStructure["thread"],
    "id" | "activeProviderThreadId" | "runtimeMode" | "interactionMode" | "modelSelection"
  >;
};

export interface PocketComposerState {
  readonly canEdit: boolean;
  readonly hasDraft: boolean;
  readonly pendingKind: PocketPendingKind;
  readonly pendingSinceMs: number | null;
  readonly activeRunId: RunId | null;
  readonly activeRunStartedAtMs: number | null;
  readonly isRunning: boolean;
  readonly canSteer: boolean;
  readonly canInterrupt: boolean;
  readonly dispatchMode: "auto" | "steer" | "queue";
  readonly blockedReason: PocketBlockedReason;
  readonly actionKind: PocketComposerActionKind;
  readonly classification: PocketDraftClassification;
}

function stableValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((entry, index) => stableValuesEqual(entry, right[index]));
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined);
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key) =>
      Object.hasOwn(rightRecord, key) && stableValuesEqual(leftRecord[key], rightRecord[key]),
  );
}

function modelSelectionsEqual(left: ModelSelection, right: ModelSelection): boolean {
  return (
    left.instanceId === right.instanceId &&
    left.model === right.model &&
    stableValuesEqual(left.options ?? null, right.options ?? null)
  );
}

export function classifyPocketDraft(input: {
  readonly draft: PocketDraftLike;
  readonly threadProviderInstanceId: ProviderInstanceId;
  readonly threadModelSelection: ModelSelection;
  readonly threadRuntimeMode: RuntimeMode;
  readonly threadInteractionMode: ProviderInteractionMode;
}): PocketDraftClassification {
  const { draft } = input;
  const extras = summarizeDraftExtras(draft);
  const contextCount = extras.totalExtras - extras.attachmentCount;
  const hasRichExtras = extras.totalExtras > 0;
  const isSlashCommand = draft.prompt.trimStart().startsWith("/");
  const hasProviderOverride =
    draft.activeProvider !== null && draft.activeProvider !== input.threadProviderInstanceId;
  const selectedModel =
    draft.modelSelectionByProvider?.[draft.activeProvider ?? input.threadProviderInstanceId];
  const hasModelOverride =
    draft.modelSelectionExplicit === true &&
    selectedModel !== undefined &&
    !modelSelectionsEqual(selectedModel, input.threadModelSelection);
  const hasModeOverride =
    (draft.runtimeMode !== null && draft.runtimeMode !== input.threadRuntimeMode) ||
    (draft.interactionMode !== null && draft.interactionMode !== input.threadInteractionMode);
  const extraSummary: PocketDraftExtraSummary =
    extras.attachmentCount > 0 && contextCount > 0
      ? "mixed"
      : extras.attachmentCount > 0
        ? "attachments"
        : contextCount > 0
          ? "context"
          : "none";
  return {
    attachmentCount: extras.attachmentCount,
    contextCount,
    hasRichExtras,
    isSlashCommand,
    hasProviderOverride,
    hasModelOverride,
    hasModeOverride,
    hasComplexDraft:
      hasRichExtras || isSlashCommand || hasProviderOverride || hasModelOverride || hasModeOverride,
    extraSummary,
  };
}

function resolvePendingStatus(input: {
  readonly thread: Pick<
    EnvironmentThreadShell,
    "id" | "hasPendingApprovals" | "hasPendingUserInput" | "pendingUserInputAt"
  >;
  readonly projection: PocketComposerProjection | null;
  readonly approvalAtMs: number | null;
  readonly hasEvidenceApproval: boolean;
}): { readonly kind: PocketPendingKind; readonly sinceMs: number | null } {
  const matching =
    input.projection !== null && input.projection.thread.id === input.thread.id
      ? input.projection
      : null;
  const pending = matching ? derivePendingThreadRequests(matching) : null;
  const hasApproval =
    (pending !== null && pending.approvals.length > 0) ||
    input.thread.hasPendingApprovals ||
    input.hasEvidenceApproval;
  if (hasApproval) {
    const earliestRequestMs =
      pending?.approvals.reduce<number | null>((earliest, entry) => {
        const ms = toEpochMs(entry.createdAt);
        if (ms === null) return earliest;
        return earliest === null ? ms : Math.min(earliest, ms);
      }, null) ?? null;
    return { kind: "approval", sinceMs: earliestRequestMs ?? input.approvalAtMs };
  }
  const hasQuestion =
    (pending !== null && pending.userInputs.length > 0) || input.thread.hasPendingUserInput;
  if (hasQuestion) {
    const earliestQuestionMs =
      pending?.userInputs.reduce<number | null>((earliest, entry) => {
        const ms = toEpochMs(entry.createdAt);
        if (ms === null) return earliest;
        return earliest === null ? ms : Math.min(earliest, ms);
      }, null) ?? null;
    return {
      kind: "question",
      sinceMs: earliestQuestionMs ?? toEpochMs(input.thread.pendingUserInputAt),
    };
  }
  return { kind: null, sinceMs: null };
}

export function resolvePocketActiveRun(input: {
  readonly thread: Pick<EnvironmentThreadShell, "id" | "runtime">;
  readonly projection: PocketComposerProjection | null;
  readonly pendingKind: PocketPendingKind;
}): { readonly runId: RunId | null; readonly startedAtMs: number | null } {
  const matching =
    input.projection !== null && input.projection.thread.id === input.thread.id
      ? input.projection
      : null;
  if (matching !== null) {
    const interruptible = matching.runs.findLast((run) =>
      ACTIVE_INTERRUPTIBLE_STATUSES.has(run.status),
    );
    if (interruptible !== undefined) {
      return {
        runId: interruptible.id,
        startedAtMs: toEpochMs(interruptible.startedAt ?? interruptible.requestedAt),
      };
    }
    if (input.pendingKind !== null) {
      const waiting = matching.runs.findLast((run) => run.status === "waiting");
      if (waiting !== undefined) {
        return {
          runId: waiting.id,
          startedAtMs: toEpochMs(waiting.startedAt ?? waiting.requestedAt),
        };
      }
    }
    return { runId: null, startedAtMs: null };
  }
  if (deriveCanInterruptRunningThread(true, input.thread.runtime)) {
    return {
      runId: input.thread.runtime?.activeRunId ?? null,
      startedAtMs: toEpochMs(input.thread.runtime?.updatedAt ?? null),
    };
  }
  return { runId: null, startedAtMs: null };
}

function canSteerPocketProjection(
  projection: PocketComposerProjection | null,
  activeRunId: RunId | null,
): boolean {
  if (projection === null || activeRunId === null) return false;
  const workflowProjection = projection as Parameters<typeof threadSupportsSteering>[0];
  if (!threadSupportsSteering(workflowProjection)) return false;
  const compactionRunning = projection.visibleTurnItems.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId !== null &&
      item.runId === activeRunId &&
      item.status === "running",
  );
  const run = projection.runs.find((candidate) => candidate.id === activeRunId);
  return !compactionBlocksSteering({
    compactCommandIsActive: false,
    compactionRunning,
    steersDuringCompaction: threadSteersDuringCompaction(workflowProjection),
    run,
    messages: projection.messages,
  });
}

export function evaluatePocketComposerState(input: {
  readonly connected: boolean;
  readonly grantKnown: boolean;
  readonly canOperate: boolean;
  readonly thread: Pick<
    EnvironmentThreadShell,
    | "id"
    | "providerInstanceId"
    | "modelSelection"
    | "runtimeMode"
    | "interactionMode"
    | "runtime"
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "pendingUserInputAt"
  >;
  readonly projection: PocketComposerProjection | null;
  readonly hasEvidenceApproval: boolean;
  readonly approvalAtMs: number | null;
  readonly draft: PocketDraftLike;
  readonly followUpBehavior: "queue" | "steer";
  readonly sending: boolean;
  readonly stopping: boolean;
}): PocketComposerState {
  const matching =
    input.projection !== null && input.projection.thread.id === input.thread.id
      ? input.projection
      : null;
  const canEdit = !input.grantKnown || input.canOperate;
  const classification = classifyPocketDraft({
    draft: input.draft,
    threadProviderInstanceId: input.thread.providerInstanceId,
    threadModelSelection: matching?.thread.modelSelection ?? input.thread.modelSelection,
    threadRuntimeMode: matching?.thread.runtimeMode ?? input.thread.runtimeMode,
    threadInteractionMode: matching?.thread.interactionMode ?? input.thread.interactionMode,
  });
  const hasDraft = input.draft.prompt.trim().length > 0 || classification.hasRichExtras;
  const pending = resolvePendingStatus({
    thread: input.thread,
    projection: matching,
    approvalAtMs: input.approvalAtMs,
    hasEvidenceApproval: input.hasEvidenceApproval,
  });
  const activeRun = resolvePocketActiveRun({
    thread: input.thread,
    projection: matching,
    pendingKind: pending.kind,
  });
  const phase = derivePhase(input.thread.runtime);
  const isRunning =
    pending.kind === null &&
    (matching !== null
      ? activeRun.runId !== null ||
        matching.runs.some((run) => ACTIVE_OR_QUEUED_STATUSES.has(run.status))
      : phase === "connecting" || phase === "running");
  const canSteer = isRunning && canSteerPocketProjection(matching, activeRun.runId);
  const canInterrupt =
    input.connected &&
    input.grantKnown &&
    input.canOperate &&
    activeRun.runId !== null &&
    !input.stopping;

  const dispatchMode: "auto" | "steer" | "queue" = !isRunning
    ? "auto"
    : resolveComposerDispatchMode({
          running: true,
          alternateModifier: false,
          activeTurnDefault: input.followUpBehavior,
          canSteer,
        }) === "queue"
      ? "queue"
      : "steer";

  let blockedReason: PocketBlockedReason = null;
  let actionKind: PocketComposerActionKind = "disabled";

  if (pending.kind !== null) {
    blockedReason = pending.kind === "approval" ? "pending_approval" : "pending_question";
    actionKind = "blocked_pending";
  } else if (classification.hasRichExtras) {
    blockedReason = "complex_draft";
    actionKind = "open_chat";
  } else if (classification.isSlashCommand) {
    blockedReason = "slash_command";
    actionKind = "open_chat";
  } else if (classification.hasProviderOverride) {
    blockedReason = "provider_override";
    actionKind = "open_chat";
  } else if (classification.hasModelOverride) {
    blockedReason = "model_override";
    actionKind = "open_chat";
  } else if (classification.hasModeOverride) {
    blockedReason = "mode_override";
    actionKind = "open_chat";
  } else if (!input.connected) {
    blockedReason = "offline";
    actionKind = "disabled";
  } else if (!input.grantKnown) {
    blockedReason = "permission_unknown";
    actionKind = "disabled";
  } else if (!input.canOperate) {
    blockedReason = "read_only";
    actionKind = "disabled";
  } else if (matching === null) {
    blockedReason = "loading_thread";
    actionKind = "disabled";
  } else if (input.draft.prompt.trim().length === 0) {
    blockedReason = "empty";
    actionKind = "disabled";
  } else if (input.sending) {
    blockedReason = null;
    actionKind = "disabled";
  } else {
    blockedReason = null;
    actionKind = dispatchMode === "auto" ? "send" : dispatchMode;
  }

  return {
    canEdit,
    hasDraft,
    pendingKind: pending.kind,
    pendingSinceMs: pending.sinceMs,
    activeRunId: activeRun.runId,
    activeRunStartedAtMs: activeRun.startedAtMs,
    isRunning,
    canSteer,
    canInterrupt,
    dispatchMode,
    blockedReason,
    actionKind,
    classification,
  };
}

export function resolvePocketDraftLabel(input: {
  readonly layout: PocketLayout;
  readonly hasDraft: boolean;
  readonly draftText: string;
  readonly arrival: Pick<MachineHandoff, "draft" | "sourceLabel"> | null;
  readonly connected: boolean;
  readonly readOnly: boolean;
}): PocketDraftLabelKind {
  if (input.readOnly) return { kind: "read_only" };
  if (!input.connected) {
    return input.hasDraft ? { kind: "offline_draft" } : { kind: "offline" };
  }
  const incomingDraft = input.arrival?.draft ?? null;
  if (
    input.arrival !== null &&
    incomingDraft !== null &&
    incomingDraft.length > 0 &&
    input.draftText.includes(incomingDraft)
  ) {
    return input.draftText === incomingDraft
      ? { kind: "received_exact", sourceLabel: input.arrival.sourceLabel }
      : { kind: "received_edited", sourceLabel: input.arrival.sourceLabel };
  }
  if (!input.hasDraft) return { kind: "none" };
  if (input.layout === "tablet") return { kind: "tablet_draft" };
  if (input.layout === "desktop") return { kind: "desktop_draft" };
  return { kind: "none" };
}

export function formatPocketElapsedMinutes(sinceMs: number | null, nowMs: number): number | null {
  if (sinceMs === null || !Number.isFinite(sinceMs) || sinceMs <= 0) return null;
  if (!Number.isFinite(nowMs) || nowMs < sinceMs) return null;
  return Math.floor((nowMs - sinceMs) / 60_000);
}

export function shouldSubmitPocketComposerKey(
  event: {
    readonly key: string;
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly shiftKey: boolean;
    readonly altKey: boolean;
    readonly isComposing: boolean;
    readonly keyCode: number;
    readonly timeStamp: number;
  },
  lastCompositionEndAt: number | null,
): boolean {
  if (event.key !== "Enter") return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  if (event.shiftKey || event.altKey) return false;
  if (event.isComposing || event.keyCode === 229) return false;
  if (
    lastCompositionEndAt !== null &&
    Math.abs(event.timeStamp - lastCompositionEndAt) < COMPOSITION_ENTER_GUARD_MS
  ) {
    return false;
  }
  return true;
}
