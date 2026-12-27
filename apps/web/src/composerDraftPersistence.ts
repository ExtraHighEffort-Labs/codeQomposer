import * as Equal from "effect/Equal";
import type { PersistStorage, StorageValue } from "zustand/middleware";
import { createMemoryStorage, type StateStorage } from "./lib/storage";

export const COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS = 300;
const COMPOSER_DRAFT_MAX_TOMBSTONES_PER_MAP = 256;
const COMPOSER_DRAFT_TOMBSTONE_TTL_MS = 24 * 60 * 60 * 1000;
const COMPOSER_DRAFT_MAX_CLEARED_ENVIRONMENTS = 128;

export interface ComposerDraftPersistenceStatus {
  readonly durable: boolean;
  readonly pending: boolean;
  readonly failed: boolean;
}

export type ComposerDraftFlushResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "unavailable" | "failed" | "pending";
      /** Storage could not be read, so nothing was written and the next flush retries. */
      readonly readFailed?: true;
    };

export type ComposerDraftPersistenceFailureReason =
  | "unavailable"
  | "quota"
  | "security"
  | "corrupt"
  | "incompatible-version"
  | "read-failed"
  | "write-failed"
  | "serialize-failed";

export interface ComposerDraftPersistenceDiagnostics {
  readonly durable: boolean;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly failureReason: ComposerDraftPersistenceFailureReason | null;
  readonly storedVersion: number | null;
  readonly supportedVersion: number;
  readonly lastSavedRevision: number;
  readonly hasUnsavedLocalChanges: boolean;
}

export interface ComposerDraftEntryRevision {
  readonly rev: number;
  readonly ts: number;
  readonly promptChange?: "edit" | "erase";
  readonly deleted?: true;
  readonly promotedTo?: string;
}

export interface ComposerDraftEnvironmentClearStamp {
  readonly rev: number;
  readonly ts: number;
}

export interface ComposerDraftPersistenceMeta {
  readonly revision: number;
  readonly writerId: string;
  readonly drafts?: Readonly<Record<string, ComposerDraftEntryRevision>>;
  readonly draftThreads?: Readonly<Record<string, ComposerDraftEntryRevision>>;
  readonly logicalProjects?: Readonly<Record<string, ComposerDraftEntryRevision>>;
  readonly stickyModels?: Readonly<Record<string, ComposerDraftEntryRevision>>;
  readonly stickyOptions?: Readonly<Record<string, ComposerDraftEntryRevision>>;
  readonly stickyActiveProvider?: ComposerDraftEntryRevision;
  readonly clearedEnvironments?: Readonly<Record<string, ComposerDraftEnvironmentClearStamp>>;
}

export interface PersistedComposerDraftSlices<
  TDraft = unknown,
  TDraftThread = unknown,
  TModelSelection = unknown,
  TOptionsByModel = unknown,
  TProviderId extends string = string,
> {
  readonly draftsByThreadKey: Readonly<Record<string, TDraft>>;
  readonly draftThreadsByThreadKey: Readonly<Record<string, TDraftThread>>;
  readonly logicalProjectDraftThreadKeyByLogicalProjectKey: Readonly<Record<string, string>>;
  readonly stickyModelSelectionByProvider?: Readonly<Partial<Record<TProviderId, TModelSelection>>>;
  readonly stickyOptionsByModelByProvider?: Readonly<Partial<Record<TProviderId, TOptionsByModel>>>;
  readonly stickyActiveProvider?: TProviderId | null;
}

export interface CapturedComposerDraftSlices {
  readonly draftsByThreadKey: Readonly<Record<string, unknown>>;
  /** Drafts saved until their send finishes uploading. Partialize decides what they add. */
  readonly sendingDraftsByThreadKey?: Readonly<Record<string, unknown>>;
  readonly draftThreadsByThreadKey: Readonly<Record<string, unknown>>;
  readonly logicalProjectDraftThreadKeyByLogicalProjectKey: Readonly<Record<string, string>>;
  readonly stickyModelSelectionByProvider: Readonly<Record<string, unknown>>;
  readonly stickyOptionsByModelByProvider: Readonly<Record<string, unknown>>;
  readonly stickyActiveProvider: string | null;
}

export type ComposerPersistPayload<TStoreState, TPersistedState> =
  | { readonly capturedState: TStoreState }
  | TPersistedState;

export interface ReconcileExternalSlices {
  readonly drafts: ReadonlySet<string>;
  readonly draftThreads: ReadonlySet<string>;
  readonly logicalProjects: ReadonlySet<string>;
  readonly stickyModels: ReadonlySet<string>;
  readonly stickyOptions: ReadonlySet<string>;
  readonly stickyActiveProvider: boolean;
}

export type ParsedComposerDraftEnvelope =
  | { readonly kind: "empty" }
  | { readonly kind: "corrupt"; readonly raw: string }
  | { readonly kind: "incompatible"; readonly version: number; readonly raw: string }
  | {
      readonly kind: "legacy";
      readonly version: number;
      readonly rawState: unknown;
      readonly raw: string;
    }
  | {
      readonly kind: "compatible";
      readonly version: number;
      readonly rawState: unknown;
      readonly meta: ComposerDraftPersistenceMeta | null;
      readonly raw: string;
    };

interface LocalDirtyStamp {
  readonly baseRev: number;
  readonly ts: number;
  readonly deleted: boolean;
}

interface DirtyTrackingState {
  readonly drafts: Map<string, LocalDirtyStamp>;
  readonly draftThreads: Map<string, LocalDirtyStamp>;
  readonly logicalProjects: Map<string, LocalDirtyStamp>;
  readonly stickyModels: Map<string, LocalDirtyStamp>;
  readonly stickyOptions: Map<string, LocalDirtyStamp>;
  stickyActiveProvider: LocalDirtyStamp | null;
  readonly clearedEnvironments: Map<string, { readonly baseRev: number; readonly ts: number }>;
}

interface CommittedWrite<TPersistedState> {
  readonly version: number;
  readonly text: string;
  readonly merged: TPersistedState;
  readonly meta: ComposerDraftPersistenceMeta | null;
}

type PendingWrite<TStoreState, TPersistedState> =
  | {
      readonly kind: "captured";
      readonly state: TStoreState;
      readonly version: number;
      readonly forceWrite: boolean;
    }
  | {
      readonly kind: "raw";
      readonly value: StorageValue<ComposerPersistPayload<TStoreState, TPersistedState>>;
    };

const otherMaps = [
  ["draftThreadsByThreadKey", "draftThreads"],
  ["logicalProjectDraftThreadKeyByLogicalProjectKey", "logicalProjects"],
  ["stickyModelSelectionByProvider", "stickyModels"],
  ["stickyOptionsByModelByProvider", "stickyOptions"],
] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidStateStorage(
  candidate: Partial<StateStorage> | null | undefined,
): candidate is StateStorage {
  return (
    candidate !== null &&
    candidate !== undefined &&
    typeof candidate.getItem === "function" &&
    typeof candidate.setItem === "function" &&
    typeof candidate.removeItem === "function"
  );
}

export function resolveComposerDraftBaseStorage(explicitStorage?: Partial<StateStorage> | null): {
  readonly storage: StateStorage;
  readonly durable: boolean;
} {
  if (explicitStorage !== undefined) {
    return isValidStateStorage(explicitStorage)
      ? { storage: explicitStorage, durable: true }
      : { storage: createMemoryStorage(), durable: false };
  }
  try {
    const candidate = typeof localStorage !== "undefined" ? localStorage : undefined;
    if (isValidStateStorage(candidate)) {
      const flush = typeof window !== "undefined" && window.desktopBridge?.flushDraftStorage;
      if (flush) {
        // Chromium can buffer successful localStorage writes beyond a whole-app crash.
        return {
          durable: true,
          storage: {
            getItem: (key) => candidate.getItem(key),
            setItem(key, value) {
              candidate.setItem(key, value);
              void flush().catch(() => {});
            },
            removeItem(key) {
              candidate.removeItem(key);
              void flush().catch(() => {});
            },
          },
        };
      }
      return { storage: candidate, durable: true };
    }
  } catch {
    // Accessing globalThis.localStorage throws SecurityError in restricted browser contexts.
  }
  return { storage: createMemoryStorage(), durable: false };
}

export function classifyComposerStorageError(
  error: unknown,
  phase: "read" | "write" | "serialize",
): ComposerDraftPersistenceFailureReason {
  if (phase === "serialize") {
    return "serialize-failed";
  }
  if (error !== null && typeof error === "object") {
    const candidate = error as { name?: unknown; code?: unknown; message?: unknown };
    const name = typeof candidate.name === "string" ? candidate.name : "";
    const code = typeof candidate.code === "number" ? candidate.code : -1;
    const message = typeof candidate.message === "string" ? candidate.message : "";
    if (
      name === "QuotaExceededError" ||
      name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      code === 22 ||
      code === 1014 ||
      /quota/i.test(message)
    ) {
      return "quota";
    }
    if (name === "SecurityError" || /security|denied|not allowed/i.test(message)) {
      return "security";
    }
  }
  return phase === "read" ? "read-failed" : "write-failed";
}

function parseEntryRevision(value: unknown): ComposerDraftEntryRevision | null {
  if (!isPlainRecord(value)) return null;
  const rev = value.rev;
  const ts = value.ts;
  if (
    typeof rev !== "number" ||
    !Number.isFinite(rev) ||
    rev < 0 ||
    typeof ts !== "number" ||
    !Number.isFinite(ts)
  ) {
    return null;
  }
  const entry: ComposerDraftEntryRevision =
    value.promptChange === "edit" || value.promptChange === "erase"
      ? { rev, ts, promptChange: value.promptChange }
      : { rev, ts };
  if (value.deleted !== true) return entry;
  return typeof value.promotedTo === "string"
    ? { ...entry, deleted: true, promotedTo: value.promotedTo }
    : { ...entry, deleted: true };
}

function parseEntryRevisionMap(
  value: unknown,
): Record<string, ComposerDraftEntryRevision> | undefined {
  if (!isPlainRecord(value)) return undefined;
  const result: Record<string, ComposerDraftEntryRevision> = {};
  let count = 0;
  for (const [key, entry] of Object.entries(value)) {
    const parsed = parseEntryRevision(entry);
    if (parsed !== null) {
      result[key] = parsed;
      count += 1;
    }
  }
  return count > 0 ? result : undefined;
}

function parseClearedEnvironments(
  value: unknown,
): Record<string, ComposerDraftEnvironmentClearStamp> | undefined {
  if (!isPlainRecord(value)) return undefined;
  const result: Record<string, ComposerDraftEnvironmentClearStamp> = {};
  let count = 0;
  for (const [envId, entry] of Object.entries(value)) {
    if (!isPlainRecord(entry)) continue;
    const rev = entry.rev;
    const ts = entry.ts;
    if (
      typeof rev === "number" &&
      Number.isFinite(rev) &&
      rev >= 0 &&
      typeof ts === "number" &&
      Number.isFinite(ts)
    ) {
      result[envId] = { rev, ts };
      count += 1;
    }
  }
  return count > 0 ? result : undefined;
}

function parsePersistenceMeta(value: unknown): ComposerDraftPersistenceMeta | null {
  if (!isPlainRecord(value)) return null;
  const revision = value.revision;
  const writerId = value.writerId;
  if (
    typeof revision !== "number" ||
    !Number.isFinite(revision) ||
    revision < 0 ||
    typeof writerId !== "string" ||
    writerId.length === 0
  ) {
    return null;
  }
  const drafts = parseEntryRevisionMap(value.drafts);
  const draftThreads = parseEntryRevisionMap(value.draftThreads);
  const logicalProjects = parseEntryRevisionMap(value.logicalProjects);
  const stickyModels = parseEntryRevisionMap(value.stickyModels);
  const stickyOptions = parseEntryRevisionMap(value.stickyOptions);
  const stickyActiveProvider = parseEntryRevision(value.stickyActiveProvider) ?? undefined;
  const clearedEnvironments = parseClearedEnvironments(value.clearedEnvironments);
  return {
    revision,
    writerId,
    ...(drafts ? { drafts } : {}),
    ...(draftThreads ? { draftThreads } : {}),
    ...(logicalProjects ? { logicalProjects } : {}),
    ...(stickyModels ? { stickyModels } : {}),
    ...(stickyOptions ? { stickyOptions } : {}),
    ...(stickyActiveProvider ? { stickyActiveProvider } : {}),
    ...(clearedEnvironments ? { clearedEnvironments } : {}),
  };
}

export function parseComposerDraftEnvelope(
  raw: string | null,
  supportedVersion: number,
): ParsedComposerDraftEnvelope {
  if (raw === null) {
    return { kind: "empty" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "corrupt", raw };
  }
  if (!isPlainRecord(parsed)) {
    return { kind: "corrupt", raw };
  }
  const version = parsed.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    return { kind: "corrupt", raw };
  }
  if (!isPlainRecord(parsed.state)) {
    return { kind: "corrupt", raw };
  }
  if (version > supportedVersion) {
    return { kind: "incompatible", version, raw };
  }
  if (version < supportedVersion) {
    return { kind: "legacy", version, rawState: parsed.state, raw };
  }
  return {
    kind: "compatible",
    version,
    rawState: parsed.state,
    meta: parsePersistenceMeta(parsed.meta),
    raw,
  };
}

function pruneEntryRevisions(
  entries: Readonly<Record<string, ComposerDraftEntryRevision>>,
  now: number,
): Record<string, ComposerDraftEntryRevision> | undefined {
  const live: Array<readonly [string, ComposerDraftEntryRevision]> = [];
  const tombstones: Array<readonly [string, ComposerDraftEntryRevision]> = [];
  for (const [key, entry] of Object.entries(entries)) {
    if (entry.deleted === true) {
      if (now - entry.ts <= COMPOSER_DRAFT_TOMBSTONE_TTL_MS) {
        tombstones.push([key, entry]);
      }
    } else {
      live.push([key, entry]);
    }
  }
  if (tombstones.length > COMPOSER_DRAFT_MAX_TOMBSTONES_PER_MAP) {
    tombstones.sort((left, right) => right[1].rev - left[1].rev || right[1].ts - left[1].ts);
    tombstones.length = COMPOSER_DRAFT_MAX_TOMBSTONES_PER_MAP;
  }
  if (live.length === 0 && tombstones.length === 0) {
    return undefined;
  }
  const result: Record<string, ComposerDraftEntryRevision> = {};
  for (const [key, entry] of live) {
    result[key] = entry;
  }
  for (const [key, entry] of tombstones) {
    result[key] = entry;
  }
  return result;
}

function pruneClearedEnvironments(
  entries: Readonly<Record<string, ComposerDraftEnvironmentClearStamp>>,
  now: number,
): Record<string, ComposerDraftEnvironmentClearStamp> | undefined {
  const kept = Object.entries(entries).filter(
    ([, stamp]) => now - stamp.ts <= COMPOSER_DRAFT_TOMBSTONE_TTL_MS,
  );
  if (kept.length > COMPOSER_DRAFT_MAX_CLEARED_ENVIRONMENTS) {
    kept.sort((left, right) => right[1].rev - left[1].rev || right[1].ts - left[1].ts);
    kept.length = COMPOSER_DRAFT_MAX_CLEARED_ENVIRONMENTS;
  }
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

function doesStoredBeatLocal(input: {
  readonly storedEntry: ComposerDraftEntryRevision | undefined;
  readonly storedHasMeta: boolean;
  readonly storedValue: unknown;
  readonly baselineValue: unknown;
  readonly dirtyEntry: LocalDirtyStamp;
  readonly localDeleted: boolean;
  readonly permanentDeleteWhenTombstoned?: boolean;
}): boolean {
  const {
    storedEntry,
    storedHasMeta,
    storedValue,
    baselineValue,
    dirtyEntry,
    localDeleted,
    permanentDeleteWhenTombstoned,
  } = input;
  if (storedEntry !== undefined) {
    if (storedEntry.rev <= dirtyEntry.baseRev) {
      return false;
    }
    if (permanentDeleteWhenTombstoned && storedEntry.deleted === true && !localDeleted) {
      return true;
    }
    if (dirtyEntry.ts < storedEntry.ts) {
      return true;
    }
    if (dirtyEntry.ts === storedEntry.ts) {
      if (localDeleted && storedEntry.deleted !== true) {
        return false;
      }
      return true;
    }
    return false;
  }
  if (!storedHasMeta && storedValue === undefined && baselineValue !== undefined && !localDeleted) {
    return true;
  }
  return false;
}

interface MergeMapResult<V> {
  readonly merged: Record<string, V>;
  readonly entries: Record<string, ComposerDraftEntryRevision>;
  readonly acceptedLocalKeys: Set<string>;
  readonly reconcileKeys: Set<string>;
}

function isBlockedByLocalEnvironmentClear(
  localEnvClear: { readonly baseRev: number; readonly ts: number } | undefined,
  storedEntry: ComposerDraftEntryRevision | undefined,
): boolean {
  return (
    localEnvClear !== undefined &&
    (storedEntry === undefined ||
      storedEntry.rev <= localEnvClear.baseRev ||
      storedEntry.ts <= localEnvClear.ts)
  );
}

function mergeRecordWithRevisions<V>(input: {
  readonly stored: Readonly<Record<string, V>> | undefined;
  readonly storedEntries: Readonly<Record<string, ComposerDraftEntryRevision>> | undefined;
  readonly storedHasMeta: boolean;
  readonly local: Readonly<Record<string, V>> | undefined;
  readonly baseline: Readonly<Record<string, V>> | undefined;
  readonly dirty: ReadonlyMap<string, LocalDirtyStamp>;
  readonly knownRev: number;
  readonly nextRev: number;
  readonly now: number;
  readonly permanentDeleteWhenTombstoned?: boolean;
  readonly storedClearedEnvironments?: Readonly<Record<string, ComposerDraftEnvironmentClearStamp>>;
  readonly localClearedEnvironments?: ReadonlyMap<
    string,
    { readonly baseRev: number; readonly ts: number }
  >;
  readonly resolveEnvironmentId?: (key: string, value: V | undefined) => string | null;
  readonly mergeAccepted?: (input: {
    readonly key: string;
    readonly local: V;
    readonly baseline: V;
    readonly stored: V | undefined;
  }) => V;
  readonly isSuperseded?: (key: string, savedAt: number) => boolean;
}): MergeMapResult<V> {
  const stored = input.stored ?? {};
  const storedEntries = input.storedEntries ?? {};
  const local = input.local ?? {};
  const baseline = input.baseline ?? {};
  const resolveEnvironmentId =
    input.storedClearedEnvironments || input.localClearedEnvironments
      ? input.resolveEnvironmentId
      : undefined;
  const merged: Record<string, V> = {};
  const entries: Record<string, ComposerDraftEntryRevision> = {};
  const acceptedLocalKeys = new Set<string>();
  const reconcileKeys = new Set<string>();

  const allKeys = new Set([
    ...Object.keys(stored),
    ...Object.keys(storedEntries),
    ...Object.keys(local),
    ...Object.keys(baseline),
  ]);

  for (const key of allKeys) {
    const storedValue = stored[key];
    const storedEntry = storedEntries[key];
    const localValue = local[key];
    const baselineValue = baseline[key];
    const localChanged = !Equal.equals(localValue, baselineValue);

    const localEnvId =
      localValue !== undefined
        ? (resolveEnvironmentId?.(key, localValue) ?? null)
        : (resolveEnvironmentId?.(key, baselineValue ?? storedValue) ?? null);
    const storedEnvId =
      storedValue !== undefined
        ? (resolveEnvironmentId?.(key, storedValue) ?? null)
        : (resolveEnvironmentId?.(key, baselineValue ?? localValue) ?? null);

    if (localChanged) {
      const localDeleted = localValue === undefined;
      const dirtyEntry = input.dirty.get(key) ?? {
        baseRev: input.knownRev,
        ts: input.now,
        deleted: localDeleted,
      };
      const storedEnvClear =
        !localDeleted && localEnvId !== null
          ? input.storedClearedEnvironments?.[localEnvId]
          : undefined;
      const blockedByEnvRevocation =
        storedEnvClear !== undefined &&
        storedEnvClear.rev > dirtyEntry.baseRev &&
        dirtyEntry.ts <= storedEnvClear.ts;

      const localEnvClear =
        localDeleted && storedEnvId !== null
          ? input.localClearedEnvironments?.get(storedEnvId)
          : undefined;
      const overriddenByLocalEnvClear = isBlockedByLocalEnvironmentClear(
        localEnvClear,
        storedEntry,
      );

      const storedWins =
        blockedByEnvRevocation ||
        (!overriddenByLocalEnvClear &&
          doesStoredBeatLocal({
            storedEntry,
            storedHasMeta: input.storedHasMeta,
            storedValue,
            baselineValue,
            dirtyEntry,
            localDeleted,
            ...(input.permanentDeleteWhenTombstoned ? { permanentDeleteWhenTombstoned: true } : {}),
          }));

      if (storedWins) {
        const storedMatchesRevokedLocalEnv =
          blockedByEnvRevocation && storedValue !== undefined && storedEnvId === localEnvId;
        if (storedValue !== undefined && !storedMatchesRevokedLocalEnv) {
          merged[key] = storedValue;
        }
        if (storedEntry !== undefined && !storedMatchesRevokedLocalEnv) {
          entries[key] = storedEntry;
        } else if (blockedByEnvRevocation && storedEnvClear !== undefined) {
          entries[key] = { rev: storedEnvClear.rev, ts: storedEnvClear.ts, deleted: true };
        }
        if (!Equal.equals(merged[key], localValue)) {
          reconcileKeys.add(key);
        }
      } else {
        acceptedLocalKeys.add(key);
        if (localDeleted) {
          const deleteTs =
            overriddenByLocalEnvClear && localEnvClear !== undefined
              ? Math.max(dirtyEntry.ts, localEnvClear.ts)
              : dirtyEntry.ts;
          entries[key] = { rev: input.nextRev, ts: deleteTs, deleted: true };
        } else {
          merged[key] =
            input.mergeAccepted && baselineValue !== undefined
              ? input.mergeAccepted({
                  key,
                  local: localValue,
                  baseline: baselineValue,
                  stored: storedValue,
                })
              : localValue;
          entries[key] = { rev: input.nextRev, ts: dirtyEntry.ts };
          if (!Equal.equals(merged[key], localValue)) reconcileKeys.add(key);
        }
      }
      continue;
    }

    const localEnvClear =
      storedValue !== undefined && storedEnvId !== null
        ? input.localClearedEnvironments?.get(storedEnvId)
        : undefined;
    if (
      storedValue !== undefined &&
      localEnvClear !== undefined &&
      isBlockedByLocalEnvironmentClear(localEnvClear, storedEntry)
    ) {
      acceptedLocalKeys.add(key);
      if (localValue !== undefined && localEnvId !== storedEnvId) {
        merged[key] = localValue;
        entries[key] = { rev: input.nextRev, ts: localEnvClear.ts };
      } else {
        entries[key] = { rev: input.nextRev, ts: localEnvClear.ts, deleted: true };
        if (localValue !== undefined) {
          reconcileKeys.add(key);
        }
      }
      continue;
    }

    if (storedValue !== undefined) {
      merged[key] = storedValue;
    }
    if (storedEntry !== undefined) {
      entries[key] = storedEntry;
    }
    if (
      !Equal.equals(merged[key], localValue) &&
      !(storedEntry && input.isSuperseded?.(key, storedEntry.ts))
    ) {
      reconcileKeys.add(key);
    }
  }

  return { merged, entries, acceptedLocalKeys, reconcileKeys };
}

function createEmptyDirtyState(): DirtyTrackingState {
  return {
    drafts: new Map(),
    draftThreads: new Map(),
    logicalProjects: new Map(),
    stickyModels: new Map(),
    stickyOptions: new Map(),
    stickyActiveProvider: null,
    clearedEnvironments: new Map(),
  };
}

function hasAnyDirtyEntry(dirty: DirtyTrackingState): boolean {
  return (
    dirty.drafts.size > 0 ||
    dirty.draftThreads.size > 0 ||
    dirty.logicalProjects.size > 0 ||
    dirty.stickyModels.size > 0 ||
    dirty.stickyOptions.size > 0 ||
    dirty.stickyActiveProvider !== null ||
    dirty.clearedEnvironments.size > 0
  );
}

function clearDirtyState(dirty: DirtyTrackingState): void {
  dirty.drafts.clear();
  dirty.draftThreads.clear();
  dirty.logicalProjects.clear();
  dirty.stickyModels.clear();
  dirty.stickyOptions.clear();
  dirty.stickyActiveProvider = null;
  dirty.clearedEnvironments.clear();
}

interface CapturedSliceRefs extends CapturedComposerDraftSlices {
  edit:
    | { readonly next: CapturedComposerDraftSlices["draftsByThreadKey"]; readonly key: string }
    | undefined;
}

function captureSliceRefs(state: CapturedComposerDraftSlices): CapturedSliceRefs {
  return {
    edit: undefined,
    draftsByThreadKey: state.draftsByThreadKey,
    ...(state.sendingDraftsByThreadKey && {
      sendingDraftsByThreadKey: state.sendingDraftsByThreadKey,
    }),
    draftThreadsByThreadKey: state.draftThreadsByThreadKey,
    logicalProjectDraftThreadKeyByLogicalProjectKey:
      state.logicalProjectDraftThreadKeyByLogicalProjectKey,
    stickyModelSelectionByProvider: state.stickyModelSelectionByProvider,
    stickyOptionsByModelByProvider: state.stickyOptionsByModelByProvider,
    stickyActiveProvider: state.stickyActiveProvider,
  };
}

function sameNonDraftSlices(a: CapturedComposerDraftSlices, b: CapturedComposerDraftSlices) {
  return (
    a.draftThreadsByThreadKey === b.draftThreadsByThreadKey &&
    a.logicalProjectDraftThreadKeyByLogicalProjectKey ===
      b.logicalProjectDraftThreadKeyByLogicalProjectKey &&
    a.stickyModelSelectionByProvider === b.stickyModelSelectionByProvider &&
    a.stickyOptionsByModelByProvider === b.stickyOptionsByModelByProvider &&
    a.stickyActiveProvider === b.stickyActiveProvider
  );
}

function diffRecordRefs(
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  dirtyMap: Map<string, LocalDirtyStamp>,
  knownRev: number,
  now: number,
  edited?: string,
  movedAt?: (value: unknown) => number | undefined,
): boolean {
  if (prev === next) return false;
  let changed = false;
  function mark(key: string, deleted: boolean) {
    const moved = !deleted && edited === undefined ? movedAt?.(next[key]) : undefined;
    const ts = moved ?? now;
    dirtyMap.set(key, { baseRev: dirtyMap.get(key)?.baseRev ?? knownRev, ts, deleted });
    changed = true;
  }
  if (edited !== undefined) {
    if (prev[edited] !== next[edited]) mark(edited, next[edited] === undefined);
    return changed;
  }
  for (const key of Object.keys(next)) {
    if (prev[key] !== next[key]) mark(key, next[key] === undefined);
  }
  for (const key of Object.keys(prev)) {
    if (!(key in next) && prev[key] !== undefined) mark(key, true);
  }
  return changed;
}

let nextWriterSequence = 0;

function createWriterId(): string {
  nextWriterSequence += 1;
  return `composer-${nextWriterSequence}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface CreateComposerDraftPersistenceOptions<
  TStoreState extends CapturedComposerDraftSlices,
  TPersistedState extends PersistedComposerDraftSlices<
    TDraft,
    TDraftThread,
    TModelSelection,
    TOptionsByModel,
    TProviderId
  >,
  TDraft = unknown,
  TDraftThread = unknown,
  TModelSelection = unknown,
  TOptionsByModel = unknown,
  TProviderId extends string = string,
> {
  readonly storageKey: string;
  readonly version: number;
  readonly debounceMs?: number;
  readonly storage?: Partial<StateStorage> | null;
  readonly emptyPersistedState: TPersistedState;
  readonly emptyDraft?: TDraft;
  readonly isPromptErased?: (key: string) => boolean;
  /** With `baseline`, an attachment still being encoded keeps the bytes last saved for it. */
  readonly partialize: (
    state: TStoreState,
    baseline?: TPersistedState,
    stored?: TPersistedState,
  ) => TPersistedState;
  /** Combines an accepted local draft with what another tab saved since this tab last did. */
  readonly mergeDraft?: (input: {
    readonly key: string;
    readonly local: TDraft;
    readonly baseline: TDraft;
    readonly stored: TDraft | undefined;
  }) => TDraft;
  /** A draft another tab saved at `savedAt` that this tab has since sent and is still uploading. */
  readonly isSupersededDraft?: (key: string, savedAt: number) => boolean;
  readonly normalize: (rawState: unknown) => TPersistedState;
  readonly migrate: (rawState: unknown, version: number) => TPersistedState;
  readonly promotedThreadKey?: (state: TStoreState, draftId: string) => string | undefined;
  readonly reconcilePromotions?: (input: {
    readonly local: TPersistedState;
    readonly baseline: TPersistedState;
    readonly stored: TPersistedState;
    readonly meta: ComposerDraftPersistenceMeta;
    readonly knownRev: number;
    readonly editedAt: (key: string) => number | undefined;
    /** Marks a draft that already includes the stored copy, so the merge keeps it. */
    readonly acceptMerged: (key: string, editedAt: number | undefined) => void;
  }) => void;
  readonly resolveDraftEnvironmentId: (
    key: string,
    draft: TDraft | undefined,
    draftThread: TDraftThread | undefined,
  ) => string | null;
  readonly resolveDraftThreadEnvironmentId: (
    key: string,
    draftThread: TDraftThread | undefined,
  ) => string | null;
  readonly resolveLogicalProjectEnvironmentId: (
    logicalProjectKey: string,
    draftId: string | undefined,
    draftThreads: Readonly<Record<string, TDraftThread>>,
  ) => string | null;
  readonly getNow?: () => number;
}

export interface ComposerDraftPersistenceController<
  TStoreState extends CapturedComposerDraftSlices,
  TPersistedState extends PersistedComposerDraftSlices<unknown, unknown, unknown, unknown, string>,
> {
  readonly persistStorage: PersistStorage<ComposerPersistPayload<TStoreState, TPersistedState>>;
  readonly recordDraftEdit: (
    previous: TStoreState["draftsByThreadKey"],
    next: TStoreState["draftsByThreadKey"],
    key: string,
  ) => void;
  readonly isDurable: () => boolean;
  readonly getStatus: () => ComposerDraftPersistenceStatus;
  readonly getDiagnostics: () => ComposerDraftPersistenceDiagnostics;
  readonly subscribeStatus: (listener: () => void) => () => void;
  readonly subscribeDiagnostics: (listener: () => void) => () => void;
  readonly flush: () => ComposerDraftFlushResult;
  readonly flushInternal: () => ComposerDraftFlushResult;
  readonly readPersistedState: () => TPersistedState | null;
  readonly markEnvironmentCleared: (environmentId: string) => void;
  readonly onHydrateStart: () => void;
  readonly onHydrateFinish: (hydratedState: TStoreState) => void;
  readonly attachStore: (hooks: {
    readonly getState: () => TStoreState;
    readonly applyExternalState: (
      externalState: TPersistedState,
      changedSlices: ReconcileExternalSlices,
    ) => void;
    readonly hasUnpersistedAttachments?: (state: TStoreState) => boolean;
    /** Runs after each save. State it changes must not need saving. */
    readonly onSaved?: (saved: TPersistedState) => void;
  }) => void;
  readonly handleStorageEvent: (event: { readonly key: string | null }) => void;
  readonly handleVisibilityChange: (visibilityState: string) => void;
  readonly handlePageHide: () => void;
  readonly handleBeforeUnload: () => boolean;
  readonly attachBrowserListeners: (targets?: {
    readonly window?: Pick<EventTarget, "addEventListener" | "removeEventListener"> | null;
    readonly document?:
      | (Pick<EventTarget, "addEventListener" | "removeEventListener"> & {
          readonly visibilityState?: string;
        })
      | null;
  }) => () => void;
  readonly dispose: () => void;
}

interface PersistedPrompt {
  readonly prompt: string;
  readonly recoveredPrompts?: readonly string[];
}

export function createComposerDraftPersistence<
  TStoreState extends CapturedComposerDraftSlices,
  TPersistedState extends PersistedComposerDraftSlices<
    TDraft,
    TDraftThread,
    TModelSelection,
    TOptionsByModel,
    TProviderId
  >,
  TDraft extends PersistedPrompt = PersistedPrompt,
  TDraftThread = unknown,
  TModelSelection = unknown,
  TOptionsByModel = unknown,
  TProviderId extends string = string,
>(
  options: CreateComposerDraftPersistenceOptions<
    TStoreState,
    TPersistedState,
    TDraft,
    TDraftThread,
    TModelSelection,
    TOptionsByModel,
    TProviderId
  >,
): ComposerDraftPersistenceController<TStoreState, TPersistedState> {
  const { storage: baseStorage, durable } = resolveComposerDraftBaseStorage(options.storage);
  const debounceMs = options.debounceMs ?? COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS;
  const getNow = options.getNow ?? (() => Date.now());
  const writerId = createWriterId();

  let status: ComposerDraftPersistenceStatus = {
    durable,
    pending: false,
    failed: false,
  };
  let failureReason: ComposerDraftPersistenceFailureReason | null = durable ? null : "unavailable";
  let storedVersion: number | null = null;
  let lastSavedRevision = 0;
  let hasUnsavedLocalChanges = false;
  let storageBlocked = false;
  let readFailed = false;

  let baseline: TPersistedState = options.emptyPersistedState;
  let lastWrite: CommittedWrite<TPersistedState> | null = null;
  let knownRev = 0;
  let knownDraftEntries: ComposerDraftPersistenceMeta["drafts"];
  let lastCapturedRefs: CapturedSliceRefs | null = null;
  const dirty = createEmptyDirtyState();

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingWrite: PendingWrite<TStoreState, TPersistedState> | null = null;

  let isHydrating = false;
  let isApplyingExternalSync = false;
  let pendingHydration: Extract<
    ParsedComposerDraftEnvelope,
    { kind: "compatible" | "legacy" }
  > | null = null;
  let hydratedLegacySnapshot: { readonly raw: string; readonly state: TPersistedState } | null =
    null;

  let storeHooks: {
    readonly getState: () => TStoreState;
    readonly applyExternalState: (
      externalState: TPersistedState,
      changedSlices: ReconcileExternalSlices,
    ) => void;
    readonly hasUnpersistedAttachments?: (state: TStoreState) => boolean;
    readonly onSaved?: (saved: TPersistedState) => void;
  } | null = null;

  const statusListeners = new Set<() => void>();
  const diagnosticsListeners = new Set<() => void>();

  let diagnosticsSnapshot: ComposerDraftPersistenceDiagnostics = {
    durable,
    pending: false,
    failed: false,
    failureReason,
    storedVersion,
    supportedVersion: options.version,
    lastSavedRevision,
    hasUnsavedLocalChanges,
  };

  function emitState(next: {
    readonly pending?: boolean;
    readonly failed?: boolean;
    readonly failureReason?: ComposerDraftPersistenceFailureReason | null;
    readonly storedVersion?: number | null;
    readonly lastSavedRevision?: number;
    readonly hasUnsavedLocalChanges?: boolean;
  }): void {
    const nextPending = next.pending ?? status.pending;
    const nextFailed = next.failed ?? status.failed;
    const nextFailureReason = next.failureReason !== undefined ? next.failureReason : failureReason;
    const nextStoredVersion = next.storedVersion !== undefined ? next.storedVersion : storedVersion;
    const nextLastSavedRevision =
      next.lastSavedRevision !== undefined ? next.lastSavedRevision : lastSavedRevision;
    const nextHasUnsaved =
      next.hasUnsavedLocalChanges !== undefined
        ? next.hasUnsavedLocalChanges
        : hasUnsavedLocalChanges;

    const statusChanged = nextPending !== status.pending || nextFailed !== status.failed;
    const diagnosticsChanged =
      statusChanged ||
      nextFailureReason !== failureReason ||
      nextStoredVersion !== storedVersion ||
      nextLastSavedRevision !== lastSavedRevision ||
      nextHasUnsaved !== hasUnsavedLocalChanges;

    if (statusChanged) {
      status = { durable, pending: nextPending, failed: nextFailed };
    }
    failureReason = nextFailureReason;
    storedVersion = nextStoredVersion;
    lastSavedRevision = nextLastSavedRevision;
    hasUnsavedLocalChanges = nextHasUnsaved;

    if (diagnosticsChanged) {
      diagnosticsSnapshot = {
        durable,
        pending: status.pending,
        failed: status.failed,
        failureReason,
        storedVersion,
        supportedVersion: options.version,
        lastSavedRevision,
        hasUnsavedLocalChanges,
      };
    }

    if (statusChanged) {
      for (const listener of statusListeners) {
        listener();
      }
    }
    if (diagnosticsChanged) {
      for (const listener of diagnosticsListeners) {
        listener();
      }
    }
  }

  function clearDebounceTimer(): void {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  function readEnvelope(purpose: "hydrate" | "commit" | "retry" | "sync" | "peek") {
    const pending = purpose === "commit" ? { pending: true } : {};
    let raw: string | null;
    try {
      const value = baseStorage.getItem(options.storageKey);
      raw = typeof value === "string" ? value : null;
      readFailed = false;
    } catch (error) {
      readFailed = true;
      if (purpose !== "peek") {
        emitState({
          ...pending,
          failed: true,
          failureReason: classifyComposerStorageError(error, "read"),
        });
      }
      return null;
    }

    // Hydration needs the original JSON. Only reuse normalized data for byte-identical reads.
    if (lastWrite && lastWrite.text === raw) {
      if (purpose === "sync") return null;
      if ((purpose === "commit" || purpose === "peek") && lastWrite.version === options.version) {
        if (purpose === "commit") storageBlocked = false;
        return {
          kind: "compatible",
          version: options.version,
          raw,
          rawState: lastWrite.merged,
          meta: lastWrite.meta,
        } as const;
      }
    }
    const envelope = parseComposerDraftEnvelope(raw, options.version);
    if (purpose === "hydrate") {
      pendingHydration =
        envelope.kind === "compatible" || envelope.kind === "legacy" ? envelope : null;
    }
    if (envelope.kind === "corrupt" || envelope.kind === "incompatible") {
      if (purpose !== "peek") {
        storageBlocked = true;
        emitState({
          ...pending,
          failed: true,
          failureReason: envelope.kind === "corrupt" ? "corrupt" : "incompatible-version",
          storedVersion: envelope.kind === "corrupt" ? null : envelope.version,
        });
      }
      return null;
    }
    if (purpose !== "peek") storageBlocked = false;
    return envelope;
  }

  function applyExternalReconciliation(
    externalState: TPersistedState,
    changedSlices: ReconcileExternalSlices,
  ): void {
    if (!storeHooks) return;
    const hasChanges =
      changedSlices.drafts.size > 0 ||
      changedSlices.draftThreads.size > 0 ||
      changedSlices.logicalProjects.size > 0 ||
      changedSlices.stickyModels.size > 0 ||
      changedSlices.stickyOptions.size > 0 ||
      changedSlices.stickyActiveProvider;
    if (!hasChanges) return;
    isApplyingExternalSync = true;
    try {
      storeHooks.applyExternalState(externalState, changedSlices);
    } finally {
      isApplyingExternalSync = false;
    }
    lastCapturedRefs = captureSliceRefs(storeHooks.getState());
  }

  // A peer may finish promotion while this tab is still editing on the draft route.
  // Move those edits before the usual deletion cascade can discard them.
  function reconcilePromotions(
    state: TStoreState,
    stored: TPersistedState,
    meta: ComposerDraftPersistenceMeta | null,
  ) {
    const local = options.partialize(state, baseline, stored);
    if (
      !storeHooks ||
      !options.reconcilePromotions ||
      !meta?.draftThreads ||
      meta.revision <= knownRev
    ) {
      return local;
    }
    options.reconcilePromotions({
      local,
      baseline,
      stored,
      meta,
      knownRev,
      editedAt: (key) => dirty.drafts.get(key)?.ts,
      acceptMerged(key, editedAt) {
        const entry = meta.drafts?.[key];
        dirty.drafts.set(key, {
          baseRev: Math.max(entry?.rev ?? 0, knownRev),
          ts: Math.max(editedAt ?? entry?.ts ?? getNow(), entry?.ts ?? 0),
          deleted: storeHooks?.getState().draftsByThreadKey[key] === undefined,
        });
      },
    });
    const reconciled = storeHooks.getState();
    return state === reconciled ? local : options.partialize(reconciled, baseline, stored);
  }

  function promptChange(
    key: string,
    draft: TDraft | undefined,
  ): ComposerDraftEntryRevision["promptChange"] {
    const previous = baseline.draftsByThreadKey[key]?.prompt;
    if (!previous || previous === draft?.prompt) return undefined;
    if (draft?.prompt) return "edit";
    return options.isPromptErased?.(key) ? "erase" : undefined;
  }

  function* conflictingPrompts(
    local: TPersistedState,
    stored: TPersistedState,
    meta: ComposerDraftPersistenceMeta | null,
  ) {
    if (!meta || meta.writerId === writerId) return;
    for (const [key, entry] of Object.entries(meta.drafts ?? {})) {
      const here = local.draftsByThreadKey[key] ?? options.emptyDraft;
      const there = stored.draftsByThreadKey[key] ?? options.emptyDraft;
      if (!here || !there || here.prompt === there.prompt) continue;
      const before = baseline.draftsByThreadKey[key];
      if (there.prompt === before?.prompt || options.isSupersededDraft?.(key, entry.ts)) continue;
      const edit = dirty.drafts.get(key);
      // Two windows can read the same revision before either setItem lands. The losing
      // window then looks clean, but its version of that revision was never observed.
      const known = knownDraftEntries?.[key];
      const collided = entry.rev === known?.rev && lastWrite?.meta?.writerId === writerId;
      if (!collided && (!edit || entry.rev <= edit.baseRev || here.prompt === before?.prompt)) {
        continue;
      }
      const baseRev = edit?.baseRev ?? knownRev;
      const session = meta.draftThreads?.[key];
      if (session?.deleted && session.rev > baseRev) continue;
      const environment = options.resolveDraftEnvironmentId(
        key,
        here,
        local.draftThreadsByThreadKey[key] ?? baseline.draftThreadsByThreadKey[key],
      );
      if (environment && (meta.clearedEnvironments?.[environment]?.rev ?? 0) > baseRev) continue;
      // Only an editor erasure competes with typing. A send, discard or settings-only
      // write can have the same empty prompt and even the same revision.
      let erased: { draft: TDraft; ts: number } | undefined;
      if (!here.prompt || !there.prompt) {
        const change = edit ? promptChange(key, here) : known?.promptChange;
        const localTime = edit?.ts ?? known?.ts;
        if (localTime === undefined) continue;
        if (!here.prompt) {
          if (change !== "erase" || localTime < entry.ts) continue;
          if (collided && entry.promptChange !== "edit") continue;
          erased = { draft: here, ts: localTime };
        } else {
          if (change !== "edit" || entry.promptChange !== "erase") continue;
          if (edit && localTime > entry.ts) continue;
          erased = { draft: there, ts: entry.ts };
        }
      }
      yield { key, here, there, erased };
    }
  }

  function mergeAndBuildEnvelope(input: {
    readonly capturedState: TStoreState;
    readonly version: number;
    readonly forceWrite: boolean;
    readonly storedEnvelope: ParsedComposerDraftEnvelope;
  }): {
    readonly text: string;
    readonly merged: TPersistedState;
    readonly meta: ComposerDraftPersistenceMeta | null;
    readonly local: TPersistedState;
    readonly shouldWrite: boolean;
    readonly reconcileSlices: ReconcileExternalSlices;
  } {
    const now = getNow();

    let storedState: TPersistedState = options.emptyPersistedState;
    let storedMeta: ComposerDraftPersistenceMeta | null = null;
    let hasStoredRecord = false;
    let storedText: string | null = null;

    if (input.storedEnvelope.kind === "compatible") {
      hasStoredRecord = true;
      storedText = input.storedEnvelope.raw;
      if (lastWrite && input.storedEnvelope.raw === lastWrite.text) {
        storedState = lastWrite.merged;
        storedMeta = lastWrite.meta;
      } else {
        storedState = options.normalize(input.storedEnvelope.rawState);
        storedMeta = input.storedEnvelope.meta;
      }
    } else if (input.storedEnvelope.kind === "legacy") {
      hasStoredRecord = true;
      storedText = input.storedEnvelope.raw;
      storedState =
        hydratedLegacySnapshot && input.storedEnvelope.raw === hydratedLegacySnapshot.raw
          ? hydratedLegacySnapshot.state
          : options.migrate(input.storedEnvelope.rawState, input.storedEnvelope.version);
      storedMeta = null;
    }

    const local = reconcilePromotions(input.capturedState, storedState, storedMeta);
    const storedHasMeta = storedMeta !== null;
    const storedRev = storedMeta?.revision ?? 0;
    const nextRev = Math.max(storedRev, knownRev) + 1;

    const mergedClearedEnvs: Record<string, ComposerDraftEnvironmentClearStamp> = {
      ...storedMeta?.clearedEnvironments,
    };
    let acceptedClearedEnv = false;
    for (const [envId, localClear] of dirty.clearedEnvironments) {
      const existing = mergedClearedEnvs[envId];
      if (
        existing === undefined ||
        localClear.ts > existing.ts ||
        (localClear.ts === existing.ts && localClear.baseRev >= existing.rev)
      ) {
        mergedClearedEnvs[envId] = { rev: nextRev, ts: localClear.ts };
        acceptedClearedEnv = true;
      }
    }

    const draftThreadsResult = mergeRecordWithRevisions({
      stored: storedState.draftThreadsByThreadKey,
      storedEntries: storedMeta?.draftThreads,
      storedHasMeta,
      local: local.draftThreadsByThreadKey,
      baseline: baseline.draftThreadsByThreadKey,
      dirty: dirty.draftThreads,
      knownRev,
      nextRev,
      now,
      permanentDeleteWhenTombstoned: true,
      ...(storedMeta?.clearedEnvironments
        ? { storedClearedEnvironments: storedMeta.clearedEnvironments }
        : {}),
      ...(dirty.clearedEnvironments.size > 0
        ? { localClearedEnvironments: dirty.clearedEnvironments }
        : {}),
      resolveEnvironmentId: options.resolveDraftThreadEnvironmentId,
    });

    for (const id of draftThreadsResult.acceptedLocalKeys) {
      const entry = draftThreadsResult.entries[id];
      if (!entry?.deleted) continue;
      const promotedTo = options.promotedThreadKey?.(input.capturedState, id);
      if (promotedTo) draftThreadsResult.entries[id] = { ...entry, promotedTo };
    }

    const draftsResult = mergeRecordWithRevisions({
      stored: storedState.draftsByThreadKey,
      storedEntries: storedMeta?.drafts,
      storedHasMeta,
      local: local.draftsByThreadKey,
      baseline: baseline.draftsByThreadKey,
      dirty: dirty.drafts,
      knownRev,
      nextRev,
      now,
      ...(storedMeta?.clearedEnvironments
        ? { storedClearedEnvironments: storedMeta.clearedEnvironments }
        : {}),
      ...(dirty.clearedEnvironments.size > 0
        ? { localClearedEnvironments: dirty.clearedEnvironments }
        : {}),
      ...(options.mergeDraft ? { mergeAccepted: options.mergeDraft } : {}),
      ...(options.isSupersededDraft ? { isSuperseded: options.isSupersededDraft } : {}),
      resolveEnvironmentId: (key, draft) =>
        options.resolveDraftEnvironmentId(
          key,
          draft,
          draftThreadsResult.merged[key] ??
            local.draftThreadsByThreadKey[key] ??
            storedState.draftThreadsByThreadKey[key] ??
            baseline.draftThreadsByThreadKey[key],
        ),
    });

    let cascadedStoredChange = false;
    const deletedDraftThreadIds = new Map<string, ComposerDraftEntryRevision | null>();
    for (const [draftId, threadEntry] of Object.entries(draftThreadsResult.entries)) {
      if (threadEntry.deleted === true && draftThreadsResult.merged[draftId] === undefined) {
        deletedDraftThreadIds.set(draftId, threadEntry);
      }
    }
    if (!storedHasMeta) {
      for (const draftId of Object.keys(baseline.draftThreadsByThreadKey)) {
        if (
          storedState.draftThreadsByThreadKey[draftId] === undefined &&
          draftThreadsResult.merged[draftId] === undefined &&
          !deletedDraftThreadIds.has(draftId)
        ) {
          deletedDraftThreadIds.set(draftId, null);
        }
      }
    }

    // Cascade tombstoned or externally removed draft sessions to orphaned draft prompts.
    for (const [draftId, threadEntry] of deletedDraftThreadIds) {
      if (draftsResult.merged[draftId] === undefined) {
        continue;
      }
      const storedDraftValue = storedState.draftsByThreadKey[draftId];
      const storedDraftEntry = storedMeta?.drafts?.[draftId];
      const draftAcceptedFromLocal = draftsResult.acceptedLocalKeys.has(draftId);

      if (threadEntry !== null) {
        if (draftAcceptedFromLocal) {
          const localDraftDirty = dirty.drafts.get(draftId);
          const localBaseRev = localDraftDirty?.baseRev ?? knownRev;
          if (threadEntry.rev > localBaseRev) {
            if (
              storedDraftValue !== undefined &&
              storedDraftEntry !== undefined &&
              storedDraftEntry.rev > threadEntry.rev
            ) {
              draftsResult.merged[draftId] = storedDraftValue;
              draftsResult.entries[draftId] = storedDraftEntry;
            } else {
              delete draftsResult.merged[draftId];
              draftsResult.entries[draftId] = {
                rev: threadEntry.rev,
                ts: threadEntry.ts,
                deleted: true,
              };
              if (storedDraftValue !== undefined) {
                cascadedStoredChange = true;
              }
            }
            draftsResult.acceptedLocalKeys.delete(draftId);
            if (!Equal.equals(draftsResult.merged[draftId], local.draftsByThreadKey[draftId])) {
              draftsResult.reconcileKeys.add(draftId);
            } else {
              draftsResult.reconcileKeys.delete(draftId);
            }
          }
        } else {
          const storedDraftIsPostTombstone =
            storedDraftEntry !== undefined && storedDraftEntry.rev > threadEntry.rev;
          if (!storedDraftIsPostTombstone) {
            delete draftsResult.merged[draftId];
            draftsResult.entries[draftId] = {
              rev: threadEntry.rev,
              ts: threadEntry.ts,
              deleted: true,
            };
            if (storedDraftValue !== undefined) {
              cascadedStoredChange = true;
            }
            if (!Equal.equals(draftsResult.merged[draftId], local.draftsByThreadKey[draftId])) {
              draftsResult.reconcileKeys.add(draftId);
            } else {
              draftsResult.reconcileKeys.delete(draftId);
            }
          }
        }
      } else if (storedDraftValue === undefined) {
        delete draftsResult.merged[draftId];
        draftsResult.acceptedLocalKeys.delete(draftId);
        if (!Equal.equals(draftsResult.merged[draftId], local.draftsByThreadKey[draftId])) {
          draftsResult.reconcileKeys.add(draftId);
        } else {
          draftsResult.reconcileKeys.delete(draftId);
        }
      }
    }

    for (const key of draftsResult.acceptedLocalKeys) {
      const entry = draftsResult.entries[key];
      const change = promptChange(key, draftsResult.merged[key]);
      if (entry && change) draftsResult.entries[key] = { ...entry, promptChange: change };
    }

    for (const { key, here, there, erased } of conflictingPrompts(local, storedState, storedMeta)) {
      const winner = erased?.draft ?? draftsResult.merged[key];
      const entry = draftsResult.entries[key];
      if (!winner || !entry || (entry.deleted && !erased)) continue;
      const copies = new Set([
        here.prompt,
        there.prompt,
        ...(here.recoveredPrompts ?? []),
        ...(there.recoveredPrompts ?? []),
      ]);
      copies.delete("");
      copies.delete(winner.prompt);
      draftsResult.merged[key] = { ...winner, recoveredPrompts: [...copies] };
      draftsResult.entries[key] = erased
        ? { rev: nextRev, ts: erased.ts, promptChange: "erase" }
        : { ...entry, rev: nextRev };
      draftsResult.acceptedLocalKeys.add(key);
      draftsResult.reconcileKeys.add(key);
    }

    const logicalProjectsDraftThreads = {
      ...baseline.draftThreadsByThreadKey,
      ...storedState.draftThreadsByThreadKey,
      ...local.draftThreadsByThreadKey,
      ...draftThreadsResult.merged,
    };

    const logicalProjectsResult = mergeRecordWithRevisions({
      stored: storedState.logicalProjectDraftThreadKeyByLogicalProjectKey,
      storedEntries: storedMeta?.logicalProjects,
      storedHasMeta,
      local: local.logicalProjectDraftThreadKeyByLogicalProjectKey,
      baseline: baseline.logicalProjectDraftThreadKeyByLogicalProjectKey,
      dirty: dirty.logicalProjects,
      knownRev,
      nextRev,
      now,
      ...(storedMeta?.clearedEnvironments
        ? { storedClearedEnvironments: storedMeta.clearedEnvironments }
        : {}),
      ...(dirty.clearedEnvironments.size > 0
        ? { localClearedEnvironments: dirty.clearedEnvironments }
        : {}),
      resolveEnvironmentId: (logicalKey, draftId) =>
        options.resolveLogicalProjectEnvironmentId(
          logicalKey,
          draftId,
          logicalProjectsDraftThreads,
        ),
    });

    // Remove logical project mappings that point at a tombstoned or removed draft session,
    // restoring a live stored replacement mapping when one exists.
    for (const [logicalKey, mappedDraftId] of Object.entries(logicalProjectsResult.merged)) {
      if (!deletedDraftThreadIds.has(mappedDraftId)) {
        continue;
      }
      const threadEntry = deletedDraftThreadIds.get(mappedDraftId) ?? null;
      const storedMapped = storedState.logicalProjectDraftThreadKeyByLogicalProjectKey[logicalKey];
      const storedMappedEnvId =
        storedMapped !== undefined
          ? options.resolveLogicalProjectEnvironmentId(
              logicalKey,
              storedMapped,
              logicalProjectsDraftThreads,
            )
          : null;
      const storedMappedLocalClear =
        storedMappedEnvId !== null ? dirty.clearedEnvironments.get(storedMappedEnvId) : undefined;
      const storedLogicalEntry = storedMeta?.logicalProjects?.[logicalKey];
      const storedMappedBlockedByLocalClear = isBlockedByLocalEnvironmentClear(
        storedMappedLocalClear,
        storedLogicalEntry,
      );
      const storedMappedValid =
        storedMapped !== undefined &&
        storedMapped !== mappedDraftId &&
        !deletedDraftThreadIds.has(storedMapped) &&
        !storedMappedBlockedByLocalClear;

      if (storedMappedValid) {
        logicalProjectsResult.merged[logicalKey] = storedMapped;
        if (storedLogicalEntry !== undefined) {
          logicalProjectsResult.entries[logicalKey] = storedLogicalEntry;
        } else {
          delete logicalProjectsResult.entries[logicalKey];
        }
      } else {
        delete logicalProjectsResult.merged[logicalKey];
        if (threadEntry !== null) {
          logicalProjectsResult.entries[logicalKey] = {
            rev: threadEntry.rev,
            ts: threadEntry.ts,
            deleted: true,
          };
        } else {
          delete logicalProjectsResult.entries[logicalKey];
        }
        if (storedMapped !== undefined) {
          cascadedStoredChange = true;
        }
      }
      logicalProjectsResult.acceptedLocalKeys.delete(logicalKey);
      if (
        !Equal.equals(
          logicalProjectsResult.merged[logicalKey],
          local.logicalProjectDraftThreadKeyByLogicalProjectKey[logicalKey],
        )
      ) {
        logicalProjectsResult.reconcileKeys.add(logicalKey);
      } else {
        logicalProjectsResult.reconcileKeys.delete(logicalKey);
      }
    }

    const stickyModelsResult = mergeRecordWithRevisions<TModelSelection>({
      stored: storedState.stickyModelSelectionByProvider as
        | Readonly<Record<string, TModelSelection>>
        | undefined,
      storedEntries: storedMeta?.stickyModels,
      storedHasMeta,
      local: local.stickyModelSelectionByProvider as
        | Readonly<Record<string, TModelSelection>>
        | undefined,
      baseline: baseline.stickyModelSelectionByProvider as
        | Readonly<Record<string, TModelSelection>>
        | undefined,
      dirty: dirty.stickyModels,
      knownRev,
      nextRev,
      now,
    });

    const stickyOptionsResult = mergeRecordWithRevisions<TOptionsByModel>({
      stored: storedState.stickyOptionsByModelByProvider as
        | Readonly<Record<string, TOptionsByModel>>
        | undefined,
      storedEntries: storedMeta?.stickyOptions,
      storedHasMeta,
      local: local.stickyOptionsByModelByProvider as
        | Readonly<Record<string, TOptionsByModel>>
        | undefined,
      baseline: baseline.stickyOptionsByModelByProvider as
        | Readonly<Record<string, TOptionsByModel>>
        | undefined,
      dirty: dirty.stickyOptions,
      knownRev,
      nextRev,
      now,
    });

    let mergedStickyActiveProvider = storedState.stickyActiveProvider ?? null;
    let nextStickyActiveEntry = storedMeta?.stickyActiveProvider;
    let acceptedStickyActive = false;
    let reconcileStickyActive = false;
    const localStickyActive = local.stickyActiveProvider ?? null;
    const baselineStickyActive = baseline.stickyActiveProvider ?? null;
    if (!Equal.equals(localStickyActive, baselineStickyActive)) {
      const dirtyStamp = dirty.stickyActiveProvider ?? {
        baseRev: knownRev,
        ts: now,
        deleted: localStickyActive === null,
      };
      const storedWins = doesStoredBeatLocal({
        storedEntry: storedMeta?.stickyActiveProvider,
        storedHasMeta,
        storedValue: mergedStickyActiveProvider ?? undefined,
        baselineValue: baselineStickyActive ?? undefined,
        dirtyEntry: dirtyStamp,
        localDeleted: localStickyActive === null,
      });
      if (storedWins) {
        if (mergedStickyActiveProvider !== localStickyActive) {
          reconcileStickyActive = true;
        }
      } else {
        mergedStickyActiveProvider = localStickyActive;
        nextStickyActiveEntry =
          localStickyActive === null
            ? { rev: nextRev, ts: dirtyStamp.ts, deleted: true }
            : { rev: nextRev, ts: dirtyStamp.ts };
        acceptedStickyActive = true;
      }
    } else if (mergedStickyActiveProvider !== localStickyActive) {
      reconcileStickyActive = true;
    }

    const merged = {
      draftsByThreadKey: draftsResult.merged,
      draftThreadsByThreadKey: draftThreadsResult.merged,
      logicalProjectDraftThreadKeyByLogicalProjectKey: logicalProjectsResult.merged,
      stickyModelSelectionByProvider: stickyModelsResult.merged,
      stickyOptionsByModelByProvider: stickyOptionsResult.merged,
      stickyActiveProvider: mergedStickyActiveProvider,
    } as unknown as TPersistedState;

    const acceptedAnyLocal =
      acceptedClearedEnv ||
      draftThreadsResult.acceptedLocalKeys.size > 0 ||
      draftsResult.acceptedLocalKeys.size > 0 ||
      logicalProjectsResult.acceptedLocalKeys.size > 0 ||
      stickyModelsResult.acceptedLocalKeys.size > 0 ||
      stickyOptionsResult.acceptedLocalKeys.size > 0 ||
      acceptedStickyActive;

    const reconcileSlices: ReconcileExternalSlices = {
      drafts: draftsResult.reconcileKeys,
      draftThreads: draftThreadsResult.reconcileKeys,
      logicalProjects: logicalProjectsResult.reconcileKeys,
      stickyModels: stickyModelsResult.reconcileKeys,
      stickyOptions: stickyOptionsResult.reconcileKeys,
      stickyActiveProvider: reconcileStickyActive,
    };

    const mustUpgradeLegacy = input.forceWrite && input.storedEnvelope.kind === "legacy";
    if (
      !acceptedAnyLocal &&
      !cascadedStoredChange &&
      !mustUpgradeLegacy &&
      hasStoredRecord &&
      storedText !== null
    ) {
      return {
        local,
        text: storedText,
        merged: storedState,
        meta: storedMeta,
        shouldWrite: false,
        reconcileSlices,
      };
    }

    const prunedDrafts = pruneEntryRevisions(draftsResult.entries, now);
    const prunedDraftThreads = pruneEntryRevisions(draftThreadsResult.entries, now);
    const prunedLogicalProjects = pruneEntryRevisions(logicalProjectsResult.entries, now);
    const prunedStickyModels = pruneEntryRevisions(stickyModelsResult.entries, now);
    const prunedStickyOptions = pruneEntryRevisions(stickyOptionsResult.entries, now);
    const prunedClearedEnvs = pruneClearedEnvironments(mergedClearedEnvs, now);

    const meta: ComposerDraftPersistenceMeta = {
      revision: nextRev,
      writerId,
      ...(prunedDrafts ? { drafts: prunedDrafts } : {}),
      ...(prunedDraftThreads ? { draftThreads: prunedDraftThreads } : {}),
      ...(prunedLogicalProjects ? { logicalProjects: prunedLogicalProjects } : {}),
      ...(prunedStickyModels ? { stickyModels: prunedStickyModels } : {}),
      ...(prunedStickyOptions ? { stickyOptions: prunedStickyOptions } : {}),
      ...(nextStickyActiveEntry ? { stickyActiveProvider: nextStickyActiveEntry } : {}),
      ...(prunedClearedEnvs ? { clearedEnvironments: prunedClearedEnvs } : {}),
    };

    const text = JSON.stringify({ state: merged, version: input.version, meta });
    return {
      local,
      text,
      merged,
      meta,
      shouldWrite: true,
      reconcileSlices,
    };
  }

  function commitPendingWrite(): boolean {
    clearDebounceTimer();
    const write = pendingWrite;
    if (write === null) {
      if (storageBlocked) {
        const envelope = readEnvelope("retry");
        if (!envelope) return false;
        emitState({
          pending: false,
          failed: false,
          failureReason: durable ? null : "unavailable",
          storedVersion: envelope.kind === "empty" ? null : envelope.version,
        });
      }
      return !status.failed;
    }

    if (write.kind === "raw") {
      let text: string;
      try {
        text = JSON.stringify({ state: write.value.state, version: write.value.version });
      } catch (error) {
        emitState({
          pending: true,
          failed: true,
          failureReason: classifyComposerStorageError(error, "serialize"),
        });
        return false;
      }
      try {
        baseStorage.setItem(options.storageKey, text);
      } catch (error) {
        emitState({
          pending: true,
          failed: true,
          failureReason: classifyComposerStorageError(error, "write"),
        });
        return false;
      }
      pendingWrite = null;
      storageBlocked = false;
      lastWrite = null;
      emitState({
        pending: false,
        failed: false,
        failureReason: durable ? null : "unavailable",
        storedVersion: typeof write.value.version === "number" ? write.value.version : null,
        hasUnsavedLocalChanges: !durable && hasUnsavedLocalChanges,
      });
      return true;
    }

    const envelope = readEnvelope("commit");
    if (!envelope) return false;
    let built: ReturnType<typeof mergeAndBuildEnvelope>;
    try {
      built = mergeAndBuildEnvelope({
        capturedState: write.state,
        version: write.version,
        forceWrite: write.forceWrite,
        storedEnvelope: envelope,
      });
    } catch (error) {
      emitState({
        pending: true,
        failed: true,
        failureReason: classifyComposerStorageError(error, "serialize"),
      });
      return false;
    }

    if (built.shouldWrite) {
      try {
        baseStorage.setItem(options.storageKey, built.text);
      } catch (error) {
        emitState({
          pending: true,
          failed: true,
          failureReason: classifyComposerStorageError(error, "write"),
        });
        return false;
      }
    }

    clearDebounceTimer();
    pendingWrite = null;
    hydratedLegacySnapshot = null;
    clearDirtyState(dirty);
    knownRev = Math.max(knownRev, built.meta?.revision ?? 0);
    knownDraftEntries = built.meta?.drafts;
    const committedStoredVersion = built.shouldWrite
      ? write.version
      : envelope.kind === "empty"
        ? null
        : envelope.version;
    lastWrite = {
      version: committedStoredVersion ?? write.version,
      text: built.text,
      merged: built.merged,
      meta: built.meta,
    };

    applyExternalReconciliation(built.merged, built.reconcileSlices);
    const current = storeHooks?.getState();
    baseline = !current
      ? built.merged
      : current.draftsByThreadKey === write.state.draftsByThreadKey &&
          sameNonDraftSlices(current, write.state)
        ? built.local
        : options.partialize(current, built.local, built.merged);
    if (storeHooks?.onSaved) {
      const captured =
        lastCapturedRefs?.draftsByThreadKey === storeHooks.getState().draftsByThreadKey;
      isApplyingExternalSync = true;
      try {
        storeHooks.onSaved(built.merged);
      } finally {
        isApplyingExternalSync = false;
      }
      if (captured) lastCapturedRefs = captureSliceRefs(storeHooks.getState());
    }

    emitState({
      pending: false,
      failed: false,
      failureReason: durable ? null : "unavailable",
      storedVersion: committedStoredVersion,
      lastSavedRevision: knownRev,
      hasUnsavedLocalChanges: !durable && hasUnsavedLocalChanges,
    });
    return true;
  }

  function scheduleDebouncedWrite(write: PendingWrite<TStoreState, TPersistedState>): void {
    pendingWrite = write;
    clearDebounceTimer();
    if (!status.pending || !hasUnsavedLocalChanges) {
      emitState({ pending: true, hasUnsavedLocalChanges: true });
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      commitPendingWrite();
    }, debounceMs);
  }

  function flushInternal(): ComposerDraftFlushResult {
    clearDebounceTimer();
    const ok = commitPendingWrite();
    if (!ok || status.failed) {
      return { ok: false, reason: "failed", ...(readFailed ? { readFailed } : {}) };
    }
    if (status.pending) {
      return { ok: false, reason: "pending" };
    }
    return { ok: true };
  }

  function flush(): ComposerDraftFlushResult {
    if (!durable) {
      return { ok: false, reason: "unavailable" };
    }
    return flushInternal();
  }

  function handleStorageEvent(event: { readonly key: string | null }): void {
    if (event.key !== null && event.key !== options.storageKey) {
      return;
    }
    const envelope = readEnvelope("sync");
    if (!envelope) return;
    const storedState =
      envelope.kind === "compatible"
        ? options.normalize(envelope.rawState)
        : envelope.kind === "legacy"
          ? options.migrate(envelope.rawState, envelope.version)
          : options.emptyPersistedState;
    const storedMeta = envelope.kind === "compatible" ? envelope.meta : null;
    const envelopeVersion = envelope.kind === "empty" ? null : envelope.version;
    const snapshot =
      envelope.kind === "empty"
        ? null
        : {
            version: envelope.version,
            text: envelope.raw,
            merged: storedState,
            meta: storedMeta,
          };

    if (!storeHooks) {
      baseline = storedState;
      knownRev = Math.max(knownRev, storedMeta?.revision ?? 0);
      knownDraftEntries = storedMeta?.drafts;
      lastWrite = snapshot;
      if (envelope.kind !== "legacy" || envelope.raw !== hydratedLegacySnapshot?.raw) {
        hydratedLegacySnapshot = null;
      }
      const clearedStorageBlock =
        failureReason === "corrupt" || failureReason === "incompatible-version";
      emitState({
        ...(clearedStorageBlock
          ? { failed: false, failureReason: durable ? null : "unavailable" }
          : {}),
        storedVersion: envelopeVersion,
        lastSavedRevision: knownRev,
      });
      return;
    }

    const local = reconcilePromotions(storeHooks.getState(), storedState, storedMeta);
    // Save the displaced text before a storage event can replace the editor or cancel its debounce.
    if (!conflictingPrompts(local, storedState, storedMeta).next().done) {
      pendingWrite = {
        kind: "captured",
        state: storeHooks.getState(),
        version: options.version,
        forceWrite: false,
      };
      commitPendingWrite();
      return;
    }
    const storedHasMeta = storedMeta !== null;
    const storedRev = storedMeta?.revision ?? 0;
    const blockedLocalClearedEnvs = new Set<string>();

    function reconcileMap<V>(input: {
      readonly stored: Readonly<Record<string, V>> | undefined;
      readonly storedEntries: Readonly<Record<string, ComposerDraftEntryRevision>> | undefined;
      readonly localMap: Readonly<Record<string, V>> | undefined;
      readonly baselineMap: Readonly<Record<string, V>> | undefined;
      readonly dirtyMap: Map<string, LocalDirtyStamp>;
      readonly permanentDeleteWhenTombstoned?: boolean;
      readonly isSuperseded?: (key: string, savedAt: number) => boolean;
      readonly resolveEnvironmentId?: (key: string, value: V | undefined) => string | null;
    }): {
      readonly nextExternal: Record<string, V>;
      readonly nextBaseline: Record<string, V>;
      readonly changedKeys: Set<string>;
      readonly keptLocalKeys: Set<string>;
    } {
      const stored = input.stored ?? {};
      const storedEntries = input.storedEntries ?? {};
      const localMap = input.localMap ?? {};
      const baselineMap = input.baselineMap ?? {};
      const resolveEnvironmentId =
        storedMeta?.clearedEnvironments || dirty.clearedEnvironments.size > 0
          ? input.resolveEnvironmentId
          : undefined;
      const nextExternal: Record<string, V> = {};
      const nextBaseline: Record<string, V> = {};
      const changedKeys = new Set<string>();
      const keptLocalKeys = new Set<string>();

      const allKeys = new Set([
        ...Object.keys(stored),
        ...Object.keys(storedEntries),
        ...Object.keys(localMap),
        ...Object.keys(baselineMap),
      ]);

      for (const key of allKeys) {
        const storedValue = stored[key];
        const storedEntry = storedEntries[key];
        const localValue = localMap[key];
        const baselineValue = baselineMap[key];
        const localChanged = !Equal.equals(localValue, baselineValue);
        const dirtyEntry = input.dirtyMap.get(key);

        const localEnvId =
          localValue !== undefined
            ? (resolveEnvironmentId?.(key, localValue) ?? null)
            : (resolveEnvironmentId?.(key, baselineValue ?? storedValue) ?? null);
        const storedEnvId =
          storedValue !== undefined
            ? (resolveEnvironmentId?.(key, storedValue) ?? null)
            : (resolveEnvironmentId?.(key, baselineValue ?? localValue) ?? null);

        if (localChanged && dirtyEntry !== undefined) {
          const localDeleted = localValue === undefined;
          const storedEnvClear =
            !localDeleted && localEnvId !== null
              ? storedMeta?.clearedEnvironments?.[localEnvId]
              : undefined;
          const blockedByEnvRevocation =
            storedEnvClear !== undefined &&
            storedEnvClear.rev > dirtyEntry.baseRev &&
            dirtyEntry.ts <= storedEnvClear.ts;

          const localEnvClear =
            localDeleted && storedEnvId !== null
              ? dirty.clearedEnvironments.get(storedEnvId)
              : undefined;
          const overriddenByLocalEnvClear = isBlockedByLocalEnvironmentClear(
            localEnvClear,
            storedEntry,
          );
          if (overriddenByLocalEnvClear && storedEnvId !== null && storedValue !== undefined) {
            blockedLocalClearedEnvs.add(storedEnvId);
          }

          const storedWins =
            blockedByEnvRevocation ||
            (!overriddenByLocalEnvClear &&
              doesStoredBeatLocal({
                storedEntry,
                storedHasMeta,
                storedValue,
                baselineValue,
                dirtyEntry,
                localDeleted,
                ...(input.permanentDeleteWhenTombstoned
                  ? { permanentDeleteWhenTombstoned: true }
                  : {}),
              }));
          if (!storedWins) {
            if (localValue !== undefined) nextExternal[key] = localValue;
            if (baselineValue !== undefined) nextBaseline[key] = baselineValue;
            keptLocalKeys.add(key);
            continue;
          }
          input.dirtyMap.delete(key);
          if (blockedByEnvRevocation && storedValue !== undefined && storedEnvId === localEnvId) {
            if (localValue !== undefined) {
              changedKeys.add(key);
            }
            continue;
          }
        }

        const localEnvClear =
          storedValue !== undefined && storedEnvId !== null
            ? dirty.clearedEnvironments.get(storedEnvId)
            : undefined;
        if (
          storedValue !== undefined &&
          isBlockedByLocalEnvironmentClear(localEnvClear, storedEntry)
        ) {
          if (storedEnvId !== null) {
            blockedLocalClearedEnvs.add(storedEnvId);
          }
          if (localValue !== undefined && localEnvId !== storedEnvId) {
            nextExternal[key] = localValue;
            if (baselineValue !== undefined) nextBaseline[key] = baselineValue;
          } else {
            if (baselineValue !== undefined) nextBaseline[key] = baselineValue;
            if (localValue !== undefined) changedKeys.add(key);
          }
          continue;
        }

        if (storedEntry && input.isSuperseded?.(key, storedEntry.ts)) {
          if (localValue !== undefined) nextExternal[key] = localValue;
          if (baselineValue !== undefined) nextBaseline[key] = baselineValue;
          continue;
        }

        if (storedValue !== undefined) {
          nextExternal[key] = storedValue;
          nextBaseline[key] = storedValue;
        }
        if (!Equal.equals(storedValue, localValue)) {
          changedKeys.add(key);
        }
      }

      return { nextExternal, nextBaseline, changedKeys, keptLocalKeys };
    }

    const draftThreadsSync = reconcileMap({
      stored: storedState.draftThreadsByThreadKey,
      storedEntries: storedMeta?.draftThreads,
      localMap: local.draftThreadsByThreadKey,
      baselineMap: baseline.draftThreadsByThreadKey,
      dirtyMap: dirty.draftThreads,
      permanentDeleteWhenTombstoned: true,
      resolveEnvironmentId: options.resolveDraftThreadEnvironmentId,
    });

    const draftsSync = reconcileMap({
      stored: storedState.draftsByThreadKey,
      storedEntries: storedMeta?.drafts,
      localMap: local.draftsByThreadKey,
      baselineMap: baseline.draftsByThreadKey,
      dirtyMap: dirty.drafts,
      ...(options.isSupersededDraft ? { isSuperseded: options.isSupersededDraft } : {}),
      resolveEnvironmentId: (key, draft) =>
        options.resolveDraftEnvironmentId(
          key,
          draft,
          draftThreadsSync.nextExternal[key] ??
            local.draftThreadsByThreadKey[key] ??
            storedState.draftThreadsByThreadKey[key] ??
            baseline.draftThreadsByThreadKey[key],
        ),
    });

    const syncLogicalProjectsDraftThreads = {
      ...baseline.draftThreadsByThreadKey,
      ...storedState.draftThreadsByThreadKey,
      ...local.draftThreadsByThreadKey,
      ...draftThreadsSync.nextExternal,
    };

    const logicalProjectsSync = reconcileMap({
      stored: storedState.logicalProjectDraftThreadKeyByLogicalProjectKey,
      storedEntries: storedMeta?.logicalProjects,
      localMap: local.logicalProjectDraftThreadKeyByLogicalProjectKey,
      baselineMap: baseline.logicalProjectDraftThreadKeyByLogicalProjectKey,
      dirtyMap: dirty.logicalProjects,
      resolveEnvironmentId: (logicalKey, draftId) =>
        options.resolveLogicalProjectEnvironmentId(
          logicalKey,
          draftId,
          syncLogicalProjectsDraftThreads,
        ),
    });

    const deletedDraftThreadIds = new Map<string, ComposerDraftEntryRevision | null>();
    for (const [draftId, threadEntry] of Object.entries(storedMeta?.draftThreads ?? {})) {
      if (threadEntry.deleted === true && draftThreadsSync.nextExternal[draftId] === undefined) {
        deletedDraftThreadIds.set(draftId, threadEntry);
      }
    }
    for (const draftId of Object.keys(baseline.draftThreadsByThreadKey)) {
      if (
        storedState.draftThreadsByThreadKey[draftId] === undefined &&
        draftThreadsSync.nextExternal[draftId] === undefined &&
        !deletedDraftThreadIds.has(draftId)
      ) {
        deletedDraftThreadIds.set(draftId, null);
      }
    }
    for (const draftId of Object.keys(local.draftThreadsByThreadKey)) {
      if (
        draftThreadsSync.nextExternal[draftId] === undefined &&
        !deletedDraftThreadIds.has(draftId)
      ) {
        const envId = options.resolveDraftThreadEnvironmentId(
          draftId,
          local.draftThreadsByThreadKey[draftId],
        );
        const storedClear = envId !== null ? storedMeta?.clearedEnvironments?.[envId] : undefined;
        if (storedClear !== undefined) {
          deletedDraftThreadIds.set(draftId, {
            rev: storedClear.rev,
            ts: storedClear.ts,
            deleted: true,
          });
        }
      }
    }

    // Drop any local or stale stored draft prompt targeting a draft session tombstoned or removed externally.
    for (const [draftId, threadEntry] of deletedDraftThreadIds) {
      if (draftsSync.nextExternal[draftId] === undefined) {
        continue;
      }
      const storedDraftValue = storedState.draftsByThreadKey[draftId];
      const storedDraftEntry = storedMeta?.drafts?.[draftId];
      const keptLocalDraft = draftsSync.keptLocalKeys.has(draftId);

      let shouldDropDraft = false;
      if (threadEntry !== null) {
        if (keptLocalDraft) {
          const localDraftDirty = dirty.drafts.get(draftId);
          const localBaseRev = localDraftDirty?.baseRev ?? knownRev;
          shouldDropDraft = threadEntry.rev > localBaseRev;
        } else {
          const storedDraftIsPostTombstone =
            storedDraftEntry !== undefined && storedDraftEntry.rev > threadEntry.rev;
          shouldDropDraft = !storedDraftIsPostTombstone;
        }
      } else {
        shouldDropDraft = storedDraftValue === undefined;
      }

      if (shouldDropDraft) {
        dirty.drafts.delete(draftId);
        const restoreStoredDraft =
          keptLocalDraft &&
          threadEntry !== null &&
          storedDraftValue !== undefined &&
          storedDraftEntry !== undefined &&
          storedDraftEntry.rev > threadEntry.rev;
        if (restoreStoredDraft) {
          draftsSync.nextExternal[draftId] = storedDraftValue;
          draftsSync.nextBaseline[draftId] = storedDraftValue;
        } else {
          delete draftsSync.nextExternal[draftId];
          delete draftsSync.nextBaseline[draftId];
        }
        if (!Equal.equals(draftsSync.nextExternal[draftId], local.draftsByThreadKey[draftId])) {
          draftsSync.changedKeys.add(draftId);
        } else {
          draftsSync.changedKeys.delete(draftId);
        }
      }
    }

    // Drop logical project pointers targeting a dead draft session, restoring a live stored replacement when valid.
    for (const [logicalKey, mappedDraftId] of Object.entries(logicalProjectsSync.nextExternal)) {
      if (!deletedDraftThreadIds.has(mappedDraftId)) continue;
      dirty.logicalProjects.delete(logicalKey);
      const storedMapped = storedState.logicalProjectDraftThreadKeyByLogicalProjectKey[logicalKey];
      const storedMappedEnvId =
        storedMapped !== undefined
          ? options.resolveLogicalProjectEnvironmentId(
              logicalKey,
              storedMapped,
              syncLogicalProjectsDraftThreads,
            )
          : null;
      const storedMappedLocalClear =
        storedMappedEnvId !== null ? dirty.clearedEnvironments.get(storedMappedEnvId) : undefined;
      const storedLogicalEntry = storedMeta?.logicalProjects?.[logicalKey];
      const storedMappedBlockedByLocalClear = isBlockedByLocalEnvironmentClear(
        storedMappedLocalClear,
        storedLogicalEntry,
      );
      const storedMappedValid =
        storedMapped !== undefined &&
        storedMapped !== mappedDraftId &&
        !deletedDraftThreadIds.has(storedMapped) &&
        !storedMappedBlockedByLocalClear;
      if (storedMappedValid) {
        logicalProjectsSync.nextExternal[logicalKey] = storedMapped;
        logicalProjectsSync.nextBaseline[logicalKey] = storedMapped;
      } else {
        delete logicalProjectsSync.nextExternal[logicalKey];
        delete logicalProjectsSync.nextBaseline[logicalKey];
      }
      if (
        !Equal.equals(
          logicalProjectsSync.nextExternal[logicalKey],
          local.logicalProjectDraftThreadKeyByLogicalProjectKey[logicalKey],
        )
      ) {
        logicalProjectsSync.changedKeys.add(logicalKey);
      } else {
        logicalProjectsSync.changedKeys.delete(logicalKey);
      }
    }

    for (const [envId, localClear] of dirty.clearedEnvironments) {
      if (blockedLocalClearedEnvs.has(envId)) continue;
      const storedClear = storedMeta?.clearedEnvironments?.[envId];
      if (
        storedClear !== undefined &&
        (storedClear.ts > localClear.ts ||
          (storedClear.ts === localClear.ts && storedClear.rev > localClear.baseRev))
      ) {
        dirty.clearedEnvironments.delete(envId);
      }
    }

    const stickyModelsSync = reconcileMap<TModelSelection>({
      stored: storedState.stickyModelSelectionByProvider as
        | Readonly<Record<string, TModelSelection>>
        | undefined,
      storedEntries: storedMeta?.stickyModels,
      localMap: local.stickyModelSelectionByProvider as
        | Readonly<Record<string, TModelSelection>>
        | undefined,
      baselineMap: baseline.stickyModelSelectionByProvider as
        | Readonly<Record<string, TModelSelection>>
        | undefined,
      dirtyMap: dirty.stickyModels,
    });

    const stickyOptionsSync = reconcileMap<TOptionsByModel>({
      stored: storedState.stickyOptionsByModelByProvider as
        | Readonly<Record<string, TOptionsByModel>>
        | undefined,
      storedEntries: storedMeta?.stickyOptions,
      localMap: local.stickyOptionsByModelByProvider as
        | Readonly<Record<string, TOptionsByModel>>
        | undefined,
      baselineMap: baseline.stickyOptionsByModelByProvider as
        | Readonly<Record<string, TOptionsByModel>>
        | undefined,
      dirtyMap: dirty.stickyOptions,
    });

    const storedStickyActive = storedState.stickyActiveProvider ?? null;
    const localStickyActive = local.stickyActiveProvider ?? null;
    const baselineStickyActive = baseline.stickyActiveProvider ?? null;
    let nextStickyActive = storedStickyActive;
    let nextBaselineStickyActive = storedStickyActive;
    let stickyActiveChanged = false;
    if (!Equal.equals(localStickyActive, baselineStickyActive) && dirty.stickyActiveProvider) {
      const storedWins = doesStoredBeatLocal({
        storedEntry: storedMeta?.stickyActiveProvider,
        storedHasMeta,
        storedValue: storedStickyActive ?? undefined,
        baselineValue: baselineStickyActive ?? undefined,
        dirtyEntry: dirty.stickyActiveProvider,
        localDeleted: localStickyActive === null,
      });
      if (!storedWins) {
        nextStickyActive = localStickyActive;
        nextBaselineStickyActive = baselineStickyActive;
      } else {
        dirty.stickyActiveProvider = null;
        stickyActiveChanged = storedStickyActive !== localStickyActive;
      }
    } else {
      stickyActiveChanged = storedStickyActive !== localStickyActive;
    }

    const nextExternalState = {
      draftsByThreadKey: draftsSync.nextExternal,
      draftThreadsByThreadKey: draftThreadsSync.nextExternal,
      logicalProjectDraftThreadKeyByLogicalProjectKey: logicalProjectsSync.nextExternal,
      stickyModelSelectionByProvider: stickyModelsSync.nextExternal,
      stickyOptionsByModelByProvider: stickyOptionsSync.nextExternal,
      stickyActiveProvider: nextStickyActive,
    } as unknown as TPersistedState;

    knownRev = Math.max(knownRev, storedRev);
    knownDraftEntries = storedMeta?.drafts;
    applyExternalReconciliation(nextExternalState, {
      drafts: draftsSync.changedKeys,
      draftThreads: draftThreadsSync.changedKeys,
      logicalProjects: logicalProjectsSync.changedKeys,
      stickyModels: stickyModelsSync.changedKeys,
      stickyOptions: stickyOptionsSync.changedKeys,
      stickyActiveProvider: stickyActiveChanged,
    });

    // Align baseline with the post-hydration state for externally applied keys so hydration
    // normalization (such as appended inline references) is not misread as a local edit.
    const postSyncPartial = options.partialize(storeHooks.getState());
    function alignBaselineRecord<V>(
      nextBaseline: Record<string, V>,
      postSync: Readonly<Record<string, V>> | undefined,
      changedKeys: ReadonlySet<string>,
      dirtyMap: ReadonlyMap<string, LocalDirtyStamp>,
    ): Record<string, V> {
      if (changedKeys.size === 0 || !postSync) return nextBaseline;
      const aligned = { ...nextBaseline };
      for (const key of changedKeys) {
        if (dirtyMap.has(key)) continue;
        const hydrated = postSync[key];
        if (hydrated === undefined) delete aligned[key];
        else aligned[key] = hydrated;
      }
      return aligned;
    }

    baseline = {
      draftsByThreadKey: alignBaselineRecord(
        draftsSync.nextBaseline,
        postSyncPartial.draftsByThreadKey,
        draftsSync.changedKeys,
        dirty.drafts,
      ),
      draftThreadsByThreadKey: alignBaselineRecord(
        draftThreadsSync.nextBaseline,
        postSyncPartial.draftThreadsByThreadKey,
        draftThreadsSync.changedKeys,
        dirty.draftThreads,
      ),
      logicalProjectDraftThreadKeyByLogicalProjectKey: alignBaselineRecord(
        logicalProjectsSync.nextBaseline,
        postSyncPartial.logicalProjectDraftThreadKeyByLogicalProjectKey,
        logicalProjectsSync.changedKeys,
        dirty.logicalProjects,
      ),
      stickyModelSelectionByProvider: alignBaselineRecord(
        stickyModelsSync.nextBaseline,
        postSyncPartial.stickyModelSelectionByProvider as
          | Readonly<Record<string, TModelSelection>>
          | undefined,
        stickyModelsSync.changedKeys,
        dirty.stickyModels,
      ),
      stickyOptionsByModelByProvider: alignBaselineRecord(
        stickyOptionsSync.nextBaseline,
        postSyncPartial.stickyOptionsByModelByProvider as
          | Readonly<Record<string, TOptionsByModel>>
          | undefined,
        stickyOptionsSync.changedKeys,
        dirty.stickyOptions,
      ),
      stickyActiveProvider:
        stickyActiveChanged && dirty.stickyActiveProvider === null
          ? (postSyncPartial.stickyActiveProvider ?? null)
          : nextBaselineStickyActive,
    } as unknown as TPersistedState;

    const preserveForceWrite =
      pendingWrite?.kind === "captured" && pendingWrite.forceWrite && envelope.kind === "legacy";
    if (envelope.kind !== "legacy" || envelope.raw !== hydratedLegacySnapshot?.raw) {
      hydratedLegacySnapshot = null;
    }

    if (!hasAnyDirtyEntry(dirty) && !preserveForceWrite) {
      clearDebounceTimer();
      pendingWrite = null;
      lastWrite = snapshot;
      emitState({
        pending: false,
        failed: false,
        failureReason: durable ? null : "unavailable",
        storedVersion: envelopeVersion,
        lastSavedRevision: knownRev,
        hasUnsavedLocalChanges: false,
      });
    } else {
      const reconciledState = storeHooks.getState();
      pendingWrite = {
        kind: "captured",
        state: reconciledState,
        version: options.version,
        forceWrite: preserveForceWrite,
      };
      const clearedStorageBlock =
        failureReason === "corrupt" || failureReason === "incompatible-version";
      emitState({
        ...(clearedStorageBlock
          ? { failed: false, failureReason: durable ? null : "unavailable" }
          : {}),
        storedVersion: envelopeVersion,
        lastSavedRevision: knownRev,
      });
    }
  }

  function flushIfNeeded(): void {
    if (!durable) return;
    if (pendingWrite !== null || hasAnyDirtyEntry(dirty)) {
      flush();
    }
  }

  function handleVisibilityChange(visibilityState: string): void {
    if (visibilityState === "hidden") {
      flushIfNeeded();
    }
  }

  function handlePageHide(): void {
    flushIfNeeded();
  }

  function handleBeforeUnload(): boolean {
    if (durable && (pendingWrite !== null || hasAnyDirtyEntry(dirty) || status.failed)) {
      flush();
    }
    const currentState = storeHooks?.getState();
    const hasUnpersistedAttachments =
      currentState !== undefined &&
      (storeHooks?.hasUnpersistedAttachments?.(currentState) ?? false);
    if (hasUnpersistedAttachments) {
      return true;
    }
    if (!durable) {
      return hasUnsavedLocalChanges;
    }
    if (status.pending) {
      return true;
    }
    if (status.failed && hasUnsavedLocalChanges) {
      return true;
    }
    return false;
  }

  // Promotion moves the same draft object to its thread key. A move is not an edit, so it keeps
  // the time of the edit it carries and cannot outrank a newer one in another tab.
  function movedDraftEditTime(
    previous: CapturedComposerDraftSlices | null,
    next: CapturedComposerDraftSlices,
    draft: unknown,
  ): number | undefined {
    for (const [key, value] of Object.entries(previous?.draftsByThreadKey ?? {})) {
      if (value === draft && next.draftsByThreadKey[key] === undefined) {
        return dirty.drafts.get(key)?.ts ?? knownDraftEntries?.[key]?.ts;
      }
    }
    return undefined;
  }

  const persistStorage: PersistStorage<ComposerPersistPayload<TStoreState, TPersistedState>> = {
    getItem: () => {
      const envelope = readEnvelope("hydrate");
      if (!envelope) return null;
      emitState({
        failed: false,
        failureReason: durable ? null : "unavailable",
        storedVersion: envelope.kind === "empty" ? null : envelope.version,
        lastSavedRevision:
          envelope.kind === "compatible"
            ? (envelope.meta?.revision ?? lastSavedRevision)
            : lastSavedRevision,
      });
      if (envelope.kind === "empty") return null;
      return {
        version: envelope.version,
        state: envelope.rawState as TPersistedState,
      };
    },
    setItem: (_name, value) => {
      if (isApplyingExternalSync) {
        return;
      }
      if (!("capturedState" in value.state)) {
        scheduleDebouncedWrite({ kind: "raw", value });
        return;
      }
      const capturedState = value.state.capturedState;
      const version = typeof value.version === "number" ? value.version : options.version;

      if (isHydrating && pendingHydration?.kind === "legacy") {
        scheduleDebouncedWrite({
          kind: "captured",
          state: capturedState,
          version,
          forceWrite: true,
        });
        return;
      }

      const now = getNow();
      let anyPersistedSliceChanged = lastCapturedRefs === null;
      if (lastCapturedRefs) {
        const { edit } = lastCapturedRefs;
        anyPersistedSliceChanged = diffRecordRefs(
          lastCapturedRefs.draftsByThreadKey,
          capturedState.draftsByThreadKey,
          dirty.drafts,
          knownRev,
          now,
          edit?.next === capturedState.draftsByThreadKey ? edit.key : undefined,
          (draft) => movedDraftEditTime(lastCapturedRefs, capturedState, draft),
        );
        const previousSending = lastCapturedRefs.sendingDraftsByThreadKey ?? {};
        const sending = capturedState.sendingDraftsByThreadKey ?? {};
        for (const stamps of [dirty.drafts, dirty.draftThreads]) {
          if (diffRecordRefs(previousSending, sending, stamps, knownRev, now)) {
            anyPersistedSliceChanged = true;
          }
        }
        if (!sameNonDraftSlices(lastCapturedRefs, capturedState)) {
          for (const [slice, stamps] of otherMaps) {
            if (
              diffRecordRefs(
                lastCapturedRefs[slice],
                capturedState[slice],
                dirty[stamps],
                knownRev,
                now,
              )
            ) {
              anyPersistedSliceChanged = true;
            }
          }
          if (lastCapturedRefs.stickyActiveProvider !== capturedState.stickyActiveProvider) {
            dirty.stickyActiveProvider = {
              baseRev: dirty.stickyActiveProvider?.baseRev ?? knownRev,
              ts: now,
              deleted: capturedState.stickyActiveProvider === null,
            };
            anyPersistedSliceChanged = true;
          }
        }
      }

      lastCapturedRefs = captureSliceRefs(capturedState);
      if (!anyPersistedSliceChanged) {
        return;
      }
      const preserveForceWrite = pendingWrite?.kind === "captured" && pendingWrite.forceWrite;
      scheduleDebouncedWrite({
        kind: "captured",
        state: capturedState,
        version,
        forceWrite: preserveForceWrite,
      });
    },
    removeItem: (name) => {
      clearDebounceTimer();
      pendingWrite = null;
      hydratedLegacySnapshot = null;
      clearDirtyState(dirty);
      try {
        baseStorage.removeItem(name);
      } catch (error) {
        emitState({
          pending: false,
          failed: true,
          failureReason: classifyComposerStorageError(error, "write"),
        });
        return;
      }
      storageBlocked = false;
      lastWrite = null;
      baseline = options.emptyPersistedState;
      knownRev = 0;
      knownDraftEntries = undefined;
      if (storeHooks) {
        lastCapturedRefs = captureSliceRefs(storeHooks.getState());
      }
      emitState({
        pending: false,
        failed: false,
        failureReason: durable ? null : "unavailable",
        storedVersion: null,
        lastSavedRevision: 0,
        hasUnsavedLocalChanges: false,
      });
    },
  };

  function readPersistedState(): TPersistedState | null {
    const envelope = readEnvelope("peek");
    if (!envelope) return null;
    if (envelope.kind === "compatible") {
      if (lastWrite && envelope.raw === lastWrite.text) {
        return lastWrite.merged;
      }
      return options.normalize(envelope.rawState);
    }
    if (envelope.kind === "legacy") {
      return options.migrate(envelope.rawState, envelope.version);
    }
    return null;
  }

  function markEnvironmentCleared(environmentId: string): void {
    const now = getNow();
    const existing = dirty.clearedEnvironments.get(environmentId);
    dirty.clearedEnvironments.set(environmentId, {
      baseRev: existing?.baseRev ?? knownRev,
      ts: now,
    });
    const preserveForceWrite = pendingWrite?.kind === "captured" && pendingWrite.forceWrite;
    if (storeHooks) {
      scheduleDebouncedWrite({
        kind: "captured",
        state: storeHooks.getState(),
        version: options.version,
        forceWrite: preserveForceWrite,
      });
    }
  }

  function onHydrateStart(): void {
    isHydrating = true;
    clearDebounceTimer();
    pendingWrite = null;
    hydratedLegacySnapshot = null;
    clearDirtyState(dirty);
    pendingHydration = null;
  }

  function onHydrateFinish(hydratedState: TStoreState): void {
    isHydrating = false;
    lastCapturedRefs = captureSliceRefs(hydratedState);
    const partialized = options.partialize(hydratedState);
    baseline = partialized;
    if (pendingHydration?.kind !== "legacy") {
      knownRev = pendingHydration?.meta?.revision ?? 0;
      knownDraftEntries = pendingHydration?.meta?.drafts;
      lastWrite = pendingHydration
        ? {
            version: options.version,
            text: pendingHydration.raw,
            merged: partialized,
            meta: pendingHydration.meta,
          }
        : null;
      hydratedLegacySnapshot = null;
      clearDirtyState(dirty);
      emitState({
        pending: false,
        lastSavedRevision: knownRev,
        hasUnsavedLocalChanges: false,
      });
    } else {
      knownRev = 0;
      knownDraftEntries = undefined;
      lastWrite = null;
      hydratedLegacySnapshot = { raw: pendingHydration.raw, state: partialized };
    }
    pendingHydration = null;
  }

  function attachBrowserListeners(targets?: {
    readonly window?: Pick<EventTarget, "addEventListener" | "removeEventListener"> | null;
    readonly document?:
      | (Pick<EventTarget, "addEventListener" | "removeEventListener"> & {
          readonly visibilityState?: string;
        })
      | null;
  }): () => void {
    const win =
      targets !== undefined
        ? targets.window
        : typeof window !== "undefined" && typeof window.addEventListener === "function"
          ? window
          : null;
    const doc =
      targets !== undefined
        ? targets.document
        : typeof document !== "undefined" && typeof document.addEventListener === "function"
          ? document
          : null;

    const onBeforeUnload = (event: Event) => {
      if (!handleBeforeUnload()) {
        return;
      }
      event.preventDefault();
      if ("returnValue" in event) {
        try {
          (event as BeforeUnloadEvent).returnValue = "";
        } catch {
          // Synthetic Event instances in non-DOM test environments may reject string returnValue.
        }
      }
    };
    const onPageHide = () => {
      handlePageHide();
    };
    const onStorage = (event: Event) => {
      const key =
        "key" in event && (typeof event.key === "string" || event.key === null) ? event.key : null;
      handleStorageEvent({ key });
    };
    const onVisibilityChange = () => {
      const visibilityState =
        doc && typeof doc.visibilityState === "string" ? doc.visibilityState : "visible";
      handleVisibilityChange(visibilityState);
    };
    const onFreeze = () => {
      handlePageHide();
    };

    if (win) {
      win.addEventListener("beforeunload", onBeforeUnload);
      win.addEventListener("pagehide", onPageHide);
      win.addEventListener("storage", onStorage);
    }
    if (doc) {
      doc.addEventListener("visibilitychange", onVisibilityChange);
      doc.addEventListener("freeze", onFreeze);
    }

    return () => {
      if (win) {
        win.removeEventListener("beforeunload", onBeforeUnload);
        win.removeEventListener("pagehide", onPageHide);
        win.removeEventListener("storage", onStorage);
      }
      if (doc) {
        doc.removeEventListener("visibilitychange", onVisibilityChange);
        doc.removeEventListener("freeze", onFreeze);
      }
    };
  }

  return {
    persistStorage,
    // A nested subscriber can publish another edit before Zustand calls setItem.
    // Only use the hint if both immutable maps match this capture.
    recordDraftEdit(previous, next, key) {
      if (lastCapturedRefs?.draftsByThreadKey === previous && !(key in Object.prototype)) {
        lastCapturedRefs.edit = { next, key };
      }
    },
    isDurable: () => durable,
    getStatus: () => status,
    getDiagnostics: () => diagnosticsSnapshot,
    subscribeStatus: (listener) => {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    subscribeDiagnostics: (listener) => {
      diagnosticsListeners.add(listener);
      return () => {
        diagnosticsListeners.delete(listener);
      };
    },
    flush,
    flushInternal,
    readPersistedState,
    markEnvironmentCleared,
    onHydrateStart,
    onHydrateFinish,
    attachStore: (hooks) => {
      storeHooks = hooks;
      if (lastCapturedRefs === null) {
        const current = hooks.getState();
        lastCapturedRefs = captureSliceRefs(current);
        baseline = options.partialize(current);
      }
    },
    handleStorageEvent,
    handleVisibilityChange,
    handlePageHide,
    handleBeforeUnload,
    attachBrowserListeners,
    dispose: () => {
      clearDebounceTimer();
      pendingWrite = null;
      statusListeners.clear();
      diagnosticsListeners.clear();
    },
  };
}
