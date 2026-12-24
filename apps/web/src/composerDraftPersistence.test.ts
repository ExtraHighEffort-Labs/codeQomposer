import { describe, expect, it, vi } from "vite-plus/test";
import {
  classifyComposerStorageError,
  createComposerDraftPersistence,
  parseComposerDraftEnvelope,
  resolveComposerDraftBaseStorage,
  type PersistedComposerDraftSlices,
} from "./composerDraftPersistence";
import type { StateStorage } from "./lib/storage";

interface MiniDraft {
  readonly prompt: string;
}

interface MiniDraftThread {
  readonly environmentId: string;
}

interface MiniStoreState {
  draftsByThreadKey: Record<string, MiniDraft>;
  draftThreadsByThreadKey: Record<string, MiniDraftThread>;
  logicalProjectDraftThreadKeyByLogicalProjectKey: Record<string, string>;
  stickyModelSelectionByProvider: Partial<Record<string, string>>;
  stickyOptionsByModelByProvider: Partial<Record<string, string>>;
  stickyActiveProvider: string | null;
}

type MiniPersistedState = PersistedComposerDraftSlices<
  MiniDraft,
  MiniDraftThread,
  string,
  string,
  string
>;

const EMPTY_MINI_STATE: MiniPersistedState = {
  draftsByThreadKey: {},
  draftThreadsByThreadKey: {},
  logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  stickyModelSelectionByProvider: {},
  stickyOptionsByModelByProvider: {},
  stickyActiveProvider: null,
};

function makeEmptyStoreState(): MiniStoreState {
  return {
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    stickyModelSelectionByProvider: {},
    stickyOptionsByModelByProvider: {},
    stickyActiveProvider: null,
  };
}

function createFakeStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  const control = {
    failRead: null as Error | null,
    failWrite: null as Error | null,
    failRemove: null as Error | null,
    writes: 0,
  };
  const storage: StateStorage = {
    getItem: (key) => {
      if (control.failRead) throw control.failRead;
      return map.get(key) ?? null;
    },
    setItem: (key, value) => {
      if (control.failWrite) throw control.failWrite;
      control.writes += 1;
      map.set(key, value);
    },
    removeItem: (key) => {
      if (control.failRemove) throw control.failRemove;
      map.delete(key);
    },
  };
  return { storage, map, control };
}

function createMiniController(input: {
  readonly storage: StateStorage | null;
  readonly getNow?: () => number;
  readonly storageKey?: string;
  readonly version?: number;
  readonly normalizeHydratedDraft?: (draft: MiniDraft) => MiniDraft;
}) {
  const storageKey = input.storageKey ?? "test:composer-drafts:v1";
  const version = input.version ?? 9;
  let state = makeEmptyStoreState();
  const controller = createComposerDraftPersistence<
    MiniStoreState,
    MiniPersistedState,
    MiniDraft,
    MiniDraftThread,
    string,
    string,
    string
  >({
    storageKey,
    version,
    debounceMs: 300,
    storage: input.storage,
    emptyPersistedState: EMPTY_MINI_STATE,
    partialize: (current) => ({
      draftsByThreadKey: { ...current.draftsByThreadKey },
      draftThreadsByThreadKey: { ...current.draftThreadsByThreadKey },
      logicalProjectDraftThreadKeyByLogicalProjectKey: {
        ...current.logicalProjectDraftThreadKeyByLogicalProjectKey,
      },
      stickyModelSelectionByProvider: { ...current.stickyModelSelectionByProvider },
      stickyOptionsByModelByProvider: { ...current.stickyOptionsByModelByProvider },
      stickyActiveProvider: current.stickyActiveProvider,
    }),
    normalize: (raw) => {
      if (!raw || typeof raw !== "object") return EMPTY_MINI_STATE;
      const obj = raw as Partial<MiniPersistedState>;
      return {
        draftsByThreadKey: { ...obj.draftsByThreadKey },
        draftThreadsByThreadKey: { ...obj.draftThreadsByThreadKey },
        logicalProjectDraftThreadKeyByLogicalProjectKey: {
          ...obj.logicalProjectDraftThreadKeyByLogicalProjectKey,
        },
        stickyModelSelectionByProvider: { ...obj.stickyModelSelectionByProvider },
        stickyOptionsByModelByProvider: { ...obj.stickyOptionsByModelByProvider },
        stickyActiveProvider: obj.stickyActiveProvider ?? null,
      };
    },
    migrate: (raw) => {
      if (!raw || typeof raw !== "object") return EMPTY_MINI_STATE;
      const obj = raw as Partial<MiniPersistedState>;
      return {
        draftsByThreadKey: { ...obj.draftsByThreadKey },
        draftThreadsByThreadKey: { ...obj.draftThreadsByThreadKey },
        logicalProjectDraftThreadKeyByLogicalProjectKey: {
          ...obj.logicalProjectDraftThreadKeyByLogicalProjectKey,
        },
        stickyModelSelectionByProvider: { ...obj.stickyModelSelectionByProvider },
        stickyOptionsByModelByProvider: { ...obj.stickyOptionsByModelByProvider },
        stickyActiveProvider: obj.stickyActiveProvider ?? null,
      };
    },
    resolveDraftEnvironmentId: (key, _draft, draftThread) => {
      if (draftThread) return draftThread.environmentId;
      const colon = key.indexOf(":");
      return colon > 0 ? key.slice(0, colon) : null;
    },
    resolveDraftThreadEnvironmentId: (_key, draftThread) => draftThread?.environmentId ?? null,
    resolveLogicalProjectEnvironmentId: (logicalKey, draftId, draftThreads) => {
      const colon = logicalKey.indexOf(":");
      if (colon > 0) return logicalKey.slice(0, colon);
      return draftId ? (draftThreads[draftId]?.environmentId ?? null) : null;
    },
    ...(input.getNow ? { getNow: input.getNow } : {}),
  });

  const hydrateDraft = (draft: MiniDraft): MiniDraft =>
    input.normalizeHydratedDraft ? input.normalizeHydratedDraft(draft) : draft;

  const hydrate = () => {
    controller.onHydrateStart();
    const loaded = controller.persistStorage.getItem(storageKey) as {
      state?: Partial<MiniPersistedState>;
      version?: number;
    } | null;
    if (loaded?.state) {
      const migratedDrafts: Record<string, MiniDraft> = {};
      for (const [key, draft] of Object.entries(loaded.state.draftsByThreadKey ?? {})) {
        migratedDrafts[key] = hydrateDraft(draft);
      }
      state = {
        draftsByThreadKey: migratedDrafts,
        draftThreadsByThreadKey: { ...loaded.state.draftThreadsByThreadKey },
        logicalProjectDraftThreadKeyByLogicalProjectKey: {
          ...loaded.state.logicalProjectDraftThreadKeyByLogicalProjectKey,
        },
        stickyModelSelectionByProvider: { ...loaded.state.stickyModelSelectionByProvider },
        stickyOptionsByModelByProvider: { ...loaded.state.stickyOptionsByModelByProvider },
        stickyActiveProvider: loaded.state.stickyActiveProvider ?? null,
      };
      if (typeof loaded.version === "number" && loaded.version < version) {
        controller.persistStorage.setItem(storageKey, {
          version,
          state: { capturedState: state },
        });
      }
    }
    controller.onHydrateFinish(state);
  };

  hydrate();
  controller.attachStore({
    getState: () => state,
    applyExternalState: (externalState, changedSlices) => {
      let nextState = state;
      if (changedSlices.drafts.size > 0) {
        const nextDrafts = { ...nextState.draftsByThreadKey };
        for (const key of changedSlices.drafts) {
          const next = externalState.draftsByThreadKey[key];
          if (next === undefined) delete nextDrafts[key];
          else nextDrafts[key] = hydrateDraft(next);
        }
        nextState = { ...nextState, draftsByThreadKey: nextDrafts };
      }
      if (changedSlices.draftThreads.size > 0) {
        const nextThreads = { ...nextState.draftThreadsByThreadKey };
        for (const key of changedSlices.draftThreads) {
          const next = externalState.draftThreadsByThreadKey[key];
          if (next === undefined) delete nextThreads[key];
          else nextThreads[key] = next;
        }
        nextState = { ...nextState, draftThreadsByThreadKey: nextThreads };
      }
      if (changedSlices.logicalProjects.size > 0) {
        const nextLogical = { ...nextState.logicalProjectDraftThreadKeyByLogicalProjectKey };
        for (const key of changedSlices.logicalProjects) {
          const next = externalState.logicalProjectDraftThreadKeyByLogicalProjectKey[key];
          if (next === undefined) delete nextLogical[key];
          else nextLogical[key] = next;
        }
        nextState = {
          ...nextState,
          logicalProjectDraftThreadKeyByLogicalProjectKey: nextLogical,
        };
      }
      if (changedSlices.stickyModels.size > 0) {
        const nextStickyModels = { ...nextState.stickyModelSelectionByProvider };
        for (const key of changedSlices.stickyModels) {
          const next = externalState.stickyModelSelectionByProvider?.[key];
          if (next === undefined) delete nextStickyModels[key];
          else nextStickyModels[key] = next;
        }
        nextState = { ...nextState, stickyModelSelectionByProvider: nextStickyModels };
      }
      if (changedSlices.stickyOptions.size > 0) {
        const nextStickyOptions = { ...nextState.stickyOptionsByModelByProvider };
        for (const key of changedSlices.stickyOptions) {
          const next = externalState.stickyOptionsByModelByProvider?.[key];
          if (next === undefined) delete nextStickyOptions[key];
          else nextStickyOptions[key] = next;
        }
        nextState = { ...nextState, stickyOptionsByModelByProvider: nextStickyOptions };
      }
      if (changedSlices.stickyActiveProvider) {
        nextState = {
          ...nextState,
          stickyActiveProvider: externalState.stickyActiveProvider ?? null,
        };
      }
      state = nextState;
    },
  });

  const emitSetItem = () => {
    controller.persistStorage.setItem(storageKey, {
      version,
      state: { capturedState: state },
    });
  };

  const setDraft = (key: string, prompt: string | null) => {
    const nextDrafts = { ...state.draftsByThreadKey };
    if (prompt === null) delete nextDrafts[key];
    else nextDrafts[key] = { prompt };
    state = { ...state, draftsByThreadKey: nextDrafts };
    emitSetItem();
  };

  const setDraftThread = (key: string, draftThread: MiniDraftThread | null) => {
    const nextThreads = { ...state.draftThreadsByThreadKey };
    if (draftThread === null) delete nextThreads[key];
    else nextThreads[key] = draftThread;
    state = { ...state, draftThreadsByThreadKey: nextThreads };
    emitSetItem();
  };

  const setLogicalProject = (logicalKey: string, draftId: string | null) => {
    const nextLogical = { ...state.logicalProjectDraftThreadKeyByLogicalProjectKey };
    if (draftId === null) delete nextLogical[logicalKey];
    else nextLogical[logicalKey] = draftId;
    state = { ...state, logicalProjectDraftThreadKeyByLogicalProjectKey: nextLogical };
    emitSetItem();
  };

  const setStickyModel = (provider: string, model: string | null) => {
    const nextStickyModels = { ...state.stickyModelSelectionByProvider };
    if (model === null) delete nextStickyModels[provider];
    else nextStickyModels[provider] = model;
    state = { ...state, stickyModelSelectionByProvider: nextStickyModels };
    emitSetItem();
  };

  const setStickyActiveProvider = (provider: string | null) => {
    state = { ...state, stickyActiveProvider: provider };
    emitSetItem();
  };

  const revokeEnvironment = (environmentId: string) => {
    controller.markEnvironmentCleared(environmentId);
    const removedDraftIds = new Set<string>();
    const nextThreads: Record<string, MiniDraftThread> = {};
    for (const [key, dt] of Object.entries(state.draftThreadsByThreadKey)) {
      if (dt.environmentId === environmentId) {
        removedDraftIds.add(key);
      } else {
        nextThreads[key] = dt;
      }
    }
    const nextDrafts: Record<string, MiniDraft> = {};
    for (const [key, draft] of Object.entries(state.draftsByThreadKey)) {
      const colon = key.indexOf(":");
      const envFromKey = colon > 0 ? key.slice(0, colon) : null;
      if (envFromKey !== environmentId && !removedDraftIds.has(key)) {
        nextDrafts[key] = draft;
      }
    }
    const nextLogical: Record<string, string> = {};
    for (const [logicalKey, draftId] of Object.entries(
      state.logicalProjectDraftThreadKeyByLogicalProjectKey,
    )) {
      const colon = logicalKey.indexOf(":");
      const envFromKey = colon > 0 ? logicalKey.slice(0, colon) : null;
      if (envFromKey !== environmentId && !removedDraftIds.has(draftId)) {
        nextLogical[logicalKey] = draftId;
      }
    }
    state = {
      ...state,
      draftsByThreadKey: nextDrafts,
      draftThreadsByThreadKey: nextThreads,
      logicalProjectDraftThreadKeyByLogicalProjectKey: nextLogical,
    };
    emitSetItem();
    return controller.flushInternal();
  };

  return {
    controller,
    getState: () => state,
    hydrate,
    setDraft,
    setDraftThread,
    setLogicalProject,
    setStickyModel,
    setStickyActiveProvider,
    revokeEnvironment,
  };
}

describe("composerDraftPersistence", () => {
  it("classifies quota, security, and generic storage errors accurately", () => {
    expect(
      classifyComposerStorageError(
        new DOMException("Quota exceeded", "QuotaExceededError"),
        "write",
      ),
    ).toBe("quota");
    expect(
      classifyComposerStorageError(new DOMException("Access denied", "SecurityError"), "read"),
    ).toBe("security");
    expect(classifyComposerStorageError(new Error("disk full"), "write")).toBe("write-failed");
    expect(classifyComposerStorageError(new Error("boom"), "serialize")).toBe("serialize-failed");
  });

  it("parses empty, corrupt, legacy, compatible, and incompatible envelopes", () => {
    expect(parseComposerDraftEnvelope(null, 9)).toEqual({ kind: "empty" });
    expect(parseComposerDraftEnvelope("{bad", 9).kind).toBe("corrupt");
    expect(parseComposerDraftEnvelope("[]", 9).kind).toBe("corrupt");
    expect(parseComposerDraftEnvelope(JSON.stringify({ version: "9", state: {} }), 9).kind).toBe(
      "corrupt",
    );
    expect(parseComposerDraftEnvelope(JSON.stringify({ version: 10, state: {} }), 9)).toMatchObject(
      {
        kind: "incompatible",
        version: 10,
      },
    );
    expect(parseComposerDraftEnvelope(JSON.stringify({ version: 8, state: {} }), 9)).toMatchObject({
      kind: "legacy",
      version: 8,
    });
    expect(parseComposerDraftEnvelope(JSON.stringify({ version: 9, state: {} }), 9)).toMatchObject({
      kind: "compatible",
      version: 9,
      meta: null,
    });
  });

  it("persists edits and discards across desktop termination with buffered storage", () => {
    const { storage, map } = createFakeStorage();
    let disk: Record<string, string> = {};
    const reopen = () => createMiniController({ storage: createFakeStorage(disk).storage });
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", {
      desktopBridge: {
        flushDraftStorage: () => {
          disk = Object.fromEntries(map);
          return Promise.resolve();
        },
      },
    });
    try {
      const tab = createMiniController({ storage: resolveComposerDraftBaseStorage().storage });
      tab.setDraft("env1:t1", "keep this after a crash");
      expect(tab.controller.flush()).toEqual({ ok: true });
      expect(reopen().getState().draftsByThreadKey["env1:t1"]?.prompt).toBe(
        "keep this after a crash",
      );
      tab.setDraft("env1:t1", null);
      expect(tab.controller.flush()).toEqual({ ok: true });
      expect(reopen().getState().draftsByThreadKey["env1:t1"]).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("lets a newer discard win even when the older tab flushes first", () => {
    let clock = 1000;
    const { storage, map } = createFakeStorage();
    const seed = createMiniController({ storage, getNow: () => clock });
    seed.setDraft("env1:t1", "initial");
    expect(seed.controller.flush()).toEqual({ ok: true });

    const tabA = createMiniController({ storage, getNow: () => clock });
    const tabB = createMiniController({ storage, getNow: () => clock });

    clock = 1100;
    tabA.setDraft("env1:t1", "older edit from A");

    clock = 1200;
    tabB.setDraft("env1:t1", null);

    // Older edit flushes FIRST, newer discard flushes SECOND.
    clock = 1400;
    expect(tabA.controller.flush()).toEqual({ ok: true });
    expect(tabB.controller.flush()).toEqual({ ok: true });

    const saved = JSON.parse(map.get("test:composer-drafts:v1")!);
    expect(saved.state.draftsByThreadKey["env1:t1"]).toBeUndefined();
    expect(saved.meta.drafts["env1:t1"].deleted).toBe(true);
  });

  it("bounds tombstone metadata so repeated discards do not grow storage unboundedly", () => {
    let clock = 1000;
    const { storage, map } = createFakeStorage();
    const tab = createMiniController({ storage, getNow: () => clock });

    for (let i = 0; i < 310; i += 1) {
      clock += 10;
      tab.setDraft(`env1:t-${i}`, `draft-${i}`);
      expect(tab.controller.flush()).toEqual({ ok: true });
      clock += 10;
      tab.setDraft(`env1:t-${i}`, null);
      expect(tab.controller.flush()).toEqual({ ok: true });
    }

    const saved = JSON.parse(map.get("test:composer-drafts:v1")!);
    const tombstoneKeys = Object.keys(saved.meta.drafts ?? {});
    expect(tombstoneKeys.length).toBeLessThanOrEqual(256);
    expect(tombstoneKeys).toContain("env1:t-309");
    expect(tombstoneKeys).not.toContain("env1:t-0");
  });

  it("does not resurrect a draft deleted by an older v9 build without meta", () => {
    const { storage, map } = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: { "env1:t1": { prompt: "shared" } },
        },
      }),
    });
    const tab = createMiniController({ storage, getNow: () => 2000 });
    tab.setDraft("env1:t1", "stale local edit");

    // Older v9 build deletes env1:t1 and writes without meta.
    map.set("test:composer-drafts:v1", JSON.stringify({ version: 9, state: EMPTY_MINI_STATE }));

    expect(tab.controller.flush()).toEqual({ ok: true });
    const saved = JSON.parse(map.get("test:composer-drafts:v1")!);
    expect(saved.state.draftsByThreadKey["env1:t1"]).toBeUndefined();
    expect(tab.getState().draftsByThreadKey["env1:t1"]).toBeUndefined();
  });

  it("reports read SecurityError truthfully and recovers once readable and writable", () => {
    const { storage, control } = createFakeStorage();
    control.failRead = new DOMException("Denied", "SecurityError");
    const tab = createMiniController({ storage, getNow: () => 1000 });

    expect(tab.controller.getStatus()).toEqual({
      durable: true,
      pending: false,
      failed: true,
    });
    expect(tab.controller.getDiagnostics().failureReason).toBe("security");

    tab.setDraft("env1:t1", "pending while denied");
    expect(tab.controller.flush()).toEqual({ ok: false, reason: "failed", readFailed: true });
    expect(tab.controller.handleBeforeUnload()).toBe(true);

    control.failRead = null;
    expect(tab.controller.flush()).toEqual({ ok: true });
    expect(tab.controller.getStatus()).toEqual({
      durable: true,
      pending: false,
      failed: false,
    });
    expect(tab.controller.handleBeforeUnload()).toBe(false);
  });

  it("detaches browser lifecycle listeners cleanly on dispose", () => {
    vi.useFakeTimers();
    try {
      const { storage, map } = createFakeStorage();
      const win = new EventTarget();
      const doc = new EventTarget();
      let vis = "visible";
      Object.defineProperty(doc, "visibilityState", { configurable: true, get: () => vis });

      const tab = createMiniController({ storage });
      const detach = tab.controller.attachBrowserListeners({
        window: win,
        document: doc as EventTarget & { readonly visibilityState: string },
      });

      tab.setDraft("env1:t1", "flushed on freeze");
      doc.dispatchEvent(new Event("freeze"));
      expect(map.get("test:composer-drafts:v1")).toContain("flushed on freeze");

      detach();
      tab.setDraft("env1:t1", "after detach");
      vis = "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
      win.dispatchEvent(new Event("pagehide"));
      expect(map.get("test:composer-drafts:v1")).not.toContain("after detach");

      tab.controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps deleted legacy v8 drafts deleted within 300ms and preserves forced migration on reverted edits", () => {
    let clock = 1_000;
    const { storage, map } = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 8,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: {
            "env1:d1": { prompt: "delete me" },
            "env1:d2": { prompt: "keep me" },
          },
        },
      }),
    });

    const tab = createMiniController({ storage, getNow: () => clock });
    clock = 1_050;
    tab.setDraft("env1:d1", null);
    expect(tab.getState().draftsByThreadKey["env1:d1"]).toBeUndefined();

    expect(tab.controller.flush()).toEqual({ ok: true });
    expect(tab.getState().draftsByThreadKey["env1:d1"]).toBeUndefined();
    expect(tab.getState().draftsByThreadKey["env1:d2"]).toEqual({ prompt: "keep me" });

    const saved = JSON.parse(map.get("test:composer-drafts:v1")!) as {
      version: number;
      state: MiniPersistedState;
      meta?: { drafts?: Record<string, { deleted?: true; ts: number }> };
    };
    expect(saved.version).toBe(9);
    expect(saved.state.draftsByThreadKey["env1:d1"]).toBeUndefined();
    expect(saved.state.draftsByThreadKey["env1:d2"]).toEqual({ prompt: "keep me" });
    expect(saved.meta?.drafts?.["env1:d1"]?.deleted).toBe(true);
    tab.controller.dispose();

    // Reverting an edit within 300ms after v8 hydration must still upgrade storage to v9.
    const revertedStorage = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 8,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: { "env1:d1": { prompt: "original" } },
        },
      }),
    });
    clock = 2_000;
    const tabRevert = createMiniController({
      storage: revertedStorage.storage,
      getNow: () => clock,
    });
    clock = 2_050;
    tabRevert.setDraft("env1:d1", "temp edit");
    clock = 2_100;
    tabRevert.setDraft("env1:d1", "original");
    expect(tabRevert.controller.flush()).toEqual({ ok: true });

    const upgraded = JSON.parse(revertedStorage.map.get("test:composer-drafts:v1")!) as {
      version: number;
      state: MiniPersistedState;
    };
    expect(upgraded.version).toBe(9);
    expect(upgraded.state.draftsByThreadKey["env1:d1"]).toEqual({ prompt: "original" });
    tabRevert.controller.dispose();
  });

  it("prevents a stale legacy v8 tab from clobbering or resurrecting sibling v9 edits and deletes", () => {
    let clock = 1_000;
    const { storage, map, control } = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 8,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: {
            "env1:d1": { prompt: "old" },
            "env1:d2": { prompt: "deleted-in-tabB" },
          },
        },
      }),
    });

    const tabA = createMiniController({ storage, getNow: () => clock });

    clock = 1_100;
    const tabB = createMiniController({ storage, getNow: () => clock });
    expect(tabB.controller.flush()).toEqual({ ok: true });

    clock = 1_150;
    tabB.setDraft("env1:d1", "new-from-tabB");
    tabB.setDraft("env1:d2", null);
    expect(tabB.controller.flush()).toEqual({ ok: true });
    const writesAfterTabB = control.writes;

    clock = 1_250;
    expect(tabA.controller.flush()).toEqual({ ok: true });

    const saved = JSON.parse(map.get("test:composer-drafts:v1")!) as {
      version: number;
      state: MiniPersistedState;
    };
    expect(saved.version).toBe(9);
    expect(saved.state.draftsByThreadKey["env1:d1"]).toEqual({ prompt: "new-from-tabB" });
    expect(saved.state.draftsByThreadKey["env1:d2"]).toBeUndefined();
    expect(tabA.getState().draftsByThreadKey["env1:d1"]).toEqual({ prompt: "new-from-tabB" });
    expect(tabA.getState().draftsByThreadKey["env1:d2"]).toBeUndefined();
    expect(control.writes).toBe(writesAfterTabB);

    tabA.controller.dispose();
    tabB.controller.dispose();
  });

  it("merges concurrent edits from two tabs hydrating the same legacy v8 payload without loss", () => {
    let clock = 1_000;
    const { storage, map } = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 8,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: {
            "env1:d1": { prompt: "shared-1" },
            "env1:d2": { prompt: "shared-2" },
            "env1:d3": { prompt: "shared-3" },
          },
        },
      }),
    });

    const tabA = createMiniController({ storage, getNow: () => clock });
    const tabB = createMiniController({ storage, getNow: () => clock });

    clock = 1_050;
    tabA.setDraft("env1:d1", "older-from-A");
    tabA.setDraft("env1:d3", null);

    clock = 1_100;
    tabB.setDraft("env1:d1", "newer-from-B");
    tabB.setDraft("env1:d2", "edited-by-B");
    expect(tabB.controller.flush()).toEqual({ ok: true });

    clock = 1_200;
    expect(tabA.controller.flush()).toEqual({ ok: true });

    const saved = JSON.parse(map.get("test:composer-drafts:v1")!) as {
      version: number;
      state: MiniPersistedState;
    };
    expect(saved.version).toBe(9);
    expect(saved.state.draftsByThreadKey).toEqual({
      "env1:d1": { prompt: "newer-from-B" },
      "env1:d2": { prompt: "edited-by-B" },
    });
    expect(tabA.getState().draftsByThreadKey).toEqual({
      "env1:d1": { prompt: "newer-from-B" },
      "env1:d2": { prompt: "edited-by-B" },
    });

    tabA.controller.dispose();
    tabB.controller.dispose();
  });

  it("blocks remote entries for a locally revoked environment during handleStorageEvent after failed revocation", () => {
    let clock = 1_000;
    const { storage, map, control } = createFakeStorage();

    const seed = createMiniController({ storage, getNow: () => clock });
    seed.setDraft("env1:t1", "initial-env1");
    seed.setDraft("env2:t2", "initial-env2");
    seed.setDraftThread("draft-env2", { environmentId: "env2" });
    seed.setLogicalProject("shared-repo", "draft-env2");
    expect(seed.controller.flush()).toEqual({ ok: true });
    seed.controller.dispose();

    const tabA = createMiniController({ storage, getNow: () => clock });
    const tabB = createMiniController({ storage, getNow: () => clock });

    // Tab A revokes env1, but writing to storage fails (quota).
    clock = 2_000;
    control.failWrite = new DOMException("Quota exceeded", "QuotaExceededError");
    expect(tabA.revokeEnvironment("env1")).toEqual({ ok: false, reason: "failed" });
    expect(tabA.getState().draftsByThreadKey["env1:t1"]).toBeUndefined();
    expect(tabA.controller.getStatus()).toEqual({
      durable: true,
      pending: true,
      failed: true,
    });

    // Tab B had earlier pre-revocation edits for env1 (plus a DraftId session and cross-env logical mapping)
    // and an unrelated env2 draft, and succeeds in writing.
    control.failWrite = null;
    clock = 1_800;
    tabB.setDraft("env1:t-remote", "secret from revoked env1");
    tabB.setDraftThread("draft-remote-env1", { environmentId: "env1" });
    tabB.setDraft("draft-remote-env1", "remote draft session prompt");
    tabB.setLogicalProject("shared-repo", "draft-remote-env1");
    tabB.setLogicalProject("remote-only-repo", "draft-remote-env1");
    tabB.setDraft("env2:t3", "remote env2 update");
    expect(tabB.controller.flush()).toEqual({ ok: true });

    // Storage event reaches Tab A while Tab A's revocation of env1 is still pending/unflushed.
    tabA.controller.handleStorageEvent({ key: "test:composer-drafts:v1" });

    // Revoked env1 entries must NOT be re-inserted locally, and shared-repo must keep its env2 draft.
    expect(tabA.getState().draftsByThreadKey["env1:t1"]).toBeUndefined();
    expect(tabA.getState().draftsByThreadKey["env1:t-remote"]).toBeUndefined();
    expect(tabA.getState().draftsByThreadKey["draft-remote-env1"]).toBeUndefined();
    expect(tabA.getState().draftThreadsByThreadKey["draft-remote-env1"]).toBeUndefined();
    expect(
      tabA.getState().logicalProjectDraftThreadKeyByLogicalProjectKey["remote-only-repo"],
    ).toBeUndefined();
    expect(tabA.getState().logicalProjectDraftThreadKeyByLogicalProjectKey["shared-repo"]).toBe(
      "draft-env2",
    );
    // Unrelated env2 draft from Tab B still syncs live.
    expect(tabA.getState().draftsByThreadKey["env2:t3"]).toEqual({ prompt: "remote env2 update" });

    // Once storage recovers and Tab A flushes, stale env1 entries are wiped from storage.
    clock = 2_100;
    expect(tabA.controller.flush()).toEqual({ ok: true });
    const saved = JSON.parse(map.get("test:composer-drafts:v1")!) as {
      state: MiniPersistedState;
      meta?: { clearedEnvironments?: Record<string, { rev: number; ts: number }> };
    };
    expect(saved.state.draftsByThreadKey["env1:t1"]).toBeUndefined();
    expect(saved.state.draftsByThreadKey["env1:t-remote"]).toBeUndefined();
    expect(saved.state.draftsByThreadKey["draft-remote-env1"]).toBeUndefined();
    expect(saved.state.draftThreadsByThreadKey["draft-remote-env1"]).toBeUndefined();
    expect(
      saved.state.logicalProjectDraftThreadKeyByLogicalProjectKey["remote-only-repo"],
    ).toBeUndefined();
    expect(saved.state.logicalProjectDraftThreadKeyByLogicalProjectKey["shared-repo"]).toBe(
      "draft-env2",
    );
    expect(saved.state.draftsByThreadKey["env2:t3"]).toEqual({ prompt: "remote env2 update" });
    expect(saved.meta?.clearedEnvironments?.env1?.ts).toBe(2_000);

    tabA.controller.dispose();
    tabB.controller.dispose();
  });

  it("cleans up stored draft and logical-project orphans when stored draftThreads is tombstoned or removed", () => {
    let clock = 1_000;
    const { storage, map } = createFakeStorage();

    // Case 1: Stored state contains a draftThreads tombstone alongside orphaned draft prompt and logical mapping.
    // Even when the flushing tab's own local edit loses (acceptedAnyLocal === false), cascade must clean storage & memory.
    map.set(
      "test:composer-drafts:v1",
      JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftThreadsByThreadKey: { "draft-1": { environmentId: "env1" } },
          draftsByThreadKey: { "draft-1": { prompt: "orphan prompt" } },
          logicalProjectDraftThreadKeyByLogicalProjectKey: { "proj-1": "draft-1" },
        },
        meta: {
          revision: 1,
          writerId: "seed",
          draftThreads: { "draft-1": { rev: 1, ts: 1_000 } },
          drafts: { "draft-1": { rev: 1, ts: 1_000 } },
          logicalProjects: { "proj-1": { rev: 1, ts: 1_000 } },
        },
      }),
    );

    const tab = createMiniController({ storage, getNow: () => clock });
    clock = 1_050;
    tab.setDraftThread("draft-1", { environmentId: "env1" }); // local edit that will lose to tombstone

    // External writer tombstoned draft-1 in draftThreads at rev 2, leaving orphaned draft prompt & logical mapping in storage.
    map.set(
      "test:composer-drafts:v1",
      JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftThreadsByThreadKey: {},
          draftsByThreadKey: { "draft-1": { prompt: "orphan prompt" } },
          logicalProjectDraftThreadKeyByLogicalProjectKey: { "proj-1": "draft-1" },
        },
        meta: {
          revision: 2,
          writerId: "external",
          draftThreads: { "draft-1": { rev: 2, ts: 1_100, deleted: true } },
          drafts: { "draft-1": { rev: 1, ts: 1_000 } },
          logicalProjects: { "proj-1": { rev: 1, ts: 1_000 } },
        },
      }),
    );

    clock = 1_200;
    expect(tab.controller.flush()).toEqual({ ok: true });
    expect(tab.getState().draftThreadsByThreadKey["draft-1"]).toBeUndefined();
    expect(tab.getState().draftsByThreadKey["draft-1"]).toBeUndefined();
    expect(
      tab.getState().logicalProjectDraftThreadKeyByLogicalProjectKey["proj-1"],
    ).toBeUndefined();

    const cleaned = JSON.parse(map.get("test:composer-drafts:v1")!) as {
      state: MiniPersistedState;
    };
    expect(cleaned.state.draftThreadsByThreadKey["draft-1"]).toBeUndefined();
    expect(cleaned.state.draftsByThreadKey["draft-1"]).toBeUndefined();
    expect(cleaned.state.logicalProjectDraftThreadKeyByLogicalProjectKey["proj-1"]).toBeUndefined();
    tab.controller.dispose();

    // Case 2: handleStorageEvent when knownRev already >= tombstone rev must NOT re-insert pre-tombstone stored orphan,
    // while still preserving a strictly post-tombstone follow-up draft on the same thread key.
    const s2 = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftThreadsByThreadKey: {},
          draftsByThreadKey: {},
        },
        meta: {
          revision: 2,
          writerId: "external",
          draftThreads: {
            "draft-orphan": { rev: 2, ts: 1_100, deleted: true },
            "env1:promoted": { rev: 2, ts: 1_100, deleted: true },
          },
        },
      }),
    });
    const tab2 = createMiniController({ storage: s2.storage, getNow: () => clock });
    s2.map.set(
      "test:composer-drafts:v1",
      JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftThreadsByThreadKey: {},
          draftsByThreadKey: {
            "draft-orphan": { prompt: "stale pre-tombstone orphan" },
            "env1:promoted": { prompt: "post-tombstone follow-up" },
          },
        },
        meta: {
          revision: 3,
          writerId: "external",
          draftThreads: {
            "draft-orphan": { rev: 2, ts: 1_100, deleted: true },
            "env1:promoted": { rev: 2, ts: 1_100, deleted: true },
          },
          drafts: {
            "draft-orphan": { rev: 1, ts: 1_000 },
            "env1:promoted": { rev: 3, ts: 1_300 },
          },
        },
      }),
    );
    tab2.controller.handleStorageEvent({ key: "test:composer-drafts:v1" });
    expect(tab2.getState().draftsByThreadKey["draft-orphan"]).toBeUndefined();
    expect(tab2.getState().draftsByThreadKey["env1:promoted"]).toEqual({
      prompt: "post-tombstone follow-up",
    });
    tab2.controller.dispose();

    // Case 3: Stale local logicalProject pointing at tombstoned draft-1 must restore live stored draft-2 instead of wiping proj-1.
    const s3 = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftThreadsByThreadKey: { "draft-1": { environmentId: "env1" } },
          logicalProjectDraftThreadKeyByLogicalProjectKey: { "proj-1": "draft-1" },
        },
        meta: {
          revision: 1,
          writerId: "seed",
          draftThreads: { "draft-1": { rev: 1, ts: 1_000 } },
          logicalProjects: { "proj-1": { rev: 1, ts: 1_000 } },
        },
      }),
    });
    clock = 1_200;
    const tab3 = createMiniController({ storage: s3.storage, getNow: () => clock });
    // Tab 3 dirties proj-1 back to draft-1 with a newer local timestamp (e.g. clock skew).
    tab3.setLogicalProject("proj-1", null);
    clock = 1_250;
    tab3.setLogicalProject("proj-1", "draft-1");

    // Storage already tombstoned draft-1 and created live draft-2 for proj-1.
    s3.map.set(
      "test:composer-drafts:v1",
      JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftThreadsByThreadKey: { "draft-2": { environmentId: "env1" } },
          logicalProjectDraftThreadKeyByLogicalProjectKey: { "proj-1": "draft-2" },
        },
        meta: {
          revision: 2,
          writerId: "other",
          draftThreads: {
            "draft-1": { rev: 2, ts: 1_100, deleted: true },
            "draft-2": { rev: 2, ts: 1_100 },
          },
          logicalProjects: { "proj-1": { rev: 2, ts: 1_100 } },
        },
      }),
    );

    expect(tab3.controller.flush()).toEqual({ ok: true });
    expect(tab3.getState().logicalProjectDraftThreadKeyByLogicalProjectKey["proj-1"]).toBe(
      "draft-2",
    );
    const saved3 = JSON.parse(s3.map.get("test:composer-drafts:v1")!) as {
      state: MiniPersistedState;
    };
    expect(saved3.state.logicalProjectDraftThreadKeyByLogicalProjectKey["proj-1"]).toBe("draft-2");
    tab3.controller.dispose();
  });

  it("handles legacy v1..v8 hydration across normalization, quota failure, sibling storage events, and env revocation", () => {
    for (let legacyVersion = 1; legacyVersion <= 8; legacyVersion += 1) {
      let clock = 10_000 + legacyVersion * 1_000;
      const initialRaw = JSON.stringify({
        version: legacyVersion,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: {
            "env1:d1": { prompt: `v${legacyVersion}-delete` },
            "env1:d2": { prompt: `v${legacyVersion}-keep` },
          },
          draftThreadsByThreadKey: { "draft-legacy": { environmentId: "env2" } },
          logicalProjectDraftThreadKeyByLogicalProjectKey: { "repo-legacy": "draft-legacy" },
          stickyModelSelectionByProvider: { codex: "gpt-5.4" },
          stickyActiveProvider: "codex",
        },
      });
      const { storage, map, control } = createFakeStorage({
        "test:composer-drafts:v1": initialRaw,
      });

      const tab = createMiniController({
        storage,
        getNow: () => clock,
        normalizeHydratedDraft: (draft) => ({
          prompt: draft.prompt.endsWith(" [ref]") ? draft.prompt : `${draft.prompt} [ref]`,
        }),
      });

      // Simulated quota failure on initial v1..v8 -> v9 upgrade keeps forceWrite armed.
      control.failWrite = new DOMException("Quota exceeded", "QuotaExceededError");
      expect(tab.controller.flush()).toEqual({ ok: false, reason: "failed" });
      expect(tab.controller.getStatus()).toEqual({
        durable: true,
        pending: true,
        failed: true,
      });
      expect(map.get("test:composer-drafts:v1")).toBe(initialRaw);

      // User deletes d1 and clears stickyActiveProvider within recovery, then quota clears.
      clock += 50;
      tab.setDraft("env1:d1", null);
      tab.setStickyActiveProvider(null);
      control.failWrite = null;
      expect(tab.controller.flush()).toEqual({ ok: true });

      const saved = JSON.parse(map.get("test:composer-drafts:v1")!) as {
        version: number;
        state: MiniPersistedState;
        meta?: {
          drafts?: Record<string, { deleted?: true }>;
          stickyActiveProvider?: { deleted?: true };
        };
      };
      expect(saved.version).toBe(9);
      expect(saved.state.draftsByThreadKey["env1:d1"]).toBeUndefined();
      expect(saved.state.draftsByThreadKey["env1:d2"]).toEqual({
        prompt: `v${legacyVersion}-keep [ref]`,
      });
      expect(saved.state.stickyActiveProvider).toBeNull();
      expect(saved.meta?.drafts?.["env1:d1"]?.deleted).toBe(true);
      expect(saved.meta?.stickyActiveProvider?.deleted).toBe(true);

      // Two consecutive fresh reloads agree on upgraded state.
      for (let reload = 0; reload < 2; reload += 1) {
        const reloaded = createMiniController({ storage, getNow: () => clock });
        expect(reloaded.getState().draftsByThreadKey["env1:d1"]).toBeUndefined();
        expect(reloaded.getState().draftsByThreadKey["env1:d2"]).toEqual({
          prompt: `v${legacyVersion}-keep [ref]`,
        });
        expect(reloaded.getState().stickyActiveProvider).toBeNull();
        reloaded.controller.dispose();
      }
      tab.controller.dispose();
    }

    // Sibling v8 storage event before flush preserves forced migration and merges sibling draft.
    let clock = 20_000;
    const legacyRace = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 8,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: { "env1:d1": { prompt: "from-v8-initial" } },
        },
      }),
    });
    const tabLegacy = createMiniController({ storage: legacyRace.storage, getNow: () => clock });
    legacyRace.map.set(
      "test:composer-drafts:v1",
      JSON.stringify({
        version: 8,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: {
            "env1:d1": { prompt: "from-v8-initial" },
            "env1:d-sibling": { prompt: "added-by-v8-sibling" },
          },
        },
      }),
    );
    tabLegacy.controller.handleStorageEvent({ key: "test:composer-drafts:v1" });
    expect(tabLegacy.getState().draftsByThreadKey["env1:d-sibling"]).toEqual({
      prompt: "added-by-v8-sibling",
    });
    expect(tabLegacy.controller.flush()).toEqual({ ok: true });
    const upgradedAfterSibling = JSON.parse(legacyRace.map.get("test:composer-drafts:v1")!) as {
      version: number;
      state: MiniPersistedState;
    };
    expect(upgradedAfterSibling.version).toBe(9);
    expect(upgradedAfterSibling.state.draftsByThreadKey["env1:d-sibling"]).toEqual({
      prompt: "added-by-v8-sibling",
    });
    tabLegacy.controller.dispose();

    // Sibling v9 storage event arriving at an untouched v8 tab cancels pending forced migration cleanly.
    const v9UpgradeEvent = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 8,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: { "env1:d1": { prompt: "old" }, "env1:d2": { prompt: "remove" } },
        },
      }),
    });
    const tabWaiting = createMiniController({
      storage: v9UpgradeEvent.storage,
      getNow: () => clock,
    });
    const tabUpgrader = createMiniController({
      storage: v9UpgradeEvent.storage,
      getNow: () => clock,
    });
    expect(tabUpgrader.controller.flush()).toEqual({ ok: true });
    clock += 50;
    tabUpgrader.setDraft("env1:d1", "upgraded-edit");
    tabUpgrader.setDraft("env1:d2", null);
    expect(tabUpgrader.controller.flush()).toEqual({ ok: true });
    const writesBeforeEvent = v9UpgradeEvent.control.writes;

    tabWaiting.controller.handleStorageEvent({ key: "test:composer-drafts:v1" });
    expect(tabWaiting.getState().draftsByThreadKey).toEqual({
      "env1:d1": { prompt: "upgraded-edit" },
    });
    expect(tabWaiting.controller.getStatus()).toEqual({
      durable: true,
      pending: false,
      failed: false,
    });
    expect(tabWaiting.controller.flush()).toEqual({ ok: true });
    expect(v9UpgradeEvent.control.writes).toBe(writesBeforeEvent);
    tabWaiting.controller.dispose();
    tabUpgrader.controller.dispose();

    // Environment revocation within 300ms of v8 hydration persists clearedEnvironments and tombstones in v9.
    const v8Revoke = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 8,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: {
            "env1:d1": { prompt: "revoked-env" },
            "env2:d2": { prompt: "survives" },
          },
        },
      }),
    });
    clock = 30_000;
    const tabRevoke = createMiniController({ storage: v8Revoke.storage, getNow: () => clock });
    clock = 30_050;
    expect(tabRevoke.revokeEnvironment("env1")).toEqual({ ok: true });
    const savedRevoke = JSON.parse(v8Revoke.map.get("test:composer-drafts:v1")!) as {
      version: number;
      state: MiniPersistedState;
      meta?: {
        clearedEnvironments?: Record<string, { rev: number; ts: number }>;
        drafts?: Record<string, { deleted?: true }>;
      };
    };
    expect(savedRevoke.version).toBe(9);
    expect(savedRevoke.state.draftsByThreadKey).toEqual({
      "env2:d2": { prompt: "survives" },
    });
    expect(savedRevoke.meta?.clearedEnvironments?.env1?.ts).toBe(30_050);
    expect(savedRevoke.meta?.drafts?.["env1:d1"]?.deleted).toBe(true);
    tabRevoke.controller.dispose();
  });

  it("handles revocation edge cases during handleStorageEvent: same-ms, clock-skew baseRev, meta-less, post-repair, and sibling-covered revocation", () => {
    let clock = 1_000;
    const { storage, map, control } = createFakeStorage();

    const seed = createMiniController({ storage, getNow: () => clock });
    seed.setDraft("env1:existing", "seed-env1");
    seed.setDraft("env1:deleted-early", "seed-early");
    expect(seed.controller.flush()).toEqual({ ok: true });
    seed.controller.dispose();

    const tabA = createMiniController({ storage, getNow: () => clock });

    // Local delete at ts=1900 followed by failed revocation at ts=2000.
    clock = 1_900;
    tabA.setDraft("env1:deleted-early", null);
    clock = 2_000;
    control.failWrite = new DOMException("Quota exceeded", "QuotaExceededError");
    expect(tabA.revokeEnvironment("env1")).toEqual({ ok: false, reason: "failed" });
    control.failWrite = null;

    // Mix blocked (pre-baseRev clock skew, same-ms, pre-revocation remote edit) with post-repair accepted entry.
    map.set(
      "test:composer-drafts:v1",
      JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: {
            "env1:skewed-old-rev": { prompt: "blocked-by-baseRev" },
            "env1:same-ms": { prompt: "blocked-by-same-ms" },
            "env1:deleted-early": { prompt: "blocked-by-revocation-override" },
            "env1:after-repair": { prompt: "accepted-post-repair" },
          },
        },
        meta: {
          revision: 2,
          writerId: "remote",
          drafts: {
            "env1:skewed-old-rev": { rev: 1, ts: 9_999 },
            "env1:same-ms": { rev: 2, ts: 2_000 },
            "env1:deleted-early": { rev: 2, ts: 1_950 },
            "env1:after-repair": { rev: 2, ts: 2_500 },
          },
        },
      }),
    );

    tabA.controller.handleStorageEvent({ key: "test:composer-drafts:v1" });
    expect(tabA.getState().draftsByThreadKey["env1:skewed-old-rev"]).toBeUndefined();
    expect(tabA.getState().draftsByThreadKey["env1:same-ms"]).toBeUndefined();
    expect(tabA.getState().draftsByThreadKey["env1:deleted-early"]).toBeUndefined();
    expect(tabA.getState().draftsByThreadKey["env1:after-repair"]).toEqual({
      prompt: "accepted-post-repair",
    });

    // Older v9 meta-less payload for revoked env1 must also be blocked.
    map.set(
      "test:composer-drafts:v1",
      JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftsByThreadKey: {
            "env1:no-meta": { prompt: "blocked-no-meta" },
          },
        },
      }),
    );
    tabA.controller.handleStorageEvent({ key: "test:composer-drafts:v1" });
    expect(tabA.getState().draftsByThreadKey["env1:no-meta"]).toBeUndefined();

    // Flush wipes blocked no-meta entry and records clearedEnvironments.
    clock = 2_600;
    expect(tabA.controller.flush()).toEqual({ ok: true });
    const afterFlush = JSON.parse(map.get("test:composer-drafts:v1")!) as {
      state: MiniPersistedState;
      meta?: { clearedEnvironments?: Record<string, { ts: number }> };
    };
    expect(afterFlush.state.draftsByThreadKey["env1:no-meta"]).toBeUndefined();
    expect(afterFlush.meta?.clearedEnvironments?.env1?.ts).toBe(2_000);
    tabA.controller.dispose();

    // If a sibling tab successfully revokes the same environment at ts >= localClear.ts with no blocked leftovers,
    // handleStorageEvent clears the pending failed revocation cleanly.
    const covered = createFakeStorage();
    clock = 5_000;
    const tabPending = createMiniController({ storage: covered.storage, getNow: () => clock });
    covered.control.failWrite = new DOMException("Quota exceeded", "QuotaExceededError");
    expect(tabPending.revokeEnvironment("env1")).toEqual({ ok: false, reason: "failed" });
    covered.control.failWrite = null;

    covered.map.set(
      "test:composer-drafts:v1",
      JSON.stringify({
        version: 9,
        state: EMPTY_MINI_STATE,
        meta: {
          revision: 2,
          writerId: "sibling",
          clearedEnvironments: { env1: { rev: 2, ts: 5_100 } },
        },
      }),
    );
    tabPending.controller.handleStorageEvent({ key: "test:composer-drafts:v1" });
    expect(tabPending.controller.getStatus()).toEqual({
      durable: true,
      pending: false,
      failed: false,
    });
    tabPending.controller.dispose();
  });

  it("handles meta-less draftThreads removal, post-tombstone draft restoration, and revocation-driven DraftId cascade during handleStorageEvent", () => {
    let clock = 1_000;

    // 1. Older v9 writer without meta deletes draft-1 while tabA typed a new orphan prompt into draft-1.
    const noMetaStorage = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftThreadsByThreadKey: { "draft-1": { environmentId: "env1" } },
          logicalProjectDraftThreadKeyByLogicalProjectKey: { "repo-1": "draft-1" },
        },
      }),
    });
    const tabNoMeta = createMiniController({ storage: noMetaStorage.storage, getNow: () => clock });
    clock = 1_050;
    tabNoMeta.setDraft("draft-1", "orphan-before-delete");
    noMetaStorage.map.set(
      "test:composer-drafts:v1",
      JSON.stringify({ version: 9, state: EMPTY_MINI_STATE }),
    );
    expect(tabNoMeta.controller.flush()).toEqual({ ok: true });
    expect(tabNoMeta.getState().draftThreadsByThreadKey["draft-1"]).toBeUndefined();
    expect(tabNoMeta.getState().draftsByThreadKey["draft-1"]).toBeUndefined();
    expect(
      tabNoMeta.getState().logicalProjectDraftThreadKeyByLogicalProjectKey["repo-1"],
    ).toBeUndefined();
    const savedNoMeta = JSON.parse(noMetaStorage.map.get("test:composer-drafts:v1")!) as {
      state: MiniPersistedState;
    };
    expect(savedNoMeta.state.draftsByThreadKey["draft-1"]).toBeUndefined();
    tabNoMeta.controller.dispose();

    // 2. Stale local edit to a promoted key restores strictly post-tombstone stored follow-up draft instead of deleting it.
    const promotedStorage = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftThreadsByThreadKey: { "env1:t1": { environmentId: "env1" } },
          draftsByThreadKey: { "env1:t1": { prompt: "initial draft" } },
        },
        meta: {
          revision: 1,
          writerId: "seed",
          draftThreads: { "env1:t1": { rev: 1, ts: 1_000 } },
          drafts: { "env1:t1": { rev: 1, ts: 1_000 } },
        },
      }),
    });
    const tabStale = createMiniController({
      storage: promotedStorage.storage,
      getNow: () => clock,
    });
    clock = 1_500; // clock skewed ahead so local edit initially beats stored ts before cascade
    tabStale.setDraft("env1:t1", "stale-pre-promotion-edit");
    promotedStorage.map.set(
      "test:composer-drafts:v1",
      JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftThreadsByThreadKey: {},
          draftsByThreadKey: { "env1:t1": { prompt: "post-promotion follow-up" } },
        },
        meta: {
          revision: 3,
          writerId: "fresh",
          draftThreads: { "env1:t1": { rev: 2, ts: 1_100, deleted: true } },
          drafts: { "env1:t1": { rev: 3, ts: 1_200 } },
        },
      }),
    );
    expect(tabStale.controller.flush()).toEqual({ ok: true });
    expect(tabStale.getState().draftsByThreadKey["env1:t1"]).toEqual({
      prompt: "post-promotion follow-up",
    });
    const savedPromoted = JSON.parse(promotedStorage.map.get("test:composer-drafts:v1")!) as {
      state: MiniPersistedState;
    };
    expect(savedPromoted.state.draftsByThreadKey["env1:t1"]).toEqual({
      prompt: "post-promotion follow-up",
    });
    tabStale.controller.dispose();

    // 3. handleStorageEvent receiving stored clearedEnvironments cascades a locally-created DraftId session
    // and its non-scoped logicalProject pointer even when storedState never knew about that DraftId.
    const localDraftRevoke = createFakeStorage();
    clock = 2_000;
    const tabLocalDraft = createMiniController({
      storage: localDraftRevoke.storage,
      getNow: () => clock,
    });
    tabLocalDraft.setDraftThread("draft-unsynced", { environmentId: "env1" });
    tabLocalDraft.setDraft("draft-unsynced", "unsynced secret");
    tabLocalDraft.setLogicalProject("non-scoped-repo", "draft-unsynced");

    localDraftRevoke.map.set(
      "test:composer-drafts:v1",
      JSON.stringify({
        version: 9,
        state: EMPTY_MINI_STATE,
        meta: {
          revision: 2,
          writerId: "revoker",
          clearedEnvironments: { env1: { rev: 2, ts: 2_100 } },
        },
      }),
    );
    tabLocalDraft.controller.handleStorageEvent({ key: "test:composer-drafts:v1" });
    expect(tabLocalDraft.getState().draftThreadsByThreadKey["draft-unsynced"]).toBeUndefined();
    expect(tabLocalDraft.getState().draftsByThreadKey["draft-unsynced"]).toBeUndefined();
    expect(
      tabLocalDraft.getState().logicalProjectDraftThreadKeyByLogicalProjectKey["non-scoped-repo"],
    ).toBeUndefined();
    tabLocalDraft.controller.dispose();

    // 4. Stale local logicalProject pointing to tombstoned draft-1 must NOT restore a stored replacement
    // belonging to a locally revoked environment during handleStorageEvent or flush.
    const crossRevoke = createFakeStorage({
      "test:composer-drafts:v1": JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftThreadsByThreadKey: { "draft-1": { environmentId: "env2" } },
          logicalProjectDraftThreadKeyByLogicalProjectKey: { "repo-x": "draft-1" },
        },
        meta: {
          revision: 1,
          writerId: "seed",
          draftThreads: { "draft-1": { rev: 1, ts: 1_000 } },
          logicalProjects: { "repo-x": { rev: 1, ts: 1_000 } },
        },
      }),
    });
    clock = 3_000;
    const tabCross = createMiniController({ storage: crossRevoke.storage, getNow: () => clock });
    crossRevoke.control.failWrite = new DOMException("Quota exceeded", "QuotaExceededError");
    expect(tabCross.revokeEnvironment("env1")).toEqual({ ok: false, reason: "failed" });
    crossRevoke.control.failWrite = null;
    clock = 3_050;
    tabCross.setLogicalProject("repo-x", null);
    tabCross.setLogicalProject("repo-x", "draft-1");

    crossRevoke.map.set(
      "test:composer-drafts:v1",
      JSON.stringify({
        version: 9,
        state: {
          ...EMPTY_MINI_STATE,
          draftThreadsByThreadKey: { "draft-env1": { environmentId: "env1" } },
          logicalProjectDraftThreadKeyByLogicalProjectKey: { "repo-x": "draft-env1" },
        },
        meta: {
          revision: 2,
          writerId: "other",
          draftThreads: {
            "draft-1": { rev: 2, ts: 2_900, deleted: true },
            "draft-env1": { rev: 2, ts: 2_900 },
          },
          logicalProjects: { "repo-x": { rev: 2, ts: 2_900 } },
        },
      }),
    );

    tabCross.controller.handleStorageEvent({ key: "test:composer-drafts:v1" });
    expect(
      tabCross.getState().logicalProjectDraftThreadKeyByLogicalProjectKey["repo-x"],
    ).toBeUndefined();
    expect(tabCross.controller.flush()).toEqual({ ok: true });
    const savedCross = JSON.parse(crossRevoke.map.get("test:composer-drafts:v1")!) as {
      state: MiniPersistedState;
    };
    expect(
      savedCross.state.logicalProjectDraftThreadKeyByLogicalProjectKey["repo-x"],
    ).toBeUndefined();
    tabCross.controller.dispose();
  });

  it("maintains persistence invariants across 100 deterministic multi-tab synthetic rounds with legacy upgrades, revocations, tombstones, and quota faults", () => {
    let seed = 0x52e0_1234;
    const nextInt = (max: number) => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed % max;
    };

    const envs = ["envA", "envB", "envC"] as const;
    const threads = ["t1", "t2", "t3", "t4"] as const;
    const repos = ["repo1", "repo2"] as const;

    for (let round = 0; round < 100; round += 1) {
      let clock = 100_000 + round * 10_000;
      const startLegacy = round % 3 === 0;
      const initialVersion = startLegacy ? (round % 8) + 1 : 9;
      const initialDrafts: Record<string, MiniDraft> = {};
      const initialThreads: Record<string, MiniDraftThread> = {};
      const initialLogical: Record<string, string> = {};

      for (let i = 0; i < 3; i += 1) {
        const env = envs[i]!;
        initialDrafts[`${env}:t1`] = { prompt: `r${round}-${env}-init` };
        const draftId = `draft-init-${round}-${i}`;
        initialThreads[draftId] = { environmentId: env };
        initialDrafts[draftId] = { prompt: `r${round}-draft-${i}` };
        if (i < repos.length) {
          initialLogical[repos[i]!] = draftId;
        }
      }

      const { storage, map, control } = createFakeStorage({
        "test:composer-drafts:v1": JSON.stringify({
          version: initialVersion,
          state: {
            ...EMPTY_MINI_STATE,
            draftsByThreadKey: initialDrafts,
            draftThreadsByThreadKey: initialThreads,
            logicalProjectDraftThreadKeyByLogicalProjectKey: initialLogical,
          },
        }),
      });

      const tabs = [
        createMiniController({ storage, getNow: () => clock }),
        createMiniController({ storage, getNow: () => clock }),
        createMiniController({ storage, getNow: () => clock }),
      ];

      let nextDraftSeq = 0;
      const revokedAtByEnv = new Map<string, number>();
      const latestWriteAtByEnv = new Map<string, number>();

      for (let step = 0; step < 18; step += 1) {
        clock += 5 + nextInt(40);
        const tabIdx = nextInt(tabs.length);
        const tab = tabs[tabIdx]!;
        const op = nextInt(8);

        if (op === 0 || op === 1) {
          const env = envs[nextInt(envs.length)]!;
          const thread = threads[nextInt(threads.length)]!;
          const key = `${env}:${thread}`;
          if (nextInt(3) === 0) {
            tab.setDraft(key, null);
          } else {
            tab.setDraft(key, `r${round}-s${step}-tab${tabIdx}`);
            latestWriteAtByEnv.set(env, clock);
          }
        } else if (op === 2) {
          const env = envs[nextInt(envs.length)]!;
          const draftId = `draft-${round}-${nextDraftSeq++}`;
          tab.setDraftThread(draftId, { environmentId: env });
          tab.setDraft(draftId, `session-${step}`);
          tab.setLogicalProject(repos[nextInt(repos.length)]!, draftId);
          latestWriteAtByEnv.set(env, clock);
        } else if (op === 3) {
          const existingDraftIds = Object.keys(tab.getState().draftThreadsByThreadKey);
          if (existingDraftIds.length > 0) {
            const victim = existingDraftIds[nextInt(existingDraftIds.length)]!;
            tab.setDraftThread(victim, null);
            tab.setDraft(victim, null);
            for (const [rk, mapped] of Object.entries(
              tab.getState().logicalProjectDraftThreadKeyByLogicalProjectKey,
            )) {
              if (mapped === victim) tab.setLogicalProject(rk, null);
            }
          }
        } else if (op === 4) {
          const env = envs[nextInt(envs.length)]!;
          const injectQuotaFail = nextInt(2) === 0;
          if (injectQuotaFail) {
            control.failWrite = new DOMException("Quota exceeded", "QuotaExceededError");
          }
          tab.revokeEnvironment(env);
          control.failWrite = null;
          revokedAtByEnv.set(env, Math.max(revokedAtByEnv.get(env) ?? -1, clock));
        } else if (op === 5) {
          const injectQuotaFail = nextInt(5) === 0;
          if (injectQuotaFail) {
            control.failWrite = new DOMException("Quota exceeded", "QuotaExceededError");
          }
          tab.controller.flush();
          control.failWrite = null;
        } else if (op === 6) {
          tab.controller.handleStorageEvent({ key: "test:composer-drafts:v1" });
        } else {
          const provider = nextInt(2) === 0 ? "codex" : "claude";
          tab.setStickyModel(provider, nextInt(3) === 0 ? null : `model-${step}`);
          tab.setStickyActiveProvider(nextInt(3) === 0 ? null : provider);
        }
      }

      // Final convergence flush across all tabs with storage healthy.
      control.failWrite = null;
      for (const tab of tabs) {
        expect(tab.controller.flush()).toEqual({ ok: true });
      }
      for (const tab of tabs) {
        tab.controller.handleStorageEvent({ key: "test:composer-drafts:v1" });
      }

      const rawFinal = map.get("test:composer-drafts:v1");
      expect(rawFinal).toBeDefined();
      const parsedFinal = JSON.parse(rawFinal!) as {
        version: number;
        state: MiniPersistedState;
        meta?: {
          drafts?: Record<string, { rev: number; ts: number; deleted?: true }>;
          draftThreads?: Record<string, { rev: number; ts: number; deleted?: true }>;
          logicalProjects?: Record<string, { rev: number; ts: number; deleted?: true }>;
          clearedEnvironments?: Record<string, { rev: number; ts: number }>;
        };
      };

      expect(parsedFinal.version).toBe(9);

      // Invariant 1: No logical project mapping points at a tombstoned draftThread.
      const tombstonedDraftIds = new Set(
        Object.entries(parsedFinal.meta?.draftThreads ?? {})
          .filter(
            ([id, entry]) =>
              entry.deleted === true && parsedFinal.state.draftThreadsByThreadKey[id] === undefined,
          )
          .map(([id]) => id),
      );
      for (const mappedDraftId of Object.values(
        parsedFinal.state.logicalProjectDraftThreadKeyByLogicalProjectKey,
      )) {
        expect(tombstonedDraftIds.has(mappedDraftId)).toBe(false);
      }

      // Invariant 2: No pre-tombstone orphan draft remains for any tombstoned draftThread.
      for (const deadId of tombstonedDraftIds) {
        if (parsedFinal.state.draftsByThreadKey[deadId] !== undefined) {
          const threadRev = parsedFinal.meta?.draftThreads?.[deadId]?.rev ?? 0;
          const draftRev = parsedFinal.meta?.drafts?.[deadId]?.rev ?? 0;
          expect(draftRev).toBeGreaterThan(threadRev);
        }
      }

      // Invariant 3: Environments revoked after all writes have zero resurrected drafts or sessions.
      for (const [env, revokedAt] of revokedAtByEnv) {
        const lastWriteAt = latestWriteAtByEnv.get(env) ?? -1;
        if (revokedAt >= lastWriteAt) {
          for (const key of Object.keys(parsedFinal.state.draftsByThreadKey)) {
            expect(key.startsWith(`${env}:`)).toBe(false);
          }
          for (const dt of Object.values(parsedFinal.state.draftThreadsByThreadKey)) {
            expect(dt.environmentId).not.toBe(env);
          }
        }
      }

      // Invariant 4: Tombstones and clearedEnvironments remain bounded.
      expect(Object.keys(parsedFinal.meta?.drafts ?? {}).length).toBeLessThanOrEqual(512);
      expect(Object.keys(parsedFinal.meta?.clearedEnvironments ?? {}).length).toBeLessThanOrEqual(
        128,
      );

      // Invariant 5: All live tabs and two consecutive fresh reloads agree with storage.
      for (const tab of tabs) {
        expect(tab.getState().draftsByThreadKey).toEqual(parsedFinal.state.draftsByThreadKey);
        expect(tab.getState().draftThreadsByThreadKey).toEqual(
          parsedFinal.state.draftThreadsByThreadKey,
        );
        expect(tab.getState().logicalProjectDraftThreadKeyByLogicalProjectKey).toEqual(
          parsedFinal.state.logicalProjectDraftThreadKeyByLogicalProjectKey,
        );
        tab.controller.dispose();
      }
      for (let reload = 0; reload < 2; reload += 1) {
        const fresh = createMiniController({ storage, getNow: () => clock });
        expect(fresh.getState().draftsByThreadKey).toEqual(parsedFinal.state.draftsByThreadKey);
        expect(fresh.getState().draftThreadsByThreadKey).toEqual(
          parsedFinal.state.draftThreadsByThreadKey,
        );
        expect(fresh.getState().logicalProjectDraftThreadKeyByLogicalProjectKey).toEqual(
          parsedFinal.state.logicalProjectDraftThreadKeyByLogicalProjectKey,
        );
        fresh.controller.dispose();
      }
    }
  });
});
