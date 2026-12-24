import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PersistStorage, StorageValue } from "zustand/middleware";

import { createMemoryStorage, type StateStorage } from "./lib/storage";

export type PanelPersistenceFailureReason =
  | "unavailable"
  | "quota"
  | "corrupt"
  | "incompatible"
  | "failed";

export interface PanelPersistenceStatus {
  readonly durable: boolean;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly incompatible: boolean;
  readonly corrupt: boolean;
  readonly reason: PanelPersistenceFailureReason | null;
}

export type PanelPersistenceFlushResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: PanelPersistenceFailureReason };

export type DecodePanelStateResult<TState> =
  | { readonly ok: true; readonly state: TState }
  | { readonly ok: false; readonly reason: "corrupt" };

export interface PanelPruneTarget {
  readonly keys?: ReadonlyArray<string>;
  readonly environmentIds?: ReadonlyArray<string>;
}

interface PanelPersistenceMeta {
  readonly revision: number;
  readonly deletedKeys: Readonly<Record<string, number>>;
  readonly deletedEnvironments: Readonly<Record<string, number>>;
}

type ParsedEnvelope<TState> =
  | { readonly kind: "empty" }
  | { readonly kind: "corrupt" }
  | { readonly kind: "incompatible"; readonly version: number }
  | {
      readonly kind: "ok";
      readonly version: number;
      readonly state: TState;
      readonly meta: PanelPersistenceMeta;
    };

interface PanelWriteRecord<TState> {
  readonly text: string;
  readonly local: TState;
  readonly merged: TState;
  readonly meta: PanelPersistenceMeta;
  readonly version: number;
}

export interface PanelPersistControllerHooks<TState> {
  readonly getCurrentPersistedState: () => TState;
  readonly applyExternalState: (next: TState) => void;
}

export interface PanelPersistController<TState> {
  readonly storage: PersistStorage<TState>;
  readonly connect: (hooks: PanelPersistControllerHooks<TState>) => () => void;
  readonly getStatus: () => PanelPersistenceStatus;
  readonly subscribe: (listener: () => void) => () => void;
  readonly flush: () => PanelPersistenceFlushResult;
  /** Removes matching records directly from storage too (e.g. thread/environment cleanup for entries only written by another tab). */
  readonly pruneStored: (transform: (stored: TState) => TState, target?: PanelPruneTarget) => void;
}

const DEFAULT_MAX_DELETED_KEYS = 128;
const DEFAULT_MAX_DELETED_ENVIRONMENTS = 64;
const MAX_SEEN_ENVIRONMENTS = 128;
const PROBE_THREAD_ID = "__t3_panel_probe_thread__";
const PROBE_SENTINEL_KEY = `__t3_panel_probe_sentinel__:${PROBE_THREAD_ID}`;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const SENSITIVE_QUERY_PARAMS = new Set([
  "token",
  "access_token",
  "id_token",
  "refresh_token",
  "oauth_token",
  "private_token",
  "auth_token",
  "session_token",
  "csrf_token",
  "auth",
  "authorization",
  "api_key",
  "apikey",
  "key",
  "secret",
  "client_secret",
  "password",
  "passwd",
  "pwd",
  "credential",
  "credentials",
  "session",
  "session_id",
  "sessionid",
  "cookie",
  "jwt",
  "bearer",
  "sig",
  "signature",
  "x-amz-security-token",
  "x-amz-signature",
  "x-amz-credential",
]);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isValidStorageKey(key: string): boolean {
  return key.length > 0 && !/[\r\n\0]/.test(key) && !FORBIDDEN_KEYS.has(key);
}

export function jsonValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
      if (!jsonValuesEqual(a[index], b[index])) return false;
    }
    return true;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
  const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
    if (!jsonValuesEqual(left[key], right[key])) return false;
  }
  return true;
}

export function mergePersistedRecord<V>(
  stored: Readonly<Record<string, V>> | undefined,
  local: Readonly<Record<string, V>>,
  baseline: Readonly<Record<string, V>>,
): Record<string, V> {
  const merged: Record<string, V> = { ...stored };
  for (const key of new Set([...Object.keys(local), ...Object.keys(baseline)])) {
    if (!isValidStorageKey(key)) continue;
    const inLocal = Object.prototype.hasOwnProperty.call(local, key);
    const inBaseline = Object.prototype.hasOwnProperty.call(baseline, key);
    if (inLocal === inBaseline && (!inLocal || jsonValuesEqual(local[key], baseline[key]))) {
      continue;
    }
    if (!inLocal) {
      delete merged[key];
    } else {
      merged[key] = local[key]!;
    }
  }
  return merged;
}

export function sanitizePersistedHost(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let host = raw.trim();
  if (host.length === 0 || /[\r\n\0]/.test(host)) return undefined;
  const atIndex = host.lastIndexOf("@");
  if (atIndex >= 0) {
    host = host.slice(atIndex + 1).trim();
  }
  if (host.length === 0 || /[/?#\s]/.test(host)) return undefined;
  return host.toLowerCase();
}

export function sanitizePersistedUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || /[\r\n\0]/.test(trimmed)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  parsed.username = "";
  parsed.password = "";
  const sensitiveQueryKeys: string[] = [];
  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
      sensitiveQueryKeys.push(key);
    }
  }
  for (const key of sensitiveQueryKeys) {
    parsed.searchParams.delete(key);
  }
  if (parsed.hash.length > 1 && parsed.hash.includes("=")) {
    const hashParams = new URLSearchParams(parsed.hash.slice(1));
    const sensitiveHashKeys: string[] = [];
    for (const key of hashParams.keys()) {
      if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
        sensitiveHashKeys.push(key);
      }
    }
    if (sensitiveHashKeys.length > 0) {
      for (const key of sensitiveHashKeys) {
        hashParams.delete(key);
      }
      const nextHash = hashParams.toString();
      parsed.hash = nextHash.length > 0 ? `#${nextHash}` : "";
    }
  }
  return parsed.href;
}

export function combinePanelPersistenceStatuses(
  ...statuses: ReadonlyArray<PanelPersistenceStatus>
): PanelPersistenceStatus {
  const durable = statuses.every((entry) => entry.durable);
  const pending = statuses.some((entry) => entry.pending);
  const failed = statuses.some((entry) => entry.failed);
  const incompatible = statuses.some((entry) => entry.incompatible);
  const corrupt = statuses.some((entry) => entry.corrupt);
  let reason: PanelPersistenceFailureReason | null = null;
  if (!durable || statuses.some((entry) => entry.reason === "unavailable")) {
    reason = "unavailable";
  } else if (incompatible || statuses.some((entry) => entry.reason === "incompatible")) {
    reason = "incompatible";
  } else if (corrupt || statuses.some((entry) => entry.reason === "corrupt")) {
    reason = "corrupt";
  } else if (statuses.some((entry) => entry.reason === "quota")) {
    reason = "quota";
  } else if (failed || statuses.some((entry) => entry.reason === "failed")) {
    reason = "failed";
  }
  return { durable, pending, failed, incompatible, corrupt, reason };
}

function isUsableStorage(candidate: unknown): candidate is StateStorage {
  return (
    candidate !== null &&
    candidate !== undefined &&
    typeof candidate === "object" &&
    typeof (candidate as Partial<StateStorage>).getItem === "function" &&
    typeof (candidate as Partial<StateStorage>).setItem === "function" &&
    typeof (candidate as Partial<StateStorage>).removeItem === "function"
  );
}

function resolveBackingLocalStorage(): StateStorage | null {
  try {
    if (typeof window !== "undefined") {
      return isUsableStorage(window.localStorage) ? window.localStorage : null;
    }
    const globalStorage = (globalThis as { localStorage?: unknown }).localStorage;
    return isUsableStorage(globalStorage) ? globalStorage : null;
  } catch {
    return null;
  }
}

function classifyStorageError(error: unknown): "quota" | "unavailable" | "failed" {
  const name =
    error !== null && typeof error === "object" && "name" in error && typeof error.name === "string"
      ? error.name
      : "";
  const message =
    error !== null &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
      ? error.message
      : "";
  const code =
    error !== null && typeof error === "object" && "code" in error && typeof error.code === "number"
      ? error.code
      : undefined;
  const lowerMessage = message.toLowerCase();
  if (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    code === 22 ||
    code === 1014 ||
    lowerMessage.includes("quotaexceeded") ||
    lowerMessage.includes("quota exceeded")
  ) {
    return "quota";
  }
  if (name === "SecurityError" || lowerMessage.includes("securityerror")) {
    return "unavailable";
  }
  return "failed";
}

function statusesEqual(left: PanelPersistenceStatus, right: PanelPersistenceStatus): boolean {
  return (
    left.durable === right.durable &&
    left.pending === right.pending &&
    left.failed === right.failed &&
    left.incompatible === right.incompatible &&
    left.corrupt === right.corrupt &&
    left.reason === right.reason
  );
}

function emptyMeta(): PanelPersistenceMeta {
  return { revision: 0, deletedKeys: {}, deletedEnvironments: {} };
}

function hasMetaContent(meta: PanelPersistenceMeta): boolean {
  return (
    meta.revision > 0 ||
    Object.keys(meta.deletedKeys).length > 0 ||
    Object.keys(meta.deletedEnvironments).length > 0
  );
}

function parseDeletionMap(raw: unknown): Record<string, number> {
  if (!isPlainObject(raw)) return {};
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isValidStorageKey(key)) continue;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) continue;
    result[key] = value;
  }
  return result;
}

function parseEnvelopeMeta(raw: unknown): PanelPersistenceMeta {
  if (!isPlainObject(raw)) return emptyMeta();
  const deletedKeys = parseDeletionMap(raw.deletedKeys);
  const deletedEnvironments = parseDeletionMap(raw.deletedEnvironments);
  let maxDeletionRev = 0;
  for (const rev of Object.values(deletedKeys)) {
    if (rev > maxDeletionRev) maxDeletionRev = rev;
  }
  for (const rev of Object.values(deletedEnvironments)) {
    if (rev > maxDeletionRev) maxDeletionRev = rev;
  }
  const rawRevision =
    typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 0
      ? raw.revision
      : 0;
  return {
    revision: Math.max(rawRevision, maxDeletionRev),
    deletedKeys,
    deletedEnvironments,
  };
}

function boundDeletionMap(
  map: Readonly<Record<string, number>>,
  limit: number,
): Record<string, number> {
  const safeLimit = Math.max(0, Math.trunc(limit));
  if (safeLimit === 0) return {};
  const entries = Object.entries(map);
  if (entries.length <= safeLimit) return { ...map };
  const kept = entries
    .toSorted(
      (left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0),
    )
    .slice(0, safeLimit);
  return Object.fromEntries(kept);
}

function serializeEnvelope<TState>(
  state: TState,
  version: number,
  meta: PanelPersistenceMeta,
): string {
  if (!hasMetaContent(meta)) {
    return JSON.stringify({ state, version });
  }
  const compactMeta: {
    revision: number;
    deletedKeys?: Readonly<Record<string, number>>;
    deletedEnvironments?: Readonly<Record<string, number>>;
  } = { revision: meta.revision };
  if (Object.keys(meta.deletedKeys).length > 0) {
    compactMeta.deletedKeys = meta.deletedKeys;
  }
  if (Object.keys(meta.deletedEnvironments).length > 0) {
    compactMeta.deletedEnvironments = meta.deletedEnvironments;
  }
  return JSON.stringify({ state, version, meta: compactMeta });
}

function extractEnvironmentIdFromKey(key: string): string | null {
  const parsed = parseScopedThreadKey(key);
  return parsed !== null && isValidStorageKey(parsed.environmentId) ? parsed.environmentId : null;
}

function extractNestedEnvironmentIds(value: unknown): string[] {
  if (!isPlainObject(value) || !Array.isArray(value.surfaces)) return [];
  const ids: string[] = [];
  for (const surface of value.surfaces) {
    if (
      isPlainObject(surface) &&
      typeof surface.environmentId === "string" &&
      isValidStorageKey(surface.environmentId)
    ) {
      ids.push(surface.environmentId);
    }
  }
  return ids;
}

function makeProbeSample(sample: unknown): unknown {
  if (!isPlainObject(sample) || !Array.isArray(sample.surfaces)) return sample;
  const neutralizedSurfaces = sample.surfaces.map((surface) => {
    if (!isPlainObject(surface) || !("environmentId" in surface)) return surface;
    const { environmentId: _environmentId, ...rest } = surface;
    return rest;
  });
  return { ...sample, surfaces: neutralizedSurfaces };
}

function filterStateByBlockedDeletions<TState>(
  state: TState,
  blockedKeys: ReadonlySet<string>,
  blockedEnvironments: ReadonlySet<string>,
  sanitize: (value: TState) => TState,
): TState {
  if ((blockedKeys.size === 0 && blockedEnvironments.size === 0) || !isPlainObject(state)) {
    return state;
  }
  let changed = false;
  const nextState: Record<string, unknown> = { ...state };
  for (const [field, rawRecord] of Object.entries(state)) {
    if (!isPlainObject(rawRecord)) continue;
    let recordChanged = false;
    const nextRecord: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(rawRecord)) {
      if (blockedKeys.has(key)) {
        recordChanged = true;
        continue;
      }
      const envId = extractEnvironmentIdFromKey(key);
      if (envId !== null && blockedEnvironments.has(envId)) {
        recordChanged = true;
        continue;
      }
      if (
        blockedEnvironments.size > 0 &&
        isPlainObject(entryValue) &&
        Array.isArray(entryValue.surfaces)
      ) {
        const filteredSurfaces = entryValue.surfaces.filter(
          (surface) =>
            !(
              isPlainObject(surface) &&
              typeof surface.environmentId === "string" &&
              blockedEnvironments.has(surface.environmentId)
            ),
        );
        if (filteredSurfaces.length !== entryValue.surfaces.length) {
          recordChanged = true;
          const dismissed = Array.isArray(entryValue.dismissedDeviceSurfaceIds)
            ? entryValue.dismissedDeviceSurfaceIds
            : [];
          if (
            filteredSurfaces.length === 0 &&
            dismissed.length === 0 &&
            entryValue.proactiveDiffTurnId === undefined
          ) {
            continue;
          }
          nextRecord[key] = { ...entryValue, surfaces: filteredSurfaces };
          continue;
        }
      }
      nextRecord[key] = entryValue;
    }
    if (recordChanged) {
      nextState[field] = nextRecord;
      changed = true;
    }
  }
  return changed ? sanitize(nextState as TState) : state;
}

function computeNextBaselineAfterPrune<TState>(
  previousBaseline: TState,
  transformedBaseline: TState,
  currentLocal: TState,
): TState {
  if (
    !isPlainObject(previousBaseline) ||
    !isPlainObject(transformedBaseline) ||
    !isPlainObject(currentLocal)
  ) {
    return transformedBaseline;
  }
  let changed = false;
  const nextBaseline: Record<string, unknown> = { ...transformedBaseline };
  for (const [field, prevRecord] of Object.entries(previousBaseline)) {
    const transRecord = transformedBaseline[field];
    const localRecord = currentLocal[field];
    if (!isPlainObject(prevRecord) || !isPlainObject(transRecord) || !isPlainObject(localRecord)) {
      continue;
    }
    let nextRecord: Record<string, unknown> | null = null;
    for (const [key, prevValue] of Object.entries(prevRecord)) {
      if (
        Object.prototype.hasOwnProperty.call(transRecord, key) &&
        jsonValuesEqual(transRecord[key], prevValue)
      ) {
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(localRecord, key)) continue;
      if (!jsonValuesEqual(localRecord[key], prevValue)) continue;
      // Preserve unchanged pre-prune entries when cleanup runs before the local store updates.
      nextRecord ??= { ...transRecord };
      nextRecord[key] = prevValue;
    }
    if (nextRecord !== null) {
      nextBaseline[field] = nextRecord;
      changed = true;
    }
  }
  return changed ? (nextBaseline as TState) : transformedBaseline;
}

export function createPanelPersistController<TState>(options: {
  readonly name: string;
  readonly version: number;
  readonly emptyState: () => TState;
  readonly validateAndMigrate: (
    rawState: unknown,
    storedVersion: number,
  ) => DecodePanelStateResult<TState>;
  readonly sanitizeForPersist: (state: TState) => TState;
  readonly mergeStates: (stored: TState, local: TState, baseline: TState) => TState;
  readonly maxDeletedKeys?: number;
  readonly maxDeletedEnvironments?: number;
}): PanelPersistController<TState> {
  const backingStorage = resolveBackingLocalStorage();
  const hasDurableStorage = backingStorage !== null;
  const activeStorage: StateStorage = backingStorage ?? createMemoryStorage();
  const maxDeletedKeys = options.maxDeletedKeys ?? DEFAULT_MAX_DELETED_KEYS;
  const maxDeletedEnvironments = options.maxDeletedEnvironments ?? DEFAULT_MAX_DELETED_ENVIRONMENTS;

  let status: PanelPersistenceStatus = hasDurableStorage
    ? {
        durable: true,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        reason: null,
      }
    : {
        durable: false,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        reason: "unavailable",
      };

  const listeners = new Set<() => void>();
  let baseline: TState = options.emptyState();
  let lastWrite: PanelWriteRecord<TState> | null = null;
  let pendingLocal: TState | null = null;
  let knownRev = 0;
  const blockedKeys = new Map<string, number>();
  const blockedEnvironments = new Map<string, number>();
  const sampleValueByField = new Map<string, unknown>();
  const seenEnvironmentIds = new Set<string>();
  let recentLocalDeletes = new Map<string, Map<string, unknown>>();
  let recentDeletedNestedEnvIds = new Set<string>();
  let hooks: PanelPersistControllerHooks<TState> | null = null;
  let isApplyingExternalStorageEvent = false;

  const setStatus = (next: PanelPersistenceStatus): void => {
    if (statusesEqual(status, next)) return;
    status = next;
    for (const listener of listeners) {
      listener();
    }
  };

  const healthyStatus = (): PanelPersistenceStatus =>
    hasDurableStorage
      ? {
          durable: true,
          pending: false,
          failed: false,
          incompatible: false,
          corrupt: false,
          reason: null,
        }
      : {
          durable: false,
          pending: false,
          failed: false,
          incompatible: false,
          corrupt: false,
          reason: "unavailable",
        };

  const rememberSeenEnvironment = (envId: string | null): void => {
    if (envId === null || !isValidStorageKey(envId)) return;
    if (seenEnvironmentIds.has(envId)) {
      seenEnvironmentIds.delete(envId);
    }
    seenEnvironmentIds.add(envId);
    if (seenEnvironmentIds.size > MAX_SEEN_ENVIRONMENTS) {
      const oldest = seenEnvironmentIds.values().next().value;
      if (oldest !== undefined) seenEnvironmentIds.delete(oldest);
    }
  };

  const observeStateMetadata = (state: TState): void => {
    if (!isPlainObject(state)) return;
    for (const [field, rawRecord] of Object.entries(state)) {
      if (!isPlainObject(rawRecord)) continue;
      for (const [key, value] of Object.entries(rawRecord)) {
        if (!isValidStorageKey(key)) continue;
        sampleValueByField.set(field, value);
        rememberSeenEnvironment(extractEnvironmentIdFromKey(key));
        for (const nestedEnvId of extractNestedEnvironmentIds(value)) {
          rememberSeenEnvironment(nestedEnvId);
        }
      }
    }
  };

  const recordLocalDeletes = (previous: TState, next: TState): void => {
    const deletes = new Map<string, Map<string, unknown>>();
    const nestedEnvs = new Set<string>();
    if (isPlainObject(previous) && isPlainObject(next)) {
      for (const [field, prevRecord] of Object.entries(previous)) {
        if (!isPlainObject(prevRecord)) continue;
        const nextRecord = isPlainObject(next[field]) ? next[field] : {};
        for (const [key, prevValue] of Object.entries(prevRecord)) {
          if (!isValidStorageKey(key)) continue;
          if (!Object.prototype.hasOwnProperty.call(nextRecord, key)) {
            let fieldMap = deletes.get(field);
            if (!fieldMap) {
              fieldMap = new Map<string, unknown>();
              deletes.set(field, fieldMap);
            }
            fieldMap.set(key, prevValue);
            sampleValueByField.set(field, prevValue);
            rememberSeenEnvironment(extractEnvironmentIdFromKey(key));
            for (const nestedEnvId of extractNestedEnvironmentIds(prevValue)) {
              nestedEnvs.add(nestedEnvId);
              rememberSeenEnvironment(nestedEnvId);
            }
            continue;
          }
          const nextValue = nextRecord[key];
          if (!jsonValuesEqual(prevValue, nextValue)) {
            const nextEnvSet = new Set(extractNestedEnvironmentIds(nextValue));
            for (const nestedEnvId of extractNestedEnvironmentIds(prevValue)) {
              if (!nextEnvSet.has(nestedEnvId)) {
                nestedEnvs.add(nestedEnvId);
                rememberSeenEnvironment(nestedEnvId);
              }
            }
          }
        }
      }
    }
    recentLocalDeletes = deletes;
    recentDeletedNestedEnvIds = nestedEnvs;
  };

  const absorbUnseenRemoteDeletions = (storedMeta: PanelPersistenceMeta): void => {
    for (const [key, rev] of Object.entries(storedMeta.deletedKeys)) {
      if (rev > knownRev) {
        const existing = blockedKeys.get(key) ?? 0;
        if (rev > existing) blockedKeys.set(key, rev);
      }
    }
    for (const [envId, rev] of Object.entries(storedMeta.deletedEnvironments)) {
      if (rev > knownRev) {
        const existing = blockedEnvironments.get(envId) ?? 0;
        if (rev > existing) blockedEnvironments.set(envId, rev);
      }
    }
  };

  const applyExternalReconciliation = (nextState: TState): void => {
    if (!hooks) return;
    isApplyingExternalStorageEvent = true;
    try {
      hooks.applyExternalState(nextState);
    } finally {
      isApplyingExternalStorageEvent = false;
    }
  };

  const parseEnvelope = (raw: string | null): ParsedEnvelope<TState> => {
    if (raw === null) return { kind: "empty" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { kind: "corrupt" };
    }
    if (!isPlainObject(parsed)) return { kind: "corrupt" };
    let storedVersion = 0;
    if (parsed.version !== undefined) {
      if (
        typeof parsed.version !== "number" ||
        !Number.isSafeInteger(parsed.version) ||
        parsed.version < 0
      ) {
        return { kind: "corrupt" };
      }
      if (parsed.version > options.version) {
        return { kind: "incompatible", version: parsed.version };
      }
      storedVersion = parsed.version;
    }
    if (!("state" in parsed) || !isPlainObject(parsed.state)) {
      return { kind: "corrupt" };
    }
    const decoded = options.validateAndMigrate(parsed.state, storedVersion);
    if (!decoded.ok) return { kind: "corrupt" };
    return {
      kind: "ok",
      version: storedVersion,
      state: decoded.state,
      meta: parseEnvelopeMeta(parsed.meta),
    };
  };

  const readRaw = (
    key: string,
  ):
    | { readonly ok: true; readonly raw: string | null }
    | { readonly ok: false; readonly reason: "unavailable" | "failed" } => {
    try {
      const value = activeStorage.getItem(key);
      return { ok: true, raw: typeof value === "string" ? value : null };
    } catch (error) {
      const classified = classifyStorageError(error);
      return { ok: false, reason: classified === "unavailable" ? "unavailable" : "failed" };
    }
  };

  const writeValue = (key: string, value: StorageValue<TState>): PanelPersistenceFlushResult => {
    const local = options.sanitizeForPersist(value.state);
    observeStateMetadata(local);
    const read = readRaw(key);
    if (!read.ok) {
      pendingLocal = local;
      setStatus({
        durable: read.reason === "unavailable" ? false : hasDurableStorage,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: read.reason,
      });
      return { ok: false, reason: read.reason };
    }

    let parsedKind: "empty" | "ok";
    let storedState: TState;
    let storedMeta: PanelPersistenceMeta;
    let storedVersion = options.version;

    if (read.raw !== null && read.raw === lastWrite?.text) {
      parsedKind = "ok";
      storedState = lastWrite.merged;
      storedMeta = lastWrite.meta;
      storedVersion = lastWrite.version;
    } else {
      const parsed = parseEnvelope(read.raw);
      if (parsed.kind === "corrupt") {
        pendingLocal = local;
        setStatus({
          durable: hasDurableStorage,
          pending: true,
          failed: true,
          incompatible: false,
          corrupt: true,
          reason: "corrupt",
        });
        return { ok: false, reason: "corrupt" };
      }
      if (parsed.kind === "incompatible") {
        pendingLocal = local;
        setStatus({
          durable: hasDurableStorage,
          pending: true,
          failed: true,
          incompatible: true,
          corrupt: false,
          reason: "incompatible",
        });
        return { ok: false, reason: "incompatible" };
      }
      if (parsed.kind === "ok") {
        parsedKind = "ok";
        storedState = parsed.state;
        storedMeta = parsed.meta;
        storedVersion = parsed.version;
      } else {
        parsedKind = "empty";
        storedState = options.emptyState();
        storedMeta = emptyMeta();
      }
    }

    observeStateMetadata(storedState);
    absorbUnseenRemoteDeletions(storedMeta);

    const effectiveBlockedKeys = new Set<string>(blockedKeys.keys());
    const effectiveBlockedEnvs = new Set<string>(blockedEnvironments.keys());
    const filteredLocal = filterStateByBlockedDeletions(
      local,
      effectiveBlockedKeys,
      effectiveBlockedEnvs,
      options.sanitizeForPersist,
    );
    const filteredBaseline = filterStateByBlockedDeletions(
      baseline,
      effectiveBlockedKeys,
      effectiveBlockedEnvs,
      options.sanitizeForPersist,
    );
    const hadRejectedLocal = !jsonValuesEqual(filteredLocal, local);

    recordLocalDeletes(filteredBaseline, filteredLocal);

    const merged =
      parsedKind === "ok"
        ? options.sanitizeForPersist(
            options.mergeStates(storedState, filteredLocal, filteredBaseline),
          )
        : filteredLocal;
    observeStateMetadata(merged);

    const writeVersion =
      typeof value.version === "number" &&
      Number.isSafeInteger(value.version) &&
      value.version >= 0 &&
      value.version <= options.version
        ? value.version
        : options.version;

    if (
      parsedKind === "ok" &&
      storedVersion === writeVersion &&
      jsonValuesEqual(merged, storedState)
    ) {
      if (hadRejectedLocal && hooks !== null) {
        applyExternalReconciliation(merged);
        baseline = merged;
      } else {
        baseline = filteredLocal;
      }
      pendingLocal = null;
      lastWrite =
        read.raw !== null
          ? {
              text: read.raw,
              local: baseline,
              merged,
              meta: storedMeta,
              version: writeVersion,
            }
          : null;
      setStatus(healthyStatus());
      return hasDurableStorage ? { ok: true } : { ok: false, reason: "unavailable" };
    }

    const nextMeta: PanelPersistenceMeta = hasMetaContent(storedMeta)
      ? {
          revision: Math.max(storedMeta.revision, knownRev) + 1,
          deletedKeys: boundDeletionMap(storedMeta.deletedKeys, maxDeletedKeys),
          deletedEnvironments: boundDeletionMap(
            storedMeta.deletedEnvironments,
            maxDeletedEnvironments,
          ),
        }
      : emptyMeta();

    let text: string;
    try {
      text = serializeEnvelope(merged, writeVersion, nextMeta);
    } catch {
      pendingLocal = filteredLocal;
      setStatus({
        durable: hasDurableStorage,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: "failed",
      });
      return { ok: false, reason: "failed" };
    }

    try {
      activeStorage.setItem(key, text);
    } catch (error) {
      const reason = classifyStorageError(error);
      if (hadRejectedLocal && hooks !== null) {
        applyExternalReconciliation(merged);
        baseline = storedState;
      }
      pendingLocal = filteredLocal;
      setStatus({
        durable: reason === "unavailable" ? false : hasDurableStorage,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason,
      });
      return { ok: false, reason };
    }

    if (parsedKind === "empty") {
      knownRev = 0;
    } else if (nextMeta.revision > knownRev) {
      knownRev = nextMeta.revision;
    }
    if (hadRejectedLocal && hooks !== null) {
      applyExternalReconciliation(merged);
      baseline = merged;
    } else {
      // Track local (not merged) as baseline so unseen sibling keys from storage are not treated as local deletes.
      baseline = filteredLocal;
    }
    pendingLocal = null;
    lastWrite = { text, local: baseline, merged, meta: nextMeta, version: writeVersion };
    setStatus(healthyStatus());
    return hasDurableStorage ? { ok: true } : { ok: false, reason: "unavailable" };
  };

  const storage: PersistStorage<TState> = {
    getItem: (key) => {
      const read = readRaw(key);
      if (!read.ok) {
        setStatus({
          durable: read.reason === "unavailable" ? false : hasDurableStorage,
          pending: status.pending,
          failed: true,
          incompatible: false,
          corrupt: false,
          reason: read.reason,
        });
        return null;
      }
      const parsed = parseEnvelope(read.raw);
      if (parsed.kind === "empty") {
        baseline = options.emptyState();
        pendingLocal = null;
        lastWrite = null;
        knownRev = 0;
        blockedKeys.clear();
        blockedEnvironments.clear();
        recentLocalDeletes.clear();
        recentDeletedNestedEnvIds.clear();
        setStatus(healthyStatus());
        return null;
      }
      if (parsed.kind === "corrupt") {
        setStatus({
          durable: hasDurableStorage,
          pending: status.pending,
          failed: true,
          incompatible: false,
          corrupt: true,
          reason: "corrupt",
        });
        return null;
      }
      if (parsed.kind === "incompatible") {
        setStatus({
          durable: hasDurableStorage,
          pending: status.pending,
          failed: true,
          incompatible: true,
          corrupt: false,
          reason: "incompatible",
        });
        return null;
      }
      observeStateMetadata(parsed.state);
      baseline = parsed.state;
      pendingLocal = null;
      knownRev = parsed.meta.revision;
      blockedKeys.clear();
      blockedEnvironments.clear();
      recentLocalDeletes.clear();
      recentDeletedNestedEnvIds.clear();
      lastWrite =
        read.raw !== null && parsed.version === options.version
          ? {
              text: read.raw,
              local: parsed.state,
              merged: parsed.state,
              meta: parsed.meta,
              version: parsed.version,
            }
          : null;
      setStatus(healthyStatus());
      return { state: parsed.state, version: parsed.version };
    },
    setItem: (key, value) => {
      if (isApplyingExternalStorageEvent) return;
      writeValue(key, value);
    },
    removeItem: (key) => {
      try {
        activeStorage.removeItem(key);
      } catch (error) {
        const reason = classifyStorageError(error);
        setStatus({
          durable: reason === "unavailable" ? false : hasDurableStorage,
          pending: status.pending,
          failed: true,
          incompatible: false,
          corrupt: false,
          reason,
        });
        return;
      }
      baseline = options.emptyState();
      pendingLocal = null;
      lastWrite = null;
      knownRev = 0;
      blockedKeys.clear();
      blockedEnvironments.clear();
      recentLocalDeletes.clear();
      recentDeletedNestedEnvIds.clear();
      setStatus(healthyStatus());
    },
  };

  const handleStorageEvent = (event: Event): void => {
    if (!hooks) return;
    const storageEvent = event as Partial<StorageEvent>;
    if (storageEvent.key !== options.name && storageEvent.key !== null) return;
    if (storageEvent.storageArea != null && storageEvent.storageArea !== activeStorage) return;

    const read = readRaw(options.name);
    if (!read.ok) {
      setStatus({
        durable: read.reason === "unavailable" ? false : hasDurableStorage,
        pending: status.pending,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: read.reason,
      });
      return;
    }

    const parsed = parseEnvelope(read.raw);
    if (parsed.kind === "corrupt") {
      setStatus({
        durable: hasDurableStorage,
        pending: status.pending,
        failed: true,
        incompatible: false,
        corrupt: true,
        reason: "corrupt",
      });
      return;
    }
    if (parsed.kind === "incompatible") {
      setStatus({
        durable: hasDurableStorage,
        pending: status.pending,
        failed: true,
        incompatible: true,
        corrupt: false,
        reason: "incompatible",
      });
      return;
    }

    const stored = parsed.kind === "ok" ? parsed.state : options.emptyState();
    const storedMeta = parsed.kind === "ok" ? parsed.meta : emptyMeta();
    observeStateMetadata(stored);
    const local = options.sanitizeForPersist(hooks.getCurrentPersistedState());
    if (
      !status.failed &&
      !status.corrupt &&
      !status.incompatible &&
      read.raw !== null &&
      read.raw === lastWrite?.text &&
      jsonValuesEqual(local, lastWrite.merged)
    ) {
      knownRev = Math.max(knownRev, storedMeta.revision);
      blockedKeys.clear();
      blockedEnvironments.clear();
      return;
    }

    absorbUnseenRemoteDeletions(storedMeta);
    const effectiveBlockedKeys = new Set<string>(blockedKeys.keys());
    const effectiveBlockedEnvs = new Set<string>(blockedEnvironments.keys());
    const filteredLocal = filterStateByBlockedDeletions(
      local,
      effectiveBlockedKeys,
      effectiveBlockedEnvs,
      options.sanitizeForPersist,
    );
    const filteredBaseline = filterStateByBlockedDeletions(
      baseline,
      effectiveBlockedKeys,
      effectiveBlockedEnvs,
      options.sanitizeForPersist,
    );

    const nextPersisted = options.sanitizeForPersist(
      options.mergeStates(stored, filteredLocal, filteredBaseline),
    );
    baseline = stored;
    knownRev = parsed.kind === "ok" ? storedMeta.revision : 0;
    blockedKeys.clear();
    blockedEnvironments.clear();
    const hasUnsavedLocalDiff = !jsonValuesEqual(nextPersisted, stored);
    if (!hasUnsavedLocalDiff) {
      pendingLocal = null;
    }
    lastWrite =
      !hasUnsavedLocalDiff &&
      parsed.kind === "ok" &&
      read.raw !== null &&
      parsed.version === options.version
        ? {
            text: read.raw,
            local: stored,
            merged: stored,
            meta: storedMeta,
            version: parsed.version,
          }
        : null;

    applyExternalReconciliation(nextPersisted);

    if (!hasUnsavedLocalDiff) {
      setStatus(healthyStatus());
    } else if (status.corrupt || status.incompatible) {
      setStatus({
        durable: hasDurableStorage,
        pending: true,
        failed: status.failed,
        incompatible: false,
        corrupt: false,
        reason: status.failed ? "failed" : hasDurableStorage ? null : "unavailable",
      });
    }
  };

  const connect = (nextHooks: PanelPersistControllerHooks<TState>): (() => void) => {
    hooks = nextHooks;
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
      return () => {
        if (hooks === nextHooks) hooks = null;
      };
    }
    window.addEventListener("storage", handleStorageEvent);
    return () => {
      window.removeEventListener("storage", handleStorageEvent);
      if (hooks === nextHooks) hooks = null;
    };
  };

  const flush = (): PanelPersistenceFlushResult => {
    if (!hasDurableStorage) {
      setStatus(healthyStatus());
      return { ok: false, reason: "unavailable" };
    }
    const read = readRaw(options.name);
    if (!read.ok) {
      setStatus({
        durable: read.reason === "unavailable" ? false : hasDurableStorage,
        pending: status.pending,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: read.reason,
      });
      return { ok: false, reason: read.reason };
    }
    const parsed = parseEnvelope(read.raw);
    if (parsed.kind === "corrupt") {
      setStatus({
        durable: hasDurableStorage,
        pending: status.pending,
        failed: true,
        incompatible: false,
        corrupt: true,
        reason: "corrupt",
      });
      return { ok: false, reason: "corrupt" };
    }
    if (parsed.kind === "incompatible") {
      setStatus({
        durable: hasDurableStorage,
        pending: status.pending,
        failed: true,
        incompatible: true,
        corrupt: false,
        reason: "incompatible",
      });
      return { ok: false, reason: "incompatible" };
    }
    const local = hooks
      ? options.sanitizeForPersist(hooks.getCurrentPersistedState())
      : (pendingLocal ?? baseline);
    const needsWrite =
      status.pending ||
      status.failed ||
      (parsed.kind === "ok" && parsed.version < options.version) ||
      !jsonValuesEqual(local, baseline);
    if (needsWrite) {
      return writeValue(options.name, { state: local, version: options.version });
    }
    setStatus(healthyStatus());
    return { ok: true };
  };

  const pruneStored = (transform: (stored: TState) => TState, target?: PanelPruneTarget): void => {
    const read = readRaw(options.name);
    if (!read.ok) {
      setStatus({
        durable: read.reason === "unavailable" ? false : hasDurableStorage,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: read.reason,
      });
      return;
    }
    const parsed = parseEnvelope(read.raw);
    if (parsed.kind === "corrupt") {
      setStatus({
        durable: hasDurableStorage,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: true,
        reason: "corrupt",
      });
      return;
    }
    if (parsed.kind === "incompatible") {
      setStatus({
        durable: hasDurableStorage,
        pending: true,
        failed: true,
        incompatible: true,
        corrupt: false,
        reason: "incompatible",
      });
      return;
    }

    const storedState = parsed.kind === "ok" ? parsed.state : options.emptyState();
    const storedMeta = parsed.kind === "ok" ? parsed.meta : emptyMeta();
    observeStateMetadata(storedState);
    const pruned = options.sanitizeForPersist(transform(storedState));

    const removedKeysFromStored = new Set<string>();
    const candidateEnvIds = new Set<string>();
    if (target?.environmentIds) {
      for (const envId of target.environmentIds) {
        if (isValidStorageKey(envId)) candidateEnvIds.add(envId);
      }
    }
    for (const envId of seenEnvironmentIds) {
      candidateEnvIds.add(envId);
    }
    for (const envId of recentDeletedNestedEnvIds) {
      candidateEnvIds.add(envId);
    }
    for (const key of Object.keys(storedMeta.deletedKeys)) {
      const envId = extractEnvironmentIdFromKey(key);
      if (envId !== null) candidateEnvIds.add(envId);
    }
    for (const fieldMap of recentLocalDeletes.values()) {
      for (const key of fieldMap.keys()) {
        const envId = extractEnvironmentIdFromKey(key);
        if (envId !== null) candidateEnvIds.add(envId);
      }
    }

    if (isPlainObject(storedState) && isPlainObject(pruned)) {
      for (const [field, storedRecord] of Object.entries(storedState)) {
        if (!isPlainObject(storedRecord)) continue;
        const prunedRecord = isPlainObject(pruned[field]) ? pruned[field] : {};
        for (const [key, storedValue] of Object.entries(storedRecord)) {
          if (!isValidStorageKey(key)) continue;
          if (!Object.prototype.hasOwnProperty.call(prunedRecord, key)) {
            removedKeysFromStored.add(key);
            sampleValueByField.set(field, storedValue);
            const envId = extractEnvironmentIdFromKey(key);
            if (envId !== null) candidateEnvIds.add(envId);
            for (const nestedEnvId of extractNestedEnvironmentIds(storedValue)) {
              candidateEnvIds.add(nestedEnvId);
            }
            continue;
          }
          const prunedValue = prunedRecord[key];
          if (!jsonValuesEqual(storedValue, prunedValue)) {
            const prunedEnvSet = new Set(extractNestedEnvironmentIds(prunedValue));
            for (const nestedEnvId of extractNestedEnvironmentIds(storedValue)) {
              if (!prunedEnvSet.has(nestedEnvId)) {
                candidateEnvIds.add(nestedEnvId);
              }
            }
          }
        }
      }
    }

    const revokedEnvIds = new Set<string>();
    if (target?.environmentIds) {
      for (const envId of target.environmentIds) {
        if (isValidStorageKey(envId)) revokedEnvIds.add(envId);
      }
    }

    // Probe transform with a synthetic scoped key plus a sentinel so single-env revocations
    // are distinguished from single-thread deletes and wipe-all transforms.
    const unconfirmedEnvIds = [...candidateEnvIds].filter((envId) => !revokedEnvIds.has(envId));
    if (unconfirmedEnvIds.length > 0 && sampleValueByField.size > 0) {
      const emptyProbe = options.emptyState();
      if (isPlainObject(emptyProbe)) {
        const probeState: Record<string, unknown> = { ...emptyProbe };
        const probedFields: string[] = [];
        for (const [field, sample] of sampleValueByField.entries()) {
          if (!isPlainObject(emptyProbe[field])) continue;
          const probeSample = makeProbeSample(sample);
          const probeRecord: Record<string, unknown> = { [PROBE_SENTINEL_KEY]: probeSample };
          for (const envId of unconfirmedEnvIds) {
            probeRecord[`${envId}:${PROBE_THREAD_ID}`] = probeSample;
          }
          probeState[field] = probeRecord;
          probedFields.push(field);
        }
        if (probedFields.length > 0) {
          try {
            const probedResult = transform(probeState as TState);
            if (isPlainObject(probedResult)) {
              for (const field of probedFields) {
                const probedRecord = probedResult[field];
                if (
                  !isPlainObject(probedRecord) ||
                  !Object.prototype.hasOwnProperty.call(probedRecord, PROBE_SENTINEL_KEY)
                ) {
                  continue;
                }
                for (const envId of unconfirmedEnvIds) {
                  if (
                    !Object.prototype.hasOwnProperty.call(
                      probedRecord,
                      `${envId}:${PROBE_THREAD_ID}`,
                    )
                  ) {
                    revokedEnvIds.add(envId);
                  }
                }
              }
            }
          } catch {
            // Custom transforms that expect stricter state shapes fall back to key-level records.
          }
        }
      }
    }

    const deletedKeys = new Set<string>();
    for (const key of removedKeysFromStored) {
      const envId = extractEnvironmentIdFromKey(key);
      if (envId === null || !revokedEnvIds.has(envId)) {
        deletedKeys.add(key);
      }
    }
    if (target?.keys) {
      for (const key of target.keys) {
        if (!isValidStorageKey(key)) continue;
        const envId = extractEnvironmentIdFromKey(key);
        if (envId === null || !revokedEnvIds.has(envId)) {
          deletedKeys.add(key);
        }
      }
    }

    // Also probe keys just removed by the preceding setState write so thread-delete tombstones
    // are recorded even when setState already scrubbed the key from storage.
    if (recentLocalDeletes.size > 0) {
      const emptyProbe = options.emptyState();
      if (isPlainObject(emptyProbe)) {
        const probeState: Record<string, unknown> = { ...emptyProbe };
        const probedKeysByField: Array<{ readonly field: string; readonly keys: string[] }> = [];
        for (const [field, fieldDeletes] of recentLocalDeletes.entries()) {
          if (!isPlainObject(emptyProbe[field])) continue;
          const keysToProbe: string[] = [];
          let sampleForSentinel: unknown;
          const probeRecord: Record<string, unknown> = {};
          for (const [key, sample] of fieldDeletes.entries()) {
            const envId = extractEnvironmentIdFromKey(key);
            if (deletedKeys.has(key) || (envId !== null && revokedEnvIds.has(envId))) continue;
            keysToProbe.push(key);
            probeRecord[key] = makeProbeSample(sample);
            sampleForSentinel ??= sample;
          }
          if (keysToProbe.length === 0) continue;
          probeRecord[PROBE_SENTINEL_KEY] = makeProbeSample(sampleForSentinel);
          probeState[field] = probeRecord;
          probedKeysByField.push({ field, keys: keysToProbe });
        }
        if (probedKeysByField.length > 0) {
          try {
            const probedResult = transform(probeState as TState);
            if (isPlainObject(probedResult)) {
              for (const { field, keys } of probedKeysByField) {
                const probedRecord = probedResult[field];
                if (
                  !isPlainObject(probedRecord) ||
                  !Object.prototype.hasOwnProperty.call(probedRecord, PROBE_SENTINEL_KEY)
                ) {
                  continue;
                }
                for (const key of keys) {
                  if (!Object.prototype.hasOwnProperty.call(probedRecord, key)) {
                    deletedKeys.add(key);
                  }
                }
              }
            }
          } catch {
            // Ignore probe failures for custom transforms.
          }
        }
      }
    }

    const stateChanged = !jsonValuesEqual(pruned, storedState);
    const hasNewDeletions = deletedKeys.size > 0 || revokedEnvIds.size > 0;
    if (!stateChanged && !hasNewDeletions) {
      return;
    }

    absorbUnseenRemoteDeletions(storedMeta);
    const nextRev = parsed.kind === "ok" ? Math.max(storedMeta.revision, knownRev) + 1 : 1;
    const nextDeletedKeys: Record<string, number> = { ...storedMeta.deletedKeys };
    const nextDeletedEnvs: Record<string, number> = { ...storedMeta.deletedEnvironments };

    for (const envId of revokedEnvIds) {
      nextDeletedEnvs[envId] = nextRev;
      blockedEnvironments.delete(envId);
      for (const existingKey of Object.keys(nextDeletedKeys)) {
        if (extractEnvironmentIdFromKey(existingKey) === envId) {
          delete nextDeletedKeys[existingKey];
        }
      }
      for (const existingBlockedKey of blockedKeys.keys()) {
        if (extractEnvironmentIdFromKey(existingBlockedKey) === envId) {
          blockedKeys.delete(existingBlockedKey);
        }
      }
    }
    for (const key of deletedKeys) {
      const envId = extractEnvironmentIdFromKey(key);
      if (envId !== null && revokedEnvIds.has(envId)) continue;
      nextDeletedKeys[key] = nextRev;
      blockedKeys.delete(key);
    }

    let writtenMeta: PanelPersistenceMeta =
      hasNewDeletions || hasMetaContent(storedMeta)
        ? {
            revision: nextRev,
            deletedKeys: boundDeletionMap(nextDeletedKeys, maxDeletedKeys),
            deletedEnvironments: boundDeletionMap(nextDeletedEnvs, maxDeletedEnvironments),
          }
        : emptyMeta();

    let text: string;
    try {
      text = serializeEnvelope(pruned, options.version, writtenMeta);
    } catch {
      setStatus({
        durable: hasDurableStorage,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: "failed",
      });
      return;
    }

    try {
      activeStorage.setItem(options.name, text);
    } catch (error) {
      const reason = classifyStorageError(error);
      let wroteFallback = false;
      if (reason === "quota" && hasNewDeletions) {
        const hasOlderTombstones =
          Object.values(writtenMeta.deletedKeys).some((rev) => rev < nextRev) ||
          Object.values(writtenMeta.deletedEnvironments).some((rev) => rev < nextRev);
        if (hasOlderTombstones) {
          const compactKeys: Record<string, number> = {};
          for (const key of deletedKeys) {
            const envId = extractEnvironmentIdFromKey(key);
            if (envId === null || !revokedEnvIds.has(envId)) {
              compactKeys[key] = nextRev;
            }
          }
          const compactEnvs: Record<string, number> = {};
          for (const envId of revokedEnvIds) {
            compactEnvs[envId] = nextRev;
          }
          const fallbackMeta: PanelPersistenceMeta = {
            revision: nextRev,
            deletedKeys: boundDeletionMap(compactKeys, maxDeletedKeys),
            deletedEnvironments: boundDeletionMap(compactEnvs, maxDeletedEnvironments),
          };
          try {
            const fallbackText = serializeEnvelope(pruned, options.version, fallbackMeta);
            activeStorage.setItem(options.name, fallbackText);
            writtenMeta = fallbackMeta;
            text = fallbackText;
            wroteFallback = true;
          } catch {
            // Fall through to report quota failure below.
          }
        }
      }
      if (!wroteFallback) {
        setStatus({
          durable: reason === "unavailable" ? false : hasDurableStorage,
          pending: true,
          failed: true,
          incompatible: false,
          corrupt: false,
          reason,
        });
        return;
      }
    }

    if (parsed.kind === "empty") {
      knownRev = writtenMeta.revision;
    } else if (writtenMeta.revision > knownRev) {
      knownRev = writtenMeta.revision;
    }
    recentLocalDeletes.clear();
    recentDeletedNestedEnvIds.clear();

    const transformedBaseline = options.sanitizeForPersist(transform(baseline));
    if (hooks === null) {
      baseline = transformedBaseline;
      lastWrite = {
        text,
        local: transformedBaseline,
        merged: pruned,
        meta: writtenMeta,
        version: options.version,
      };
      if (!status.pending && !status.failed) {
        setStatus(healthyStatus());
      }
      return;
    }

    const currentLocal = options.sanitizeForPersist(hooks.getCurrentPersistedState());
    const nextBaseline = computeNextBaselineAfterPrune(baseline, transformedBaseline, currentLocal);
    baseline = nextBaseline;
    lastWrite = {
      text,
      local: nextBaseline,
      merged: pruned,
      meta: writtenMeta,
      version: options.version,
    };

    const expectedWithLocal = options.sanitizeForPersist(
      options.mergeStates(pruned, currentLocal, nextBaseline),
    );
    const hasUnsavedLocal = !jsonValuesEqual(expectedWithLocal, pruned);
    if (!hasUnsavedLocal) {
      pendingLocal = null;
      setStatus(healthyStatus());
      return;
    }

    pendingLocal = currentLocal;
    if (status.failed) {
      const preservedReason: PanelPersistenceFailureReason =
        status.reason === "quota" || status.reason === "unavailable" || status.reason === "failed"
          ? status.reason
          : hasDurableStorage
            ? "failed"
            : "unavailable";
      setStatus({
        durable: preservedReason === "unavailable" ? false : hasDurableStorage,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: preservedReason,
      });
    } else {
      setStatus({
        durable: hasDurableStorage,
        pending: true,
        failed: false,
        incompatible: false,
        corrupt: false,
        reason: hasDurableStorage ? null : "unavailable",
      });
    }
  };

  return {
    storage,
    connect,
    getStatus: () => status,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    flush,
    pruneStored,
  };
}
