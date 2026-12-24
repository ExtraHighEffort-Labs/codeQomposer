import {
  isProviderAvailable,
  type ModelSelection,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderOptionSelection,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import type { RetryChoice, RunItem } from "./types";

export type RetryAccountStatus = "available" | "limited" | "disabled" | "unavailable";

export type RetryAccountReasonCode =
  | "disabled"
  | "not_installed"
  | "unavailable"
  | "unauthenticated"
  | "unhealthy"
  | "spend_cap"
  | "limited"
  | "no_models"
  | "not_resumable"
  | null;

export type RetryModelReasonCode =
  | "limited"
  | "spend_cap"
  | "subprovider_unavailable"
  | "account_unavailable"
  | null;

export interface RetryModelOption {
  readonly model: ServerProviderModel;
  readonly available: boolean;
  readonly isOriginalModel: boolean;
  readonly reasonCode: RetryModelReasonCode;
  readonly resetAt: string | null;
  readonly subProviderError: string | null;
}

export interface RetryAccountOption {
  readonly entry: ProviderInstanceEntry;
  readonly keyTagLetter: string;
  readonly isOriginal: boolean;
  readonly selectable: boolean;
  readonly status: RetryAccountStatus;
  readonly reasonCode: RetryAccountReasonCode;
  readonly resetAt: string | null;
  readonly usedPercent: number | null;
  readonly hasKnownRoom: boolean;
  readonly remainingPercent: number | null;
  readonly planLabel: string | null;
  readonly email: string | null;
  readonly models: readonly RetryModelOption[];
}

export interface RetryAccountsModel {
  readonly sourceInstanceId: ProviderInstanceId;
  readonly sourceDriver: ProviderDriverKind | null;
  readonly originalEntry: ProviderInstanceEntry | undefined;
  readonly retryBlockedReason: "not_resumable" | "unknown_driver" | null;
  readonly accounts: readonly RetryAccountOption[];
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (typeof iso !== "string") return null;
  const trimmed = iso.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function validIsoOrNull(iso: string | null | undefined): string | null {
  if (typeof iso !== "string") return null;
  const trimmed = iso.trim();
  return parseIsoMs(trimmed) === null ? null : trimmed;
}

function isResetVerifiedPassed(iso: string | null | undefined, nowMs: number): boolean {
  const ms = parseIsoMs(iso);
  return ms !== null && ms <= nowMs;
}

function resolveOriginalInstanceId(item: RunItem): ProviderInstanceId {
  return (
    item.entry?.instanceId ??
    item.current?.row.entry?.instanceId ??
    item.current?.row.run.instanceId ??
    item.shell.modelSelection.instanceId
  );
}

function resolveSourceDriver(
  item: RunItem,
  entries: readonly ProviderInstanceEntry[],
  sourceInstanceId: ProviderInstanceId,
): ProviderDriverKind | null {
  return (
    item.entry?.driverKind ??
    item.current?.row.entry?.driverKind ??
    entries.find((candidate) => candidate.instanceId === sourceInstanceId)?.driverKind ??
    null
  );
}

function isItemLimitBlocked(item: RunItem, nowMs: number): boolean {
  if (!item.limited && !item.current?.limited) return false;
  const resets = [item.resetAt, item.current?.resetAt].filter(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  if (resets.length === 0) return true;
  return resets.some((iso) => !isResetVerifiedPassed(iso, nowMs));
}

function latestValidIso(candidates: readonly (string | null | undefined)[]): string | null {
  let bestIso: string | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const candidate of candidates) {
    const valid = validIsoOrNull(candidate);
    if (!valid) continue;
    const ms = Date.parse(valid);
    if (ms > bestMs) {
      bestMs = ms;
      bestIso = valid;
    }
  }
  return bestIso;
}

function isEntryEnabled(entry: ProviderInstanceEntry): boolean {
  return (
    entry.enabled &&
    entry.snapshot.enabled &&
    entry.status !== "disabled" &&
    entry.snapshot.status !== "disabled"
  );
}

function entryHealthBlockReason(entry: ProviderInstanceEntry): RetryAccountReasonCode {
  if (!isEntryEnabled(entry)) return "disabled";
  if (!entry.installed || !entry.snapshot.installed) return "not_installed";
  if (!entry.isAvailable || !isProviderAvailable(entry.snapshot)) return "unavailable";
  if (entry.snapshot.auth.status === "unauthenticated") return "unauthenticated";
  if (!isProviderInstancePickerReady(entry)) return "unhealthy";
  return null;
}

function subProviderUnavailable(
  entry: ProviderInstanceEntry,
  model: ServerProviderModel,
): { readonly reason: string | null } | null {
  const subProviders = entry.snapshot.subProviders;
  if (!subProviders || model.subProvider === undefined) return null;
  const matched = subProviders.find((sp) => sp.name === model.subProvider);
  if (!matched) return { reason: null };
  return matched.unavailableReason !== undefined ? { reason: matched.unavailableReason } : null;
}

function areOptionsValidForModel(
  model: ServerProviderModel,
  options: readonly ProviderOptionSelection[] | undefined,
): boolean {
  if (options === undefined) return true;
  const descriptors = model.capabilities?.optionDescriptors;
  const seen = new Set<string>();
  for (const option of options) {
    const id = typeof option.id === "string" ? option.id.trim() : "";
    if (!id || seen.has(id)) return false;
    seen.add(id);
    if (typeof option.value === "string" && option.value.trim().length === 0) return false;
    if (typeof option.value !== "string" && typeof option.value !== "boolean") return false;
    const descriptor = descriptors?.find((candidate) => candidate.id === id);
    if (!descriptor) return false;
    if (descriptor.type === "boolean" && typeof option.value !== "boolean") return false;
    if (
      descriptor.type === "select" &&
      (typeof option.value !== "string" ||
        !descriptor.options.some((choice) => choice.id === option.value))
    ) {
      return false;
    }
  }
  return true;
}

function compatibleOptionsForModel(
  targetModel: ServerProviderModel,
  sourceOptions: readonly ProviderOptionSelection[] | undefined,
): readonly ProviderOptionSelection[] | undefined {
  if (!sourceOptions || sourceOptions.length === 0) return undefined;
  const descriptors = targetModel.capabilities?.optionDescriptors;
  if (!descriptors?.length) return undefined;
  const seen = new Set<string>();
  const kept: ProviderOptionSelection[] = [];
  for (const option of sourceOptions) {
    const id = option.id.trim();
    if (!id || seen.has(id)) continue;
    const descriptor = descriptors.find((candidate) => candidate.id === id);
    if (!descriptor) continue;
    if (descriptor.type === "boolean" && typeof option.value === "boolean") {
      seen.add(id);
      kept.push({ id, value: option.value });
    } else if (
      descriptor.type === "select" &&
      typeof option.value === "string" &&
      descriptor.options.some((choice) => choice.id === option.value)
    ) {
      seen.add(id);
      kept.push({ id, value: option.value });
    }
  }
  return kept.length > 0 ? kept : undefined;
}

/** Pure eligibility check shared by the chooser UI, parent state, and execution worker on submit. */
export function retryChoiceAvailable(
  item: RunItem,
  entries: readonly ProviderInstanceEntry[],
  choice: RetryChoice,
  nowMs: number = Date.now(),
): boolean {
  if (!item.current || !item.current.canResume) return false;
  if (choice.entry.instanceId !== choice.selection.instanceId) return false;

  const sourceInstanceId = resolveOriginalInstanceId(item);
  const sourceDriver = resolveSourceDriver(item, entries, sourceInstanceId);
  if (!sourceDriver) return false;

  const liveEntry = entries.find((candidate) => candidate.instanceId === choice.entry.instanceId);
  if (!liveEntry) return false;
  if (liveEntry.driverKind !== sourceDriver || choice.entry.driverKind !== sourceDriver) {
    return false;
  }

  if (entryHealthBlockReason(liveEntry) !== null) return false;

  if (liveEntry.instanceId === sourceInstanceId && isItemLimitBlocked(item, nowMs)) {
    return false;
  }

  const model = liveEntry.models.find((candidate) => candidate.slug === choice.selection.model);
  if (!model) return false;
  if (subProviderUnavailable(liveEntry, model) !== null) return false;

  if (liveEntry.snapshot.usageLimits?.zeroSpendCap === true) return false;
  if (exhaustedUsageWindow(liveEntry.snapshot, nowMs, model.slug) !== undefined) return false;

  return areOptionsValidForModel(model, choice.selection.options);
}

function tokenizeDisplayName(entry: ProviderInstanceEntry): readonly string[] {
  const words = entry.displayName.match(/[a-zA-Z0-9]+/g);
  if (words && words.length > 0) return words;
  const fallback = entry.instanceId.match(/[a-zA-Z0-9]+/g);
  return fallback ?? [];
}

/** Picks a short distinguishing key-tag initial per account (e.g. "W"/"M" for "Claude Work"/"Claude Main"). */
export function computeKeyTagLetters(
  entries: readonly ProviderInstanceEntry[],
): ReadonlyMap<ProviderInstanceId, string> {
  const tokenized = entries.map((entry) => ({
    instanceId: entry.instanceId,
    words: tokenizeDisplayName(entry),
  }));
  let sharedPrefix = 0;
  if (tokenized.length > 1) {
    const first = tokenized[0]!.words;
    while (
      sharedPrefix < first.length &&
      tokenized.every(
        (candidate) =>
          candidate.words.length > sharedPrefix + 1 &&
          candidate.words[sharedPrefix]!.toLowerCase() === first[sharedPrefix]!.toLowerCase(),
      )
    ) {
      sharedPrefix += 1;
    }
  }
  const letters = new Map<ProviderInstanceId, string>();
  for (const { instanceId, words } of tokenized) {
    const word = words[sharedPrefix] ?? words[0];
    letters.set(instanceId, word ? word[0]!.toUpperCase() : "?");
  }
  return letters;
}

function reportedMaxUsedPercent(entry: ProviderInstanceEntry): number | null {
  const limits = entry.snapshot.usageLimits;
  if (!limits || limits.unavailable || limits.windows.length === 0) return null;
  let max = 0;
  for (const window of limits.windows) {
    if (typeof window.usedPercent === "number" && Number.isFinite(window.usedPercent)) {
      max = Math.max(max, Math.max(0, Math.min(100, window.usedPercent)));
    }
  }
  return Math.round(max);
}

function clampPercent(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)));
}

function sortModelsForDisplay(
  models: readonly ServerProviderModel[],
  originalModelSlug: string,
): readonly ServerProviderModel[] {
  return [...models].sort((left, right) => {
    const rank = (model: ServerProviderModel) => {
      if (model.slug === originalModelSlug) return 0;
      if (model.isDefault && !model.isCustom) return 1;
      if (!model.isCustom && !model.isLegacy) return 2;
      if (model.isCustom) return 3;
      return 4;
    };
    return rank(left) - rank(right);
  });
}

function pickDefaultEligibleModel(
  account: RetryAccountOption,
  preferredSlugs: readonly (string | undefined)[],
): ServerProviderModel | null {
  for (const slug of preferredSlugs) {
    if (!slug) continue;
    const match = account.models.find((option) => option.model.slug === slug && option.available);
    if (match) return match.model;
  }
  return (
    account.models.find(
      (option) => option.available && option.model.isDefault && !option.model.isCustom,
    )?.model ??
    account.models.find((option) => option.available && !option.model.isCustom)?.model ??
    account.models.find((option) => option.available)?.model ??
    null
  );
}

export function resolveAccountOptions(
  item: RunItem,
  entries: readonly ProviderInstanceEntry[],
  nowMs: number = Date.now(),
): RetryAccountsModel {
  const sourceInstanceId = resolveOriginalInstanceId(item);
  const sourceDriver = resolveSourceDriver(item, entries, sourceInstanceId);
  const originalEntry = entries.find((candidate) => candidate.instanceId === sourceInstanceId);
  const resumable = item.current !== null && item.current.canResume;
  const retryBlockedReason = !sourceDriver ? "unknown_driver" : !resumable ? "not_resumable" : null;

  if (!sourceDriver) {
    return {
      sourceInstanceId,
      sourceDriver: null,
      originalEntry,
      retryBlockedReason,
      accounts: [],
    };
  }

  const sameDriver = entries.filter((candidate) => candidate.driverKind === sourceDriver);
  const ordered = [
    ...sameDriver.filter((candidate) => candidate.instanceId === sourceInstanceId),
    ...sameDriver.filter((candidate) => candidate.instanceId !== sourceInstanceId),
  ];
  const keyTags = computeKeyTagLetters(ordered);
  const originalModelSlug = item.shell.modelSelection.model;
  const itemBlocked = isItemLimitBlocked(item, nowMs);

  const accounts: RetryAccountOption[] = ordered.map((entry) => {
    const isOriginal = entry.instanceId === sourceInstanceId;
    const healthBlock = entryHealthBlockReason(entry);
    const spendCapBlocked = entry.snapshot.usageLimits?.zeroSpendCap === true;
    const originalItemBlocked = isOriginal && itemBlocked;
    const sortedModels = sortModelsForDisplay(entry.models, originalModelSlug);
    const planLabel = entry.snapshot.auth.label?.trim() || null;
    const email = entry.snapshot.auth.email?.trim() || null;

    const modelOptions: RetryModelOption[] = sortedModels.map((model) => {
      const isOriginalModel = model.slug === originalModelSlug;
      if (healthBlock !== null || originalItemBlocked) {
        return {
          model,
          available: false,
          isOriginalModel,
          reasonCode: originalItemBlocked ? "limited" : "account_unavailable",
          resetAt: originalItemBlocked
            ? latestValidIso([item.resetAt, item.current?.resetAt])
            : null,
          subProviderError: null,
        };
      }
      if (spendCapBlocked) {
        return {
          model,
          available: false,
          isOriginalModel,
          reasonCode: "spend_cap",
          resetAt: null,
          subProviderError: null,
        };
      }
      const subError = subProviderUnavailable(entry, model);
      if (subError !== null) {
        return {
          model,
          available: false,
          isOriginalModel,
          reasonCode: "subprovider_unavailable",
          resetAt: null,
          subProviderError: subError.reason,
        };
      }
      const exhausted = exhaustedUsageWindow(entry.snapshot, nowMs, model.slug);
      if (exhausted !== undefined) {
        return {
          model,
          available: false,
          isOriginalModel,
          reasonCode: "limited",
          resetAt: validIsoOrNull(exhausted.resetsAt),
          subProviderError: null,
        };
      }
      return {
        model,
        available: resumable,
        isOriginalModel,
        reasonCode: resumable ? null : "account_unavailable",
        resetAt: null,
        subProviderError: null,
      };
    });

    const anyModelUsable = modelOptions.some((option) => option.available);
    const selectable = resumable && anyModelUsable;
    const exhaustedAccountWindow = exhaustedUsageWindow(entry.snapshot, nowMs);
    const allModelsQuotaLimited =
      healthBlock === null &&
      !originalItemBlocked &&
      !spendCapBlocked &&
      modelOptions.length > 0 &&
      modelOptions.every((option) => option.reasonCode === "limited");

    let status: RetryAccountStatus;
    let reasonCode: RetryAccountReasonCode;
    let resetAt: string | null = null;
    let usedPercent: number | null = null;

    if (healthBlock === "disabled") {
      status = "disabled";
      reasonCode = "disabled";
    } else if (healthBlock !== null) {
      status = "unavailable";
      reasonCode = healthBlock;
    } else if (originalItemBlocked) {
      status = "limited";
      reasonCode = "limited";
      resetAt = latestValidIso([
        item.resetAt,
        item.current?.resetAt,
        exhaustedAccountWindow?.resetsAt,
      ]);
      usedPercent = reportedMaxUsedPercent(entry);
    } else if (spendCapBlocked) {
      status = "limited";
      reasonCode = "spend_cap";
    } else if (modelOptions.length === 0) {
      status = "unavailable";
      reasonCode = "no_models";
    } else if (allModelsQuotaLimited) {
      status = "limited";
      reasonCode = "limited";
      resetAt = latestValidIso(modelOptions.map((option) => option.resetAt));
      usedPercent = 100;
    } else if (!resumable) {
      status = "unavailable";
      reasonCode = "not_resumable";
      usedPercent = reportedMaxUsedPercent(entry);
    } else if (!anyModelUsable) {
      status = "unavailable";
      reasonCode = "unhealthy";
    } else {
      status = "available";
      reasonCode = null;
      usedPercent = reportedMaxUsedPercent(entry);
    }

    const limits = entry.snapshot.usageLimits;
    const hasKnownRoom =
      selectable &&
      limits !== undefined &&
      !limits.unavailable &&
      limits.windows.length > 0 &&
      !spendCapBlocked &&
      exhaustedAccountWindow === undefined &&
      usedPercent !== null &&
      usedPercent < 100;
    const remainingPercent =
      hasKnownRoom && usedPercent !== null ? clampPercent(100 - usedPercent) : null;

    return {
      entry,
      keyTagLetter: keyTags.get(entry.instanceId) ?? "?",
      isOriginal,
      selectable,
      status,
      reasonCode,
      resetAt,
      usedPercent,
      hasKnownRoom,
      remainingPercent,
      planLabel,
      email,
      models: modelOptions,
    };
  });

  return {
    sourceInstanceId,
    sourceDriver,
    originalEntry,
    retryBlockedReason,
    accounts,
  };
}

export function buildRetryChoice(
  item: RunItem,
  entries: readonly ProviderInstanceEntry[],
  entry: ProviderInstanceEntry,
  modelSlug?: string,
  currentChoice?: RetryChoice | null,
  nowMs: number = Date.now(),
): RetryChoice | null {
  const accountsModel = resolveAccountOptions(item, entries, nowMs);
  const account = accountsModel.accounts.find(
    (candidate) => candidate.entry.instanceId === entry.instanceId,
  );
  if (!account || !account.selectable) return null;

  const targetModel =
    modelSlug === undefined
      ? pickDefaultEligibleModel(account, [
          currentChoice?.selection.model,
          item.shell.modelSelection.model,
        ])
      : account.models.find((option) => option.available && option.model.slug === modelSlug)?.model;
  if (!targetModel) return null;

  const sourceOptions = currentChoice?.selection.options ?? item.shell.modelSelection.options;
  const options = compatibleOptionsForModel(targetModel, sourceOptions);
  const selection: ModelSelection = {
    instanceId: account.entry.instanceId,
    model: targetModel.slug,
    ...(options !== undefined ? { options } : {}),
  };
  const choice: RetryChoice = { entry: account.entry, selection };
  return retryChoiceAvailable(item, entries, choice, nowMs) ? choice : null;
}
