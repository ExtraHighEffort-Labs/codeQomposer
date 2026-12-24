import type {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderUsageAccess,
  ServerProviderUsageWindow,
  UsageProviderKind,
  UsageSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "./usageProviders";
import type { ConsoleAccount, ConsoleView } from "./consoleView";

export type AccountBillingFilter = "all" | "subscription" | "metered" | "unknown";

export interface AccountFilterCounts {
  readonly all: number;
  readonly subscription: number;
  readonly metered: number;
  readonly unknown: number;
}

const EMAIL_PATTERN = /\S+@\S+\.\S+/;
const LOCAL_PATH_PATTERN = /^(?:[a-zA-Z]:[\\/]|\\\\|~\/|\/(?!\/))/;
const CREDENTIAL_URL_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/[^/\s]*@/i;

/** Drops values that look like emails, local filesystem paths, or credentialed URLs. */
export function safeDisplayText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (
    EMAIL_PATTERN.test(trimmed) ||
    LOCAL_PATH_PATTERN.test(trimmed) ||
    CREDENTIAL_URL_PATTERN.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export function countAccountBilling(accounts: readonly ConsoleAccount[]): AccountFilterCounts {
  let subscription = 0;
  let metered = 0;
  let unknown = 0;
  for (const account of accounts) {
    if (account.billing === "subscription") subscription += 1;
    else if (account.billing === "metered") metered += 1;
    else unknown += 1;
  }
  return { all: accounts.length, subscription, metered, unknown };
}

export function resolveAccountFilter(
  requested: AccountBillingFilter,
  counts: AccountFilterCounts,
): AccountBillingFilter {
  return counts[requested] === 0 ? "all" : requested;
}

export function filterAccountsByBilling(
  accounts: readonly ConsoleAccount[],
  filter: AccountBillingFilter,
): readonly ConsoleAccount[] {
  if (filter === "all") return accounts;
  return accounts.filter((account) => account.billing === filter);
}

export function clampUsagePercent(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

export function isAccountAvailable(account: ConsoleAccount): boolean {
  return (
    account.entry.enabled &&
    account.entry.installed &&
    account.entry.isAvailable &&
    account.entry.snapshot.auth.status !== "unauthenticated"
  );
}

/** The windows a card draws. A scoped window still counts when none covers the whole account. */
export function accountCardWindows(account: ConsoleAccount): readonly ServerProviderUsageWindow[] {
  const { primary, weekly, windows } = account;
  if (!primary && !weekly) return windows.slice(0, 2);
  return [primary, weekly?.id === primary?.id ? null : weekly].filter((window) => window !== null);
}

export type AccountNote =
  | "off"
  | "notInstalled"
  | "signIn"
  | "unavailable"
  | "accessOff"
  | "readFailed"
  | "spendCap"
  | "notReported";

export interface AccountListInput {
  readonly accounts: readonly ConsoleAccount[];
  readonly summary: UsageSummary | null;
  readonly usageAccess: (id: ProviderInstanceId) => ProviderUsageAccess | undefined;
}

/** Why an account has no usage to show, or null when it has some. */
export function accountNote(
  account: ConsoleAccount,
  { accounts, summary, usageAccess }: AccountListInput,
): AccountNote | null {
  const { entry } = account;
  const limits = entry.snapshot.usageLimits;
  if (!entry.enabled) return "off";
  if (!entry.installed) return "notInstalled";
  if (entry.snapshot.auth.status === "unauthenticated") return "signIn";
  if (!entry.isAvailable) return "unavailable";
  // A cached reading can outlive the permission it was read with.
  if (usageAccess(entry.instanceId) === "denied") return "accessOff";
  if (accountCardWindows(account).length > 0) return null;
  if (account.billing === "metered") {
    const { kind } = deriveMeteredReceipt(account, accounts, summary);
    if (account.costUsd !== null || kind === "models" || kind === "sharedDriver") return null;
  }
  if (limits?.needsUsageAccess) return "accessOff";
  if (limits?.unavailable?.reason === "probeFailed") return "readFailed";
  return limits?.zeroSpendCap ? "spendCap" : "notReported";
}

/** Splits accounts into those listed by default and those behind "without usage". */
export function splitAccountsByUsage(
  input: AccountListInput & { readonly activeId: ProviderInstanceId | null },
): { readonly withUsage: readonly ConsoleAccount[]; readonly without: readonly ConsoleAccount[] } {
  const isListed = (account: ConsoleAccount) => {
    const id = account.entry.instanceId;
    if (id === input.activeId) return true;
    const note = accountNote(account, input);
    // Being signed out of an agent whose usage was turned on or read before is a problem to show.
    if (note === "signIn") {
      const access = input.usageAccess(id);
      const wasRead = account.windows.length > 0 || account.costUsd !== null;
      return access === "allowed" || (access !== "denied" && wasRead);
    }
    return note === null || note === "readFailed" || note === "spendCap";
  };
  return {
    withUsage: input.accounts.filter(isListed),
    without: input.accounts.filter((account) => !isListed(account)),
  };
}

function pickBestAlternative(
  accounts: readonly ConsoleAccount[],
  excludeId: ProviderInstanceId,
): { readonly account: ConsoleAccount; readonly leftPercent: number } | null {
  let best: { account: ConsoleAccount; used: number } | null = null;
  for (const account of accounts) {
    if (account.entry.instanceId === excludeId) continue;
    if (!isAccountAvailable(account)) continue;
    const used = clampUsagePercent(account.usedPercent);
    if (used === null) continue;
    if (best === null || used < best.used) {
      best = { account, used };
    }
  }
  return best === null ? null : { account: best.account, leftPercent: Math.round(100 - best.used) };
}

function usageProviderForDriver(driverKind: ProviderDriverKind): UsageProviderKind | null {
  for (const kind of PROVIDER_ORDER) {
    if (PROVIDER_PRESENTATION[kind].driverKind === driverKind) return kind;
  }
  return null;
}

export interface ReceiptLine {
  readonly model: string;
  readonly costUsd: number | null;
  readonly records: number;
  readonly partial: boolean;
}

export type MeteredReceiptData =
  | { readonly kind: "noSummary" }
  | { readonly kind: "noActivity" }
  | {
      readonly kind: "models";
      readonly lines: readonly ReceiptLine[];
      readonly remainingModels: number;
    }
  | {
      readonly kind: "sharedDriver";
      readonly accountCount: number;
      readonly totalCostUsd: number | null;
      readonly lineCount: number;
    };

export function deriveMeteredReceipt(
  account: ConsoleAccount,
  allAccounts: readonly ConsoleAccount[],
  summary: UsageSummary | null,
): MeteredReceiptData {
  const usageProvider = usageProviderForDriver(account.entry.driverKind);
  if (!summary || !usageProvider) return { kind: "noSummary" };

  const buckets = summary.buckets.filter((bucket) => bucket.provider === usageProvider);
  if (buckets.length === 0) return { kind: "noActivity" };

  const sharedCount = allAccounts.filter(
    (candidate) => candidate.entry.driverKind === account.entry.driverKind,
  ).length;

  const byModel = new Map<
    string,
    { costUsd: number; records: number; unpricedRecords: number; allUnpriced: boolean }
  >();
  let totalCostUsd = 0;
  let anyPriced = false;

  for (const bucket of buckets) {
    const bucketAllUnpriced =
      bucket.costSource === "unpriced" ||
      (bucket.records > 0 && bucket.unpricedRecords >= bucket.records && bucket.costUsd === 0);
    if (!bucketAllUnpriced && Number.isFinite(bucket.costUsd)) {
      totalCostUsd += bucket.costUsd;
      anyPriced = true;
    }
    const modelName = safeDisplayText(bucket.model) ?? bucket.provider;
    const prev = byModel.get(modelName);
    if (prev) {
      prev.costUsd += bucketAllUnpriced || !Number.isFinite(bucket.costUsd) ? 0 : bucket.costUsd;
      prev.records += bucket.records;
      prev.unpricedRecords += bucket.unpricedRecords;
      prev.allUnpriced = prev.allUnpriced && bucketAllUnpriced;
    } else {
      byModel.set(modelName, {
        costUsd: bucketAllUnpriced || !Number.isFinite(bucket.costUsd) ? 0 : bucket.costUsd,
        records: bucket.records,
        unpricedRecords: bucket.unpricedRecords,
        allUnpriced: bucketAllUnpriced,
      });
    }
  }

  // UsageSummary buckets key by driver rather than instanceId, so avoid attributing shared spend to one card.
  if (sharedCount > 1) {
    return {
      kind: "sharedDriver",
      accountCount: sharedCount,
      totalCostUsd: anyPriced ? totalCostUsd : null,
      lineCount: byModel.size,
    };
  }

  const sorted = [...byModel.entries()].sort((left, right) => {
    const leftCost = left[1].allUnpriced ? -1 : left[1].costUsd;
    const rightCost = right[1].allUnpriced ? -1 : right[1].costUsd;
    if (rightCost !== leftCost) return rightCost - leftCost;
    if (right[1].records !== left[1].records) return right[1].records - left[1].records;
    return left[0].localeCompare(right[0]);
  });

  const lines: ReceiptLine[] = sorted.slice(0, 2).map(([model, agg]) => ({
    model,
    costUsd: agg.allUnpriced ? null : agg.costUsd,
    records: agg.records,
    partial: !agg.allUnpriced && agg.unpricedRecords > 0,
  }));

  return {
    kind: "models",
    lines,
    remainingModels: Math.max(0, sorted.length - lines.length),
  };
}

export type HistoryEventKind =
  | "runStarted"
  | "threadStarted"
  | "runFailed"
  | "runLimited"
  | "highUsage"
  | "staleReading"
  | "usageChecked"
  | "usageReset"
  | "summaryRead";

export interface HistoryEvent {
  readonly id: string;
  readonly timestampMs: number;
  readonly iso: string;
  readonly kind: HistoryEventKind;
  readonly tone: "default" | "warn" | "next";
  readonly account: ConsoleAccount | null;
  readonly accountName: string | null;
  readonly ordinal?: number;
  readonly usedPercent?: number;
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function utcMs(value: DateTime.Utc | null | undefined): { ms: number; iso: string } | null {
  if (!value) return null;
  const ms = DateTime.toEpochMillis(value);
  if (!Number.isFinite(ms)) return null;
  return { ms, iso: DateTime.formatIso(value) };
}

export function deriveAccountHistory(
  view: Pick<
    ConsoleView,
    "accounts" | "active" | "projection" | "shell" | "stopped" | "summary" | "now"
  >,
  inspected: ConsoleAccount | null,
): readonly HistoryEvent[] {
  const byId = new Map<ProviderInstanceId, ConsoleAccount>();
  for (const account of view.accounts) byId.set(account.entry.instanceId, account);

  const past: HistoryEvent[] = [];
  const upcoming: HistoryEvent[] = [];

  const runs = (view.projection?.runs ?? []).toSorted(
    (left, right) => left.ordinal - right.ordinal,
  );
  const latestRun = runs.at(-1) ?? null;
  const firstRun = runs[0] ?? null;

  const pushRunStart = (run: (typeof runs)[number]) => {
    const stamp = utcMs(run.startedAt ?? run.requestedAt);
    if (!stamp) return;
    const account = byId.get(run.providerInstanceId) ?? null;
    past.push({
      id: `run-start:${run.id}`,
      timestampMs: stamp.ms,
      iso: stamp.iso,
      kind: "runStarted",
      tone: "default",
      account,
      accountName: account?.entry.displayName ?? null,
      ordinal: run.ordinal,
    });
  };

  if (firstRun) pushRunStart(firstRun);
  if (latestRun && latestRun.id !== firstRun?.id) pushRunStart(latestRun);

  if (latestRun) {
    const stoppedMatchesLatest =
      view.stopped?.limited === true &&
      view.shell !== null &&
      view.stopped.shell.id === view.shell.id &&
      latestRun.status !== "running";
    if (stoppedMatchesLatest) {
      const stamp = utcMs(latestRun.completedAt ?? latestRun.startedAt ?? latestRun.requestedAt);
      const account = byId.get(latestRun.providerInstanceId) ?? view.active;
      if (stamp) {
        past.push({
          id: `run-limit:${latestRun.id}`,
          timestampMs: stamp.ms,
          iso: stamp.iso,
          kind: "runLimited",
          tone: "warn",
          account,
          accountName: account?.entry.displayName ?? null,
        });
      }
    } else if (latestRun.status === "failed") {
      const stamp = utcMs(latestRun.completedAt ?? latestRun.startedAt ?? latestRun.requestedAt);
      const account = byId.get(latestRun.providerInstanceId) ?? null;
      if (stamp) {
        past.push({
          id: `run-failed:${latestRun.id}`,
          timestampMs: stamp.ms,
          iso: stamp.iso,
          kind: "runFailed",
          tone: "warn",
          account,
          accountName: account?.entry.displayName ?? null,
        });
      }
    }
  } else if (view.shell?.createdAt) {
    const ms = parseIsoMs(view.shell.createdAt);
    if (ms !== null) {
      past.push({
        id: `thread-created:${view.shell.id}`,
        timestampMs: ms,
        iso: view.shell.createdAt,
        kind: "threadStarted",
        tone: "default",
        account: view.active,
        accountName: view.active?.entry.displayName ?? null,
      });
    }
  }

  const pushAccountObservation = (account: ConsoleAccount) => {
    const checkedMs = parseIsoMs(account.checkedAt);
    const pct = clampUsagePercent(account.usedPercent);
    if (checkedMs !== null && account.checkedAt) {
      if (pct !== null && pct >= 90) {
        past.push({
          id: `high:${account.entry.instanceId}`,
          timestampMs: checkedMs,
          iso: account.checkedAt,
          kind: "highUsage",
          tone: "warn",
          account,
          accountName: account.entry.displayName,
          usedPercent: Math.round(pct),
        });
      } else if (account.stale) {
        past.push({
          id: `stale:${account.entry.instanceId}`,
          timestampMs: checkedMs,
          iso: account.checkedAt,
          kind: "staleReading",
          tone: "warn",
          account,
          accountName: account.entry.displayName,
        });
      } else if (account.windows.length > 0 || account.costUsd !== null) {
        past.push({
          id: `checked:${account.entry.instanceId}`,
          timestampMs: checkedMs,
          iso: account.checkedAt,
          kind: "usageChecked",
          tone: "default",
          account,
          accountName: account.entry.displayName,
        });
      }
    }
  };

  if (inspected) pushAccountObservation(inspected);
  if (view.active && view.active.entry.instanceId !== inspected?.entry.instanceId) {
    const activePct = clampUsagePercent(view.active.usedPercent);
    if (activePct !== null && activePct >= 90) {
      pushAccountObservation(view.active);
    }
  }

  if (view.summary?.readAt) {
    const summaryMs = parseIsoMs(view.summary.readAt);
    if (summaryMs !== null && past.length < 3) {
      past.push({
        id: `summary:${view.summary.readAt}`,
        timestampMs: summaryMs,
        iso: view.summary.readAt,
        kind: "summaryRead",
        tone: "default",
        account: null,
        accountName: null,
      });
    }
  }

  if (inspected?.primary?.resetsAt) {
    const resetMs = parseIsoMs(inspected.primary.resetsAt);
    if (resetMs !== null && resetMs > view.now) {
      upcoming.push({
        id: `reset:${inspected.entry.instanceId}:${inspected.primary.resetsAt}`,
        timestampMs: resetMs,
        iso: inspected.primary.resetsAt,
        kind: "usageReset",
        tone: "next",
        account: inspected,
        accountName: inspected.entry.displayName,
      });
    }
  }

  const dedupedPast: HistoryEvent[] = [];
  const seenPast = new Set<string>();
  for (const event of past.toSorted((left, right) => left.timestampMs - right.timestampMs)) {
    const key = `${event.kind}:${event.account?.entry.instanceId ?? ""}:${event.timestampMs}`;
    if (seenPast.has(key)) continue;
    seenPast.add(key);
    dedupedPast.push(event);
  }

  const maxPast = upcoming.length > 0 ? 2 : 3;
  const keptPast = dedupedPast.slice(-maxPast);
  return [...keptPast, ...upcoming.slice(0, 1)];
}

export type ComparisonSummary =
  | { readonly kind: "empty" }
  | {
      readonly kind: "usageWithAlt";
      readonly inspectedName: string;
      readonly leftPercent: number;
      readonly altName: string;
      readonly altLeftPercent: number;
    }
  | {
      readonly kind: "usageSolo";
      readonly inspectedName: string;
      readonly leftPercent: number;
      readonly stale: boolean;
    }
  | {
      readonly kind: "metered";
      readonly inspectedName: string;
      readonly costUsd: number | null;
    }
  | {
      readonly kind: "unknownWithAlt";
      readonly inspectedName: string;
      readonly altName: string;
      readonly altLeftPercent: number;
    }
  | {
      readonly kind: "unknownSolo";
      readonly inspectedName: string;
    };

export function deriveAccountComparison(
  accounts: readonly ConsoleAccount[],
  inspected: ConsoleAccount | null,
): ComparisonSummary {
  if (!inspected || accounts.length === 0) return { kind: "empty" };
  const inspectedName = inspected.entry.displayName;
  if (inspected.billing === "metered") {
    return { kind: "metered", inspectedName, costUsd: inspected.costUsd };
  }
  const pct = clampUsagePercent(inspected.usedPercent);
  const alt = pickBestAlternative(accounts, inspected.entry.instanceId);
  if (pct !== null) {
    const leftPercent = Math.round(100 - pct);
    if (alt && alt.leftPercent > leftPercent) {
      return {
        kind: "usageWithAlt",
        inspectedName,
        leftPercent,
        altName: alt.account.entry.displayName,
        altLeftPercent: alt.leftPercent,
      };
    }
    return { kind: "usageSolo", inspectedName, leftPercent, stale: inspected.stale };
  }
  if (alt) {
    return {
      kind: "unknownWithAlt",
      inspectedName,
      altName: alt.account.entry.displayName,
      altLeftPercent: alt.leftPercent,
    };
  }
  return { kind: "unknownSolo", inspectedName };
}

export function isFiveHourWindow(window: ServerProviderUsageWindow | null): boolean {
  return window?.windowDurationMins === 300;
}
