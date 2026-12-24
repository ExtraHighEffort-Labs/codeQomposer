import type { ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const USAGE_OBSERVATIONS_STORAGE_PREFIX = "t3code:usage-observations:v1:";
const SESSION_ALERT_THRESHOLD = 95;
const WEEKLY_ALERT_THRESHOLD = 80;
const MAX_SAMPLE_AGE_MS = 15 * 60_000;
const MAX_FUTURE_SKEW_MS = 5 * 60_000;
const MAX_BASELINE_AGE_MS = 60 * 60_000;
const MAX_SAMPLE_RETENTION_MS = 7 * 24 * 60 * 60_000;
const MIN_UNCHANGED_SAMPLE_GAP_MS = 15 * 60_000;
export const MAX_SAMPLES_PER_WINDOW = 48;
export const MAX_SAMPLES_PER_INSTANCE = 120;
export const MAX_ALERTS_PER_INSTANCE = 20;
export const MAX_INSTANCES_PER_ENV = 32;
const MAX_BASELINES_PER_INSTANCE = 24;
const RESET_CLOCK_ADVANCE_MS = 60_000;
const RESET_DROP_WITHOUT_CLOCK_SHIFT = 15;

const MAX_STORED_STRING_LENGTH = 128;

export type UsageObservationSettingKey = "session" | "weekly" | "reset";

export type UsageObservationWindowKind = ServerProviderUsageWindow["kind"];

export interface UsageObservationSample {
  readonly at: number;
  readonly windowId: string;
  readonly resetsAt: string | null;
  readonly usedPercent: number;
}

export type UsageObservationAlertKind = "session_threshold" | "weekly_threshold" | "reset";

export interface UsageObservationAlertRecord {
  readonly at: number;
  readonly kind: UsageObservationAlertKind;
  readonly windowId: string;
  readonly windowKind: UsageObservationWindowKind;
  readonly usedPercent: number;
}

export interface UsageObservationAlert {
  readonly at: number;
  readonly label: string;
}

export interface UsageObservationSettings {
  readonly session: boolean;
  readonly weekly: boolean;
  readonly reset: boolean;
}

export interface UsageObservationBaseline {
  readonly kind: UsageObservationWindowKind;
  readonly usedPercent: number;
  readonly resetsAt: string | null;
  readonly at: number;
  readonly thresholdAlerted: boolean;
}

export interface UsageObservationInstanceState {
  readonly authHash: string | null;
  readonly credentialHash: string | null;
  readonly updatedAt: number;
  readonly settings: UsageObservationSettings;
  readonly samples: readonly UsageObservationSample[];
  readonly alerts: readonly UsageObservationAlertRecord[];
  readonly baselines: Readonly<Record<string, UsageObservationBaseline>>;
}

export interface UsageObservationEnvState {
  readonly version: 1;
  readonly instances: Readonly<Record<string, UsageObservationInstanceState>>;
}

const StoredStringSchema = Schema.String.check(Schema.isMaxLength(MAX_STORED_STRING_LENGTH));
const PercentSchema = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 }));
const WindowKindSchema = Schema.Literals(["session", "weekly", "monthly", "other"]);

const UsageObservationSettingsSchema = Schema.Struct({
  session: Schema.Boolean,
  weekly: Schema.Boolean,
  reset: Schema.Boolean,
});

const UsageObservationSampleSchema = Schema.Struct({
  at: Schema.Number,
  windowId: StoredStringSchema,
  resetsAt: Schema.NullOr(StoredStringSchema),
  usedPercent: PercentSchema,
});

const UsageObservationAlertRecordSchema = Schema.Struct({
  at: Schema.Number,
  kind: Schema.Literals(["session_threshold", "weekly_threshold", "reset"]),
  windowId: StoredStringSchema,
  windowKind: WindowKindSchema,
  usedPercent: PercentSchema,
});

const UsageObservationBaselineSchema = Schema.Struct({
  kind: WindowKindSchema,
  usedPercent: PercentSchema,
  resetsAt: Schema.NullOr(StoredStringSchema),
  at: Schema.Number,
  thresholdAlerted: Schema.Boolean,
});

const UsageObservationInstanceStateSchema = Schema.Struct({
  authHash: Schema.NullOr(Schema.String.check(Schema.isMaxLength(32))),
  credentialHash: Schema.NullOr(Schema.String.check(Schema.isMaxLength(32))),
  updatedAt: Schema.Number,
  settings: UsageObservationSettingsSchema,
  samples: Schema.Array(UsageObservationSampleSchema),
  alerts: Schema.Array(UsageObservationAlertRecordSchema),
  baselines: Schema.Record(Schema.String, UsageObservationBaselineSchema),
});

const UsageObservationEnvStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  instances: Schema.Record(Schema.String, UsageObservationInstanceStateSchema),
});

const EnvStateJsonCodec = Schema.fromJsonString(UsageObservationEnvStateSchema);
const decodeEnvStateJson = Schema.decodeUnknownOption(EnvStateJsonCodec);
const encodeEnvStateJson = Schema.encodeSync(EnvStateJsonCodec);

export const DEFAULT_USAGE_OBSERVATION_SETTINGS: UsageObservationSettings = {
  session: false,
  weekly: false,
  reset: false,
};

export const EMPTY_USAGE_OBSERVATION_ENV_STATE: UsageObservationEnvState = {
  version: 1,
  instances: {},
};

const EMPTY_USAGE_OBSERVATION_INSTANCE_STATE: UsageObservationInstanceState = {
  authHash: null,
  credentialHash: null,
  updatedAt: 0,
  settings: DEFAULT_USAGE_OBSERVATION_SETTINGS,
  samples: [],
  alerts: [],
  baselines: {},
};

export type UsageObservationStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function usageObservationsStorageKey(environmentId: string): string {
  return `${USAGE_OBSERVATIONS_STORAGE_PREFIX}${encodeURIComponent(environmentId)}`;
}

export function getSafeLocalStorage(): UsageObservationStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function decodeEnvironmentObservations(serialized: string | null): UsageObservationEnvState {
  if (serialized === null) return EMPTY_USAGE_OBSERVATION_ENV_STATE;
  const decoded = decodeEnvStateJson(serialized);
  return Option.isSome(decoded) ? decoded.value : EMPTY_USAGE_OBSERVATION_ENV_STATE;
}

export function readEnvironmentObservations(
  storage: UsageObservationStorageLike | null,
  environmentId: string,
): UsageObservationEnvState {
  if (!storage) return EMPTY_USAGE_OBSERVATION_ENV_STATE;
  try {
    return decodeEnvironmentObservations(
      storage.getItem(usageObservationsStorageKey(environmentId)),
    );
  } catch {
    return EMPTY_USAGE_OBSERVATION_ENV_STATE;
  }
}

export function writeEnvironmentObservations(
  storage: UsageObservationStorageLike | null,
  environmentId: string,
  state: UsageObservationEnvState,
): void {
  if (!storage) return;
  try {
    storage.setItem(usageObservationsStorageKey(environmentId), encodeEnvStateJson(state));
  } catch {
    // Storage may be full or blocked; keep in-memory observations working for this session.
  }
}

export function removeEnvironmentObservations(
  storage: UsageObservationStorageLike | null,
  environmentId: string,
): void {
  if (!storage) return;
  try {
    storage.removeItem(usageObservationsStorageKey(environmentId));
  } catch {
    // Ignore storage removal errors; in-memory state is still cleared.
  }
}

function hashIdentityParts(parts: readonly string[]): string | null {
  if (parts.every((part) => part.length === 0)) return null;
  const input = parts.join("\0");
  // Dual 32-bit FNV-1a produces a compact non-reversible digest so emails and fingerprints stay out of storage.
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function computeAuthIdentityHash(provider: ServerProvider): string | null {
  return hashIdentityParts([
    provider.auth.email?.trim().toLowerCase() ?? "",
    provider.auth.profileId?.trim() ?? "",
    provider.auth.workspaceId?.trim() ?? "",
    provider.auth.endpoint?.trim() ?? "",
  ]);
}

export function computeCredentialIdentityHash(provider: ServerProvider): string | null {
  return hashIdentityParts([
    provider.auth.email?.trim().toLowerCase() ?? "",
    provider.auth.profileId?.trim() ?? "",
    provider.auth.workspaceId?.trim() ?? "",
    provider.auth.endpoint?.trim() ?? "",
    provider.usageLimits?.credentialFingerprint?.trim() ?? "",
  ]);
}

function hasStoredHistory(instance: UsageObservationInstanceState): boolean {
  return (
    instance.samples.length > 0 ||
    instance.alerts.length > 0 ||
    Object.keys(instance.baselines).length > 0
  );
}

function hasCustomSettings(instance: UsageObservationInstanceState): boolean {
  return instance.settings.session || instance.settings.weekly || instance.settings.reset;
}

export function getInstanceObservations(
  envState: UsageObservationEnvState,
  instanceId: string,
): UsageObservationInstanceState {
  return Object.hasOwn(envState.instances, instanceId)
    ? envState.instances[instanceId]!
    : EMPTY_USAGE_OBSERVATION_INSTANCE_STATE;
}

/** Prevents even a single-frame flash of a prior account's samples before the host effect runs. */
export function hasMatchingObservationIdentity(
  instance: UsageObservationInstanceState,
  provider: ServerProvider,
): boolean {
  if (provider.auth.status === "unauthenticated") return false;
  if (instance.authHash !== computeAuthIdentityHash(provider)) return false;
  const limits = provider.usageLimits;
  if (limits !== undefined && limits.unavailable === undefined) {
    return instance.credentialHash === computeCredentialIdentityHash(provider);
  }
  return true;
}

function roundPercent(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  const clamped = Math.max(0, Math.min(100, value));
  return Math.round(clamped * 10) / 10;
}

function parseIsoMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeResetsAt(value: string | undefined): string | null {
  if (!value || value.length > MAX_STORED_STRING_LENGTH) return null;
  return parseIsoMs(value) === null ? null : value;
}

function thresholdForWindowKind(kind: UsageObservationWindowKind): number | null {
  if (kind === "session") return SESSION_ALERT_THRESHOLD;
  if (kind === "weekly") return WEEKLY_ALERT_THRESHOLD;
  return null;
}

function boundSamples(
  samples: readonly UsageObservationSample[],
  nowMs: number,
): readonly UsageObservationSample[] {
  const cutoff = nowMs - MAX_SAMPLE_RETENTION_MS;
  const fresh = samples
    .filter(
      (sample) =>
        Number.isFinite(sample.at) &&
        sample.at >= cutoff &&
        sample.at <= nowMs + MAX_FUTURE_SKEW_MS,
    )
    .toSorted((left, right) => left.at - right.at || left.windowId.localeCompare(right.windowId));

  const keptByWindow = new Map<string, number>();
  const perWindow: UsageObservationSample[] = [];
  for (let i = fresh.length - 1; i >= 0; i -= 1) {
    const sample = fresh[i]!;
    const count = keptByWindow.get(sample.windowId) ?? 0;
    if (count >= MAX_SAMPLES_PER_WINDOW) continue;
    keptByWindow.set(sample.windowId, count + 1);
    perWindow.push(sample);
  }
  perWindow.reverse();
  return perWindow.length > MAX_SAMPLES_PER_INSTANCE
    ? perWindow.slice(perWindow.length - MAX_SAMPLES_PER_INSTANCE)
    : perWindow;
}

function boundAlerts(
  alerts: readonly UsageObservationAlertRecord[],
  nowMs: number,
): readonly UsageObservationAlertRecord[] {
  const cutoff = nowMs - MAX_SAMPLE_RETENTION_MS;
  const fresh = alerts
    .filter(
      (alert) =>
        Number.isFinite(alert.at) && alert.at >= cutoff && alert.at <= nowMs + MAX_FUTURE_SKEW_MS,
    )
    .toSorted((left, right) => left.at - right.at || left.windowId.localeCompare(right.windowId));
  return fresh.length > MAX_ALERTS_PER_INSTANCE
    ? fresh.slice(fresh.length - MAX_ALERTS_PER_INSTANCE)
    : fresh;
}

function boundBaselines(
  baselines: Readonly<Record<string, UsageObservationBaseline>>,
): Readonly<Record<string, UsageObservationBaseline>> {
  const entries = Object.entries(baselines);
  if (entries.length <= MAX_BASELINES_PER_INSTANCE) return baselines;
  entries.sort((left, right) => right[1].at - left[1].at || left[0].localeCompare(right[0]));
  return Object.fromEntries(entries.slice(0, MAX_BASELINES_PER_INSTANCE));
}

function boundInstances(
  instances: Readonly<Record<string, UsageObservationInstanceState>>,
): Readonly<Record<string, UsageObservationInstanceState>> {
  const entries = Object.entries(instances);
  if (entries.length <= MAX_INSTANCES_PER_ENV) return instances;
  entries.sort((left, right) => {
    const customDiff = Number(hasCustomSettings(right[1])) - Number(hasCustomSettings(left[1]));
    if (customDiff !== 0) return customDiff;
    return right[1].updatedAt - left[1].updatedAt || left[0].localeCompare(right[0]);
  });
  return Object.fromEntries(entries.slice(0, MAX_INSTANCES_PER_ENV));
}

function clearedInstance(
  existing: UsageObservationInstanceState,
  authHash: string | null,
  credentialHash: string | null,
  nowMs: number,
): UsageObservationInstanceState {
  return {
    authHash,
    credentialHash,
    updatedAt: nowMs,
    settings: existing.settings,
    samples: [],
    alerts: [],
    baselines: {},
  };
}

function setInstance(
  envState: UsageObservationEnvState,
  instanceId: string,
  instance: UsageObservationInstanceState,
): UsageObservationEnvState {
  return {
    version: 1,
    instances: boundInstances({
      ...envState.instances,
      [instanceId]: instance,
    }),
  };
}

function isReportedReset(
  prev: UsageObservationBaseline,
  usedPercent: number,
  resetsAt: string | null,
): boolean {
  const prevResetMs = parseIsoMs(prev.resetsAt);
  const nextResetMs = parseIsoMs(resetsAt);
  const resetClockAdvanced =
    prevResetMs !== null &&
    nextResetMs !== null &&
    nextResetMs > prevResetMs + RESET_CLOCK_ADVANCE_MS;
  if (resetClockAdvanced && usedPercent < prev.usedPercent) return true;
  const clockUnmovedOrMissing =
    prevResetMs === null ||
    nextResetMs === null ||
    Math.abs(nextResetMs - prevResetMs) <= RESET_CLOCK_ADVANCE_MS;
  return clockUnmovedOrMissing && prev.usedPercent - usedPercent >= RESET_DROP_WITHOUT_CLOCK_SHIFT;
}

export interface ObservationUpdateResult {
  readonly state: UsageObservationEnvState;
  readonly changed: boolean;
  readonly events: readonly UsageObservationAlertRecord[];
}

export function applyProviderObservation(
  envState: UsageObservationEnvState,
  instanceId: string,
  provider: ServerProvider,
  nowMs: number,
): ObservationUpdateResult {
  const existing = Object.hasOwn(envState.instances, instanceId)
    ? envState.instances[instanceId]
    : undefined;

  if (provider.auth.status === "unauthenticated") {
    if (
      existing &&
      (hasStoredHistory(existing) || existing.authHash !== null || existing.credentialHash !== null)
    ) {
      return {
        state: setInstance(envState, instanceId, clearedInstance(existing, null, null, nowMs)),
        changed: true,
        events: [],
      };
    }
    return { state: envState, changed: false, events: [] };
  }

  if (!provider.enabled || !provider.installed || provider.availability === "unavailable") {
    return { state: envState, changed: false, events: [] };
  }

  // The status cached before this run's first check has no reading and omits Claude's organization id.
  if (provider.modelsIncomplete && !provider.usageLimits) {
    return { state: envState, changed: false, events: [] };
  }

  const authHash = computeAuthIdentityHash(provider);
  let current = existing ?? EMPTY_USAGE_OBSERVATION_INSTANCE_STATE;
  let cleared = false;

  if (existing && existing.authHash !== authHash) {
    if (hasStoredHistory(existing) || existing.credentialHash !== null) {
      current = clearedInstance(existing, authHash, null, nowMs);
      cleared = true;
    } else {
      current = { ...existing, authHash };
    }
  }

  const limits = provider.usageLimits;
  if (!limits || limits.unavailable !== undefined || limits.windows.length === 0) {
    if (cleared) {
      return { state: setInstance(envState, instanceId, current), changed: true, events: [] };
    }
    return { state: envState, changed: false, events: [] };
  }

  const credentialHash = computeCredentialIdentityHash(provider);
  if (existing && !cleared && existing.credentialHash !== credentialHash) {
    if (hasStoredHistory(existing)) {
      current = clearedInstance(existing, authHash, credentialHash, nowMs);
      cleared = true;
    } else {
      current = { ...current, authHash, credentialHash };
    }
  }

  const checkedAtMs = parseIsoMs(limits.checkedAt);
  if (
    checkedAtMs === null ||
    nowMs - checkedAtMs > MAX_SAMPLE_AGE_MS ||
    checkedAtMs - nowMs > MAX_FUTURE_SKEW_MS
  ) {
    if (cleared) {
      return { state: setInstance(envState, instanceId, current), changed: true, events: [] };
    }
    return { state: envState, changed: false, events: [] };
  }

  const prunedSamples = boundSamples(current.samples, nowMs);
  const prunedAlerts = boundAlerts(current.alerts, nowMs);
  let changed =
    cleared ||
    prunedSamples.length !== current.samples.length ||
    prunedAlerts.length !== current.alerts.length;

  const latestByWindow = new Map<string, UsageObservationSample>();
  for (const sample of prunedSamples) {
    const prior = latestByWindow.get(sample.windowId);
    if (!prior || sample.at >= prior.at) {
      latestByWindow.set(sample.windowId, sample);
    }
  }

  const nextSamples = [...prunedSamples];
  const nextBaselines: Record<string, UsageObservationBaseline> = { ...current.baselines };
  const emitted: UsageObservationAlertRecord[] = [];

  for (const window of limits.windows) {
    const windowId = window.id.trim();
    if (windowId.length === 0 || windowId.length > MAX_STORED_STRING_LENGTH) continue;
    const usedPercent = roundPercent(window.usedPercent);
    if (usedPercent === null) continue;
    const resetsAt = normalizeResetsAt(window.resetsAt);
    const prev = Object.hasOwn(nextBaselines, windowId) ? nextBaselines[windowId] : undefined;

    if (prev !== undefined) {
      if (checkedAtMs < prev.at) continue;
      if (
        checkedAtMs === prev.at &&
        usedPercent === prev.usedPercent &&
        resetsAt === prev.resetsAt
      ) {
        continue;
      }
    }

    const latest = latestByWindow.get(windowId);
    if (
      !latest ||
      (checkedAtMs >= latest.at &&
        (latest.usedPercent !== usedPercent ||
          latest.resetsAt !== resetsAt ||
          checkedAtMs - latest.at >= MIN_UNCHANGED_SAMPLE_GAP_MS))
    ) {
      const sample: UsageObservationSample = { at: checkedAtMs, windowId, resetsAt, usedPercent };
      nextSamples.push(sample);
      latestByWindow.set(windowId, sample);
      changed = true;
    }

    const threshold = thresholdForWindowKind(window.kind);
    const baselineIsFresh = prev !== undefined && checkedAtMs - prev.at <= MAX_BASELINE_AGE_MS;
    let thresholdAlerted = threshold !== null && usedPercent >= threshold;

    if (baselineIsFresh) {
      const prevResetMs = parseIsoMs(prev.resetsAt);
      const nextResetMs = parseIsoMs(resetsAt);
      const resetClockAdvanced =
        prevResetMs !== null &&
        nextResetMs !== null &&
        nextResetMs > prevResetMs + RESET_CLOCK_ADVANCE_MS;
      const resetDetected = isReportedReset(prev, usedPercent, resetsAt);

      if (resetDetected && current.settings.reset) {
        emitted.push({
          at: checkedAtMs,
          kind: "reset",
          windowId,
          windowKind: window.kind,
          usedPercent,
        });
      }

      if (threshold !== null) {
        const settingKey = window.kind === "session" ? "session" : "weekly";
        const crossed =
          !resetDetected &&
          !resetClockAdvanced &&
          !prev.thresholdAlerted &&
          prev.usedPercent < threshold &&
          usedPercent >= threshold;
        if (crossed && current.settings[settingKey]) {
          emitted.push({
            at: checkedAtMs,
            kind: settingKey === "session" ? "session_threshold" : "weekly_threshold",
            windowId,
            windowKind: window.kind,
            usedPercent,
          });
        }
        thresholdAlerted = usedPercent >= threshold;
      }
    }

    const nextBaseline: UsageObservationBaseline = {
      kind: window.kind,
      usedPercent,
      resetsAt,
      at: checkedAtMs,
      thresholdAlerted,
    };
    if (
      !prev ||
      prev.kind !== nextBaseline.kind ||
      prev.usedPercent !== nextBaseline.usedPercent ||
      prev.resetsAt !== nextBaseline.resetsAt ||
      prev.at !== nextBaseline.at ||
      prev.thresholdAlerted !== nextBaseline.thresholdAlerted
    ) {
      nextBaselines[windowId] = nextBaseline;
      changed = true;
    }
  }

  if (!changed && emitted.length === 0) {
    return { state: envState, changed: false, events: [] };
  }

  const nextInstance: UsageObservationInstanceState = {
    authHash,
    credentialHash,
    updatedAt: Math.max(current.updatedAt, checkedAtMs),
    settings: current.settings,
    samples: boundSamples(nextSamples, nowMs),
    alerts: boundAlerts([...prunedAlerts, ...emitted], nowMs),
    baselines: boundBaselines(nextBaselines),
  };

  return {
    state: setInstance(envState, instanceId, nextInstance),
    changed: true,
    events: emitted,
  };
}

export function toggleUsageObservationSettingInState(
  envState: UsageObservationEnvState,
  instanceId: string,
  key: UsageObservationSettingKey,
  nowMs: number,
  identity?: { readonly authHash: string | null; readonly credentialHash: string | null },
): UsageObservationEnvState {
  const existing = Object.hasOwn(envState.instances, instanceId)
    ? envState.instances[instanceId]
    : undefined;
  const base = existing ?? EMPTY_USAGE_OBSERVATION_INSTANCE_STATE;
  const nextInstance: UsageObservationInstanceState = {
    ...base,
    authHash: existing ? base.authHash : (identity?.authHash ?? null),
    credentialHash: existing ? base.credentialHash : (identity?.credentialHash ?? null),
    updatedAt: Math.max(base.updatedAt, nowMs),
    settings: {
      ...base.settings,
      [key]: !base.settings[key],
    },
  };
  return setInstance(envState, instanceId, nextInstance);
}
