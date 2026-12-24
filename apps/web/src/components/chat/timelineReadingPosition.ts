import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, RunAttemptId, RunId, ScopedThreadRef } from "@t3tools/contracts";

export const TIMELINE_POSITION_STORAGE_KEY = "t3code:timeline-reading-positions:v1";
const TIMELINE_POSITION_STORAGE_VERSION = 1;
const TIMELINE_POSITION_MAX_ENTRIES = 100;
const TIMELINE_POSITION_MAX_TOMBSTONES = 100;
const TIMELINE_POSITION_TOMBSTONE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TIMELINE_POSITION_PERSIST_DEBOUNCE_MS = 250;
export const MAX_RESTORE_HISTORY_PAGES = 20;

const MAX_ID_LENGTH = 512;
const MAX_ABS_OFFSET_PX = 1_000_000;
const MAX_SCROLL_OFFSET_PX = 1_000_000_000;
const MAX_VIEWPORT_WIDTH_PX = 100_000;
const MAX_TIMESTAMP_MS = Number.MAX_SAFE_INTEGER - 1_000_000;
const REFLOW_WIDTH_TOLERANCE_PX = 2;
const FALLBACK_SCAN_RADIUS = 12;

export type TimelinePositionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface RememberedTimelineDisclosures {
  readonly runs: ReadonlySet<RunId>;
  readonly workGroups: ReadonlySet<string>;
  readonly attempts: ReadonlySet<RunAttemptId>;
  readonly workGroupState: {
    scrollPositions: Map<string, { readonly entryId: string; readonly offset: number }>;
    expandedEntries: Set<string>;
  };
}

export interface PersistedTimelinePosition {
  readonly rowId: string;
  readonly messageId?: string;
  readonly runId?: string;
  readonly fallbackMessageId?: string;
  readonly fallbackRunId?: string;
  readonly offsetWithinRow: number;
  readonly offsetRatio?: number;
  readonly viewportWidth?: number;
  readonly scrollOffset: number;
  readonly atEnd: boolean;
  readonly updatedAtMs: number;
}

export interface RememberedTimelinePosition {
  readonly rowId: string;
  readonly messageId?: string;
  readonly runId?: string;
  readonly fallbackMessageId?: string;
  readonly fallbackRunId?: string;
  readonly offsetWithinRow: number;
  readonly offsetRatio?: number;
  readonly viewportWidth?: number;
  readonly scrollOffset: number;
  readonly atEnd: boolean;
  readonly updatedAtMs?: number;
  readonly disclosures?: RememberedTimelineDisclosures;
}

export interface TimelinePositionPersistenceStatus {
  readonly durable: boolean;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly incompatible: boolean;
  readonly corrupt: boolean;
  readonly corruptEntryCount: number;
}

export type TimelinePositionFlushResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "unavailable" | "failed" | "incompatible" | "corrupt" };

export interface AnchorableTimelineRow {
  readonly id: string;
  readonly kind: string;
  readonly message?: {
    readonly id: string;
    readonly role?: string;
    readonly runId?: string | null;
  };
  readonly projectedItem?: {
    readonly item: {
      readonly id?: string;
      readonly runId?: string | null;
    };
  };
  readonly runId?: string | null;
  readonly proposedPlan?: {
    readonly runId?: string | null;
  };
  readonly groupedEntries?: ReadonlyArray<{ readonly runId?: string | null }>;
  readonly entry?: { readonly runId?: string | null };
}

export interface RowAnchorIdentity {
  readonly rowId: string;
  readonly messageId?: string;
  readonly runId?: string;
  readonly ephemeral?: boolean;
}

export type TimelineAnchorMatchQuality =
  | "exact"
  | "message"
  | "turn"
  | "fallback-message"
  | "fallback-turn";

export type ResolvedTimelineAnchorTarget =
  | {
      readonly kind: "row";
      readonly index: number;
      readonly rowId: string;
      readonly matchQuality: TimelineAnchorMatchQuality;
    }
  | {
      readonly kind: "offset";
      readonly scrollOffset: number;
    };

function getSafeTimelineLocalStorage(): TimelinePositionStorage | null {
  if (typeof window === "undefined") return null;
  try {
    const storage = window.localStorage;
    if (
      storage &&
      typeof storage.getItem === "function" &&
      typeof storage.setItem === "function" &&
      typeof storage.removeItem === "function"
    ) {
      return storage;
    }
    return null;
  } catch {
    return null;
  }
}

function isScopedTimelineThreadKey(threadKey: string): boolean {
  return (
    threadKey.length > 0 &&
    threadKey.length <= MAX_ID_LENGTH &&
    !/[\r\n\0]/.test(threadKey) &&
    parseScopedThreadKey(threadKey) !== null
  );
}

function normalizeTimelineThreadTarget(target: ScopedThreadRef | string): string {
  return typeof target === "string" ? target : scopedThreadKey(target);
}

function sanitizeOpaqueId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_ID_LENGTH || /[\r\n\0]/.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function clampFinite(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundPx(value: number): number {
  const rounded = Math.round(value);
  return rounded === 0 ? 0 : rounded;
}

function sanitizeOptionalRatio(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    return undefined;
  }
  return Math.round(value * 1000) / 1000;
}

function sanitizeOptionalViewportWidth(value: unknown): number | undefined {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value <= 0 ||
    value > MAX_VIEWPORT_WIDTH_PX
  ) {
    return undefined;
  }
  return Math.round(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_TIMESTAMP_MS
  );
}

function sanitizeTimestamp(value: unknown, fallback: number): number {
  if (!isValidTimestamp(value)) {
    return fallback;
  }
  return Math.trunc(value);
}

function toPersistedTimelinePosition(
  input: RememberedTimelinePosition,
  updatedAtMs: number,
): PersistedTimelinePosition | null {
  const rowId = sanitizeOpaqueId(input.rowId);
  if (
    rowId === undefined ||
    typeof input.offsetWithinRow !== "number" ||
    !Number.isFinite(input.offsetWithinRow) ||
    typeof input.scrollOffset !== "number" ||
    !Number.isFinite(input.scrollOffset) ||
    typeof input.atEnd !== "boolean"
  ) {
    return null;
  }
  const messageId = sanitizeOpaqueId(input.messageId);
  const runId = sanitizeOpaqueId(input.runId);
  const fallbackMessageId = sanitizeOpaqueId(input.fallbackMessageId);
  const fallbackRunId = sanitizeOpaqueId(input.fallbackRunId);
  const offsetRatio = sanitizeOptionalRatio(input.offsetRatio);
  const viewportWidth = sanitizeOptionalViewportWidth(input.viewportWidth);
  return {
    rowId,
    ...(messageId === undefined ? {} : { messageId }),
    ...(runId === undefined ? {} : { runId }),
    ...(fallbackMessageId === undefined || fallbackMessageId === messageId
      ? {}
      : { fallbackMessageId }),
    ...(fallbackRunId === undefined || fallbackRunId === runId ? {} : { fallbackRunId }),
    offsetWithinRow: roundPx(
      clampFinite(input.offsetWithinRow, -MAX_ABS_OFFSET_PX, MAX_ABS_OFFSET_PX),
    ),
    ...(offsetRatio === undefined ? {} : { offsetRatio }),
    ...(viewportWidth === undefined ? {} : { viewportWidth }),
    scrollOffset: roundPx(clampFinite(input.scrollOffset, 0, MAX_SCROLL_OFFSET_PX)),
    atEnd: input.atEnd,
    updatedAtMs: sanitizeTimestamp(updatedAtMs, 0),
  };
}

function decodePersistedPositionRecord(
  raw: unknown,
  fallbackTimestamp: number,
): PersistedTimelinePosition | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const rowId = sanitizeOpaqueId(record.rowId);
  if (
    rowId === undefined ||
    typeof record.offsetWithinRow !== "number" ||
    !Number.isFinite(record.offsetWithinRow) ||
    record.offsetWithinRow < -MAX_ABS_OFFSET_PX ||
    record.offsetWithinRow > MAX_ABS_OFFSET_PX ||
    typeof record.scrollOffset !== "number" ||
    !Number.isFinite(record.scrollOffset) ||
    record.scrollOffset < 0 ||
    record.scrollOffset > MAX_SCROLL_OFFSET_PX ||
    typeof record.atEnd !== "boolean"
  ) {
    return null;
  }
  const messageId = sanitizeOpaqueId(record.messageId);
  const runId = sanitizeOpaqueId(record.runId);
  const fallbackMessageId = sanitizeOpaqueId(record.fallbackMessageId);
  const fallbackRunId = sanitizeOpaqueId(record.fallbackRunId);
  const offsetRatio = sanitizeOptionalRatio(record.offsetRatio);
  const viewportWidth = sanitizeOptionalViewportWidth(record.viewportWidth);
  return {
    rowId,
    ...(messageId === undefined ? {} : { messageId }),
    ...(runId === undefined ? {} : { runId }),
    ...(fallbackMessageId === undefined || fallbackMessageId === messageId
      ? {}
      : { fallbackMessageId }),
    ...(fallbackRunId === undefined || fallbackRunId === runId ? {} : { fallbackRunId }),
    offsetWithinRow: roundPx(record.offsetWithinRow),
    ...(offsetRatio === undefined ? {} : { offsetRatio }),
    ...(viewportWidth === undefined ? {} : { viewportWidth }),
    scrollOffset: roundPx(record.scrollOffset),
    atEnd: record.atEnd,
    updatedAtMs: sanitizeTimestamp(record.updatedAtMs, fallbackTimestamp),
  };
}

export interface DecodedTimelinePositionPayload {
  readonly compatible: boolean;
  readonly corrupt: boolean;
  readonly corruptRoot: boolean;
  readonly corruptEntryCount: number;
  readonly positions: Map<string, PersistedTimelinePosition>;
  readonly deletedAtMs: Map<string, number>;
  readonly deletedEnvironmentAtMs: Map<string, number>;
}

export function decodeTimelinePositionPayload(raw: string | null): DecodedTimelinePositionPayload {
  const positions = new Map<string, PersistedTimelinePosition>();
  const deletedAtMs = new Map<string, number>();
  const deletedEnvironmentAtMs = new Map<string, number>();
  if (raw === null) {
    return {
      compatible: true,
      corrupt: false,
      corruptRoot: false,
      corruptEntryCount: 0,
      positions,
      deletedAtMs,
      deletedEnvironmentAtMs,
    };
  }
  const corruptRootResult = (): DecodedTimelinePositionPayload => ({
    compatible: true,
    corrupt: true,
    corruptRoot: true,
    corruptEntryCount: 1,
    positions,
    deletedAtMs,
    deletedEnvironmentAtMs,
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return corruptRootResult();
  }
  if (!isPlainRecord(parsed)) {
    return corruptRootResult();
  }

  const root = parsed;
  const rawVersion = root.version;
  if (rawVersion !== undefined) {
    if (typeof rawVersion !== "number" || !Number.isInteger(rawVersion) || rawVersion < 0) {
      return corruptRootResult();
    }
  }
  const compatible =
    rawVersion === undefined ||
    rawVersion === 0 ||
    rawVersion === TIMELINE_POSITION_STORAGE_VERSION;

  if (compatible) {
    if (rawVersion !== undefined && !isPlainRecord(root.positions)) {
      return corruptRootResult();
    }
    if ("positions" in root && !isPlainRecord(root.positions)) {
      return corruptRootResult();
    }
    if (
      "deletedAtMs" in root &&
      root.deletedAtMs !== undefined &&
      !isPlainRecord(root.deletedAtMs)
    ) {
      return corruptRootResult();
    }
    if (
      "deletedEnvironmentAtMs" in root &&
      root.deletedEnvironmentAtMs !== undefined &&
      !isPlainRecord(root.deletedEnvironmentAtMs)
    ) {
      return corruptRootResult();
    }
  }

  const isLegacyFlatRoot = rawVersion === undefined && !("positions" in root);
  const rawPositions = isLegacyFlatRoot ? root : root.positions;
  let corruptEntryCount = 0;

  if (isPlainRecord(rawPositions)) {
    let legacyOrdinal = 0;
    for (const [key, value] of Object.entries(rawPositions)) {
      legacyOrdinal += 1;
      if (!isScopedTimelineThreadKey(key)) {
        corruptEntryCount += 1;
        continue;
      }
      const entry = decodePersistedPositionRecord(value, legacyOrdinal);
      if (entry === null) {
        corruptEntryCount += 1;
        continue;
      }
      positions.set(key, entry);
    }
  }

  if (!isLegacyFlatRoot && isPlainRecord(root.deletedAtMs)) {
    for (const [key, value] of Object.entries(root.deletedAtMs)) {
      if (!isScopedTimelineThreadKey(key) || !isValidTimestamp(value)) {
        corruptEntryCount += 1;
        continue;
      }
      deletedAtMs.set(key, Math.trunc(value));
    }
  }

  if (!isLegacyFlatRoot && isPlainRecord(root.deletedEnvironmentAtMs)) {
    for (const [envId, value] of Object.entries(root.deletedEnvironmentAtMs)) {
      const sanitizedEnvId = sanitizeOpaqueId(envId);
      if (sanitizedEnvId === undefined || !isValidTimestamp(value)) {
        corruptEntryCount += 1;
        continue;
      }
      deletedEnvironmentAtMs.set(sanitizedEnvId, Math.trunc(value));
    }
  }

  const corruptRoot =
    compatible && isLegacyFlatRoot && positions.size === 0 && corruptEntryCount > 0;

  return {
    compatible,
    corrupt: corruptRoot || corruptEntryCount > 0,
    corruptRoot,
    corruptEntryCount,
    positions,
    deletedAtMs,
    deletedEnvironmentAtMs,
  };
}

function encodeTimelinePositionPayload(
  positions: ReadonlyMap<string, PersistedTimelinePosition>,
  deletedAtMs: ReadonlyMap<string, number>,
  deletedEnvironmentAtMs: ReadonlyMap<string, number>,
): string {
  const positionsObj = Object.create(null) as Record<string, PersistedTimelinePosition>;
  for (const [key, value] of positions) {
    positionsObj[key] = value;
  }
  const deletedObj = Object.create(null) as Record<string, number>;
  for (const [key, value] of deletedAtMs) {
    deletedObj[key] = value;
  }
  const deletedEnvObj = Object.create(null) as Record<string, number>;
  for (const [key, value] of deletedEnvironmentAtMs) {
    deletedEnvObj[key] = value;
  }
  return JSON.stringify({
    version: TIMELINE_POSITION_STORAGE_VERSION,
    positions: positionsObj,
    ...(deletedAtMs.size > 0 ? { deletedAtMs: deletedObj } : {}),
    ...(deletedEnvironmentAtMs.size > 0 ? { deletedEnvironmentAtMs: deletedEnvObj } : {}),
  });
}

function trimByTimestamp<V>(
  map: ReadonlyMap<string, V>,
  getTimestamp: (value: V) => number,
  limit: number,
): Map<string, V> {
  if (map.size <= limit) return new Map(map);
  const entries = [...map.entries()].sort((a, b) => getTimestamp(a[1]) - getTimestamp(b[1]));
  return new Map(entries.slice(entries.length - limit));
}

export interface TimelinePositionStore {
  readonly read: (threadKey: string) => RememberedTimelinePosition | undefined;
  readonly remember: (
    threadKey: string,
    position: RememberedTimelinePosition,
    liveFollowEnabled: boolean,
    options?: { readonly immediate?: boolean },
  ) => void;
  readonly markAtEnd: (
    threadKey: string,
    atEnd: boolean,
    options?: { readonly immediate?: boolean },
  ) => void;
  readonly remove: (target: ScopedThreadRef | string) => void;
  readonly removeEnvironment: (environmentId: EnvironmentId | string) => void;
  readonly flush: () => TimelinePositionFlushResult;
  readonly applyStorageEvent: (rawNewValue: string | null) => void;
  readonly getPersistenceStatus: () => TimelinePositionPersistenceStatus;
  readonly subscribePersistence: (listener: () => void) => () => void;
  readonly clearMemoryForTest: () => void;
}

export function createTimelinePositionStore(options?: {
  readonly getStorage?: () => TimelinePositionStorage | null;
  readonly now?: () => number;
  readonly debounceMs?: number;
  readonly maxEntries?: number;
  readonly maxTombstones?: number;
  readonly tombstoneTtlMs?: number;
}): TimelinePositionStore {
  const getStorage = options?.getStorage ?? getSafeTimelineLocalStorage;
  const now = options?.now ?? (() => Date.now());
  const debounceMs = options?.debounceMs ?? TIMELINE_POSITION_PERSIST_DEBOUNCE_MS;
  const maxEntries = options?.maxEntries ?? TIMELINE_POSITION_MAX_ENTRIES;
  const maxTombstones = options?.maxTombstones ?? TIMELINE_POSITION_MAX_TOMBSTONES;
  const tombstoneTtlMs = options?.tombstoneTtlMs ?? TIMELINE_POSITION_TOMBSTONE_TTL_MS;

  const memory = new Map<string, RememberedTimelinePosition>();
  const dirtyUpserts = new Map<string, PersistedTimelinePosition>();
  const dirtyDeletes = new Map<string, number>();
  const dirtyEnvironmentDeletes = new Map<string, number>();

  let hydrated = false;
  let lastTimestamp = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let status: TimelinePositionPersistenceStatus = {
    durable: false,
    pending: false,
    failed: false,
    incompatible: false,
    corrupt: false,
    corruptEntryCount: 0,
  };

  const observeTimestamp = (timestamp: number) => {
    if (!isValidTimestamp(timestamp)) return;
    const truncated = Math.trunc(timestamp);
    if (truncated > lastTimestamp) lastTimestamp = truncated;
  };

  const observeDecodedTimestamps = (decoded: DecodedTimelinePositionPayload) => {
    for (const pos of decoded.positions.values()) {
      observeTimestamp(pos.updatedAtMs);
    }
    for (const deletedAt of decoded.deletedAtMs.values()) {
      observeTimestamp(deletedAt);
    }
    for (const deletedAt of decoded.deletedEnvironmentAtMs.values()) {
      observeTimestamp(deletedAt);
    }
  };

  const nextTimestamp = () => {
    const sample = now();
    const current = isValidTimestamp(sample) ? Math.trunc(sample) : 0;
    lastTimestamp = current > lastTimestamp ? current : lastTimestamp + 1;
    return lastTimestamp;
  };

  const setMemoryEntry = (threadKey: string, entry: RememberedTimelinePosition) => {
    memory.delete(threadKey);
    memory.set(threadKey, entry);
    while (memory.size > maxEntries) {
      const oldest = memory.keys().next().value;
      if (oldest === undefined) break;
      memory.delete(oldest);
    }
  };

  const hasDirtyChanges = () =>
    dirtyUpserts.size > 0 || dirtyDeletes.size > 0 || dirtyEnvironmentDeletes.size > 0;

  const ensureHydrated = () => {
    if (hydrated) return;
    hydrated = true;
    const storage = getStorage();
    if (!storage) {
      status = {
        ...status,
        durable: false,
        pending: hasDirtyChanges(),
        failed: false,
        incompatible: false,
        corrupt: false,
      };
      return;
    }
    let raw: string | null;
    try {
      raw = storage.getItem(TIMELINE_POSITION_STORAGE_KEY);
    } catch {
      status = {
        ...status,
        durable: false,
        pending: hasDirtyChanges(),
        failed: true,
        incompatible: false,
        corrupt: false,
      };
      return;
    }
    const decoded = decodeTimelinePositionPayload(raw);
    if (!decoded.compatible) {
      status = {
        ...status,
        durable: true,
        pending: hasDirtyChanges(),
        failed: false,
        incompatible: true,
        corrupt: false,
        corruptEntryCount: decoded.corruptEntryCount,
      };
    } else if (decoded.corruptRoot) {
      status = {
        ...status,
        durable: true,
        pending: hasDirtyChanges(),
        failed: true,
        incompatible: false,
        corrupt: true,
        corruptEntryCount: decoded.corruptEntryCount,
      };
      return;
    } else {
      status = {
        ...status,
        durable: true,
        pending: hasDirtyChanges(),
        failed: false,
        incompatible: false,
        corrupt: false,
        corruptEntryCount: decoded.corruptEntryCount,
      };
    }
    observeDecodedTimestamps(decoded);
    const ordered = [...decoded.positions.entries()].sort(
      (a, b) => a[1].updatedAtMs - b[1].updatedAtMs,
    );
    for (const [key, entry] of ordered) {
      const deleted = decoded.deletedAtMs.get(key);
      if (deleted !== undefined && deleted >= entry.updatedAtMs) continue;
      const parsedKey = parseScopedThreadKey(key);
      const envDeleted = parsedKey
        ? decoded.deletedEnvironmentAtMs.get(parsedKey.environmentId)
        : undefined;
      if (envDeleted !== undefined && envDeleted >= entry.updatedAtMs) continue;
      if (!memory.has(key)) {
        setMemoryEntry(key, entry);
      }
    }
  };

  const cancelScheduledFlush = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const listeners = new Set<() => void>();
  const notifyIfChanged = (previous: TimelinePositionPersistenceStatus) => {
    if (
      previous.failed !== status.failed ||
      previous.durable !== status.durable ||
      previous.incompatible !== status.incompatible ||
      previous.corrupt !== status.corrupt
    ) {
      for (const listener of listeners) listener();
    }
  };

  const flush = (): TimelinePositionFlushResult => {
    const previous = status;
    const result = writePosition();
    notifyIfChanged(previous);
    return result;
  };

  const writePosition = (): TimelinePositionFlushResult => {
    ensureHydrated();
    cancelScheduledFlush();
    const storage = getStorage();
    if (!storage) {
      status = { ...status, durable: false, pending: false, incompatible: false, corrupt: false };
      return { ok: false, reason: "unavailable" };
    }
    if (!hasDirtyChanges()) {
      if (!status.incompatible && !status.corrupt && !status.failed) {
        status = { ...status, durable: true, pending: false };
        return { ok: true };
      }
      let rawStored: string | null;
      try {
        rawStored = storage.getItem(TIMELINE_POSITION_STORAGE_KEY);
      } catch {
        status = {
          ...status,
          durable: false,
          pending: false,
          failed: true,
          incompatible: false,
          corrupt: false,
        };
        return { ok: false, reason: "failed" };
      }
      const decoded = decodeTimelinePositionPayload(rawStored);
      if (!decoded.compatible) {
        status = {
          ...status,
          durable: true,
          pending: false,
          failed: false,
          incompatible: true,
          corrupt: false,
          corruptEntryCount: decoded.corruptEntryCount,
        };
        return { ok: false, reason: "incompatible" };
      }
      if (decoded.corruptRoot) {
        status = {
          ...status,
          durable: true,
          pending: false,
          failed: true,
          incompatible: false,
          corrupt: true,
          corruptEntryCount: decoded.corruptEntryCount,
        };
        return { ok: false, reason: "corrupt" };
      }
      observeDecodedTimestamps(decoded);
      status = {
        durable: true,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        corruptEntryCount: decoded.corruptEntryCount,
      };
      return { ok: true };
    }

    let rawStored: string | null;
    try {
      rawStored = storage.getItem(TIMELINE_POSITION_STORAGE_KEY);
    } catch {
      status = {
        ...status,
        durable: false,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
      };
      return { ok: false, reason: "failed" };
    }

    const decoded = decodeTimelinePositionPayload(rawStored);
    if (!decoded.compatible) {
      // Never downgrade or clobber a payload written by a newer schema version.
      status = {
        ...status,
        durable: true,
        pending: true,
        incompatible: true,
        corrupt: false,
        corruptEntryCount: decoded.corruptEntryCount,
      };
      return { ok: false, reason: "incompatible" };
    }
    if (decoded.corruptRoot) {
      // Preserve a malformed root untouched instead of silently overwriting it on the next write.
      status = {
        ...status,
        durable: true,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: true,
        corruptEntryCount: decoded.corruptEntryCount,
      };
      return { ok: false, reason: "corrupt" };
    }

    observeDecodedTimestamps(decoded);

    const mergedPositions = new Map(decoded.positions);
    const mergedDeletedAtMs = new Map(decoded.deletedAtMs);
    const mergedDeletedEnvironmentAtMs = new Map(decoded.deletedEnvironmentAtMs);

    for (const [envId, deletedAt] of dirtyEnvironmentDeletes) {
      const existingEnvTombstone = mergedDeletedEnvironmentAtMs.get(envId);
      if (existingEnvTombstone === undefined || deletedAt > existingEnvTombstone) {
        mergedDeletedEnvironmentAtMs.set(envId, deletedAt);
      }
      for (const [key, storedPos] of mergedPositions) {
        if (
          parseScopedThreadKey(key)?.environmentId === envId &&
          storedPos.updatedAtMs <= deletedAt
        ) {
          mergedPositions.delete(key);
          const existingTombstone = mergedDeletedAtMs.get(key);
          if (existingTombstone === undefined || deletedAt > existingTombstone) {
            mergedDeletedAtMs.set(key, deletedAt);
          }
        }
      }
    }

    for (const [key, deletedAt] of dirtyDeletes) {
      const existingTombstone = mergedDeletedAtMs.get(key);
      if (existingTombstone === undefined || deletedAt > existingTombstone) {
        mergedDeletedAtMs.set(key, deletedAt);
      }
      const storedPos = mergedPositions.get(key);
      if (storedPos !== undefined && storedPos.updatedAtMs <= deletedAt) {
        mergedPositions.delete(key);
      }
    }

    for (const [key, localPos] of dirtyUpserts) {
      const tombstone = mergedDeletedAtMs.get(key);
      const parsedKey = parseScopedThreadKey(key);
      const envTombstone = parsedKey
        ? mergedDeletedEnvironmentAtMs.get(parsedKey.environmentId)
        : undefined;
      if (
        (tombstone !== undefined && tombstone >= localPos.updatedAtMs) ||
        (envTombstone !== undefined && envTombstone >= localPos.updatedAtMs)
      ) {
        memory.delete(key);
        continue;
      }
      const storedPos = mergedPositions.get(key);
      if (storedPos !== undefined && storedPos.updatedAtMs > localPos.updatedAtMs) {
        const existingMemory = memory.get(key);
        setMemoryEntry(key, {
          ...storedPos,
          ...(existingMemory?.disclosures === undefined
            ? {}
            : { disclosures: existingMemory.disclosures }),
        });
        continue;
      }
      mergedPositions.set(key, localPos);
      if (tombstone !== undefined && localPos.updatedAtMs > tombstone) {
        mergedDeletedAtMs.delete(key);
      }
    }

    for (const [key, deletedAt] of mergedDeletedAtMs) {
      const pos = mergedPositions.get(key);
      if (pos !== undefined && pos.updatedAtMs <= deletedAt) {
        mergedPositions.delete(key);
      }
    }

    for (const [envId, deletedAt] of mergedDeletedEnvironmentAtMs) {
      for (const [key, pos] of mergedPositions) {
        if (parseScopedThreadKey(key)?.environmentId === envId && pos.updatedAtMs <= deletedAt) {
          mergedPositions.delete(key);
        }
      }
    }

    const currentTime = now();
    const cutoff = (isValidTimestamp(currentTime) ? Math.trunc(currentTime) : 0) - tombstoneTtlMs;
    for (const [key, deletedAt] of mergedDeletedAtMs) {
      if (deletedAt < cutoff) {
        mergedDeletedAtMs.delete(key);
      }
    }
    for (const [envId, deletedAt] of mergedDeletedEnvironmentAtMs) {
      if (deletedAt < cutoff) {
        mergedDeletedEnvironmentAtMs.delete(envId);
      }
    }

    const boundedTombstones = trimByTimestamp(mergedDeletedAtMs, (ts) => ts, maxTombstones);
    const boundedEnvTombstones = trimByTimestamp(
      mergedDeletedEnvironmentAtMs,
      (ts) => ts,
      Math.min(50, maxTombstones),
    );
    const shrinkTargets = [maxEntries, Math.max(1, Math.floor(maxEntries / 2)), 16, 4, 1].filter(
      (value, index, array) => array.indexOf(value) === index,
    );

    let wrote = false;
    for (const limit of shrinkTargets) {
      const boundedPositions = trimByTimestamp(mergedPositions, (pos) => pos.updatedAtMs, limit);
      const boundedDeletes =
        limit < maxEntries
          ? trimByTimestamp(boundedTombstones, (ts) => ts, limit)
          : boundedTombstones;
      const boundedEnvDeletes =
        limit < maxEntries
          ? trimByTimestamp(boundedEnvTombstones, (ts) => ts, Math.min(limit, 50))
          : boundedEnvTombstones;
      const serialized = encodeTimelinePositionPayload(
        boundedPositions,
        boundedDeletes,
        boundedEnvDeletes,
      );
      try {
        storage.setItem(TIMELINE_POSITION_STORAGE_KEY, serialized);
        wrote = true;
        break;
      } catch {
        // Quota may be tight; retry with fewer entries before reporting failure.
      }
    }

    if (!wrote) {
      status = {
        ...status,
        durable: true,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        corruptEntryCount: decoded.corruptEntryCount,
      };
      return { ok: false, reason: "failed" };
    }

    dirtyUpserts.clear();
    dirtyDeletes.clear();
    dirtyEnvironmentDeletes.clear();
    status = {
      durable: true,
      pending: false,
      failed: false,
      incompatible: false,
      corrupt: false,
      corruptEntryCount: decoded.corruptEntryCount,
    };
    return { ok: true };
  };

  const scheduleFlush = () => {
    status = { ...status, pending: true };
    if (debounceMs <= 0) {
      flush();
      return;
    }
    if (flushTimer !== null) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, debounceMs);
  };

  return {
    read: (threadKey) => {
      ensureHydrated();
      return memory.get(threadKey);
    },
    remember: (threadKey, position, liveFollowEnabled, writeOptions) => {
      const previous = status;
      ensureHydrated();
      notifyIfChanged(previous);
      const updatedAtMs = nextTimestamp();
      const atEnd = liveFollowEnabled || position.atEnd;
      const persisted = toPersistedTimelinePosition({ ...position, atEnd }, updatedAtMs);
      const nextMemory: RememberedTimelinePosition = persisted
        ? {
            ...persisted,
            ...(position.disclosures === undefined ? {} : { disclosures: position.disclosures }),
          }
        : {
            ...position,
            atEnd,
            updatedAtMs,
          };
      setMemoryEntry(threadKey, nextMemory);
      if (!isScopedTimelineThreadKey(threadKey) || persisted === null) {
        return;
      }
      dirtyDeletes.delete(threadKey);
      dirtyUpserts.set(threadKey, persisted);
      if (writeOptions?.immediate) {
        flush();
      } else {
        scheduleFlush();
      }
    },
    markAtEnd: (threadKey, atEnd, writeOptions) => {
      const previous = status;
      ensureHydrated();
      notifyIfChanged(previous);
      const existing = memory.get(threadKey);
      if (!existing || existing.atEnd === atEnd) return;
      const updatedAtMs = nextTimestamp();
      const persisted = toPersistedTimelinePosition({ ...existing, atEnd }, updatedAtMs);
      const nextMemory: RememberedTimelinePosition = persisted
        ? {
            ...persisted,
            ...(existing.disclosures === undefined ? {} : { disclosures: existing.disclosures }),
          }
        : { ...existing, atEnd, updatedAtMs };
      setMemoryEntry(threadKey, nextMemory);
      if (!isScopedTimelineThreadKey(threadKey) || persisted === null) {
        return;
      }
      dirtyDeletes.delete(threadKey);
      dirtyUpserts.set(threadKey, persisted);
      if (writeOptions?.immediate) {
        flush();
      } else {
        scheduleFlush();
      }
    },
    remove: (target) => {
      const previous = status;
      ensureHydrated();
      notifyIfChanged(previous);
      const threadKey = normalizeTimelineThreadTarget(target);
      memory.delete(threadKey);
      dirtyUpserts.delete(threadKey);
      if (!isScopedTimelineThreadKey(threadKey)) return;
      dirtyDeletes.set(threadKey, nextTimestamp());
      flush();
    },
    removeEnvironment: (environmentId) => {
      const previous = status;
      ensureHydrated();
      notifyIfChanged(previous);
      const envId = sanitizeOpaqueId(String(environmentId));
      if (envId === undefined) return;
      const deletedAt = nextTimestamp();
      for (const key of memory.keys()) {
        if (parseScopedThreadKey(key)?.environmentId === envId) {
          memory.delete(key);
          dirtyUpserts.delete(key);
          if (isScopedTimelineThreadKey(key)) {
            dirtyDeletes.set(key, deletedAt);
          }
        }
      }
      for (const key of dirtyUpserts.keys()) {
        if (parseScopedThreadKey(key)?.environmentId === envId) {
          dirtyUpserts.delete(key);
          dirtyDeletes.set(key, deletedAt);
        }
      }
      dirtyEnvironmentDeletes.set(envId, deletedAt);
      flush();
    },
    flush,
    applyStorageEvent: (rawNewValue) => {
      const previous = status;
      try {
        ensureHydrated();
        const decoded = decodeTimelinePositionPayload(rawNewValue);
        if (!decoded.compatible) {
          status = {
            ...status,
            incompatible: true,
            corrupt: false,
            corruptEntryCount: decoded.corruptEntryCount,
          };
          return;
        }
        if (decoded.corruptRoot) {
          // Do not wipe good in-memory entries when an external storage write is malformed.
          status = {
            ...status,
            failed: true,
            incompatible: false,
            corrupt: true,
            corruptEntryCount: decoded.corruptEntryCount,
          };
          return;
        }

        observeDecodedTimestamps(decoded);

        for (const [key, deletedAt] of decoded.deletedAtMs) {
          const local = memory.get(key);
          if (local && (local.updatedAtMs ?? 0) <= deletedAt) {
            memory.delete(key);
          }
          const pending = dirtyUpserts.get(key);
          if (pending && pending.updatedAtMs <= deletedAt) {
            dirtyUpserts.delete(key);
          }
        }
        for (const [envId, deletedAt] of decoded.deletedEnvironmentAtMs) {
          for (const [key, local] of memory.entries()) {
            if (
              parseScopedThreadKey(key)?.environmentId === envId &&
              (local.updatedAtMs ?? 0) <= deletedAt
            ) {
              memory.delete(key);
            }
          }
          for (const [key, pending] of dirtyUpserts.entries()) {
            if (
              parseScopedThreadKey(key)?.environmentId === envId &&
              pending.updatedAtMs <= deletedAt
            ) {
              dirtyUpserts.delete(key);
            }
          }
        }
        const orderedPositions = [...decoded.positions.entries()].sort(
          (a, b) => a[1].updatedAtMs - b[1].updatedAtMs,
        );
        for (const [key, remote] of orderedPositions) {
          const envId = parseScopedThreadKey(key)?.environmentId;
          const remoteDeletedAt = decoded.deletedAtMs.get(key);
          const remoteEnvDeletedAt =
            envId === undefined ? undefined : decoded.deletedEnvironmentAtMs.get(envId);
          if (
            (remoteDeletedAt !== undefined && remoteDeletedAt >= remote.updatedAtMs) ||
            (remoteEnvDeletedAt !== undefined && remoteEnvDeletedAt >= remote.updatedAtMs)
          ) {
            continue;
          }
          const localDeletedAt = dirtyDeletes.get(key);
          const localEnvDeletedAt =
            envId === undefined ? undefined : dirtyEnvironmentDeletes.get(envId);
          if (
            (localDeletedAt !== undefined && localDeletedAt >= remote.updatedAtMs) ||
            (localEnvDeletedAt !== undefined && localEnvDeletedAt >= remote.updatedAtMs)
          ) {
            continue;
          }
          if (localDeletedAt !== undefined && remote.updatedAtMs > localDeletedAt) {
            dirtyDeletes.delete(key);
          }
          const local = memory.get(key);
          const pending = dirtyUpserts.get(key);
          const localTimestamp = Math.max(local?.updatedAtMs ?? 0, pending?.updatedAtMs ?? 0);
          if (local === undefined && pending === undefined) {
            setMemoryEntry(key, remote);
          } else if (remote.updatedAtMs > localTimestamp) {
            dirtyUpserts.delete(key);
            setMemoryEntry(key, {
              ...remote,
              ...(local?.disclosures === undefined ? {} : { disclosures: local.disclosures }),
            });
          }
        }
        for (const key of memory.keys()) {
          if (
            isScopedTimelineThreadKey(key) &&
            !decoded.positions.has(key) &&
            !dirtyUpserts.has(key)
          ) {
            memory.delete(key);
          }
        }

        const stillDirty = hasDirtyChanges();
        status = {
          durable: status.durable,
          pending: stillDirty,
          failed: stillDirty ? status.failed : false,
          incompatible: false,
          corrupt: false,
          corruptEntryCount: decoded.corruptEntryCount,
        };
      } finally {
        notifyIfChanged(previous);
      }
    },
    getPersistenceStatus: () => {
      ensureHydrated();
      return status;
    },
    subscribePersistence: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clearMemoryForTest: () => {
      cancelScheduledFlush();
      memory.clear();
      dirtyUpserts.clear();
      dirtyDeletes.clear();
      dirtyEnvironmentDeletes.clear();
      hydrated = false;
      lastTimestamp = 0;
      status = {
        durable: false,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        corruptEntryCount: 0,
      };
    },
  };
}

function extractRowAnchorIdentity(row: AnchorableTimelineRow): RowAnchorIdentity {
  switch (row.kind) {
    case "message":
    case "assistant-meta": {
      const messageId = sanitizeOpaqueId(row.message?.id);
      const runId = sanitizeOpaqueId(row.message?.runId ?? row.projectedItem?.item.runId);
      return {
        rowId: row.id,
        ...(messageId === undefined ? {} : { messageId }),
        ...(runId === undefined ? {} : { runId }),
      };
    }
    case "turn-fold":
    case "attempt-fold": {
      const runId = sanitizeOpaqueId(row.runId);
      return {
        rowId: row.id,
        ...(runId === undefined ? {} : { runId }),
      };
    }
    case "proposed-plan": {
      const runId = sanitizeOpaqueId(row.proposedPlan?.runId);
      return {
        rowId: row.id,
        ...(runId === undefined ? {} : { runId }),
      };
    }
    case "event": {
      const runId = sanitizeOpaqueId(row.projectedItem?.item.runId);
      return {
        rowId: row.id,
        ...(runId === undefined ? {} : { runId }),
      };
    }
    case "work":
    case "thinking": {
      const runId = sanitizeOpaqueId(row.groupedEntries?.[0]?.runId);
      return {
        rowId: row.id,
        ...(runId === undefined ? {} : { runId }),
      };
    }
    case "work-toggle": {
      const runId = sanitizeOpaqueId(row.runId ?? row.groupedEntries?.[0]?.runId);
      return {
        rowId: row.id,
        ...(runId === undefined ? {} : { runId }),
      };
    }
    case "work-live": {
      const runId = sanitizeOpaqueId(row.entry?.runId);
      return {
        rowId: row.id,
        ...(runId === undefined ? {} : { runId }),
      };
    }
    case "working":
    case "worktree-setup":
      return { rowId: row.id, ephemeral: true };
    default:
      return { rowId: row.id };
  }
}

export interface TimelineAnchorCaptureState {
  readonly data: ReadonlyArray<AnchorableTimelineRow>;
  readonly scroll: number;
  readonly scrollLength: number;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
}

/**
 * Captures a stable reading position purely from virtualized metrics, avoiding
 * synchronous DOM layout queries on scroll events.
 */
export function captureTimelineAnchor(
  state: TimelineAnchorCaptureState,
  options: {
    readonly headerSize: number;
    readonly viewportWidth?: number | undefined;
    readonly atEnd: boolean;
  },
): RememberedTimelinePosition | undefined {
  const { data } = state;
  if (data.length === 0 || !Number.isFinite(state.scroll)) return undefined;

  const scrollOffset = Math.max(0, state.scroll);
  const headerSize =
    Number.isFinite(options.headerSize) && options.headerSize > 0 ? options.headerSize : 0;
  const viewportItemTop = scrollOffset - headerSize;
  const firstTop = state.positionAtIndex(0);
  if (firstTop === undefined || !Number.isFinite(firstTop)) return undefined;

  let index = 0;
  let rowTop = firstTop;
  if (viewportItemTop >= firstTop) {
    let low = 0;
    let high = data.length - 1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const top = state.positionAtIndex(middle);
      if (top === undefined || !Number.isFinite(top)) return undefined;
      if (top <= viewportItemTop) {
        index = middle;
        rowTop = top;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
  }

  // When only a sub-pixel sliver of the previous row remains at the top edge,
  // anchor on the row genuinely entering the viewport.
  const initialSize = state.sizeAtIndex(index);
  if (
    initialSize !== undefined &&
    Number.isFinite(initialSize) &&
    initialSize > 0 &&
    viewportItemTop - rowTop >= initialSize - 1 &&
    index + 1 < data.length
  ) {
    const nextTop = state.positionAtIndex(index + 1);
    if (nextTop !== undefined && Number.isFinite(nextTop)) {
      index += 1;
      rowTop = nextTop;
    }
  }

  let anchorIndex = index;
  let anchorTop = rowTop;
  let identity = extractRowAnchorIdentity(data[anchorIndex]!);
  const viewportItemBottom =
    Number.isFinite(state.scrollLength) && state.scrollLength > 0
      ? viewportItemTop + state.scrollLength
      : viewportItemTop + 1;

  if (identity.ephemeral) {
    for (let delta = 1; delta <= FALLBACK_SCAN_RADIUS; delta += 1) {
      for (const candidateIndex of [index - delta, index + delta]) {
        if (candidateIndex < 0 || candidateIndex >= data.length) continue;
        const candidateTop = state.positionAtIndex(candidateIndex);
        if (candidateTop === undefined || !Number.isFinite(candidateTop)) continue;
        const candidateSize = state.sizeAtIndex(candidateIndex);
        const candidateBottom =
          candidateTop +
          (candidateSize !== undefined && Number.isFinite(candidateSize) && candidateSize > 0
            ? candidateSize
            : 1);
        if (candidateBottom <= viewportItemTop || candidateTop >= viewportItemBottom) continue;
        const candidateIdentity = extractRowAnchorIdentity(data[candidateIndex]!);
        if (!candidateIdentity.ephemeral) {
          anchorIndex = candidateIndex;
          anchorTop = candidateTop;
          identity = candidateIdentity;
          break;
        }
      }
      if (!identity.ephemeral) break;
    }
  }

  let fallbackMessageId: string | undefined;
  let fallbackRunId: string | undefined;
  for (let delta = 1; delta <= FALLBACK_SCAN_RADIUS; delta += 1) {
    for (const candidateIndex of [anchorIndex - delta, anchorIndex + delta]) {
      if (candidateIndex < 0 || candidateIndex >= data.length) continue;
      const candidate = extractRowAnchorIdentity(data[candidateIndex]!);
      if (
        fallbackMessageId === undefined &&
        candidate.messageId !== undefined &&
        candidate.messageId !== identity.messageId
      ) {
        fallbackMessageId = candidate.messageId;
      }
      if (
        fallbackRunId === undefined &&
        candidate.runId !== undefined &&
        candidate.runId !== identity.runId
      ) {
        fallbackRunId = candidate.runId;
      }
      if (fallbackMessageId !== undefined && fallbackRunId !== undefined) break;
    }
    if (fallbackMessageId !== undefined && fallbackRunId !== undefined) break;
  }

  const offsetWithinRow = roundPx(
    clampFinite(viewportItemTop - anchorTop, -MAX_ABS_OFFSET_PX, MAX_ABS_OFFSET_PX),
  );
  const anchorHeight = state.sizeAtIndex(anchorIndex);
  const offsetRatio =
    anchorHeight !== undefined &&
    Number.isFinite(anchorHeight) &&
    anchorHeight > 0 &&
    offsetWithinRow > 0
      ? sanitizeOptionalRatio(Math.min(1, offsetWithinRow / anchorHeight))
      : undefined;
  const viewportWidth = sanitizeOptionalViewportWidth(options.viewportWidth);

  return {
    rowId: identity.rowId,
    ...(identity.messageId === undefined ? {} : { messageId: identity.messageId }),
    ...(identity.runId === undefined ? {} : { runId: identity.runId }),
    ...(fallbackMessageId === undefined ? {} : { fallbackMessageId }),
    ...(fallbackRunId === undefined ? {} : { fallbackRunId }),
    offsetWithinRow,
    ...(offsetRatio === undefined ? {} : { offsetRatio }),
    ...(viewportWidth === undefined ? {} : { viewportWidth }),
    scrollOffset: roundPx(clampFinite(scrollOffset, 0, MAX_SCROLL_OFFSET_PX)),
    atEnd: options.atEnd,
  };
}

function findMessageRowIndex(
  rows: ReadonlyArray<AnchorableTimelineRow>,
  messageId: string,
  preferMeta: boolean,
): number {
  let metaIndex = -1;
  let messageIndex = -1;
  for (const [index, row] of rows.entries()) {
    if (row.kind === "message" && row.message?.id === messageId) {
      messageIndex = index;
      if (!preferMeta) return index;
    } else if (row.kind === "assistant-meta" && row.message?.id === messageId) {
      metaIndex = index;
      if (preferMeta) return index;
    }
  }
  return preferMeta
    ? metaIndex >= 0
      ? metaIndex
      : messageIndex
    : messageIndex >= 0
      ? messageIndex
      : metaIndex;
}

function findRunRowIndex(rows: ReadonlyArray<AnchorableTimelineRow>, runId: string): number {
  let foldIndex = -1;
  let toggleIndex = -1;
  let firstIndex = -1;
  for (const [index, row] of rows.entries()) {
    const identity = extractRowAnchorIdentity(row);
    if (identity.runId !== runId) continue;
    if (firstIndex < 0) firstIndex = index;
    if (row.kind === "turn-fold" && foldIndex < 0) foldIndex = index;
    if (row.kind === "work-toggle" && toggleIndex < 0) toggleIndex = index;
  }
  if (foldIndex >= 0) return foldIndex;
  if (toggleIndex >= 0) return toggleIndex;
  return firstIndex;
}

export function resolveTimelineAnchorTarget(
  rows: ReadonlyArray<AnchorableTimelineRow>,
  position: RememberedTimelinePosition,
  options: { readonly allowFallback: boolean },
): ResolvedTimelineAnchorTarget | null {
  const exactIndex = rows.findIndex((row) => row.id === position.rowId);
  if (exactIndex >= 0) {
    return { kind: "row", index: exactIndex, rowId: rows[exactIndex]!.id, matchQuality: "exact" };
  }

  if (position.messageId !== undefined) {
    const messageIndex = findMessageRowIndex(
      rows,
      position.messageId,
      position.rowId.startsWith("assistant-meta:"),
    );
    if (messageIndex >= 0) {
      return {
        kind: "row",
        index: messageIndex,
        rowId: rows[messageIndex]!.id,
        matchQuality: "message",
      };
    }
  }

  // If the anchor's own run is already loaded (e.g. a work row folded across reload),
  // restore to that turn immediately rather than paging earlier history unnecessarily.
  if (position.runId !== undefined) {
    const runIndex = findRunRowIndex(rows, position.runId);
    if (runIndex >= 0) {
      return { kind: "row", index: runIndex, rowId: rows[runIndex]!.id, matchQuality: "turn" };
    }
  }

  if (!options.allowFallback) {
    return null;
  }

  if (position.fallbackMessageId !== undefined) {
    const fallbackMsgIndex = findMessageRowIndex(rows, position.fallbackMessageId, false);
    if (fallbackMsgIndex >= 0) {
      return {
        kind: "row",
        index: fallbackMsgIndex,
        rowId: rows[fallbackMsgIndex]!.id,
        matchQuality: "fallback-message",
      };
    }
  }

  if (position.fallbackRunId !== undefined) {
    const fallbackRunIndex = findRunRowIndex(rows, position.fallbackRunId);
    if (fallbackRunIndex >= 0) {
      return {
        kind: "row",
        index: fallbackRunIndex,
        rowId: rows[fallbackRunIndex]!.id,
        matchQuality: "fallback-turn",
      };
    }
  }

  return { kind: "offset", scrollOffset: Math.max(0, position.scrollOffset) };
}

const SYNTHETIC_ROW_PREFIXES = [
  "turn-fold:",
  "attempt-fold:",
  "work-group:",
  "live-activity-row",
  "worktree-setup",
];

/** Extracts the server history entry ID to pass as `throughEntryId` when paging older turns. */
export function resolveHistoryTargetEntryId(
  position: RememberedTimelinePosition,
): string | undefined {
  if (position.messageId !== undefined) return position.messageId;
  if (position.rowId.startsWith("assistant-meta:")) {
    return sanitizeOpaqueId(position.rowId.slice("assistant-meta:".length));
  }
  if (position.rowId.startsWith("mcp-app:")) {
    return sanitizeOpaqueId(position.rowId.slice("mcp-app:".length));
  }
  if (!SYNTHETIC_ROW_PREFIXES.some((prefix) => position.rowId.startsWith(prefix))) {
    return sanitizeOpaqueId(position.rowId);
  }
  return position.fallbackMessageId;
}

/**
 * Computes the restored offset relative to the target row's top edge. Preserves
 * exact CSS pixel offsets at fixed width and keeps the anchored message visible
 * (using proportional progress when available) after viewport reflow or dynamic shrink.
 */
export function resolveTargetOffsetWithinRow({
  position,
  matchQuality,
  rowHeight,
  viewportHeight,
  currentViewportWidth,
}: {
  readonly position: RememberedTimelinePosition;
  readonly matchQuality: TimelineAnchorMatchQuality;
  readonly rowHeight: number | undefined;
  readonly viewportHeight: number | undefined;
  readonly currentViewportWidth?: number | undefined;
}): number {
  if (
    matchQuality === "turn" ||
    matchQuality === "fallback-message" ||
    matchQuality === "fallback-turn"
  ) {
    return 0;
  }

  const validRowHeight =
    rowHeight !== undefined && Number.isFinite(rowHeight) && rowHeight > 0 ? rowHeight : undefined;
  const validViewportHeight =
    viewportHeight !== undefined && Number.isFinite(viewportHeight) && viewportHeight > 0
      ? viewportHeight
      : undefined;

  const reflowed =
    position.viewportWidth !== undefined &&
    currentViewportWidth !== undefined &&
    Number.isFinite(currentViewportWidth) &&
    Math.abs(currentViewportWidth - position.viewportWidth) > REFLOW_WIDTH_TOLERANCE_PX;

  let desired =
    reflowed &&
    position.offsetWithinRow > 0 &&
    position.offsetRatio !== undefined &&
    validRowHeight !== undefined
      ? position.offsetRatio * validRowHeight
      : position.offsetWithinRow;

  const visibleFloorPx = reflowed || desired >= (validRowHeight ?? Infinity) ? 32 : 16;
  if (validRowHeight !== undefined && validViewportHeight !== undefined) {
    const minVisibleSlice = Math.min(validRowHeight, visibleFloorPx);
    const maxOffset = Math.max(0, validRowHeight - minVisibleSlice);
    const minOffset = -Math.max(0, validViewportHeight - minVisibleSlice);
    desired = clampFinite(desired, minOffset, maxOffset);
  } else if (validRowHeight !== undefined && desired >= validRowHeight) {
    desired = Math.max(0, validRowHeight - Math.min(validRowHeight, 32));
  }

  return roundPx(desired);
}
