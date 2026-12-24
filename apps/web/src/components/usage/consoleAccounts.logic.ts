import {
  USAGE_CONTRACT_VERSION,
  isProviderAvailable,
  type ModelSelection,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderUsageAccess,
  type ServerProvider,
  type ServerProviderAuth,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageBucket,
  type UsageLimitSourceAccount,
  type UsageLimitSourceSnapshots,
  type UsageProviderKind,
  type UsageSummary,
} from "@t3tools/contracts";
import {
  CHATGPT_USAGE_URL,
  CURSOR_USAGE_WINDOWS,
  collectProviderUsageLimits,
} from "@t3tools/shared/usageLimits";
import { isCompatibleUsageContractVersion } from "@t3tools/shared/usageMerge";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ConsoleAccount } from "./consoleView";
import { PROVIDER_PRESENTATION } from "./usageProviders";

const MINUTE = 60_000;
const STALE_AFTER_MS = 15 * MINUTE;
// `now` moves once a minute and another machine's clock can run ahead, so new readings postdate it.
const CLOCK_SKEW_MS = 5 * MINUTE;

const WINDOW_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

const USAGE_PROVIDER_BY_DRIVER = new Map<ProviderDriverKind, UsageProviderKind>(
  Object.entries(PROVIDER_PRESENTATION).map(([provider, value]) => [
    value.driverKind,
    provider as UsageProviderKind,
  ]),
);

const METERED_AUTH_TYPES = new Set([
  "apikey",
  "geminiapikey",
  "agentplatform",
  "bedrock",
  "amazonbedrock",
  "vertex",
  "vertexai",
  "foundry",
  "azurefoundry",
  "customendpoint",
]);

const SUBSCRIPTION_AUTH_TYPES = new Set(["chatgpt", "oauthpersonal", "oauthbusiness"]);
const CLAUDE_SUBSCRIPTION_TYPES = new Set(["free", "pro", "max", "ultra", "team", "enterprise"]);

const METERED_LABEL_PATTERN =
  /\b(?:api\s*key|bedrock|vertex|foundry|custom\s+api\s+endpoint|agent\s+platform|metered)\b/i;
const SUBSCRIPTION_LABEL_PATTERN =
  /\b(?:subscription|chatgpt\s+(?:free|go|plus|pro|business|team|enterprise)|claude\s+(?:free|pro|max|ultra|team|enterprise))\b/i;

const EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const URL_PATTERN = /\b(?:https?|wss?|file):\/\/\S+/i;
const LOCALHOST_PORT_PATTERN = /\blocalhost:\d+/i;
const UNIX_PATH_PATTERN = /(?:^|[\s(])(?:~\/|\/[^/\s]+\/[^/\s]+)/;
const WINDOWS_PATH_PATTERN = /[a-zA-Z]:\\/;
const SECRET_PATTERN =
  /\b(?:sk-[a-z0-9_-]{12,}|AIza[0-9a-zA-Z_-]{16,}|gh[pousr]_[a-zA-Z0-9]{16,}|xai-[a-zA-Z0-9_-]{12,}|eyJ[a-zA-Z0-9_-]{10,}|Bearer\s+\S+)/i;
const LONG_OPAQUE_TOKEN_PATTERN = /\b[a-f0-9]{24,}\b/i;

const CLAUDE_SCOPED_WEEKLY_PREFIX = "seven_day_";

function normalizeToken(value: string | undefined): string {
  return value
    ? value
        .trim()
        .toLowerCase()
        .replace(/[\s_-]+/g, "")
    : "";
}

function scopeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

function parseIsoMs(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function validIsoOrNull(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return parseIsoMs(trimmed) === null ? null : trimmed;
}

function isFreshTimestamp(checkedAt: string | null | undefined, now: number): boolean {
  const ms = parseIsoMs(checkedAt);
  if (ms === null) return false;
  const age = now - ms;
  return age >= -CLOCK_SKEW_MS && age <= STALE_AFTER_MS;
}

function hasWindowResetPassed(window: ServerProviderUsageWindow, now: number): boolean {
  const resetsAtMs = parseIsoMs(window.resetsAt);
  return resetsAtMs !== null && resetsAtMs <= now;
}

function sanitizePlan(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (
    EMAIL_PATTERN.test(trimmed) ||
    URL_PATTERN.test(trimmed) ||
    LOCALHOST_PORT_PATTERN.test(trimmed) ||
    UNIX_PATH_PATTERN.test(trimmed) ||
    WINDOWS_PATH_PATTERN.test(trimmed) ||
    SECRET_PATTERN.test(trimmed) ||
    LONG_OPAQUE_TOKEN_PATTERN.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function mappedAuthTypeLabel(
  auth: Pick<ServerProviderAuth, "type">,
  m: MessageResolver,
): string | null {
  switch (auth.type) {
    case "customEndpoint":
      return m(msg("Custom API endpoint"));
    case "gemini-api-key":
      return m(msg("Gemini API key"));
    case "agent-platform":
      return m(msg("Agent Platform"));
    case "oauth-personal":
      return m(msg("Google account"));
    case "oauth-business":
      return m(msg("Gemini Enterprise"));
    case "apiKey":
      return m(msg("API key"));
    case "bedrock":
    case "amazonBedrock":
      return m(msg("Amazon Bedrock"));
    case "chatgpt":
      return m(msg("ChatGPT"));
    default:
      return null;
  }
}

function isExplicitMeteredAuth(auth: ServerProviderAuth, driver: ProviderDriverKind): boolean {
  if (auth.type === "customEndpoint" || Boolean(auth.endpoint?.trim())) return true;
  if (METERED_AUTH_TYPES.has(normalizeToken(auth.type))) return true;
  const label = sanitizePlan(auth.label);
  if (label && METERED_LABEL_PATTERN.test(label) && !SUBSCRIPTION_LABEL_PATTERN.test(label)) {
    return true;
  }
  return driver === "claudeAgent" && normalizeToken(auth.type) === "apikey";
}

function isAntigravitySignInUnchecked(provider: ServerProvider): boolean {
  return (
    provider.driver === "antigravity" &&
    provider.installed &&
    provider.status === "warning" &&
    provider.auth.status === "unknown" &&
    (provider.auth.type === undefined ||
      provider.auth.type === "oauth-personal" ||
      provider.auth.type === "oauth-business")
  );
}

function resolveAuthLabel(
  entry: ProviderInstanceEntry,
  billing: ConsoleAccount["billing"],
  m: MessageResolver,
): string {
  const { status } = entry.snapshot.auth;
  if (status === "unauthenticated") return m(msg("Sign in needed"));
  if (status === "authenticated") {
    return billing === "metered" ? m(msg("Connected")) : m(msg("Signed in"));
  }
  return isAntigravitySignInUnchecked(entry.snapshot)
    ? m(msg("Sign-in not checked"))
    : m(msg("Status unknown"));
}

function resolveBilling(input: {
  readonly entry: ProviderInstanceEntry;
  readonly plan: string | null;
  readonly limits: ServerProviderUsageLimits | undefined;
  readonly windows: readonly ServerProviderUsageWindow[];
}): ConsoleAccount["billing"] {
  const { auth } = input.entry.snapshot;
  if (isExplicitMeteredAuth(auth, input.entry.driverKind)) return "metered";
  if (
    auth.subscriptionSharing === true ||
    input.limits?.externalUsage?.url === CHATGPT_USAGE_URL ||
    SUBSCRIPTION_AUTH_TYPES.has(normalizeToken(auth.type))
  ) {
    return "subscription";
  }
  if (
    input.entry.driverKind === "claudeAgent" &&
    CLAUDE_SUBSCRIPTION_TYPES.has(normalizeToken(auth.type))
  ) {
    return "subscription";
  }
  if (input.plan && SUBSCRIPTION_LABEL_PATTERN.test(input.plan)) return "subscription";
  if (
    input.limits?.zeroSpendCap === true ||
    input.windows.some(
      (window) =>
        window.kind === "session" ||
        window.kind === "weekly" ||
        window.kind === "monthly" ||
        window.id === "subscription",
    )
  ) {
    return "subscription";
  }
  return "unknown";
}

function baseAccountKey(
  driver: ProviderDriverKind,
  email: string | undefined,
  limits: ServerProviderUsageLimits | undefined,
): { readonly key: string; readonly kind: "email" | "fingerprint" } | null {
  const normalizedEmail = email?.trim().toLowerCase();
  if (normalizedEmail) return { key: `${driver}:${normalizedEmail}`, kind: "email" };
  const fingerprint = limits?.credentialFingerprint?.trim();
  return fingerprint ? { key: `${driver}:credential:${fingerprint}`, kind: "fingerprint" } : null;
}

function validWindows(limits: ServerProviderUsageLimits | undefined): ServerProviderUsageWindow[] {
  if (!limits || limits.unavailable !== undefined) return [];
  const valid: ServerProviderUsageWindow[] = [];
  for (const window of limits.windows) {
    if (typeof window.usedPercent !== "number" || !Number.isFinite(window.usedPercent)) continue;
    const clamped = Math.max(0, Math.min(100, window.usedPercent));
    valid.push(clamped === window.usedPercent ? window : { ...window, usedPercent: clamped });
  }
  return valid;
}

function isUsableLimits(
  limits: ServerProviderUsageLimits | undefined,
): limits is ServerProviderUsageLimits {
  return validWindows(limits).length > 0;
}

function preferCandidateTimestamp(
  currentCheckedAt: string | null | undefined,
  candidateCheckedAt: string | null | undefined,
  now: number,
): boolean {
  const candidateMs = parseIsoMs(candidateCheckedAt);
  if (candidateMs === null) return false;
  const currentMs = parseIsoMs(currentCheckedAt);
  if (currentMs === null) return true;
  const candidateFuture = candidateMs > now + CLOCK_SKEW_MS;
  const currentFuture = currentMs > now + CLOCK_SKEW_MS;
  if (currentFuture && !candidateFuture) return true;
  if (candidateFuture && !currentFuture) return false;
  return candidateMs > currentMs;
}

function buildWorkspaceIndex(
  entries: readonly ProviderInstanceEntry[],
  sources: UsageLimitSourceSnapshots,
): ReadonlyMap<string, ReadonlySet<string>> {
  const workspaces = new Map<string, Set<string>>();
  const record = (
    driver: ProviderDriverKind,
    email: string | undefined,
    workspaceId: string | undefined,
    limits: ServerProviderUsageLimits | undefined,
  ) => {
    const trimmedWorkspace = workspaceId?.trim();
    if (!trimmedWorkspace) return;
    const base = baseAccountKey(driver, email, limits);
    if (!base) return;
    const known = workspaces.get(base.key) ?? new Set<string>();
    known.add(trimmedWorkspace);
    workspaces.set(base.key, known);
  };
  for (const entry of entries) {
    if (isExplicitMeteredAuth(entry.snapshot.auth, entry.driverKind)) continue;
    record(
      entry.driverKind,
      entry.snapshot.auth.email,
      entry.snapshot.auth.workspaceId,
      entry.snapshot.usageLimits,
    );
  }
  for (const source of sources) {
    for (const account of source.accounts) {
      record(account.driver, account.email, account.workspaceId, account.usageLimits);
    }
  }
  return workspaces;
}

function findMatchingHubAccount(input: {
  readonly entry: ProviderInstanceEntry;
  readonly entries: readonly ProviderInstanceEntry[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly workspaces: ReadonlyMap<string, ReadonlySet<string>>;
  readonly now: number;
}): UsageLimitSourceAccount | null {
  const { entry, entries, sources, workspaces, now } = input;
  const { snapshot } = entry;
  if (!snapshot.enabled || !snapshot.installed || !isProviderAvailable(snapshot)) return null;
  if (snapshot.auth.status === "unauthenticated") return null;
  if (isExplicitMeteredAuth(snapshot.auth, entry.driverKind)) return null;

  const entryBase = baseAccountKey(entry.driverKind, snapshot.auth.email, snapshot.usageLimits);
  if (!entryBase) return null;

  const known = workspaces.get(entryBase.key);
  const entryWorkspace = snapshot.auth.workspaceId?.trim();
  let entryKey: string;
  if (entryWorkspace) {
    entryKey = `${entryBase.key}:${entryWorkspace}`;
  } else {
    // Email-only siblings without workspace ids cannot prove they share one account.
    const hasEmailSibling =
      entryBase.kind === "email" &&
      entries.some(
        (other) =>
          other.instanceId !== entry.instanceId &&
          !isExplicitMeteredAuth(other.snapshot.auth, other.driverKind) &&
          baseAccountKey(other.driverKind, other.snapshot.auth.email, other.snapshot.usageLimits)
            ?.key === entryBase.key,
      );
    if (hasEmailSibling) return null;
    if (known && known.size > 1) return null;
    entryKey = known && known.size === 1 ? `${entryBase.key}:${[...known][0]}` : entryBase.key;
  }

  let best: UsageLimitSourceAccount | null = null;
  for (const source of sources) {
    for (const account of source.accounts) {
      if (account.driver !== entry.driverKind) continue;
      if (!isUsableLimits(account.usageLimits)) continue;
      const accountBase = baseAccountKey(account.driver, account.email, account.usageLimits);
      if (!accountBase || accountBase.key !== entryBase.key) continue;
      const accountWorkspace = account.workspaceId?.trim();
      let accountKey: string | null;
      if (accountWorkspace) {
        accountKey = `${accountBase.key}:${accountWorkspace}`;
      } else if (known && known.size > 1) {
        accountKey = null;
      } else if (known && known.size === 1) {
        accountKey = `${accountBase.key}:${[...known][0]}`;
      } else {
        accountKey = accountBase.key;
      }
      if (accountKey !== entryKey) continue;
      if (
        best === null ||
        preferCandidateTimestamp(best.usageLimits.checkedAt, account.usageLimits.checkedAt, now)
      ) {
        best = account;
      }
    }
  }
  return best;
}

function cursorWindowRank(id: string): number {
  const rank = CURSOR_USAGE_WINDOWS.findIndex((window) => window.id === id);
  return rank < 0 ? CURSOR_USAGE_WINDOWS.length : rank;
}

function sortWindows(
  driver: ProviderDriverKind,
  windows: readonly ServerProviderUsageWindow[],
): readonly ServerProviderUsageWindow[] {
  if (driver === "antigravity") {
    return windows.toSorted(
      (left, right) =>
        Number(!left.id.startsWith("gemini-")) - Number(!right.id.startsWith("gemini-")) ||
        left.id
          .replace(/-(5h|weekly|quota)$/, "")
          .localeCompare(right.id.replace(/-(5h|weekly|quota)$/, "")) ||
        WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind] ||
        left.id.localeCompare(right.id),
    );
  }
  if (driver === "cursor") {
    return windows.toSorted(
      (left, right) =>
        cursorWindowRank(left.id) - cursorWindowRank(right.id) || left.id.localeCompare(right.id),
    );
  }
  return windows.toSorted(
    (left, right) =>
      WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind] ||
      left.id.localeCompare(right.id),
  );
}

function isWindowAccountWide(
  driver: ProviderDriverKind,
  window: ServerProviderUsageWindow,
): boolean {
  if (window.modelIds !== undefined || window.providerIds !== undefined) return false;
  if (driver === "claudeAgent" && window.id.startsWith(CLAUDE_SCOPED_WEEKLY_PREFIX)) return false;
  return true;
}

function windowAppliesToModel(
  driver: ProviderDriverKind,
  window: ServerProviderUsageWindow,
  model: string,
  hasCodexPlanWindows: boolean,
): boolean {
  if (window.modelIds !== undefined && !window.modelIds.includes(model)) return false;
  if (window.providerIds !== undefined && !window.providerIds.includes(model.split("/")[0] ?? "")) {
    return false;
  }
  switch (driver) {
    case "claudeAgent":
      if (window.id.startsWith(CLAUDE_SCOPED_WEEKLY_PREFIX)) {
        return scopeToken(model).includes(window.id.slice(CLAUDE_SCOPED_WEEKLY_PREFIX.length));
      }
      return true;
    case "codex":
      return window.id !== "individual" || !hasCodexPlanWindows;
    case "cursor": {
      if (window.id === "autoPercentUsed") {
        return /^(auto|default|grok|composer)/.test(model);
      }
      return true;
    }
    case "antigravity": {
      const family = model.match(/^(gemini|claude|gpt)-/)?.[1];
      const pool = window.id.match(/^(gemini|claude|gpt|3p)-/)?.[1];
      return (
        pool === undefined ||
        family === undefined ||
        pool === family ||
        (pool === "3p" && (family === "claude" || family === "gpt"))
      );
    }
    case "opencode":
      return !window.id.startsWith("go_") || model.startsWith("opencode-go/");
    default:
      return true;
  }
}

function pickPrimaryWindow(
  driver: ProviderDriverKind,
  candidates: readonly ServerProviderUsageWindow[],
  selectedModel: string | null,
): ServerProviderUsageWindow | null {
  if (driver === "cursor") {
    const hasAuto = candidates.some((window) => window.id === "autoPercentUsed");
    const hasApi = candidates.some((window) => window.id === "apiPercentUsed");
    if (selectedModel !== null && !/^(auto|default|grok|composer)/.test(selectedModel) && hasApi) {
      return candidates.find((window) => window.id === "apiPercentUsed") ?? null;
    }
    const filtered =
      hasAuto && hasApi
        ? candidates.filter((window) => window.id !== "totalPercentUsed")
        : candidates;
    return (
      filtered.find((window) => window.kind === "session") ??
      filtered.find((window) => window.kind === "weekly") ??
      filtered.find((window) => window.kind === "monthly") ??
      filtered[0] ??
      null
    );
  }
  return (
    candidates.find((window) => window.kind === "session") ??
    candidates.find((window) => window.kind === "weekly") ??
    candidates.find((window) => window.kind === "monthly") ??
    candidates[0] ??
    null
  );
}

function pickWeeklyWindow(
  driver: ProviderDriverKind,
  candidates: readonly ServerProviderUsageWindow[],
): ServerProviderUsageWindow | null {
  return (
    candidates.find((window) => window.kind === "weekly" && isWindowAccountWide(driver, window)) ??
    candidates.find((window) => window.kind === "weekly") ??
    null
  );
}

function normalizePath(value: string): string {
  const raw = value.trim().replace(/\\/g, "/");
  const uncPrefix = raw.startsWith("//") ? "//" : "";
  const body = (uncPrefix ? raw.slice(2) : raw).replace(/\/+/g, "/");
  const full = `${uncPrefix}${body}`;
  const trimmed =
    full.length > 1 && full !== "//" && !/^[a-zA-Z]:\/$/.test(full)
      ? full.replace(/\/+$/, "")
      : full;
  return /^[a-zA-Z]:\//.test(trimmed) || trimmed.startsWith("//") ? trimmed.toLowerCase() : trimmed;
}

function runtimeHomePaths(entry: ProviderInstanceEntry): readonly string[] {
  const paths = entry.snapshot.runtimePaths;
  if (!paths) return [];
  const candidates = [paths.homePath, ...(paths.shadowHomePath ? [paths.shadowHomePath] : [])];
  return [...new Set(candidates.map(normalizePath).filter(Boolean))];
}

function sourceMatchesRuntimeHome(
  driver: ProviderDriverKind,
  home: string,
  sourcePath: string,
): boolean {
  if (sourcePath === home) return true;
  const separator = home.endsWith("/") ? "" : "/";
  if (driver === "codex" && sourcePath === `${home}${separator}sessions`) return true;
  if (driver === "claudeAgent" && sourcePath === `${home}${separator}projects`) return true;
  return false;
}

function hasActiveModelFilter(summary: UsageSummary): boolean {
  const filter = summary.modelFilter;
  if (!filter) return false;
  return (filter.include?.length ?? 0) > 0 || (filter.exclude?.length ?? 0) > 0;
}

function sumProviderReportedDollars(buckets: readonly UsageBucket[]): number | null {
  if (buckets.length === 0) return null;
  let total = 0;
  let records = 0;
  for (const bucket of buckets) {
    if (
      bucket.costSource !== "providerReported" ||
      bucket.unpricedRecords > 0 ||
      !Number.isFinite(bucket.costUsd) ||
      bucket.costUsd < 0
    ) {
      return null;
    }
    total += bucket.costUsd;
    records += bucket.records;
  }
  return records > 0 && Number.isFinite(total) ? total : null;
}

function resolveMeteredDailyCostUsd(input: {
  readonly entry: ProviderInstanceEntry;
  readonly entries: readonly ProviderInstanceEntry[];
  readonly billing: ConsoleAccount["billing"];
  readonly summary: UsageSummary | null;
}): number | null {
  const { entry, entries, billing, summary } = input;
  if (billing !== "metered" || summary === null) return null;
  if (!isCompatibleUsageContractVersion(summary.contractVersion, USAGE_CONTRACT_VERSION)) {
    return null;
  }
  if (summary.sinceDay !== summary.untilDay || hasActiveModelFilter(summary)) return null;

  const usageProvider = USAGE_PROVIDER_BY_DRIVER.get(entry.driverKind);
  if (!usageProvider) return null;

  const day = summary.untilDay;
  const providerEntries = entries.filter((candidate) => candidate.driverKind === entry.driverKind);
  const providerSources = summary.sources.filter(
    (source) => source.fingerprint.provider === usageProvider,
  );
  const providerBuckets = summary.buckets.filter(
    (bucket) => bucket.provider === usageProvider && bucket.day === day,
  );
  if (providerBuckets.length === 0) return null;

  const entryHomes = runtimeHomePaths(entry);
  if (entryHomes.length > 0) {
    const matchedSources = providerSources.filter((source) => {
      const normalizedSource = normalizePath(source.fingerprint.resolvedHomePath);
      return entryHomes.some((home) =>
        sourceMatchesRuntimeHome(entry.driverKind, home, normalizedSource),
      );
    });
    if (matchedSources.length !== 1) return null;
    const ownedSource = matchedSources[0]!;
    const ownedSourcePath = normalizePath(ownedSource.fingerprint.resolvedHomePath);

    // Every sibling must report disjoint runtime paths, otherwise it could share this transcript directory.
    const siblingsDisjoint = providerEntries.every((other) => {
      if (other.instanceId === entry.instanceId) return true;
      const otherHomes = runtimeHomePaths(other);
      if (otherHomes.length === 0) return false;
      return !otherHomes.some((home) =>
        sourceMatchesRuntimeHome(entry.driverKind, home, ownedSourcePath),
      );
    });
    if (!siblingsDisjoint) return null;
    if (
      ownedSource.status !== "ok" ||
      ownedSource.malformedRecords > 0 ||
      ownedSource.refreshing === true
    ) {
      return null;
    }
    if (providerBuckets.some((bucket) => bucket.sourcePath === undefined)) return null;
    const matchedBuckets = providerBuckets.filter(
      (bucket) =>
        bucket.sourcePath !== undefined && normalizePath(bucket.sourcePath) === ownedSourcePath,
    );
    return sumProviderReportedDollars(matchedBuckets);
  }

  if (providerEntries.length !== 1 || providerSources.length !== 1) return null;
  const onlySource = providerSources[0]!;
  if (
    onlySource.status !== "ok" ||
    onlySource.malformedRecords > 0 ||
    onlySource.refreshing === true
  ) {
    return null;
  }
  const onlySourcePath = normalizePath(onlySource.fingerprint.resolvedHomePath);
  if (
    providerBuckets.some(
      (bucket) =>
        bucket.sourcePath !== undefined && normalizePath(bucket.sourcePath) !== onlySourcePath,
    )
  ) {
    return null;
  }
  return sumProviderReportedDollars(providerBuckets);
}

const NO_READING = {
  windows: [],
  primary: null,
  weekly: null,
  usedPercent: null,
  checkedAt: null,
  stale: false,
  costUsd: null,
} satisfies Partial<ConsoleAccount>;

/** Projects environment provider instances into honest per-account console rows. */
export function consoleAccounts(input: {
  readonly entries: readonly ProviderInstanceEntry[];
  readonly selection: ModelSelection | null;
  readonly sources: UsageLimitSourceSnapshots;
  readonly summary: UsageSummary | null;
  readonly now: number;
  readonly resolve?: MessageResolver;
  /** A cached reading can outlive the permission it was read with, so "denied" drops it. */
  readonly usageAccess?: (id: ProviderInstanceId) => ProviderUsageAccess | undefined;
}): readonly ConsoleAccount[] {
  const { entries, selection, sources, summary, now, resolve = mSource, usageAccess } = input;
  const providers = entries.map((entry) => entry.snapshot);
  const workspaces = buildWorkspaceIndex(entries, sources);

  return entries.map((entry) => {
    const sharedReport = collectProviderUsageLimits(entry.instanceId, providers, sources, now);
    // Keep only this instance's entry from the shared report; a sibling may have won deduping.
    const ownLimits =
      sharedReport?.accounts.find((account) => account.instanceId === entry.instanceId)?.limits ??
      entry.snapshot.usageLimits;
    const matchedHub = findMatchingHubAccount({ entry, entries, sources, workspaces, now });
    const ownUsable = isUsableLimits(ownLimits);
    const hubUsable = matchedHub !== null;
    const useHub =
      hubUsable &&
      (!ownUsable ||
        preferCandidateTimestamp(ownLimits.checkedAt, matchedHub.usageLimits.checkedAt, now));
    const resolvedLimits = useHub ? matchedHub.usageLimits : ownLimits;
    const zeroSpendCap = ownLimits?.zeroSpendCap === true || resolvedLimits?.zeroSpendCap === true;
    const limits =
      resolvedLimits && zeroSpendCap && resolvedLimits.zeroSpendCap !== true
        ? { ...resolvedLimits, zeroSpendCap: true }
        : resolvedLimits;

    const nativePlan = sanitizePlan(entry.snapshot.auth.label);
    const hubPlan = matchedHub ? sanitizePlan(matchedHub.plan) : null;
    const plan =
      entry.snapshot.auth.type === "customEndpoint"
        ? mappedAuthTypeLabel(entry.snapshot.auth, resolve)
        : useHub && hubPlan !== null
          ? hubPlan
          : (nativePlan ?? hubPlan ?? mappedAuthTypeLabel(entry.snapshot.auth, resolve));

    const sortedWindows = sortWindows(entry.driverKind, validWindows(limits));
    const selectedModel =
      selection !== null && selection.instanceId === entry.instanceId
        ? selection.model.trim() || null
        : null;
    const hasCodexPlanWindows =
      entry.driverKind === "codex" &&
      sortedWindows.some((window) => window.id === "primary" || window.id === "secondary");
    const candidateWindows =
      selectedModel !== null
        ? sortedWindows.filter((window) =>
            windowAppliesToModel(entry.driverKind, window, selectedModel, hasCodexPlanWindows),
          )
        : sortedWindows.filter(
            (window) =>
              isWindowAccountWide(entry.driverKind, window) &&
              (entry.driverKind !== "codex" || window.id !== "individual" || !hasCodexPlanWindows),
          );

    const primary = pickPrimaryWindow(entry.driverKind, candidateWindows, selectedModel);
    const weekly = pickWeeklyWindow(entry.driverKind, candidateWindows);
    const usedPercent = primary === null ? null : Math.round(primary.usedPercent);
    const checkedAt = validIsoOrNull(limits?.checkedAt);
    const hasReadableWindows =
      limits !== undefined && limits.unavailable === undefined && sortedWindows.length > 0;
    const stale = hasReadableWindows
      ? !isFreshTimestamp(limits.checkedAt, now) ||
        candidateWindows.some((window) => hasWindowResetPassed(window, now))
      : limits !== undefined && limits.unavailable === undefined && limits.zeroSpendCap === true
        ? !isFreshTimestamp(limits.checkedAt, now)
        : false;

    const billing = resolveBilling({ entry, plan, limits, windows: sortedWindows });
    const auth = resolveAuthLabel(entry, billing, resolve);
    const costUsd = resolveMeteredDailyCostUsd({ entry, entries, billing, summary });

    return {
      entry,
      plan,
      billing,
      auth,
      windows: sortedWindows,
      primary,
      weekly,
      usedPercent,
      checkedAt,
      stale,
      costUsd,
      ...(usageAccess?.(entry.instanceId) === "denied" ? NO_READING : {}),
    };
  });
}
