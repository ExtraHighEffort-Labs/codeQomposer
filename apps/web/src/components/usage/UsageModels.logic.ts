import {
  isReasoningSelect,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import {
  PROVIDER_DISPLAY_NAMES,
  type ModelSelection,
  type OrchestrationV2ThreadProjection,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type ServerProviderModel,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import {
  createModelSelection,
  getProviderOptionCurrentLabel,
  getProviderOptionCurrentValue,
  getProviderOptionDescriptors,
  modelSelectionsEqual,
  normalizeModelSlug,
  pickModelSelection,
  withLegacyUltracodeEffort,
} from "@t3tools/shared/model";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { exhaustedUsageWindow, remainingPercent } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import { formatContextWindowTokens } from "../../lib/contextWindow";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { formatProviderDriverKindLabel, getProviderModelCapabilities } from "../../providerModels";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import type { ConsoleAccount, ConsoleView } from "./consoleView";

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;
type BooleanDescriptor = Extract<ProviderOptionDescriptor, { type: "boolean" }>;

export type AccountBlockKind =
  | "ready"
  | "disabledProject"
  | "disabled"
  | "notInstalled"
  | "unavailable"
  | "unauthenticated"
  | "error"
  | "notReady";

export interface AccountAvailability {
  readonly selectable: boolean;
  readonly kind: AccountBlockKind;
  readonly reasonShort: string | null;
  readonly reasonDetail: string | null;
}

export interface ModelControls {
  readonly descriptors: ReadonlyArray<ProviderOptionDescriptor>;
  readonly reasoningSelect: SelectDescriptor | null;
  readonly reasoningOptions: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly shortLabel: string;
    readonly description: string | null;
  }>;
  readonly reasoningBoolean: BooleanDescriptor | null;
  readonly contextWindowSelect: SelectDescriptor | null;
  readonly currentEffortValue: string | null;
  readonly currentEffortLabel: string | null;
  readonly currentContextLabel: string | null;
  readonly extraFlags: ReadonlyArray<string>;
}

export interface ModelContextInfo {
  readonly maxTokens: number | null;
  readonly usedTokens: number | null;
  readonly compactLabel: string;
  readonly detailLabel: string;
}

export type MatrixCellStatus =
  | "selected"
  | "staged"
  | "current"
  | "compatible"
  | "available"
  | "route"
  | "unavailable"
  | "notOffered";

export interface MatrixCellModel {
  readonly accountIndex: number;
  readonly account: ConsoleAccount;
  readonly model: ServerProviderModel | null;
  readonly modelSlug: string | null;
  readonly offered: boolean;
  readonly selectable: boolean;
  readonly status: MatrixCellStatus;
  readonly disabledReasonShort: string | null;
  readonly disabledReasonDetail: string | null;
  readonly quotaWindow: ServerProviderUsageWindow | null;
  readonly exhaustedWindow: ServerProviderUsageWindow | null;
  readonly controls: ModelControls | null;
  readonly context: ModelContextInfo | null;
}

export interface MatrixModelRow {
  readonly key: string;
  readonly displayName: string;
  readonly subtitle: string;
  readonly providerLabel: string | null;
  readonly contextShort: string | null;
  readonly isCustom: boolean;
  readonly isLegacyOnly: boolean;
  readonly isNew: boolean;
  readonly isAppliedRow: boolean;
  readonly isStagedRow: boolean;
  readonly cells: ReadonlyArray<MatrixCellModel>;
}

export interface CompatibilityRoute {
  readonly rowKey: string;
  readonly modelName: string;
  readonly modelSlug: string;
  readonly fromIndex: number;
  readonly fromAccount: ConsoleAccount;
  readonly toIndex: number;
  readonly toAccount: ConsoleAccount;
  readonly reasonShort: string | null;
}

export interface ModelAlternative {
  readonly key: string;
  readonly selection: ModelSelection;
  readonly modelName: string;
  readonly rowKey: string;
  readonly account: ConsoleAccount;
  readonly sameAccount: boolean;
  readonly sameWindow: boolean;
  readonly detail: string;
  readonly isRoute: boolean;
}

export interface ModelsMatrixView {
  readonly accounts: ReadonlyArray<ConsoleAccount>;
  readonly accountStates: ReadonlyArray<AccountAvailability>;
  readonly rows: ReadonlyArray<MatrixModelRow>;
  readonly legacyCount: number;
  readonly anchorAccountIndex: number;
  readonly route: CompatibilityRoute | null;
  readonly footerNote: string | null;
}

function buildModelMatchKey(driverKind: ProviderDriverKind, slug: string): string {
  const normalized = normalizeModelSlug(slug, driverKind) ?? slug.trim();
  return normalized.toLowerCase();
}

export function formatAccountPlanLabel(
  account: ConsoleAccount,
  resolve: MessageResolver = mSource,
): string {
  if (account.plan) return account.plan;
  if (account.billing === "metered") return resolve(msg("Metered API"));
  if (account.billing === "subscription") return resolve(msg("Subscription"));
  return resolve(msg("Account"));
}

export function formatBillingFact(
  account: ConsoleAccount,
  resolve: MessageResolver = mSource,
): string {
  if (account.billing === "subscription") return resolve(msg("Included in plan"));
  if (account.billing === "metered") return resolve(msg("Metered API"));
  return resolve(msg("Not reported"));
}

function formatEffortShortLabel(label: string, resolve: MessageResolver = mSource): string {
  const trimmed = label.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "medium") return resolve(msg({ context: "short label for medium effort" })`Med`);
  if (lower === "minimal") return resolve(msg({ context: "short label for minimal effort" })`Min`);
  if (lower === "extra high" || lower === "extra-high" || lower === "x-high") {
    return resolve(msg({ context: "short label for extra high effort" })`XHigh`);
  }
  return trimmed;
}

export function describeEffortChoice(
  descriptorLabel: string,
  choice: { readonly id: string; readonly label: string; readonly description: string | null },
  resolve: MessageResolver = mSource,
): string {
  if (choice.description) return choice.description;
  const id = choice.id.toLowerCase();
  if (id === "none" || id === "off") {
    return resolve(msg("skips extra reasoning steps for the fastest reply."));
  }
  if (id === "min" || id === "minimal") {
    return resolve(msg("keeps reasoning very brief for quick edits and questions."));
  }
  if (id === "low") {
    return resolve(msg("uses less reasoning for faster, lighter turns."));
  }
  if (id === "medium" || id === "med") {
    return resolve(msg("balances speed and reasoning depth for most tasks."));
  }
  if (id === "high") {
    return resolve(msg("gives the model more time to reason and can use more of your allowance."));
  }
  if (id === "xhigh" || id === "extra_high" || id === "extra-high") {
    return resolve(msg("spends extra time reasoning through difficult or ambiguous work."));
  }
  if (id === "max") {
    return resolve(msg("uses the highest available reasoning depth and more of your allowance."));
  }
  if (id === "default") {
    return resolve(msg("lets the provider choose the reasoning level for this model."));
  }
  return resolve(
    msg`sets ${{ control: descriptorLabel.toLowerCase() }} to ${{ choice: choice.label }} for this model.`,
  );
}

export function getAccountAvailability(
  account: ConsoleAccount,
  resolve: MessageResolver = mSource,
): AccountAvailability {
  const { entry } = account;
  if (!entry.enabled) {
    if (entry.snapshot.enabled) {
      return {
        selectable: false,
        kind: "disabledProject",
        reasonShort: resolve(msg("Off in project")),
        reasonDetail: resolve(msg("This account is turned off for this project.")),
      };
    }
    return {
      selectable: false,
      kind: "disabled",
      reasonShort: resolve(msg("Account disabled")),
      reasonDetail: resolve(msg("This account is turned off in settings.")),
    };
  }
  if (!entry.installed) {
    return {
      selectable: false,
      kind: "notInstalled",
      reasonShort: resolve(msg("Not installed")),
      reasonDetail: resolve(msg("Install this provider on this machine to use its models.")),
    };
  }
  if (!entry.isAvailable) {
    const detail =
      entry.snapshot.unavailableReason ?? resolve(msg("This account is currently unavailable."));
    return {
      selectable: false,
      kind: "unavailable",
      reasonShort: entry.snapshot.unavailableReason ?? resolve(msg("Unavailable")),
      reasonDetail: detail,
    };
  }
  if (entry.snapshot.auth.status === "unauthenticated") {
    return {
      selectable: false,
      kind: "unauthenticated",
      reasonShort: resolve(msg("Sign in required")),
      reasonDetail:
        entry.snapshot.message ?? resolve(msg("Sign in to this account to use its models.")),
    };
  }
  if (entry.status === "error" && entry.snapshot.modelsRetained !== true) {
    return {
      selectable: false,
      kind: "error",
      reasonShort: resolve(msg("Account error")),
      reasonDetail: entry.snapshot.message ?? resolve(msg("This provider reported an error.")),
    };
  }
  if (entry.status === "warning" && !isProviderInstancePickerReady(entry)) {
    return {
      selectable: false,
      kind: "notReady",
      reasonShort: resolve(msg("Not ready")),
      reasonDetail:
        entry.snapshot.message ?? resolve(msg("This account is not ready to start a turn.")),
    };
  }
  return {
    selectable: true,
    kind: "ready",
    reasonShort: null,
    reasonDetail: null,
  };
}

function getModelWindow(
  account: ConsoleAccount,
  modelSlug: string,
): ServerProviderUsageWindow | null {
  const matching = account.windows.filter((window) => {
    if (window.modelIds !== undefined && !window.modelIds.includes(modelSlug)) return false;
    if (
      window.providerIds !== undefined &&
      !window.providerIds.includes(modelSlug.split("/")[0] ?? "")
    ) {
      return false;
    }
    return true;
  });
  if (matching.length === 0) return account.primary;
  return matching.find((w) => w.kind === "session") ?? matching[0] ?? account.primary;
}

function formatResetClause(
  window: ServerProviderUsageWindow,
  now: number,
  formatTime: ((isoDate: string) => string) | undefined,
  resolve: MessageResolver,
): string | null {
  if (window.resetsAt && formatTime) {
    const formatted = formatTime(window.resetsAt);
    if (formatted) return resolve(msg`resets ${{ time: formatted }}`);
  }
  return formatResetsIn(window, now, resolve);
}

export function formatQuotaSummary(
  account: ConsoleAccount,
  window: ServerProviderUsageWindow | null,
  now: number,
  options?: {
    readonly formatTime?: (isoDate: string) => string;
    readonly locale?: string;
    readonly resolve?: MessageResolver;
  },
): {
  readonly label: string;
  readonly value: string;
  readonly tone: "coral" | "peri" | "dim" | "default";
} {
  const resolve = options?.resolve ?? mSource;
  const formatTime = options?.formatTime;
  if (!window) {
    if (
      account.billing === "metered" &&
      account.costUsd !== null &&
      Number.isFinite(account.costUsd)
    ) {
      return {
        label: resolve(msg("Reported today")),
        value: formatUsd(account.costUsd, options?.locale),
        tone: "default",
      };
    }
    return {
      label: resolve(msg("Plan limit")),
      value: resolve(msg("Usage not reported")),
      tone: "dim",
    };
  }
  const used = Math.round(window.usedPercent);
  const reset = formatResetClause(window, now, formatTime, resolve);
  const stale = account.stale ? ` · ${resolve(msg("stale"))}` : "";
  const value = reset
    ? `${resolve(msg`${{ percent: used }}% used`)} · ${reset}${stale}`
    : `${resolve(msg`${{ percent: used }}% used`)}${stale}`;
  const tone = used >= 85 ? "coral" : used >= 65 ? "peri" : "default";
  return { label: window.label, value, tone };
}

export function getModelControls(
  entry: ProviderInstanceEntry,
  modelSlug: string,
  selection: ModelSelection | null,
  resolve: MessageResolver = mSource,
): ModelControls {
  const caps = getProviderModelCapabilities(entry.models, modelSlug, entry.driverKind);
  const matchedSelection =
    selection?.instanceId === entry.instanceId &&
    buildModelMatchKey(entry.driverKind, selection.model) ===
      buildModelMatchKey(entry.driverKind, modelSlug)
      ? selection
      : null;
  const descriptors = getProviderOptionDescriptors({
    caps,
    selections: matchedSelection?.options,
  });
  const selects = descriptors.filter((d): d is SelectDescriptor => d.type === "select");
  const booleans = descriptors.filter((d): d is BooleanDescriptor => d.type === "boolean");
  const reasoningSelect =
    selects.find((d) => isReasoningSelect(d) && selectableProviderOptionChoices(d).length > 0) ??
    null;
  const reasoningOptions = reasoningSelect
    ? selectableProviderOptionChoices(reasoningSelect).map((option) => ({
        id: option.id,
        label: option.label,
        shortLabel: formatEffortShortLabel(option.label, resolve),
        description: option.description ?? null,
      }))
    : [];
  const reasoningBoolean =
    reasoningSelect === null ? (booleans.find((d) => d.id === "thinking") ?? null) : null;
  const contextWindowSelect =
    selects.find((d) => d.id === "contextWindow" && d.options.length > 0) ?? null;

  const currentEffortValue = reasoningSelect
    ? ((getProviderOptionCurrentValue(reasoningSelect, matchedSelection) as string | undefined) ??
      null)
    : reasoningBoolean
      ? typeof reasoningBoolean.currentValue === "boolean"
        ? reasoningBoolean.currentValue
          ? "on"
          : "off"
        : null
      : null;
  const currentEffortLabel = reasoningSelect
    ? (getProviderOptionCurrentLabel(reasoningSelect, matchedSelection) ?? null)
    : reasoningBoolean
      ? typeof reasoningBoolean.currentValue === "boolean"
        ? reasoningBoolean.currentValue
          ? "On"
          : "Off"
        : null
      : null;
  const currentContextLabel = contextWindowSelect
    ? (getProviderOptionCurrentLabel(contextWindowSelect, matchedSelection) ?? null)
    : null;

  const extraFlags: string[] = [];
  for (const descriptor of descriptors) {
    if (descriptor.id === "fastMode" && descriptor.type === "boolean" && descriptor.currentValue) {
      extraFlags.push("Fast");
    } else if (
      descriptor.id === "ultracode" &&
      descriptor.type === "boolean" &&
      descriptor.currentValue
    ) {
      extraFlags.push(descriptor.label);
    } else if (descriptor.id === "serviceTier" && descriptor.type === "select") {
      const val = getProviderOptionCurrentValue(descriptor, matchedSelection);
      if (typeof val === "string" && val !== "default") {
        const label = descriptor.options.find((opt) => opt.id === val)?.label;
        if (label) extraFlags.push(label);
      }
    }
  }

  return {
    descriptors,
    reasoningSelect,
    reasoningOptions,
    reasoningBoolean,
    contextWindowSelect,
    currentEffortValue,
    currentEffortLabel,
    currentContextLabel,
    extraFlags,
  };
}

function readProjectionContextSnapshot(
  projection: OrchestrationV2ThreadProjection | null,
  instanceId: ProviderInstanceId,
  modelSlug: string,
  driverKind: ProviderDriverKind,
  appliedSelection: ModelSelection | null,
): { readonly maxTokens: number; readonly usedTokens: number | null } | null {
  if (!projection || !appliedSelection) return null;
  if (
    appliedSelection.instanceId !== instanceId ||
    buildModelMatchKey(driverKind, appliedSelection.model) !==
      buildModelMatchKey(driverKind, modelSlug)
  ) {
    return null;
  }
  const latestProviderThread =
    projection.providerThreads.findLast((thread) => thread.providerInstanceId === instanceId) ??
    null;
  const liveUsage = latestProviderThread
    ? latestProviderTurnTokenUsage(
        projection.providerTurns.filter(
          (turn) => turn.providerThreadId === latestProviderThread.id,
        ),
        projection,
        latestProviderThread,
      )
    : null;
  const snapshot = deriveLatestContextWindowSnapshot(
    projection.visibleTurnItems,
    liveUsage,
    latestProviderThread,
  );
  if (
    !snapshot ||
    typeof snapshot.maxTokens !== "number" ||
    !Number.isFinite(snapshot.maxTokens) ||
    snapshot.maxTokens <= 0
  ) {
    return null;
  }
  return {
    maxTokens: snapshot.maxTokens,
    usedTokens:
      Number.isFinite(snapshot.usedTokens) && snapshot.usedTokens > 0 ? snapshot.usedTokens : null,
  };
}

function formatReadableContext(
  controls: ModelControls | null,
  projection: OrchestrationV2ThreadProjection | null,
  instanceId: ProviderInstanceId,
  modelSlug: string,
  driverKind: ProviderDriverKind,
  appliedSelection: ModelSelection | null,
  resolve: MessageResolver,
): ModelContextInfo | null {
  const fromProjection = readProjectionContextSnapshot(
    projection,
    instanceId,
    modelSlug,
    driverKind,
    appliedSelection,
  );
  if (controls?.currentContextLabel) {
    const raw = controls.currentContextLabel.trim();
    const compactLabel = /\btokens?\b|\bcontext\b/i.test(raw) ? raw : `${raw} context`;
    const detailBase = /\btokens?\b/i.test(raw) ? raw : `${raw} tokens`;
    const detailLabel =
      fromProjection && fromProjection.usedTokens !== null
        ? `${formatContextWindowTokens(fromProjection.usedTokens)} / ${detailBase}`
        : detailBase;
    return {
      maxTokens: fromProjection?.maxTokens ?? null,
      usedTokens: fromProjection?.usedTokens ?? null,
      compactLabel,
      detailLabel,
    };
  }
  if (fromProjection) {
    const maxLabel = formatContextWindowTokens(fromProjection.maxTokens);
    return {
      maxTokens: fromProjection.maxTokens,
      usedTokens: fromProjection.usedTokens,
      compactLabel: resolve(msg`${{ tokens: maxLabel }} context`),
      detailLabel:
        fromProjection.usedTokens !== null
          ? resolve(
              msg`${{ used: formatContextWindowTokens(fromProjection.usedTokens) }} / ${{ max: maxLabel }} tokens`,
            )
          : resolve(msg`${{ tokens: maxLabel }} tokens`),
    };
  }
  return null;
}

export function updateSelectionOption(
  entry: ProviderInstanceEntry,
  currentSelection: ModelSelection,
  descriptorId: string,
  value: string | boolean,
): ModelSelection {
  const caps = getProviderModelCapabilities(entry.models, currentSelection.model, entry.driverKind);
  const descriptors = getProviderOptionDescriptors({
    caps,
    selections: currentSelection.options,
  });
  const descriptor = descriptors.find((item) => item.id === descriptorId);
  if (!descriptor) return currentSelection;
  if (
    descriptor.type === "select" &&
    (typeof value !== "string" || descriptor.promptInjectedValues?.includes(value))
  ) {
    return currentSelection;
  }
  if (descriptor.type === "boolean" && typeof value !== "boolean") {
    return currentSelection;
  }
  const normalizedBase = withLegacyUltracodeEffort(descriptors, currentSelection.options) ?? [];
  const nextOptions: ProviderOptionSelection[] = normalizedBase
    .filter((option) => option.id !== descriptorId)
    .map((option) => ({ id: option.id, value: option.value }));
  nextOptions.push({ id: descriptorId, value });
  return createModelSelection(entry.instanceId, currentSelection.model, nextOptions);
}

export function stageCellSelection(
  currentSelection: ModelSelection | null,
  appliedSelection: ModelSelection | null,
  entry: ProviderInstanceEntry,
  modelSlug: string,
): ModelSelection {
  if (
    appliedSelection?.instanceId === entry.instanceId &&
    buildModelMatchKey(entry.driverKind, appliedSelection.model) ===
      buildModelMatchKey(entry.driverKind, modelSlug)
  ) {
    return appliedSelection;
  }
  return pickModelSelection(currentSelection, entry.instanceId, modelSlug);
}

function selectionMatchesCell(
  selection: ModelSelection | null,
  account: ConsoleAccount,
  modelSlug: string | null,
): boolean {
  if (!selection || !modelSlug) return false;
  if (selection.instanceId !== account.entry.instanceId) return false;
  return (
    buildModelMatchKey(account.entry.driverKind, selection.model) ===
    buildModelMatchKey(account.entry.driverKind, modelSlug)
  );
}

export function selectionsEquivalent(
  left: ModelSelection | null,
  right: ModelSelection | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return modelSelectionsEqual(left, right);
}

function formatProviderLabel(
  model: ServerProviderModel | null,
  driverKind: ProviderDriverKind,
): string | null {
  if (model?.subProvider) return model.subProvider;
  return PROVIDER_DISPLAY_NAMES[driverKind] ?? formatProviderDriverKindLabel(driverKind);
}

function getCellModelDisableReason(
  account: ConsoleAccount,
  accountState: AccountAvailability,
  model: ServerProviderModel,
  now: number,
  formatTime: ((isoDate: string) => string) | undefined,
  resolve: MessageResolver,
): {
  readonly short: string | null;
  readonly detail: string | null;
  readonly exhausted: ServerProviderUsageWindow | null;
} {
  if (!accountState.selectable) {
    return {
      short: accountState.reasonShort,
      detail: accountState.reasonDetail,
      exhausted: null,
    };
  }
  if (model.subProvider && account.entry.snapshot.subProviders) {
    const sub = account.entry.snapshot.subProviders.find(
      (candidate) => candidate.name === model.subProvider,
    );
    if (sub?.unavailableReason) {
      return {
        short: sub.unavailableReason,
        detail: sub.unavailableReason,
        exhausted: null,
      };
    }
  }
  const exhausted = exhaustedUsageWindow(account.entry.snapshot, now, model.slug) ?? null;
  if (exhausted) {
    const reset = formatResetClause(exhausted, now, formatTime, resolve);
    return {
      short: reset ? resolve(msg`Limit · ${{ reset }}`) : resolve(msg("Limit reached")),
      detail: reset
        ? resolve(msg`${{ window: exhausted.label }} is at 100% used (${{ reset }}).`)
        : resolve(msg`${{ window: exhausted.label }} is at 100% used.`),
      exhausted,
    };
  }
  return { short: null, detail: null, exhausted: null };
}

function pickBestTargetAccountIndex(
  cells: ReadonlyArray<{
    readonly accountIndex: number;
    readonly account: ConsoleAccount;
    readonly selectable: boolean;
  }>,
  excludedIndex: number,
  preferredAccountId: ProviderInstanceId | null,
): number {
  const candidates = cells.filter((cell) => cell.selectable && cell.accountIndex !== excludedIndex);
  if (candidates.length === 0) return -1;
  candidates.sort((left, right) => {
    const leftPreferred = left.account.entry.instanceId === preferredAccountId ? 0 : 1;
    const rightPreferred = right.account.entry.instanceId === preferredAccountId ? 0 : 1;
    if (leftPreferred !== rightPreferred) return leftPreferred - rightPreferred;
    const leftUsed = left.account.usedPercent ?? Number.POSITIVE_INFINITY;
    const rightUsed = right.account.usedPercent ?? Number.POSITIVE_INFINITY;
    if (leftUsed !== rightUsed) return leftUsed - rightUsed;
    return left.accountIndex - right.accountIndex;
  });
  return candidates[0]!.accountIndex;
}

export function buildModelsMatrix(
  view: Pick<ConsoleView, "accounts" | "active" | "selected" | "selection" | "projection" | "now">,
  stagedSelection: ModelSelection | null,
  focusRowKey: string | null,
  options?: {
    readonly formatTime?: (isoDate: string) => string;
    readonly resolve?: MessageResolver;
  },
): ModelsMatrixView {
  const resolve = options?.resolve ?? mSource;
  const formatTime = options?.formatTime;
  const { accounts, now } = view;
  const applied = view.selection;
  const effective = stagedSelection ?? applied;
  const hasPendingChange =
    stagedSelection !== null && !selectionsEquivalent(stagedSelection, applied);

  const accountStates = accounts.map((account) => getAccountAvailability(account, resolve));
  const activeAccountId = view.active?.entry.instanceId ?? applied?.instanceId ?? null;
  const selectedAccountId = view.selected?.entry.instanceId ?? null;
  const activeIndex = activeAccountId
    ? accounts.findIndex((account) => account.entry.instanceId === activeAccountId)
    : -1;
  const selectedIndex = selectedAccountId
    ? accounts.findIndex((account) => account.entry.instanceId === selectedAccountId)
    : -1;
  const anchorAccountIndex =
    activeIndex >= 0 ? activeIndex : selectedIndex >= 0 ? selectedIndex : 0;

  interface RawRow {
    key: string;
    displayName: string;
    providerLabel: string | null;
    isCustom: boolean;
    isNew: boolean;
    hasNonLegacy: boolean;
    hasApplied: boolean;
    hasStaged: boolean;
    offeredOnActive: boolean;
    isDefaultOrder: number;
    firstSeen: number;
    byAccount: Map<number, ServerProviderModel>;
    syntheticMissingAccountIndex: number | null;
    syntheticMissingSlug: string | null;
  }

  const rowMap = new Map<string, RawRow>();
  let orderCounter = 0;

  for (let accountIndex = 0; accountIndex < accounts.length; accountIndex += 1) {
    const account = accounts[accountIndex]!;
    for (const model of account.entry.models) {
      const key = buildModelMatchKey(account.entry.driverKind, model.slug);
      let row = rowMap.get(key);
      if (!row) {
        row = {
          key,
          displayName: getTriggerDisplayModelName(model, account.entry.driverKind),
          providerLabel: formatProviderLabel(model, account.entry.driverKind),
          isCustom: model.isCustom,
          isNew: model.badge === "new",
          hasNonLegacy: !model.isLegacy,
          hasApplied: false,
          hasStaged: false,
          offeredOnActive: false,
          isDefaultOrder: model.isDefault ? 0 : 1,
          firstSeen: orderCounter++,
          byAccount: new Map(),
          syntheticMissingAccountIndex: null,
          syntheticMissingSlug: null,
        };
        rowMap.set(key, row);
      } else {
        if (!model.isCustom) row.isCustom = false;
        if (model.badge === "new") row.isNew = true;
        if (!model.isLegacy) row.hasNonLegacy = true;
        if (model.isDefault) row.isDefaultOrder = 0;
        if (!row.providerLabel) {
          row.providerLabel = formatProviderLabel(model, account.entry.driverKind);
        }
      }
      const existing = row.byAccount.get(accountIndex);
      if (!existing || (existing.isCustom && !model.isCustom)) {
        row.byAccount.set(accountIndex, model);
      }
      if (activeAccountId && account.entry.instanceId === activeAccountId) {
        row.offeredOnActive = true;
      }
      if (selectionMatchesCell(applied, account, model.slug)) {
        row.hasApplied = true;
      }
      if (selectionMatchesCell(effective, account, model.slug)) {
        row.hasStaged = true;
      }
    }
  }

  // Keep the thread's current selection visible even if its catalog no longer lists it.
  if (applied) {
    const appliedAccountIdx = accounts.findIndex(
      (account) => account.entry.instanceId === applied.instanceId,
    );
    if (appliedAccountIdx >= 0) {
      const account = accounts[appliedAccountIdx]!;
      const key = buildModelMatchKey(account.entry.driverKind, applied.model);
      const existingRow = rowMap.get(key);
      if (!existingRow) {
        rowMap.set(key, {
          key,
          displayName: applied.model,
          providerLabel: formatProviderLabel(null, account.entry.driverKind),
          isCustom: false,
          isNew: false,
          hasNonLegacy: true,
          hasApplied: true,
          hasStaged: selectionsEquivalent(effective, applied),
          offeredOnActive: true,
          isDefaultOrder: 0,
          firstSeen: orderCounter++,
          byAccount: new Map(),
          syntheticMissingAccountIndex: appliedAccountIdx,
          syntheticMissingSlug: applied.model,
        });
      } else if (!existingRow.byAccount.has(appliedAccountIdx)) {
        existingRow.hasApplied = true;
        existingRow.syntheticMissingAccountIndex = appliedAccountIdx;
        existingRow.syntheticMissingSlug = applied.model;
      }
    }
  }

  const orderedRawRows = [...rowMap.values()].sort((left, right) => {
    if (left.hasApplied !== right.hasApplied) return left.hasApplied ? -1 : 1;
    if (left.hasNonLegacy !== right.hasNonLegacy) return left.hasNonLegacy ? 1 : -1;
    if (left.offeredOnActive !== right.offeredOnActive) return left.offeredOnActive ? -1 : 1;
    if (left.isDefaultOrder !== right.isDefaultOrder)
      return left.isDefaultOrder - right.isDefaultOrder;
    return left.firstSeen - right.firstSeen;
  });

  const preliminaryRows: MatrixModelRow[] = orderedRawRows.map((raw) => {
    let contextShort: string | null = null;
    const cells: MatrixCellModel[] = accounts.map((account, accountIndex) => {
      const model = raw.byAccount.get(accountIndex) ?? null;
      const accountState = accountStates[accountIndex]!;
      if (!model) {
        const isMissingApplied = raw.syntheticMissingAccountIndex === accountIndex;
        return {
          accountIndex,
          account,
          model: null,
          modelSlug: isMissingApplied ? raw.syntheticMissingSlug : null,
          offered: false,
          selectable: false,
          status: isMissingApplied ? "unavailable" : "notOffered",
          disabledReasonShort: isMissingApplied ? resolve(msg("Not listed")) : null,
          disabledReasonDetail: isMissingApplied
            ? resolve(msg("This account no longer lists this model."))
            : null,
          quotaWindow: getModelWindow(account, raw.syntheticMissingSlug ?? raw.key),
          exhaustedWindow: null,
          controls: null,
          context: null,
        };
      }
      const disable = getCellModelDisableReason(
        account,
        accountState,
        model,
        now,
        formatTime,
        resolve,
      );
      const selectable = disable.short === null;
      const controls = getModelControls(account.entry, model.slug, effective, resolve);
      const context = formatReadableContext(
        controls,
        view.projection,
        account.entry.instanceId,
        model.slug,
        account.entry.driverKind,
        applied,
        resolve,
      );
      if (!contextShort && context) contextShort = context.compactLabel;
      const isAppliedCell = selectionMatchesCell(applied, account, model.slug);
      const isStagedCell = selectionMatchesCell(effective, account, model.slug);
      const isActiveAccount =
        activeAccountId !== null && account.entry.instanceId === activeAccountId;

      let status: MatrixCellStatus;
      if (!selectable) {
        status = "unavailable";
      } else if (isStagedCell) {
        status = hasPendingChange ? "staged" : "selected";
      } else if (isAppliedCell && hasPendingChange) {
        status = "current";
      } else if (isActiveAccount) {
        status = "compatible";
      } else {
        status = "available";
      }

      return {
        accountIndex,
        account,
        model,
        modelSlug: model.slug,
        offered: true,
        selectable,
        status,
        disabledReasonShort: disable.short,
        disabledReasonDetail: disable.detail,
        quotaWindow: getModelWindow(account, model.slug),
        exhaustedWindow: disable.exhausted,
        controls,
        context,
      };
    });

    const subtitleParts: string[] = [];
    if (raw.providerLabel) subtitleParts.push(raw.providerLabel);
    if (contextShort) subtitleParts.push(contextShort);
    if (raw.isCustom) subtitleParts.push(resolve(msg("Custom")));
    if (!raw.hasNonLegacy) subtitleParts.push(resolve(msg("Legacy")));

    return {
      key: raw.key,
      displayName: raw.displayName,
      subtitle: subtitleParts.join(" · "),
      providerLabel: raw.providerLabel,
      contextShort,
      isCustom: raw.isCustom,
      isLegacyOnly: !raw.hasNonLegacy,
      isNew: raw.isNew,
      isAppliedRow: raw.hasApplied,
      isStagedRow: raw.hasStaged,
      cells,
    };
  });

  // Identify the single highest-value compatibility path to highlight cleanly.
  let route: CompatibilityRoute | null = null;
  const pickRouteForRow = (row: MatrixModelRow): CompatibilityRoute | null => {
    if (accounts.length < 2) return null;
    const anchorCell = row.cells[anchorAccountIndex];
    if (!anchorCell || anchorCell.selectable) return null;
    const targetIdx = pickBestTargetAccountIndex(row.cells, anchorAccountIndex, selectedAccountId);
    if (targetIdx < 0) return null;
    const targetCell = row.cells[targetIdx]!;
    if (!targetCell.modelSlug) return null;
    return {
      rowKey: row.key,
      modelName: row.displayName,
      modelSlug: targetCell.modelSlug,
      fromIndex: anchorAccountIndex,
      fromAccount: anchorCell.account,
      toIndex: targetIdx,
      toAccount: targetCell.account,
      reasonShort: anchorCell.disabledReasonShort,
    };
  };

  if (focusRowKey) {
    const focused = preliminaryRows.find((row) => row.key === focusRowKey);
    if (focused) route = pickRouteForRow(focused);
  }
  if (!route) {
    const appliedRow = preliminaryRows.find((row) => row.isAppliedRow);
    if (appliedRow) route = pickRouteForRow(appliedRow);
  }
  if (!route) {
    // Prefer a row that is listed-but-blocked on the anchor account before a not-offered row.
    for (const row of preliminaryRows) {
      if (row.isLegacyOnly) continue;
      const anchorCell = row.cells[anchorAccountIndex];
      if (anchorCell?.offered && !anchorCell.selectable) {
        route = pickRouteForRow(row);
        if (route) break;
      }
    }
  }
  if (!route) {
    for (const row of preliminaryRows) {
      if (row.isLegacyOnly) continue;
      route = pickRouteForRow(row);
      if (route) break;
    }
  }

  const finalRows = preliminaryRows.map((row) => {
    if (!route || row.key !== route.rowKey) return row;
    return {
      ...row,
      cells: row.cells.map((cell) => {
        if (cell.accountIndex === route.fromIndex && !cell.offered) {
          return {
            ...cell,
            status: "unavailable" as const,
            disabledReasonShort:
              cell.disabledReasonShort ??
              resolve(msg`Use ${{ account: route.toAccount.entry.displayName }}`),
            disabledReasonDetail:
              cell.disabledReasonDetail ??
              resolve(
                msg`Not offered on ${{ from: cell.account.entry.displayName }}. Available on ${{ to: route.toAccount.entry.displayName }}.`,
              ),
          };
        }
        if (cell.accountIndex === route.toIndex && cell.selectable && cell.status === "available") {
          return { ...cell, status: "route" as const };
        }
        return cell;
      }),
    };
  });

  const legacyCount = finalRows.filter((row) => row.isLegacyOnly).length;
  const blockedAccount = accounts.find((_, index) => !accountStates[index]!.selectable);
  const blockedReason = blockedAccount
    ? accountStates[accounts.indexOf(blockedAccount)]!.reasonShort
    : null;
  const staleAccount = accounts.find((account) => account.stale);
  const meteredOnly = accounts.find((account) => account.billing === "metered");
  let footerNote: string | null = null;
  if (blockedAccount && blockedReason) {
    footerNote = `${blockedAccount.entry.displayName}: ${blockedReason}.`;
  } else if (staleAccount) {
    footerNote = resolve(
      msg`${{ account: staleAccount.entry.displayName }} usage reading may be out of date.`,
    );
  } else if (meteredOnly) {
    footerNote = resolve(msg`${{ account: meteredOnly.entry.displayName }} is billed per request.`);
  }

  return {
    accounts,
    accountStates,
    rows: finalRows,
    legacyCount,
    anchorAccountIndex,
    route,
    footerNote,
  };
}

function summarizeAccountHeadroom(
  account: ConsoleAccount,
  cell: MatrixCellModel,
  resolve: MessageResolver,
): string {
  if (!cell.quotaWindow) return resolve(msg("Usage not reported"));
  const left = remainingPercent(cell.quotaWindow);
  if (left === null) return resolve(msg("Usage not reported"));
  const stale = account.stale ? ` · ${resolve(msg("stale"))}` : "";
  return `${resolve(msg`${{ percent: Math.round(left) }}% left`)}${stale}`;
}

export function buildModelAlternatives(
  matrix: ModelsMatrixView,
  currentSelection: ModelSelection | null,
  currentRowKey: string | null,
  resolve: MessageResolver = mSource,
): ReadonlyArray<ModelAlternative> {
  const { accounts, rows, route } = matrix;
  const currentAccountId =
    currentSelection?.instanceId ?? accounts[matrix.anchorAccountIndex]?.entry.instanceId ?? null;
  const currentAccountIndex = currentAccountId
    ? accounts.findIndex((account) => account.entry.instanceId === currentAccountId)
    : -1;

  const alternatives: ModelAlternative[] = [];
  const usedKeys = new Set<string>();

  const currentCell =
    currentAccountIndex >= 0 && currentRowKey
      ? (rows.find((row) => row.key === currentRowKey)?.cells[currentAccountIndex] ?? null)
      : null;

  const pushAlternative = (row: MatrixModelRow, cell: MatrixCellModel, isRoute: boolean) => {
    if (!cell.selectable || !cell.modelSlug) return;
    if (selectionMatchesCell(currentSelection, cell.account, cell.modelSlug)) return;
    const altKey = `${cell.account.entry.instanceId}:${cell.modelSlug}`;
    if (usedKeys.has(altKey)) return;
    usedKeys.add(altKey);
    const sameAccount = cell.accountIndex === currentAccountIndex;
    const sameWindow =
      sameAccount &&
      cell.account.billing === "subscription" &&
      currentCell?.quotaWindow != null &&
      cell.quotaWindow?.id === currentCell.quotaWindow.id;
    const detail = sameAccount
      ? cell.context
        ? sameWindow
          ? resolve(msg`Same plan · ${{ context: cell.context.compactLabel }}`)
          : resolve(msg`Same account · ${{ context: cell.context.compactLabel }}`)
        : sameWindow
          ? resolve(msg("Same plan"))
          : resolve(msg("Same account"))
      : summarizeAccountHeadroom(cell.account, cell, resolve);
    alternatives.push({
      key: altKey,
      selection: createModelSelection(cell.account.entry.instanceId, cell.modelSlug),
      modelName: row.displayName,
      rowKey: row.key,
      account: cell.account,
      sameAccount,
      sameWindow,
      detail,
      isRoute,
    });
  };

  // 1. Best same-account compatible alternative.
  if (currentAccountIndex >= 0) {
    for (const row of rows) {
      if (row.isLegacyOnly || row.key === currentRowKey) continue;
      const cell = row.cells[currentAccountIndex];
      if (cell?.selectable) {
        pushAlternative(row, cell, false);
        break;
      }
    }
  }

  // 2. Highlighted cross-account compatibility route.
  if (route) {
    const routeRow = rows.find((row) => row.key === route.rowKey);
    const routeCell = routeRow?.cells[route.toIndex];
    if (routeRow && routeCell?.selectable) {
      pushAlternative(routeRow, routeCell, true);
    }
  }

  // 3. Fill up to 2 choices from other ready accounts (preferring same model on another account first).
  if (alternatives.length < 2 && currentRowKey) {
    const sameModelRow = rows.find((row) => row.key === currentRowKey);
    if (sameModelRow) {
      for (const cell of sameModelRow.cells) {
        if (cell.accountIndex !== currentAccountIndex && cell.selectable) {
          pushAlternative(sameModelRow, cell, true);
          if (alternatives.length >= 2) break;
        }
      }
    }
  }
  if (alternatives.length < 2) {
    for (const row of rows) {
      if (row.isLegacyOnly) continue;
      for (const cell of row.cells) {
        if (cell.accountIndex !== currentAccountIndex && cell.selectable) {
          pushAlternative(row, cell, false);
          if (alternatives.length >= 2) break;
        }
      }
      if (alternatives.length >= 2) break;
    }
  }

  return alternatives.slice(0, 2);
}

export function findCellForSelection(
  matrix: ModelsMatrixView,
  selection: ModelSelection | null,
): { readonly row: MatrixModelRow; readonly cell: MatrixCellModel } | null {
  if (!selection) return null;
  for (const row of matrix.rows) {
    for (const cell of row.cells) {
      if (selectionMatchesCell(selection, cell.account, cell.modelSlug)) {
        return { row, cell };
      }
    }
  }
  return null;
}

export function findDefaultInspectCell(
  matrix: ModelsMatrixView,
  appliedSelection: ModelSelection | null,
): { readonly row: MatrixModelRow; readonly cell: MatrixCellModel } | null {
  const fromApplied = findCellForSelection(matrix, appliedSelection);
  if (fromApplied) return fromApplied;
  for (const row of matrix.rows) {
    const anchorCell = row.cells[matrix.anchorAccountIndex];
    if (anchorCell?.selectable) return { row, cell: anchorCell };
  }
  for (const row of matrix.rows) {
    const anySelectable = row.cells.find((cell) => cell.selectable);
    if (anySelectable) return { row, cell: anySelectable };
  }
  for (const row of matrix.rows) {
    const anyOffered = row.cells.find((cell) => cell.offered);
    if (anyOffered) return { row, cell: anyOffered };
  }
  return null;
}
