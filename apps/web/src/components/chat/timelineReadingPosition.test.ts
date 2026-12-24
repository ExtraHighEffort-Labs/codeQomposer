import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  captureTimelineAnchor,
  createTimelinePositionStore,
  decodeTimelinePositionPayload,
  resolveHistoryTargetEntryId,
  resolveTargetOffsetWithinRow,
  resolveTimelineAnchorTarget,
  TIMELINE_POSITION_STORAGE_KEY,
  type AnchorableTimelineRow,
  type TimelinePositionStorage,
} from "./timelineReadingPosition";

function createFakeStorage(options?: {
  readonly maxBytes?: number;
  readonly failGet?: boolean;
  readonly failSet?: boolean | (() => boolean);
}): TimelinePositionStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => {
      if (options?.failGet) throw new DOMException("Access denied", "SecurityError");
      return map.get(key) ?? null;
    },
    setItem: (key, value) => {
      const shouldFailSet =
        typeof options?.failSet === "function" ? options.failSet() : options?.failSet === true;
      if (shouldFailSet) throw new DOMException("Quota exceeded", "QuotaExceededError");
      if (options?.maxBytes !== undefined && value.length > options.maxBytes) {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeMessageRow(id: string, runId?: string): AnchorableTimelineRow {
  return {
    id,
    kind: "message",
    message: { id, role: runId ? "assistant" : "user", ...(runId ? { runId } : {}) },
  };
}

describe("createTimelinePositionStore", () => {
  it("persists scoped positions across reload and isolates identical thread IDs across environments", () => {
    const storage = createFakeStorage();
    let clock = 10_000;
    const storeA = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clock,
      debounceMs: 0,
    });

    storeA.remember(
      "env-local:thread-shared",
      {
        rowId: "msg-42",
        messageId: "msg-42",
        runId: "run-21",
        fallbackMessageId: "msg-41",
        offsetWithinRow: 135,
        offsetRatio: 0.25,
        viewportWidth: 960,
        scrollOffset: 4_135,
        atEnd: false,
      },
      false,
    );
    clock += 100;
    storeA.remember(
      "env-remote:thread-shared",
      {
        rowId: "msg-99",
        messageId: "msg-99",
        offsetWithinRow: 0,
        scrollOffset: 9_800,
        atEnd: true,
      },
      true,
    );
    // Unscoped keys (e.g. guest shares or bare IDs) stay in memory only.
    storeA.remember(
      "guest-share-xyz",
      { rowId: "msg-1", offsetWithinRow: 10, scrollOffset: 10, atEnd: false },
      false,
    );

    const raw = storage.map.get(TIMELINE_POSITION_STORAGE_KEY);
    expect(raw).toBeDefined();
    expect(raw).not.toContain("guest-share-xyz");

    // Fresh store instance simulates full page reload / window restart.
    const reloaded = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clock + 500,
      debounceMs: 0,
    });
    expect(reloaded.read("env-local:thread-shared")).toMatchObject({
      rowId: "msg-42",
      messageId: "msg-42",
      runId: "run-21",
      fallbackMessageId: "msg-41",
      offsetWithinRow: 135,
      offsetRatio: 0.25,
      viewportWidth: 960,
      scrollOffset: 4_135,
      atEnd: false,
    });
    expect(reloaded.read("env-remote:thread-shared")).toMatchObject({
      rowId: "msg-99",
      messageId: "msg-99",
      atEnd: true,
    });
    expect(reloaded.read("guest-share-xyz")).toBeUndefined();
  });

  it("enforces bounded LRU storage and strips chat content or disclosures from durable records", () => {
    const storage = createFakeStorage();
    let clock = 1_000;
    const store = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clock,
      debounceMs: 0,
      maxEntries: 3,
    });

    for (let index = 0; index < 5; index += 1) {
      clock += 100;
      store.remember(
        `env-1:thread-${index}`,
        {
          rowId: `msg-${index}`,
          messageId: `msg-${index}`,
          offsetWithinRow: index * 10,
          scrollOffset: index * 100,
          atEnd: false,
          disclosures: {
            runs: new Set(),
            workGroups: new Set(["wg-secret"]),
            attempts: new Set(),
            workGroupState: { scrollPositions: new Map(), expandedEntries: new Set() },
          },
        },
        false,
      );
    }

    const raw = storage.map.get(TIMELINE_POSITION_STORAGE_KEY)!;
    expect(raw).not.toContain("disclosures");
    expect(raw).not.toContain("wg-secret");

    const reloaded = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clock + 100,
      debounceMs: 0,
      maxEntries: 3,
    });
    expect(reloaded.read("env-1:thread-0")).toBeUndefined();
    expect(reloaded.read("env-1:thread-1")).toBeUndefined();
    expect(reloaded.read("env-1:thread-2")?.rowId).toBe("msg-2");
    expect(reloaded.read("env-1:thread-3")?.rowId).toBe("msg-3");
    expect(reloaded.read("env-1:thread-4")?.rowId).toBe("msg-4");
  });

  it("updates follow-only state explicitly with markAtEnd and persists immediately when requested", () => {
    vi.useFakeTimers();
    const storage = createFakeStorage();
    let clock = 5_000;
    const store = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clock,
      debounceMs: 250,
    });

    store.remember(
      "env-1:thread-1",
      { rowId: "msg-10", messageId: "msg-10", offsetWithinRow: 20, scrollOffset: 800, atEnd: true },
      true,
      { immediate: true },
    );
    clock += 50;
    // Releasing follow while still near bottom must persist atEnd=false immediately.
    store.markAtEnd("env-1:thread-1", false, { immediate: true });

    const afterRelease = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clock + 50,
      debounceMs: 250,
    });
    expect(afterRelease.read("env-1:thread-1")?.atEnd).toBe(false);

    clock += 100;
    store.markAtEnd("env-1:thread-1", true, { immediate: true });
    const afterRearm = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clock + 50,
      debounceMs: 250,
    });
    expect(afterRearm.read("env-1:thread-1")?.atEnd).toBe(true);
    vi.useRealTimers();
  });

  it("merges concurrent windows without overwriting sibling threads or resurrecting deleted threads/environments", () => {
    vi.useFakeTimers();
    const storage = createFakeStorage();
    let clockA = 1_000;
    let clockB = 2_000;

    const windowA = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clockA,
      debounceMs: 300,
    });
    const windowB = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clockB,
      debounceMs: 0,
    });

    // Window A queues debounced writes at t=1000..1003.
    windowA.remember(
      "env-local:keep",
      { rowId: "msg-a", offsetWithinRow: 12, scrollOffset: 300, atEnd: false },
      false,
    );
    windowA.remember(
      "env-local:deleted",
      { rowId: "msg-stale", offsetWithinRow: 40, scrollOffset: 600, atEnd: false },
      false,
    );
    windowA.remember(
      "env-local:raced",
      { rowId: "msg-old", offsetWithinRow: 10, scrollOffset: 100, atEnd: false },
      false,
    );
    windowA.remember(
      "env-revoked:thread-1",
      { rowId: "msg-revoked", offsetWithinRow: 5, scrollOffset: 50, atEnd: false },
      false,
    );

    // Before Window A flushes, Window B writes a sibling, updates raced, deletes one thread, and revokes an environment.
    windowB.remember(
      "env-local:sibling",
      { rowId: "msg-b", offsetWithinRow: 88, scrollOffset: 900, atEnd: false },
      false,
    );
    clockB += 100;
    windowB.remember(
      "env-local:raced",
      { rowId: "msg-newer", offsetWithinRow: 55, scrollOffset: 750, atEnd: false },
      false,
    );
    clockB += 100;
    windowB.remove(scopeThreadRef(EnvironmentId.make("env-local"), ThreadId.make("deleted")));
    clockB += 100;
    windowB.removeEnvironment(EnvironmentId.make("env-revoked"));

    // Window A's delayed older write finally flushes.
    vi.advanceTimersByTime(300);

    const reloaded = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clockB + 500,
      debounceMs: 0,
    });
    expect(reloaded.read("env-local:keep")?.rowId).toBe("msg-a");
    expect(reloaded.read("env-local:sibling")?.rowId).toBe("msg-b");
    expect(reloaded.read("env-local:raced")?.rowId).toBe("msg-newer");
    expect(reloaded.read("env-local:deleted")).toBeUndefined();
    expect(reloaded.read("env-revoked:thread-1")).toBeUndefined();
    // Window A's own memory also drops tombstoned entries after merge.
    expect(windowA.read("env-local:deleted")).toBeUndefined();
    expect(windowA.read("env-revoked:thread-1")).toBeUndefined();
    expect(windowA.read("env-local:raced")?.rowId).toBe("msg-newer");

    // Cross-tab storage event propagates deletions immediately without reload.
    clockB += 200;
    windowB.remove("env-local:keep");
    windowA.applyStorageEvent(storage.map.get(TIMELINE_POSITION_STORAGE_KEY) ?? null);
    expect(windowA.read("env-local:keep")).toBeUndefined();
    vi.useRealTimers();
  });

  it("handles unavailable storage, denied writes, tight quota, corrupt records, legacy formats and future versions safely", () => {
    // 1. Unavailable storage reports non-durable status and keeps in-memory state.
    const noStorageStore = createTimelinePositionStore({
      getStorage: () => null,
      now: () => 1_000,
      debounceMs: 0,
    });
    noStorageStore.remember(
      "env-1:t1",
      { rowId: "msg-1", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    expect(noStorageStore.read("env-1:t1")?.rowId).toBe("msg-1");
    expect(noStorageStore.flush()).toEqual({ ok: false, reason: "unavailable" });
    expect(noStorageStore.getPersistenceStatus().durable).toBe(false);

    // 2. Denied storage never throws and reports failure.
    const denied = createFakeStorage({ failGet: true, failSet: true });
    const deniedStore = createTimelinePositionStore({
      getStorage: () => denied,
      now: () => 1_000,
      debounceMs: 0,
    });
    deniedStore.remember(
      "env-1:t1",
      { rowId: "msg-1", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    expect(deniedStore.read("env-1:t1")?.rowId).toBe("msg-1");
    expect(deniedStore.flush()).toEqual({ ok: false, reason: "failed" });

    // 3. Tight quota shrinks oldest entries so newest reading positions still persist, leaving unrelated keys untouched.
    const tightStorage = createFakeStorage({ maxBytes: 420 });
    tightStorage.map.set("unrelated:key", "keep-me");
    let clock = 1_000;
    const quotaStore = createTimelinePositionStore({
      getStorage: () => tightStorage,
      now: () => clock,
      debounceMs: 0,
      maxEntries: 10,
    });
    for (let i = 0; i < 8; i += 1) {
      clock += 100;
      quotaStore.remember(
        `env-1:thread-${i}`,
        {
          rowId: `msg-${i}`,
          messageId: `msg-${i}`,
          offsetWithinRow: 10,
          scrollOffset: 100,
          atEnd: false,
        },
        false,
      );
    }
    expect(quotaStore.flush()).toEqual({ ok: true });
    expect(tightStorage.map.get("unrelated:key")).toBe("keep-me");
    const quotaReloaded = createTimelinePositionStore({
      getStorage: () => tightStorage,
      now: () => clock + 100,
      debounceMs: 0,
    });
    expect(quotaReloaded.read("env-1:thread-7")?.rowId).toBe("msg-7");

    // 4. Corrupt neighbors do not lose valid records; extra chat text fields are dropped.
    const partialCorrupt = JSON.stringify({
      version: 1,
      positions: {
        "env-1:good": {
          rowId: "msg-good",
          messageId: "msg-good",
          offsetWithinRow: 24,
          scrollOffset: 320,
          atEnd: false,
          updatedAtMs: 500,
          text: "must never survive decode",
        },
        "env-1:bad-offset": {
          rowId: "msg-bad",
          offsetWithinRow: "NaN",
          scrollOffset: 100,
          atEnd: false,
          updatedAtMs: 500,
        },
        "unscoped-bad": {
          rowId: "msg-unscoped",
          offsetWithinRow: 0,
          scrollOffset: 0,
          atEnd: false,
          updatedAtMs: 500,
        },
      },
    });
    const decodedPartial = decodeTimelinePositionPayload(partialCorrupt);
    expect(decodedPartial.compatible).toBe(true);
    expect(decodedPartial.corruptEntryCount).toBe(2);
    expect(decodedPartial.positions.get("env-1:good")).toEqual({
      rowId: "msg-good",
      messageId: "msg-good",
      offsetWithinRow: 24,
      scrollOffset: 320,
      atEnd: false,
      updatedAtMs: 500,
    });

    // 5. Completely broken JSON and legacy v0 format recover cleanly.
    expect(decodeTimelinePositionPayload("{broken").corrupt).toBe(true);
    const legacy = decodeTimelinePositionPayload(
      JSON.stringify({
        "env-1:legacy": {
          rowId: "msg-legacy",
          offsetWithinRow: 15,
          scrollOffset: 215,
          atEnd: false,
        },
      }),
    );
    expect(legacy.compatible).toBe(true);
    expect(legacy.positions.get("env-1:legacy")?.rowId).toBe("msg-legacy");

    // 6. Future schema version is readable without crashing and is never overwritten on rollback.
    const futureStorage = createFakeStorage();
    const futureRaw = JSON.stringify({
      version: 99,
      positions: {
        "env-1:future": {
          rowId: "msg-future",
          offsetWithinRow: 30,
          scrollOffset: 430,
          atEnd: false,
          updatedAtMs: 9_000,
        },
      },
    });
    futureStorage.map.set(TIMELINE_POSITION_STORAGE_KEY, futureRaw);
    const rollbackStore = createTimelinePositionStore({
      getStorage: () => futureStorage,
      now: () => 10_000,
      debounceMs: 0,
    });
    expect(rollbackStore.read("env-1:future")?.rowId).toBe("msg-future");
    rollbackStore.remember(
      "env-1:local-edit",
      { rowId: "msg-local", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    expect(rollbackStore.flush()).toEqual({ ok: false, reason: "incompatible" });
    expect(futureStorage.map.get(TIMELINE_POSITION_STORAGE_KEY)).toBe(futureRaw);
  });

  it("preserves malformed roots, distinguishes sparse corrupt entries, and keeps in-memory entries on corrupt storage events", () => {
    for (const malformed of [
      "{broken-json",
      "null",
      "[]",
      "42",
      JSON.stringify({ version: 1 }),
      JSON.stringify({ version: 1, positions: [] }),
      JSON.stringify({ version: "1", positions: {} }),
      JSON.stringify({ version: -1, positions: {} }),
      JSON.stringify({ version: 1, positions: {}, deletedAtMs: [] }),
      JSON.stringify({ version: 1, positions: {}, deletedEnvironmentAtMs: "bad" }),
      JSON.stringify({ unrelated: "object" }),
    ]) {
      const decoded = decodeTimelinePositionPayload(malformed);
      expect(decoded.corruptRoot).toBe(true);
      expect(decoded.corrupt).toBe(true);
      expect(decoded.corruptEntryCount).toBeGreaterThanOrEqual(1);
    }

    const futureRenamed = decodeTimelinePositionPayload(
      JSON.stringify({ version: 99, entries: {} }),
    );
    expect(futureRenamed.compatible).toBe(false);
    expect(futureRenamed.corruptRoot).toBe(false);

    // Valid v1 envelope containing only sparse corrupt entries is not a malformed root.
    const allBadSparse = decodeTimelinePositionPayload(
      JSON.stringify({ version: 1, positions: { "env-1:bad": "x" } }),
    );
    expect(allBadSparse.corruptRoot).toBe(false);
    expect(allBadSparse.corrupt).toBe(true);
    expect(allBadSparse.corruptEntryCount).toBe(1);

    // Sparse corrupt entries inside a valid v1 root recover valid neighbors and allow subsequent saves.
    const sparseStorage = createFakeStorage();
    sparseStorage.map.set(
      TIMELINE_POSITION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        positions: {
          "env-1:good": {
            rowId: "msg-good",
            offsetWithinRow: 12,
            scrollOffset: 200,
            atEnd: false,
            updatedAtMs: 500,
          },
          "env-1:bad": { rowId: "msg-bad", offsetWithinRow: "NaN", scrollOffset: 0, atEnd: false },
        },
      }),
    );
    const sparseDecoded = decodeTimelinePositionPayload(
      sparseStorage.map.get(TIMELINE_POSITION_STORAGE_KEY) ?? null,
    );
    expect(sparseDecoded.corruptRoot).toBe(false);
    expect(sparseDecoded.corrupt).toBe(true);
    expect(sparseDecoded.corruptEntryCount).toBe(1);

    const sparseStore = createTimelinePositionStore({
      getStorage: () => sparseStorage,
      now: () => 1_000,
      debounceMs: 0,
    });
    expect(sparseStore.getPersistenceStatus()).toMatchObject({
      durable: true,
      failed: false,
      corrupt: false,
      corruptEntryCount: 1,
    });
    expect(sparseStore.read("env-1:good")?.rowId).toBe("msg-good");
    sparseStore.remember(
      "env-1:new",
      { rowId: "msg-new", offsetWithinRow: 8, scrollOffset: 80, atEnd: false },
      false,
    );
    expect(sparseStore.flush()).toEqual({ ok: true });
    expect(sparseStorage.map.get(TIMELINE_POSITION_STORAGE_KEY)).toContain("env-1:good");
    expect(sparseStorage.map.get(TIMELINE_POSITION_STORAGE_KEY)).toContain("env-1:new");

    // Malformed root is preserved untouched across writes/deletes and signals failed save in diagnostics.
    const corruptStorage = createFakeStorage();
    corruptStorage.map.set(TIMELINE_POSITION_STORAGE_KEY, "{broken-json");
    const corruptStore = createTimelinePositionStore({
      getStorage: () => corruptStorage,
      now: () => 1_000,
      debounceMs: 0,
    });
    const notifications = vi.fn();
    const unsubscribe = corruptStore.subscribePersistence(notifications);
    expect(corruptStore.getPersistenceStatus()).toMatchObject({
      durable: true,
      failed: true,
      corrupt: true,
      incompatible: false,
      corruptEntryCount: 1,
    });
    corruptStore.remember(
      "env-1:t1",
      { rowId: "msg-1", offsetWithinRow: 10, scrollOffset: 100, atEnd: false },
      false,
    );
    expect(corruptStore.flush()).toEqual({ ok: false, reason: "corrupt" });
    expect(corruptStorage.map.get(TIMELINE_POSITION_STORAGE_KEY)).toBe("{broken-json");
    corruptStore.remove("env-1:other");
    expect(corruptStorage.map.get(TIMELINE_POSITION_STORAGE_KEY)).toBe("{broken-json");
    expect(corruptStore.read("env-1:t1")?.rowId).toBe("msg-1");
    expect(corruptStore.getPersistenceStatus()).toMatchObject({
      durable: true,
      pending: true,
      failed: true,
      corrupt: true,
      corruptEntryCount: 1,
    });

    // External repair followed by flush persists pending local edits and clears failure state.
    corruptStorage.map.set(
      TIMELINE_POSITION_STORAGE_KEY,
      JSON.stringify({ version: 1, positions: {} }),
    );
    corruptStore.applyStorageEvent(corruptStorage.map.get(TIMELINE_POSITION_STORAGE_KEY) ?? null);
    expect(corruptStore.getPersistenceStatus()).toMatchObject({
      corrupt: false,
      pending: true,
      failed: true,
    });
    expect(corruptStore.flush()).toEqual({ ok: true });
    expect(corruptStore.getPersistenceStatus()).toMatchObject({
      durable: true,
      pending: false,
      failed: false,
      corrupt: false,
      corruptEntryCount: 0,
    });
    expect(notifications).toHaveBeenCalled();

    // Corrupt storage event must not wipe clean in-memory entries and must signal failure to subscribers.
    notifications.mockClear();
    corruptStorage.map.set(TIMELINE_POSITION_STORAGE_KEY, "{broken-again");
    corruptStore.applyStorageEvent("{broken-again");
    expect(corruptStore.read("env-1:t1")?.rowId).toBe("msg-1");
    expect(corruptStore.getPersistenceStatus()).toMatchObject({
      durable: true,
      failed: true,
      corrupt: true,
      corruptEntryCount: 1,
    });
    expect(corruptStore.flush()).toEqual({ ok: false, reason: "corrupt" });
    expect(corruptStorage.map.get(TIMELINE_POSITION_STORAGE_KEY)).toBe("{broken-again");
    expect(notifications).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("blocks resurrection on storage events after failed thread deletes and environment revocations", () => {
    let failWrites = true;
    const storage = createFakeStorage({ failSet: () => failWrites });
    let clock = 2_000;
    const store = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clock,
      debounceMs: 0,
    });

    store.remember(
      "env-1:t1",
      { rowId: "msg-1", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    store.remember(
      "env-2:t-keep",
      { rowId: "msg-keep", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    store.remember(
      "env-2:t-del",
      { rowId: "msg-del", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    store.removeEnvironment("env-1");
    store.remove("env-2:t-del");
    expect(store.read("env-1:t1")).toBeUndefined();
    expect(store.read("env-2:t-del")).toBeUndefined();
    expect(store.getPersistenceStatus().failed).toBe(true);

    // Older/equal remote positions for revoked env (including unseen threads) and deleted thread must stay deleted.
    const remotePayload = JSON.stringify({
      version: 1,
      positions: {
        "env-1:t1": {
          rowId: "msg-old-1",
          offsetWithinRow: 0,
          scrollOffset: 0,
          atEnd: false,
          updatedAtMs: 1_500,
        },
        "env-1:t-unseen": {
          rowId: "msg-old-unseen",
          offsetWithinRow: 0,
          scrollOffset: 0,
          atEnd: false,
          updatedAtMs: 1_900,
        },
        "env-2:t-del": {
          rowId: "msg-old-del",
          offsetWithinRow: 0,
          scrollOffset: 0,
          atEnd: false,
          updatedAtMs: 1_800,
        },
        "env-2:t-other": {
          rowId: "msg-other",
          offsetWithinRow: 4,
          scrollOffset: 40,
          atEnd: false,
          updatedAtMs: 1_800,
        },
        "env-3:tombstoned-remote": {
          rowId: "msg-stale-remote",
          offsetWithinRow: 0,
          scrollOffset: 0,
          atEnd: false,
          updatedAtMs: 1_700,
        },
      },
      deletedAtMs: {
        "env-3:tombstoned-remote": 1_700,
      },
    });
    storage.map.set(TIMELINE_POSITION_STORAGE_KEY, remotePayload);
    store.applyStorageEvent(remotePayload);

    expect(store.read("env-1:t1")).toBeUndefined();
    expect(store.read("env-1:t-unseen")).toBeUndefined();
    expect(store.read("env-2:t-del")).toBeUndefined();
    expect(store.read("env-3:tombstoned-remote")).toBeUndefined();
    expect(store.read("env-2:t-other")?.rowId).toBe("msg-other");
    // Unflushed deletes remain failed until storage accepts the flush.
    expect(store.getPersistenceStatus()).toMatchObject({ failed: true, pending: true });

    // Once storage recovers, flushing purges the older remote entries and clears failure state.
    failWrites = false;
    expect(store.flush()).toEqual({ ok: true });
    expect(store.getPersistenceStatus()).toMatchObject({ failed: false, pending: false });
    const reloaded = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => clock + 100,
      debounceMs: 0,
    });
    expect(reloaded.read("env-1:t1")).toBeUndefined();
    expect(reloaded.read("env-1:t-unseen")).toBeUndefined();
    expect(reloaded.read("env-2:t-del")).toBeUndefined();
    expect(reloaded.read("env-2:t-keep")?.rowId).toBe("msg-keep");
    expect(reloaded.read("env-2:t-other")?.rowId).toBe("msg-other");

    // Strictly newer remote write still supersedes an older failed delete.
    failWrites = true;
    clock = 3_000;
    store.remove("env-2:t-other");
    store.applyStorageEvent(
      JSON.stringify({
        version: 1,
        positions: {
          "env-2:t-other": {
            rowId: "msg-newer-after-delete",
            offsetWithinRow: 5,
            scrollOffset: 50,
            atEnd: false,
            updatedAtMs: 4_000,
          },
        },
      }),
    );
    expect(store.read("env-2:t-other")?.rowId).toBe("msg-newer-after-delete");
  });

  it("advances local logical clock from observed remote positions and tombstones under clock drift", () => {
    const storage = createFakeStorage();
    const tabA = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => 1_010,
      debounceMs: 0,
    });
    const tabB = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => 1_000,
      debounceMs: 0,
    });

    // Burst writes + delete in Tab B advance its timestamp past Tab A's wall clock (1060 > 1010).
    for (let i = 0; i < 60; i += 1) {
      tabB.remember(
        "env-1:t1",
        { rowId: `m-${i}`, offsetWithinRow: i, scrollOffset: i, atEnd: false },
        false,
      );
    }
    tabB.remove("env-1:t1");
    tabA.applyStorageEvent(storage.map.get(TIMELINE_POSITION_STORAGE_KEY) ?? null);

    // Tab A writes after observing the future tombstone -> must win in memory and storage.
    tabA.remember(
      "env-1:t1",
      { rowId: "after-delete", offsetWithinRow: 5, scrollOffset: 50, atEnd: false },
      false,
    );
    expect(tabA.read("env-1:t1")?.rowId).toBe("after-delete");

    // Future environment revocation observed via storage event -> subsequent write wins.
    const futureEnvRevoke = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => 5_000,
      debounceMs: 0,
    });
    futureEnvRevoke.removeEnvironment("env-2");
    tabA.applyStorageEvent(storage.map.get(TIMELINE_POSITION_STORAGE_KEY) ?? null);
    tabA.remember(
      "env-2:repaired",
      { rowId: "after-env-revoke", offsetWithinRow: 9, scrollOffset: 90, atEnd: false },
      false,
    );
    expect(tabA.read("env-2:repaired")?.rowId).toBe("after-env-revoke");

    // Future remote position observed via storage event -> subsequent write and delete both win.
    futureEnvRevoke.remember(
      "env-3:skewed",
      { rowId: "msg-future", offsetWithinRow: 10, scrollOffset: 100, atEnd: false },
      false,
    );
    tabA.applyStorageEvent(storage.map.get(TIMELINE_POSITION_STORAGE_KEY) ?? null);
    tabA.remember(
      "env-3:skewed",
      { rowId: "msg-local-newer", offsetWithinRow: 20, scrollOffset: 200, atEnd: false },
      false,
    );
    expect(tabA.read("env-3:skewed")?.rowId).toBe("msg-local-newer");
    tabA.remove("env-3:skewed");
    expect(tabA.read("env-3:skewed")).toBeUndefined();

    // Fresh store hydrating future tombstones and positions under a lagging wall clock also wins on subsequent write.
    const laggingReloaded = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => 500,
      debounceMs: 0,
    });
    expect(laggingReloaded.read("env-1:t1")?.rowId).toBe("after-delete");
    expect(laggingReloaded.read("env-2:repaired")?.rowId).toBe("after-env-revoke");
    expect(laggingReloaded.read("env-3:skewed")).toBeUndefined();
    laggingReloaded.remember(
      "env-3:skewed",
      { rowId: "msg-recreated-after-hydrate", offsetWithinRow: 3, scrollOffset: 30, atEnd: false },
      false,
    );
    expect(laggingReloaded.read("env-3:skewed")?.rowId).toBe("msg-recreated-after-hydrate");

    const verifiedReload = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => 500,
      debounceMs: 0,
    });
    expect(verifiedReload.read("env-3:skewed")?.rowId).toBe("msg-recreated-after-hydrate");

    // Future tombstone observed during flush (without storage event) also advances logical clock.
    const noEventTab = createTimelinePositionStore({
      getStorage: () => storage,
      now: () => 600,
      debounceMs: 0,
    });
    noEventTab.read("env-1:t1");
    futureEnvRevoke.remove("env-4:silent");
    // Flushing an unrelated key reads storage and observes env-4:silent's future tombstone.
    noEventTab.remember(
      "env-4:unrelated",
      { rowId: "msg-unrelated", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    noEventTab.remember(
      "env-4:silent",
      { rowId: "msg-after-flush-observe", offsetWithinRow: 2, scrollOffset: 20, atEnd: false },
      false,
    );
    expect(noEventTab.read("env-4:silent")?.rowId).toBe("msg-after-flush-observe");

    // Out-of-range bogus timestamps in storage are rejected and never stall nextTimestamp().
    const bogusStorage = createFakeStorage();
    bogusStorage.map.set(
      TIMELINE_POSITION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        positions: {},
        deletedAtMs: { "env-1:bogus": Number.MAX_SAFE_INTEGER },
      }),
    );
    const bogusStore = createTimelinePositionStore({
      getStorage: () => bogusStorage,
      now: () => 1_000,
      debounceMs: 0,
    });
    expect(bogusStore.getPersistenceStatus()).toMatchObject({
      corrupt: false,
      corruptEntryCount: 1,
    });
    bogusStore.remember(
      "env-1:bogus",
      { rowId: "msg-ok", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    expect(bogusStore.read("env-1:bogus")?.rowId).toBe("msg-ok");
  });
});

describe("captureTimelineAnchor", () => {
  it("subtracts headerSize, advances past sub-pixel slivers, skips ephemeral rows and captures fallback identities without DOM access", () => {
    const rows: AnchorableTimelineRow[] = [
      makeMessageRow("user-1"),
      { id: "work-1", kind: "work", groupedEntries: [{ runId: "run-1" }] },
      makeMessageRow("assistant-1", "run-1"),
      { id: "live-activity-row", kind: "working" },
    ];
    const tops = [0, 100, 260, 560];
    const sizes = [100, 160, 300, 40];
    const state = {
      data: rows,
      scroll: 56 + 100 - 0.5, // headerSize=56 + barely 0.5px left of user-1 -> should advance to work-1
      scrollLength: 500,
      positionAtIndex: (i: number) => tops[i],
      sizeAtIndex: (i: number) => sizes[i],
    };

    const captured = captureTimelineAnchor(state, {
      headerSize: 56,
      viewportWidth: 1024,
      atEnd: false,
    });
    expect(captured).toMatchObject({
      rowId: "work-1",
      runId: "run-1",
      fallbackMessageId: "user-1",
      offsetWithinRow: 0,
      viewportWidth: 1024,
      atEnd: false,
    });

    // When scrolled deep into assistant-1, captures exact offsetWithinRow and proportional offsetRatio.
    const deep = captureTimelineAnchor(
      { ...state, scroll: 56 + 260 + 150 },
      { headerSize: 56, viewportWidth: 1024, atEnd: false },
    );
    expect(deep).toMatchObject({
      rowId: "assistant-1",
      messageId: "assistant-1",
      runId: "run-1",
      fallbackMessageId: "user-1",
      offsetWithinRow: 150,
      offsetRatio: 0.5,
    });

    // Ephemeral working row at viewport top falls back to the visible stable message row.
    const ephemeralTop = captureTimelineAnchor(
      { ...state, scroll: 56 + 560 },
      { headerSize: 56, viewportWidth: 1024, atEnd: false },
    );
    expect(ephemeralTop?.fallbackMessageId).toBe("assistant-1");

    // When an ephemeral row sits at top while a stable row is visible right below it, anchor on the stable row.
    const ephemeralAboveStable = captureTimelineAnchor(
      {
        data: [{ id: "worktree-setup", kind: "worktree-setup" }, makeMessageRow("user-after")],
        scroll: 56,
        scrollLength: 500,
        positionAtIndex: (i: number) => (i === 0 ? 0 : 80),
        sizeAtIndex: (i: number) => (i === 0 ? 80 : 120),
      },
      { headerSize: 56, viewportWidth: 1024, atEnd: false },
    );
    expect(ephemeralAboveStable).toMatchObject({
      rowId: "user-after",
      messageId: "user-after",
      offsetWithinRow: -80,
    });
  });
});

describe("resolveTimelineAnchorTarget and resolveHistoryTargetEntryId", () => {
  it("resolves exact row, assistant-meta/message alias, folded turn, deferred history paging, and fallbacks", () => {
    const rows: AnchorableTimelineRow[] = [
      makeMessageRow("user-1"),
      { id: "turn-fold:run-1", kind: "turn-fold", runId: "run-1" },
      makeMessageRow("assistant-1", "run-1"),
      makeMessageRow("user-2"),
    ];

    // Tier 1: exact rowId
    expect(
      resolveTimelineAnchorTarget(
        rows,
        {
          rowId: "assistant-1",
          messageId: "assistant-1",
          offsetWithinRow: 20,
          scrollOffset: 400,
          atEnd: false,
        },
        { allowFallback: false },
      ),
    ).toEqual({ kind: "row", index: 2, rowId: "assistant-1", matchQuality: "exact" });

    // Tier 2: assistant-meta merged back into message row across reload
    expect(
      resolveTimelineAnchorTarget(
        rows,
        {
          rowId: "assistant-meta:assistant-1",
          messageId: "assistant-1",
          runId: "run-1",
          offsetWithinRow: 10,
          scrollOffset: 410,
          atEnd: false,
        },
        { allowFallback: false },
      ),
    ).toEqual({ kind: "row", index: 2, rowId: "assistant-1", matchQuality: "message" });

    // Tier 3: expanded work row collapsed into turn-fold:run-1 across reload (no history paging needed!)
    expect(
      resolveTimelineAnchorTarget(
        rows,
        {
          rowId: "work-group:item-5:details",
          runId: "run-1",
          fallbackMessageId: "user-1",
          offsetWithinRow: 80,
          scrollOffset: 300,
          atEnd: false,
        },
        { allowFallback: false },
      ),
    ).toEqual({ kind: "row", index: 1, rowId: "turn-fold:run-1", matchQuality: "turn" });

    // Tier 4: older message not in current window returns null while history paging is available
    const olderPosition = {
      rowId: "msg-old-1",
      messageId: "msg-old-1",
      runId: "run-old",
      fallbackMessageId: "user-1",
      offsetWithinRow: 40,
      scrollOffset: 1_200,
      atEnd: false,
    };
    expect(resolveTimelineAnchorTarget(rows, olderPosition, { allowFallback: false })).toBeNull();
    expect(resolveHistoryTargetEntryId(olderPosition)).toBe("msg-old-1");
    expect(
      resolveHistoryTargetEntryId({
        rowId: "work-group:item-9:details",
        fallbackMessageId: "msg-neighbor",
        offsetWithinRow: 0,
        scrollOffset: 0,
        atEnd: false,
      }),
    ).toBe("msg-neighbor");

    // Tier 5: once allowFallback is true, resolves fallbackMessageId, then offset
    expect(resolveTimelineAnchorTarget(rows, olderPosition, { allowFallback: true })).toEqual({
      kind: "row",
      index: 0,
      rowId: "user-1",
      matchQuality: "fallback-message",
    });
    expect(
      resolveTimelineAnchorTarget(
        rows,
        { rowId: "gone", offsetWithinRow: 0, scrollOffset: 640, atEnd: false },
        { allowFallback: true },
      ),
    ).toEqual({ kind: "offset", scrollOffset: 640 });
  });
});

describe("resolveTargetOffsetWithinRow", () => {
  it("preserves exact CSS px offset at fixed width and keeps anchored message visible after reflow", () => {
    const saved = {
      rowId: "msg-1",
      messageId: "msg-1",
      offsetWithinRow: 180,
      offsetRatio: 0.45,
      viewportWidth: 900,
      scrollOffset: 2_180,
      atEnd: false,
    };
    // Fixed width -> exact 0px error.
    expect(
      resolveTargetOffsetWithinRow({
        position: saved,
        matchQuality: "exact",
        rowHeight: 400,
        viewportHeight: 600,
        currentViewportWidth: 900,
      }),
    ).toBe(180);

    // Narrower viewport reflow (row grew from 400 -> 1000) -> proportional midpoint.
    expect(
      resolveTargetOffsetWithinRow({
        position: saved,
        matchQuality: "exact",
        rowHeight: 1_000,
        viewportHeight: 600,
        currentViewportWidth: 420,
      }),
    ).toBe(450);

    // Wider viewport reflow (row shrank to 120) -> proportional + visible floor keeps row on screen.
    const afterShrink = resolveTargetOffsetWithinRow({
      position: { ...saved, offsetWithinRow: 600, offsetRatio: 0.9 },
      matchQuality: "exact",
      rowHeight: 120,
      viewportHeight: 600,
      currentViewportWidth: 1_400,
    });
    expect(afterShrink).toBeLessThanOrEqual(120 - 32);
    expect(afterShrink).toBeGreaterThanOrEqual(0);

    // Fallback/turn matches align cleanly at row top.
    expect(
      resolveTargetOffsetWithinRow({
        position: saved,
        matchQuality: "turn",
        rowHeight: 400,
        viewportHeight: 600,
        currentViewportWidth: 900,
      }),
    ).toBe(0);
  });
});
