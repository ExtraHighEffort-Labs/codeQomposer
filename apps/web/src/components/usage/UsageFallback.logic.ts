import type {
  ModelSelection,
  OrchestrationV2ThreadProjection,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderOptionSelection,
  RunId,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { elapsedShare, exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { threadSupportsProviderHandoff } from "@t3tools/client-runtime/state/thread-workflows";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { getAntigravitySendBlockReason } from "../ChatView.logic";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import {
  buildRetryChoice,
  resolveAccountOptions,
  retryChoiceAvailable,
  type RetryAccountOption,
  type RetryAccountReasonCode,
  type RetryAccountStatus,
  type RetryModelOption,
  type RetryModelReasonCode,
} from "../runs/runsAccounts.logic";
import type { RetryChoice, RunItem } from "../runs/types";
import type { ConsoleAccount } from "./consoleView";

export type FallbackMode = "resume" | "wait" | "change";
export type FallbackScope = "run" | "chat";

export type FallbackAccountReasonCode = RetryAccountReasonCode | "handoff_unsupported";
export type FallbackModelReasonCode =
  | RetryModelReasonCode
  | "handoff_unsupported"
  | "antigravity_blocked";

export interface FallbackModelOption extends Omit<RetryModelOption, "reasonCode"> {
  readonly reasonCode: FallbackModelReasonCode;
  readonly blockReason: string | null;
}

export interface FallbackAccountOption extends Omit<RetryAccountOption, "reasonCode" | "models"> {
  readonly reasonCode: FallbackAccountReasonCode;
  readonly models: readonly FallbackModelOption[];
}

export interface FallbackAccountsModel {
  readonly sourceInstanceId: ProviderInstanceId;
  readonly sourceDriver: ProviderDriverKind | null;
  readonly originalEntry: ProviderInstanceEntry | undefined;
  readonly retryBlockedReason: "not_resumable" | "unknown_driver" | null;
  readonly otherDriverCount: number;
  readonly accounts: readonly FallbackAccountOption[];
}

export interface StoppedRunAnchor {
  readonly environmentId: string;
  readonly threadId: string;
  readonly projectId: string;
  readonly runId: RunId | null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly sourceInstanceId: ProviderInstanceId;
}

export interface FallbackPairing {
  readonly key: string;
  readonly account: FallbackAccountOption;
  readonly modelOption: FallbackModelOption;
  readonly choice: RetryChoice;
}

export interface StoppedWindowInfo {
  readonly usedPercent: number | null;
  readonly windowLabel: string | null;
  readonly resetAt: string | null;
  readonly windowDurationMins: number | null;
  readonly elapsed: number | null;
}

export type CountdownParts =
  | { readonly kind: "passed" }
  | { readonly kind: "soon" }
  | { readonly kind: "minutes"; readonly minutes: number }
  | { readonly kind: "hours"; readonly hours: number; readonly minutes: number }
  | { readonly kind: "days"; readonly days: number; readonly hours: number };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export function createStoppedRunAnchor(item: RunItem): StoppedRunAnchor {
  return {
    environmentId: item.shell.environmentId,
    threadId: item.shell.id,
    projectId: item.shell.projectId,
    runId: item.current?.row.result?.runId ?? item.shell.latestRun?.runId ?? null,
    branch: item.shell.branch,
    worktreePath: item.shell.worktreePath,
    sourceInstanceId:
      item.entry?.instanceId ??
      item.current?.row.entry?.instanceId ??
      item.current?.row.run.instanceId ??
      item.shell.modelSelection.instanceId,
  };
}

export function stoppedAnchorKey(anchor: StoppedRunAnchor): string {
  return JSON.stringify([
    anchor.environmentId,
    anchor.threadId,
    anchor.projectId,
    anchor.runId,
    anchor.branch,
    anchor.worktreePath,
    anchor.sourceInstanceId,
  ]);
}

export function sameStoppedAnchor(left: StoppedRunAnchor, right: StoppedRunAnchor): boolean {
  return stoppedAnchorKey(left) === stoppedAnchorKey(right);
}

export function fileBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? filePath;
}

export function resolveFileDiff(
  item: RunItem,
  lastFile: string | null,
): { readonly additions: number; readonly deletions: number } | null {
  if (!lastFile) return null;
  const files = item.current?.row.result?.files;
  if (!files || files.length === 0) return null;
  const base = fileBaseName(lastFile).toLowerCase();
  const matched =
    files.find((file) => file.path === lastFile) ??
    files.find((file) => fileBaseName(file.path).toLowerCase() === base);
  if (!matched || matched.additions === null || matched.deletions === null) return null;
  return { additions: matched.additions, deletions: matched.deletions };
}

export function resolveSavedFileCount(item: RunItem): number | null {
  const result = item.current?.row.result;
  if (!result || !result.filesReported) return null;
  return result.files.length + result.moreFiles;
}

function resolveHandoffSourceInstanceId(
  fallbackSourceId: ProviderInstanceId,
  projection: OrchestrationV2ThreadProjection | null,
): ProviderInstanceId {
  if (!projection) return fallbackSourceId;
  const activeProviderThread = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  return activeProviderThread?.providerInstanceId ?? projection.thread.providerInstanceId;
}

function isAccountSwitchSupported(
  targetEntry: ProviderInstanceEntry,
  sourceInstanceId: ProviderInstanceId,
  entries: readonly ProviderInstanceEntry[],
  projection: OrchestrationV2ThreadProjection | null,
): boolean {
  if (!projection || targetEntry.instanceId === sourceInstanceId) return true;
  const sourceEntry = entries.find((candidate) => candidate.instanceId === sourceInstanceId);
  const sourceGroupKey =
    sourceEntry?.continuationGroupKey ?? sourceEntry?.snapshot.continuation?.groupKey;
  const targetGroupKey =
    targetEntry.continuationGroupKey ?? targetEntry.snapshot.continuation?.groupKey;
  const sameContinuation =
    sourceEntry !== undefined &&
    sourceGroupKey !== undefined &&
    sourceEntry.driverKind === targetEntry.driverKind &&
    sourceGroupKey === targetGroupKey;
  return sameContinuation || threadSupportsProviderHandoff(projection);
}

export function resolveFallbackAccounts(
  item: RunItem,
  entries: readonly ProviderInstanceEntry[],
  projection: OrchestrationV2ThreadProjection | null,
  nowMs: number,
  canResume: boolean,
): FallbackAccountsModel {
  const base = resolveAccountOptions(item, entries, nowMs);
  const handoffSourceId = resolveHandoffSourceInstanceId(base.sourceInstanceId, projection);
  const otherDriverCount =
    base.sourceDriver === null
      ? 0
      : entries.filter((entry) => entry.driverKind !== base.sourceDriver).length;

  const accounts: FallbackAccountOption[] = base.accounts.map((account) => {
    const handoffAllowed = isAccountSwitchSupported(
      account.entry,
      handoffSourceId,
      entries,
      projection,
    );
    const models: FallbackModelOption[] = account.models.map((option) => {
      if (!handoffAllowed) {
        return {
          ...option,
          available: false,
          reasonCode: "handoff_unsupported",
          blockReason: null,
        };
      }
      if (option.available) {
        const antigravityBlock = getAntigravitySendBlockReason(
          account.entry.snapshot,
          option.model.slug,
        );
        if (antigravityBlock !== null) {
          return {
            ...option,
            available: false,
            reasonCode: "antigravity_blocked",
            blockReason: antigravityBlock,
          };
        }
      }
      return {
        ...option,
        available: option.available && canResume,
        blockReason: null,
      };
    });

    const anyModelAvailable = models.some((option) => option.available);
    const selectable = account.selectable && handoffAllowed && canResume && anyModelAvailable;
    let status: RetryAccountStatus = account.status;
    let reasonCode: FallbackAccountReasonCode = account.reasonCode;
    if (!handoffAllowed && account.status !== "disabled" && account.status !== "limited") {
      status = "unavailable";
      reasonCode = "handoff_unsupported";
    } else if (
      handoffAllowed &&
      account.status === "available" &&
      !models.some((option) => option.available) &&
      canResume
    ) {
      status = "unavailable";
      reasonCode = "unhealthy";
    }

    return {
      ...account,
      status,
      reasonCode,
      selectable,
      models,
    };
  });

  return {
    sourceInstanceId: base.sourceInstanceId,
    sourceDriver: base.sourceDriver,
    originalEntry: base.originalEntry,
    retryBlockedReason: base.retryBlockedReason,
    otherDriverCount,
    accounts,
  };
}

export function isFallbackChoiceValid(input: {
  readonly item: RunItem;
  readonly entries: readonly ProviderInstanceEntry[];
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly choice: RetryChoice;
  readonly scope: FallbackScope;
  readonly canResume: boolean;
  readonly canSelect: boolean;
  readonly nowMs: number;
  readonly anchor?: StoppedRunAnchor | null;
}): boolean {
  if (!input.canResume) return false;
  if (input.scope === "chat" && !input.canSelect) return false;
  if (input.anchor && !sameStoppedAnchor(input.anchor, createStoppedRunAnchor(input.item))) {
    return false;
  }
  if (!retryChoiceAvailable(input.item, input.entries, input.choice, input.nowMs)) {
    return false;
  }
  const sourceId = resolveHandoffSourceInstanceId(
    createStoppedRunAnchor(input.item).sourceInstanceId,
    input.projection,
  );
  if (!isAccountSwitchSupported(input.choice.entry, sourceId, input.entries, input.projection)) {
    return false;
  }
  return (
    getAntigravitySendBlockReason(input.choice.entry.snapshot, input.choice.selection.model) ===
    null
  );
}

export function buildFallbackChoice(input: {
  readonly item: RunItem;
  readonly entries: readonly ProviderInstanceEntry[];
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly entry: ProviderInstanceEntry;
  readonly modelSlug?: string;
  readonly currentChoice?: RetryChoice | null;
  readonly canResume: boolean;
  readonly nowMs: number;
}): RetryChoice | null {
  if (!input.canResume) return null;
  const accountsModel = resolveFallbackAccounts(
    input.item,
    input.entries,
    input.projection,
    input.nowMs,
    input.canResume,
  );
  const account = accountsModel.accounts.find(
    (candidate) => candidate.entry.instanceId === input.entry.instanceId,
  );
  if (!account || !account.selectable) return null;

  const preferredSlug =
    input.modelSlug ??
    account.models.find((option) => option.available && option.isOriginalModel)?.model.slug ??
    account.models.find(
      (option) => option.available && option.model.isDefault && !option.model.isCustom,
    )?.model.slug ??
    account.models.find((option) => option.available && !option.model.isCustom)?.model.slug ??
    account.models.find((option) => option.available)?.model.slug;
  if (!preferredSlug) return null;

  const choice = buildRetryChoice(
    input.item,
    input.entries,
    account.entry,
    preferredSlug,
    input.currentChoice,
    input.nowMs,
  );
  if (!choice) return null;
  return isFallbackChoiceValid({
    item: input.item,
    entries: input.entries,
    projection: input.projection,
    choice,
    scope: "run",
    canResume: input.canResume,
    canSelect: true,
    nowMs: input.nowMs,
  })
    ? choice
    : null;
}

function compareAccountRoom(left: FallbackAccountOption, right: FallbackAccountOption): number {
  if (left.hasKnownRoom !== right.hasKnownRoom) return left.hasKnownRoom ? -1 : 1;
  const leftRem = left.remainingPercent ?? -1;
  const rightRem = right.remainingPercent ?? -1;
  if (leftRem !== rightRem) return rightRem - leftRem;
  return left.entry.displayName.localeCompare(right.entry.displayName);
}

export function pickRecommendedChoice(input: {
  readonly item: RunItem;
  readonly entries: readonly ProviderInstanceEntry[];
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly model: FallbackAccountsModel;
  readonly canResume: boolean;
  readonly nowMs: number;
}): { readonly account: FallbackAccountOption; readonly choice: RetryChoice } | null {
  if (!input.canResume || input.model.retryBlockedReason !== null) return null;
  const alternatives = input.model.accounts
    .filter((account) => account.selectable && !account.isOriginal)
    .sort(compareAccountRoom);
  const original = input.model.accounts.find((account) => account.selectable && account.isOriginal);
  const originalModelSlug = input.item.shell.modelSelection.model;

  const candidates: readonly {
    readonly account: FallbackAccountOption;
    readonly modelSlug?: string;
  }[] = [
    ...alternatives
      .filter((account) =>
        account.models.some(
          (option) => option.available && option.model.slug === originalModelSlug,
        ),
      )
      .map((account) => ({ account, modelSlug: originalModelSlug })),
    ...alternatives.map((account) => ({ account })),
    ...(original ? [{ account: original }] : []),
  ];

  for (const candidate of candidates) {
    const choice = buildFallbackChoice({
      item: input.item,
      entries: input.entries,
      projection: input.projection,
      entry: candidate.account.entry,
      ...(candidate.modelSlug !== undefined ? { modelSlug: candidate.modelSlug } : {}),
      canResume: input.canResume,
      nowMs: input.nowMs,
    });
    if (choice) return { account: candidate.account, choice };
  }
  return null;
}

export function pairingKey(instanceId: ProviderInstanceId, modelSlug: string): string {
  return `${instanceId}\u0000${modelSlug}`;
}

export function collectAlternativePairings(input: {
  readonly item: RunItem;
  readonly entries: readonly ProviderInstanceEntry[];
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly model: FallbackAccountsModel;
  readonly excluded: RetryChoice | null;
  readonly activeChoice: RetryChoice | null;
  readonly canResume: boolean;
  readonly nowMs: number;
  readonly maxChips?: number;
}): {
  readonly chips: readonly FallbackPairing[];
  readonly all: readonly FallbackPairing[];
  readonly hasMore: boolean;
} {
  const maxChips = input.maxChips ?? 2;
  if (!input.canResume || input.model.retryBlockedReason !== null) {
    return { chips: [], all: [], hasMore: false };
  }
  const excludedKey = input.excluded
    ? pairingKey(input.excluded.entry.instanceId, input.excluded.selection.model)
    : null;
  const activeKey = input.activeChoice
    ? pairingKey(input.activeChoice.entry.instanceId, input.activeChoice.selection.model)
    : null;

  const firstPerAccount: FallbackPairing[] = [];
  const extras: FallbackPairing[] = [];
  const orderedAccounts = [...input.model.accounts]
    .filter((account) => account.selectable)
    .sort((left, right) => {
      if (left.isOriginal !== right.isOriginal) return left.isOriginal ? 1 : -1;
      return compareAccountRoom(left, right);
    });

  for (const account of orderedAccounts) {
    let addedPrimary = false;
    for (const modelOption of account.models) {
      if (!modelOption.available) continue;
      const key = pairingKey(account.entry.instanceId, modelOption.model.slug);
      if (key === excludedKey) continue;
      const choice = buildFallbackChoice({
        item: input.item,
        entries: input.entries,
        projection: input.projection,
        entry: account.entry,
        modelSlug: modelOption.model.slug,
        currentChoice: input.activeChoice,
        canResume: input.canResume,
        nowMs: input.nowMs,
      });
      if (!choice) continue;
      const pairing: FallbackPairing = { key, account, modelOption, choice };
      if (!addedPrimary) {
        firstPerAccount.push(pairing);
        addedPrimary = true;
      } else {
        extras.push(pairing);
      }
    }
  }

  const all = [...firstPerAccount, ...extras];
  const chips: FallbackPairing[] = [];
  if (activeKey && activeKey !== excludedKey) {
    const activePairing = all.find((candidate) => candidate.key === activeKey);
    if (activePairing) chips.push(activePairing);
  }
  for (const candidate of all) {
    if (chips.length >= maxChips) break;
    if (!chips.some((existing) => existing.key === candidate.key)) {
      chips.push(candidate);
    }
  }

  return { chips, all, hasMore: all.length > chips.length };
}

export function resolveModelDisplayName(
  entry: ProviderInstanceEntry | undefined,
  selection: Pick<ModelSelection, "model">,
  fallback?: string,
): string {
  const matched = entry?.models.find((candidate) => candidate.slug === selection.model);
  if (matched) return getTriggerDisplayModelName(matched, entry?.driverKind);
  return fallback?.trim() || selection.model;
}

export function resolveEffortDisplayLabel(
  entry: ProviderInstanceEntry | undefined,
  modelSlug: string,
  options: readonly ProviderOptionSelection[] | undefined,
): string | null {
  if (!options || options.length === 0) return null;
  const model = entry?.models.find((candidate) => candidate.slug === modelSlug);
  const descriptors = model?.capabilities?.optionDescriptors;
  if (!descriptors || descriptors.length === 0) return null;
  const effortOption =
    options.find(
      (opt) =>
        typeof opt.value === "string" &&
        /effort|reasoning|thinking/i.test(opt.id) &&
        descriptors.some((desc) => desc.id === opt.id && desc.type === "select"),
    ) ?? null;
  if (!effortOption || typeof effortOption.value !== "string") return null;
  const descriptor = descriptors.find((desc) => desc.id === effortOption.id);
  if (!descriptor || descriptor.type !== "select") return null;
  return descriptor.options.find((choice) => choice.id === effortOption.value)?.label ?? null;
}

export function resolveStoppedWindowInfo(input: {
  readonly item: RunItem;
  readonly originalEntry: ProviderInstanceEntry | undefined;
  readonly accounts: readonly ConsoleAccount[];
  readonly nowMs: number;
}): StoppedWindowInfo {
  const { item, originalEntry, accounts, nowMs } = input;
  const modelSlug = item.shell.modelSelection.model;
  const exhausted: ServerProviderUsageWindow | undefined = originalEntry
    ? (exhaustedUsageWindow(originalEntry.snapshot, nowMs, modelSlug) ??
      exhaustedUsageWindow(originalEntry.snapshot, nowMs))
    : undefined;
  const consoleAccount = originalEntry
    ? accounts.find((candidate) => candidate.entry.instanceId === originalEntry.instanceId)
    : undefined;
  const window = exhausted ?? consoleAccount?.primary ?? null;
  const resetAt = item.resetAt ?? item.current?.resetAt ?? window?.resetsAt ?? null;
  const usedPercent =
    window && typeof window.usedPercent === "number" && Number.isFinite(window.usedPercent)
      ? Math.round(Math.max(0, Math.min(100, window.usedPercent)))
      : consoleAccount?.usedPercent !== null && consoleAccount?.usedPercent !== undefined
        ? Math.round(Math.max(0, Math.min(100, consoleAccount.usedPercent)))
        : null;
  const elapsed = window ? elapsedShare(window, nowMs) : null;
  return {
    usedPercent,
    windowLabel: window?.label?.trim() || null,
    resetAt,
    windowDurationMins: window?.windowDurationMins ?? null,
    elapsed,
  };
}

export function resolveAccountPrimaryWindow(
  entry: ProviderInstanceEntry,
  accounts: readonly ConsoleAccount[],
): ServerProviderUsageWindow | null {
  const matched = accounts.find((candidate) => candidate.entry.instanceId === entry.instanceId);
  if (matched?.primary) return matched.primary;
  const limits = entry.snapshot.usageLimits;
  if (!limits || limits.unavailable || limits.windows.length === 0) return null;
  return limits.windows.find((window) => window.kind === "session") ?? limits.windows[0] ?? null;
}

export function buildCountdownParts(
  iso: string | null | undefined,
  nowMs: number,
): CountdownParts | null {
  if (!iso) return null;
  const targetMs = Date.parse(iso.trim());
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return { kind: "passed" };
  if (diffMs < MINUTE_MS) return { kind: "soon" };
  if (diffMs < HOUR_MS) return { kind: "minutes", minutes: Math.floor(diffMs / MINUTE_MS) };
  if (diffMs < DAY_MS) {
    const hours = Math.floor(diffMs / HOUR_MS);
    const minutes = Math.floor((diffMs % HOUR_MS) / MINUTE_MS);
    return { kind: "hours", hours, minutes };
  }
  const days = Math.floor(diffMs / DAY_MS);
  const hours = Math.floor((diffMs % DAY_MS) / HOUR_MS);
  return { kind: "days", days, hours };
}

export function resolveEffectiveSelection(input: {
  readonly item: RunItem;
  readonly entries: readonly ProviderInstanceEntry[];
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly accountsModel: FallbackAccountsModel;
  readonly recommended: {
    readonly account: FallbackAccountOption;
    readonly choice: RetryChoice;
  } | null;
  readonly userChoice: {
    readonly anchor: StoppedRunAnchor;
    readonly mode: FallbackMode;
    readonly choice: RetryChoice | null;
    readonly scope: FallbackScope;
  } | null;
  readonly canResume: boolean;
  readonly canSelect: boolean;
  readonly nowMs: number;
}): {
  readonly mode: FallbackMode;
  readonly choice: RetryChoice | null;
  readonly scope: FallbackScope;
  readonly stale: boolean;
  readonly choiceIneligible: boolean;
  readonly activeAccount: FallbackAccountOption | null;
} {
  const currentAnchor = createStoppedRunAnchor(input.item);
  if (input.userChoice !== null && !sameStoppedAnchor(input.userChoice.anchor, currentAnchor)) {
    return {
      mode: "wait",
      choice: null,
      scope: "run",
      stale: true,
      choiceIneligible: false,
      activeAccount: null,
    };
  }
  if (input.userChoice === null) {
    if (input.recommended) {
      return {
        mode: "resume",
        choice: input.recommended.choice,
        scope: "run",
        stale: false,
        choiceIneligible: false,
        activeAccount: input.recommended.account,
      };
    }
    return {
      mode: "wait",
      choice: null,
      scope: "run",
      stale: false,
      choiceIneligible: false,
      activeAccount: null,
    };
  }
  const scope: FallbackScope =
    input.userChoice.scope === "chat" && input.canSelect ? "chat" : "run";
  if (input.userChoice.mode === "wait") {
    return {
      mode: "wait",
      choice: null,
      scope,
      stale: false,
      choiceIneligible: false,
      activeAccount: null,
    };
  }
  const staged = input.userChoice.choice;
  if (!staged) {
    return {
      mode: input.userChoice.mode,
      choice: null,
      scope,
      stale: false,
      choiceIneligible: false,
      activeAccount: null,
    };
  }
  const valid = isFallbackChoiceValid({
    item: input.item,
    entries: input.entries,
    projection: input.projection,
    choice: staged,
    scope,
    canResume: input.canResume,
    canSelect: input.canSelect,
    nowMs: input.nowMs,
    anchor: currentAnchor,
  });
  const activeAccount =
    input.accountsModel.accounts.find(
      (account) => account.entry.instanceId === staged.entry.instanceId,
    ) ?? null;
  return {
    mode: input.userChoice.mode,
    choice: staged,
    scope,
    stale: false,
    choiceIneligible: !valid,
    activeAccount,
  };
}

export function findConsoleAccount(
  accounts: readonly ConsoleAccount[],
  instanceId: ProviderInstanceId | undefined,
): ConsoleAccount | null {
  if (!instanceId) return null;
  return accounts.find((candidate) => candidate.entry.instanceId === instanceId) ?? null;
}
