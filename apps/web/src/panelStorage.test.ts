import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { useDiffPanelStore } from "./diffPanelStore";
import {
  combinePanelPersistenceStatuses,
  createPanelPersistController,
  isPlainObject,
  isValidStorageKey,
  jsonValuesEqual,
  mergePersistedRecord,
  sanitizePersistedHost,
  sanitizePersistedUrl,
  type PanelPersistenceStatus,
} from "./panelStorage";
import { useRightPanelStore } from "./rightPanelStore";

const RIGHT_PANEL_STORAGE_KEY = "t3code:right-panel-state:v2";
const RIGHT_PANEL_STORAGE_VERSION = 16;
const DIFF_PANEL_STORAGE_KEY = "t3code:diff-panel-state:v1";
const DIFF_PANEL_STORAGE_VERSION = 2;

function createByteQuotaStorage(options?: { initial?: Record<string, string>; maxBytes?: number }) {
  const data = new Map<string, string>(Object.entries(options?.initial ?? {}));
  let maxBytes = options?.maxBytes;
  const storage: Storage = {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    key: (index) => [...data.keys()][index] ?? null,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      if (maxBytes !== undefined) {
        let nextTotal = key.length + value.length;
        for (const [k, v] of data.entries()) {
          if (k === key) continue;
          nextTotal += k.length + v.length;
        }
        if (nextTotal > maxBytes) {
          const error = new Error("QuotaExceededError");
          error.name = "QuotaExceededError";
          throw error;
        }
      }
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
  return {
    storage,
    data,
    setMaxBytes: (next: number | undefined) => {
      maxBytes = next;
    },
  };
}

function stubBrowserStorage(storage: Storage) {
  const windowTarget = Object.assign(new EventTarget(), { localStorage: storage });
  vi.stubGlobal("window", windowTarget);
  vi.stubGlobal("localStorage", storage);
  return windowTarget;
}

describe("panelStorage helpers", () => {
  it("strips credentials, sensitive query/hash params, and unsafe schemes from persisted URLs and hosts", () => {
    expect(
      sanitizePersistedUrl(
        "https://user:secret@github.com/acme/repo/pull/42?token=abc&tab=files&api_key=xyz#issuecomment-9",
      ),
    ).toBe("https://github.com/acme/repo/pull/42?tab=files#issuecomment-9");
    expect(
      sanitizePersistedUrl("https://github.com/acme/repo/pull/42#access_token=secret&section=diff"),
    ).toBe("https://github.com/acme/repo/pull/42#section=diff");
    expect(sanitizePersistedUrl("https://github.com/acme/repo/pull/42#access_token=secret")).toBe(
      "https://github.com/acme/repo/pull/42",
    );
    expect(sanitizePersistedUrl("javascript:alert(1)")).toBeUndefined();
    expect(sanitizePersistedUrl("blob:https://app.local/123")).toBeUndefined();
    expect(sanitizePersistedUrl("not-a-url")).toBeUndefined();

    expect(sanitizePersistedHost("alice:pw@GitHub.Example.COM")).toBe("github.example.com");
    expect(sanitizePersistedHost("github.com/bad")).toBeUndefined();
    expect(sanitizePersistedHost("   ")).toBeUndefined();
  });

  it("merges records per key while rejecting prototype keys and treating undefined values as omitted", () => {
    expect(isValidStorageKey("__proto__")).toBe(false);
    expect(isValidStorageKey("constructor")).toBe(false);
    expect(isValidStorageKey("env:t1\n")).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(jsonValuesEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);

    const merged = mergePersistedRecord(
      { keepFromOther: { v: 1 }, deletedLocally: { v: 2 }, deletedRemotely: undefined as never },
      { deletedRemotely: { v: 3 }, addedLocally: { v: 4 } },
      { deletedLocally: { v: 2 }, deletedRemotely: { v: 3 } },
    );
    expect(merged).toEqual({
      keepFromOther: { v: 1 },
      addedLocally: { v: 4 },
    });
  });

  it("combines persistence statuses using highest-severity failure priority", () => {
    const ok: PanelPersistenceStatus = {
      durable: true,
      pending: false,
      failed: false,
      incompatible: false,
      corrupt: false,
      reason: null,
    };
    const quota: PanelPersistenceStatus = { ...ok, pending: true, failed: true, reason: "quota" };
    const corrupt: PanelPersistenceStatus = {
      ...ok,
      failed: true,
      corrupt: true,
      reason: "corrupt",
    };
    const incompatible: PanelPersistenceStatus = {
      ...ok,
      failed: true,
      incompatible: true,
      reason: "incompatible",
    };
    const unavailable: PanelPersistenceStatus = {
      ...ok,
      durable: false,
      reason: "unavailable",
    };

    expect(combinePanelPersistenceStatuses(ok, ok)).toEqual(ok);
    expect(combinePanelPersistenceStatuses(ok, quota)).toEqual(quota);
    expect(combinePanelPersistenceStatuses(quota, corrupt)).toMatchObject({
      pending: true,
      failed: true,
      corrupt: true,
      reason: "corrupt",
    });
    expect(combinePanelPersistenceStatuses(corrupt, incompatible)).toMatchObject({
      failed: true,
      corrupt: true,
      incompatible: true,
      reason: "incompatible",
    });
    expect(combinePanelPersistenceStatuses(incompatible, unavailable)).toMatchObject({
      durable: false,
      failed: true,
      incompatible: true,
      reason: "unavailable",
    });
  });

  it("prunes unseen cross-tab records safely and recovers after transient SecurityError", () => {
    const data = new Map<string, string>();
    let failGet: Error | null = null;
    let failSet: Error | null = null;
    const fakeStorage: Storage = {
      get length() {
        return data.size;
      },
      clear: () => data.clear(),
      key: (i) => [...data.keys()][i] ?? null,
      getItem: (k) => {
        if (failGet) throw failGet;
        return data.get(k) ?? null;
      },
      setItem: (k, v) => {
        if (failSet) throw failSet;
        data.set(k, v);
      },
      removeItem: (k) => {
        data.delete(k);
      },
    };
    const key = "test:panel-storage:v1";
    data.set(
      key,
      JSON.stringify({
        version: 1,
        state: {
          items: {
            "env-revoked:unseen": "secret",
            "env-keep:live": "ok",
          },
        },
      }),
    );

    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: fakeStorage }));
    vi.stubGlobal("localStorage", fakeStorage);
    try {
      const controller = createPanelPersistController<{ items: Record<string, string> }>({
        name: key,
        version: 1,
        emptyState: () => ({ items: {} }),
        validateAndMigrate: (raw) =>
          isPlainObject(raw) && isPlainObject(raw.items)
            ? {
                ok: true,
                state: {
                  items: Object.fromEntries(
                    Object.entries(raw.items).filter(
                      (entry): entry is [string, string] => typeof entry[1] === "string",
                    ),
                  ),
                },
              }
            : { ok: false, reason: "corrupt" },
        sanitizeForPersist: (s) => s,
        mergeStates: (stored, local, baseline) => ({
          items: mergePersistedRecord(stored.items, local.items, baseline.items),
        }),
      });

      // Prune an entry written by another tab without having hydrated it locally.
      controller.pruneStored((stored) => ({
        items: Object.fromEntries(
          Object.entries(stored.items).filter(([k]) => !k.startsWith("env-revoked:")),
        ),
      }));
      expect(JSON.parse(data.get(key)!)).toEqual({
        version: 1,
        state: { items: { "env-keep:live": "ok" } },
        meta: {
          revision: 1,
          deletedEnvironments: { "env-revoked": 1 },
        },
      });

      // Transient SecurityError marks unavailable/failed without throwing, then recovers on flush.
      let memoryState: { items: Record<string, string> } = {
        items: { "env-keep:live": "updated" },
      };
      const disconnect = controller.connect({
        getCurrentPersistedState: () => memoryState,
        applyExternalState: (next) => {
          memoryState = next;
        },
      });
      failSet = new DOMException("Blocked", "SecurityError");
      controller.storage.setItem(key, { state: memoryState, version: 1 });
      expect(controller.getStatus()).toEqual({
        durable: false,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: "unavailable",
      });

      failSet = null;
      expect(controller.flush()).toEqual({ ok: true });
      expect(controller.getStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        reason: null,
      });

      // Prune never overwrites a newer-incompatible payload.
      const futureRaw = JSON.stringify({ version: 2, state: { items: { "env-revoked:v2": "x" } } });
      data.set(key, futureRaw);
      controller.pruneStored(() => ({ items: {} }));
      expect(data.get(key)).toBe(futureRaw);
      expect(controller.getStatus().incompatible).toBe(true);
      disconnect();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("F3: keeps quota failure dirty after pruneStored shrinks an unrelated key until saved or discarded", async () => {
    const env1 = EnvironmentId.make("env-1");
    const env2 = EnvironmentId.make("env-2");

    // rightPanelStore end-to-end F3 scenario
    const rightInitial = JSON.stringify({
      version: RIGHT_PANEL_STORAGE_VERSION,
      state: {
        byThreadKey: {
          "env-1:big": {
            isOpen: true,
            activeSurfaceId: `file:${"a".repeat(200)}.ts`,
            surfaces: [
              {
                id: `file:${"a".repeat(200)}.ts`,
                kind: "file",
                relativePath: `${"a".repeat(200)}.ts`,
                revealLine: null,
                revealRequestId: 0,
              },
            ],
          },
          "env-2:other": {
            isOpen: true,
            activeSurfaceId: "file:b.ts",
            surfaces: [
              {
                id: "file:b.ts",
                kind: "file",
                relativePath: "b.ts",
                revealLine: null,
                revealRequestId: 0,
              },
            ],
          },
        },
        threadPanelVisibilityByThreadKey: {},
      },
    });
    const rightFake = createByteQuotaStorage({
      initial: { [RIGHT_PANEL_STORAGE_KEY]: rightInitial },
      maxBytes: RIGHT_PANEL_STORAGE_KEY.length + rightInitial.length + 50,
    });
    try {
      stubBrowserStorage(rightFake.storage);
      vi.resetModules();
      const mod = await import("./rightPanelStore");
      expect(mod.useRightPanelStore).not.toBe(useRightPanelStore);
      const unsavedRef: ScopedThreadRef = { environmentId: env2, threadId: ThreadId.make("t2") };
      const unsavedPath = `unsaved-local-${"u".repeat(800)}.ts`;

      mod.useRightPanelStore.getState().openFile(unsavedRef, unsavedPath);
      expect(mod.getRightPanelPersistenceStatus()).toMatchObject({
        durable: true,
        failed: true,
        pending: true,
        reason: "quota",
      });

      // Unrelated env-1 cleanup shrinks storage and succeeds, but env-2:t2 is still unsaved.
      mod.clearRightPanelEnvironment(env1);
      const storedAfterPrune = rightFake.data.get(RIGHT_PANEL_STORAGE_KEY) ?? "";
      expect(storedAfterPrune).not.toContain("env-1:big");
      expect(storedAfterPrune).not.toContain(unsavedPath);
      expect(storedAfterPrune).toContain("env-2:other");
      expect(mod.getRightPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: "quota",
      });
      expect(mod.flushRightPanelPersistence()).toEqual({ ok: false, reason: "quota" });

      // Discarding the unsaved edit clears the dirty/failed status cleanly.
      mod.useRightPanelStore.getState().removeThread(unsavedRef);
      expect(mod.getRightPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        reason: null,
      });

      // Re-trigger quota failure, prune unrelated key, then recover via flush once quota expands.
      const env3 = EnvironmentId.make("env-3");
      mod.useRightPanelStore
        .getState()
        .openFile(
          { environmentId: env3, threadId: ThreadId.make("big3") },
          `${"c".repeat(160)}.ts`,
        );
      expect(mod.getRightPanelPersistenceStatus().failed).toBe(false);
      mod.useRightPanelStore.getState().openFile(unsavedRef, unsavedPath);
      expect(mod.getRightPanelPersistenceStatus()).toMatchObject({
        failed: true,
        pending: true,
        reason: "quota",
      });
      mod.clearRightPanelEnvironment(env3);
      expect(mod.getRightPanelPersistenceStatus()).toMatchObject({
        failed: true,
        pending: true,
        reason: "quota",
      });
      rightFake.setMaxBytes(undefined);
      expect(mod.flushRightPanelPersistence()).toEqual({ ok: true });
      expect(mod.getRightPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        reason: null,
      });
      expect(rightFake.data.get(RIGHT_PANEL_STORAGE_KEY)).toContain(unsavedPath);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }

    // diffPanelStore end-to-end F3 scenario
    const diffInitial = JSON.stringify({
      version: DIFF_PANEL_STORAGE_VERSION,
      state: {
        byThreadKey: {
          "env-1:big": { kind: "branch", baseRef: `ref-${"x".repeat(200)}` },
          "env-2:other": { kind: "branch", baseRef: "main" },
        },
        branchBaseRefByThreadKey: {
          "env-1:big": `ref-${"x".repeat(200)}`,
          "env-2:other": "main",
        },
      },
    });
    const diffFake = createByteQuotaStorage({
      initial: { [DIFF_PANEL_STORAGE_KEY]: diffInitial },
      maxBytes: DIFF_PANEL_STORAGE_KEY.length + diffInitial.length + 50,
    });
    try {
      stubBrowserStorage(diffFake.storage);
      vi.resetModules();
      const mod = await import("./diffPanelStore");
      expect(mod.useDiffPanelStore).not.toBe(useDiffPanelStore);
      const unsavedRef: ScopedThreadRef = { environmentId: env2, threadId: ThreadId.make("t2") };
      const longRef = `unsaved-ref-${"r".repeat(600)}`;

      mod.useDiffPanelStore.getState().selectBranchBaseRef(unsavedRef, longRef);
      expect(mod.getDiffPanelPersistenceStatus()).toMatchObject({
        durable: true,
        pending: true,
        failed: true,
        reason: "quota",
      });

      mod.clearDiffPanelEnvironment(env1);
      const storedAfterPrune = diffFake.data.get(DIFF_PANEL_STORAGE_KEY) ?? "";
      expect(storedAfterPrune).not.toContain("env-1:big");
      expect(storedAfterPrune).not.toContain(longRef);
      expect(storedAfterPrune).toContain("env-2:other");
      expect(mod.getDiffPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: "quota",
      });
      expect(mod.flushDiffPanelPersistence()).toEqual({ ok: false, reason: "quota" });

      diffFake.setMaxBytes(undefined);
      expect(mod.flushDiffPanelPersistence()).toEqual({ ok: true });
      expect(mod.getDiffPanelPersistenceStatus().failed).toBe(false);
      expect(diffFake.data.get(DIFF_PANEL_STORAGE_KEY)).toContain(longRef);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("F5: rejects stale cross-window upserts after thread delete or environment revocation in both panel stores", async () => {
    const env1 = EnvironmentId.make("env-1");
    const env2 = EnvironmentId.make("env-2");
    const t1: ScopedThreadRef = { environmentId: env1, threadId: ThreadId.make("t1") };
    const t2: ScopedThreadRef = { environmentId: env1, threadId: ThreadId.make("t2") };
    const keepRef: ScopedThreadRef = { environmentId: env2, threadId: ThreadId.make("keep") };

    // rightPanelStore: revocation blocks stale edits on deleted thread, new thread in revoked env, and cross-env PR surfaces
    const rightFake = createByteQuotaStorage();
    try {
      const winATarget = stubBrowserStorage(rightFake.storage);
      vi.resetModules();
      const winA = await import("./rightPanelStore");
      winA.useRightPanelStore.getState().openFile(t1, "secret.ts");
      winA.useRightPanelStore.getState().openFile(keepRef, "keep.ts");
      winA.useRightPanelStore.getState().openPullRequest(keepRef, {
        environmentId: env1,
        projectId: "proj-1",
        repository: "acme/secret-repo",
        number: 42,
      });
      expect(rightFake.data.get(RIGHT_PANEL_STORAGE_KEY)).toContain("secret.ts");

      const winBTarget = stubBrowserStorage(rightFake.storage);
      vi.resetModules();
      const winB = await import("./rightPanelStore");
      expect(winB.useRightPanelStore.getState().byThreadKey[scopedThreadKey(t1)]).toBeDefined();

      // Third window C stays stale across everything to prove kept tombstones still guard older windows.
      stubBrowserStorage(rightFake.storage);
      vi.resetModules();
      const winC = await import("./rightPanelStore");

      // Window A revokes env-1, scrubbing env-1:t1 and cross-env PR surfaces from storage.
      winA.clearRightPanelEnvironment(env1);
      const afterRevoke = rightFake.data.get(RIGHT_PANEL_STORAGE_KEY) ?? "";
      expect(afterRevoke).not.toContain("env-1:t1");
      expect(afterRevoke).not.toContain("secret.ts");
      expect(afterRevoke).not.toContain("acme/secret-repo");
      expect(afterRevoke).toContain("keep.ts");

      // Stale window B (no storage event) touches existing thread and brand-new thread on revoked env-1.
      winB.useRightPanelStore.getState().openFile(t1, "late-edit.ts");
      winB.useRightPanelStore.getState().openFile(t2, "late-new-thread.ts");
      const afterStaleRevokedWrites = rightFake.data.get(RIGHT_PANEL_STORAGE_KEY) ?? "";
      expect(afterStaleRevokedWrites).not.toContain("env-1:t1");
      expect(afterStaleRevokedWrites).not.toContain("late-edit.ts");
      expect(afterStaleRevokedWrites).not.toContain("env-1:t2");
      expect(afterStaleRevokedWrites).not.toContain("late-new-thread.ts");
      expect(winB.useRightPanelStore.getState().byThreadKey[scopedThreadKey(t1)]).toBeUndefined();
      expect(winB.useRightPanelStore.getState().byThreadKey[scopedThreadKey(t2)]).toBeUndefined();

      // Stale window B edits unrelated env-2:keep while its stale memory still had the env-1 PR surface.
      winB.useRightPanelStore.getState().openFile(keepRef, "still-valid.ts");
      const afterDisjointEdit = rightFake.data.get(RIGHT_PANEL_STORAGE_KEY) ?? "";
      expect(afterDisjointEdit).toContain("still-valid.ts");
      expect(afterDisjointEdit).not.toContain("acme/secret-repo");

      // Still without a storage event, window B remains blocked from inserting another env-1 thread.
      winB.useRightPanelStore
        .getState()
        .openFile({ environmentId: env1, threadId: ThreadId.make("t3") }, "after-disjoint.ts");
      expect(rightFake.data.get(RIGHT_PANEL_STORAGE_KEY)).not.toContain("after-disjoint.ts");

      // Once window B syncs via storage event, a legitimate post-revocation write succeeds,
      // while stale window C still cannot resurrect its old env-1:t1 entry.
      winBTarget.dispatchEvent(
        Object.assign(new Event("storage"), { key: RIGHT_PANEL_STORAGE_KEY }),
      );
      const rePairedRef: ScopedThreadRef = {
        environmentId: env1,
        threadId: ThreadId.make("repaired"),
      };
      winB.useRightPanelStore.getState().openFile(rePairedRef, "repaired.ts");
      expect(rightFake.data.get(RIGHT_PANEL_STORAGE_KEY)).toContain("repaired.ts");
      winC.useRightPanelStore.getState().openFile(t1, "winC-zombie.ts");
      expect(rightFake.data.get(RIGHT_PANEL_STORAGE_KEY)).not.toContain("winC-zombie.ts");
      expect(rightFake.data.get(RIGHT_PANEL_STORAGE_KEY)).toContain("repaired.ts");

      // Single-thread removeThread blocks stale resurrection of that thread without blocking sibling threads in the same env.
      winATarget.dispatchEvent(
        Object.assign(new Event("storage"), { key: RIGHT_PANEL_STORAGE_KEY }),
      );
      const sibA: ScopedThreadRef = { environmentId: env2, threadId: ThreadId.make("sib-a") };
      const sibB: ScopedThreadRef = { environmentId: env2, threadId: ThreadId.make("sib-b") };
      winA.useRightPanelStore.getState().openFile(sibA, "sib-a.ts");
      winA.useRightPanelStore.getState().openFile(sibB, "sib-b.ts");
      winBTarget.dispatchEvent(
        Object.assign(new Event("storage"), { key: RIGHT_PANEL_STORAGE_KEY }),
      );

      winA.useRightPanelStore.getState().removeThread(sibA);
      winB.useRightPanelStore.getState().openFile(sibA, "sib-a-zombie.ts");
      winB.useRightPanelStore.getState().openFile(sibB, "sib-b-live.ts");
      const afterThreadDelete = rightFake.data.get(RIGHT_PANEL_STORAGE_KEY) ?? "";
      expect(afterThreadDelete).not.toContain("sib-a-zombie.ts");
      expect(afterThreadDelete).toContain("sib-b-live.ts");
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }

    // diffPanelStore: environment revocation and thread deletion both reject stale cross-window upserts
    const diffFake = createByteQuotaStorage();
    try {
      stubBrowserStorage(diffFake.storage);
      vi.resetModules();
      const winA = await import("./diffPanelStore");
      winA.useDiffPanelStore.getState().selectBranchBaseRef(t1, "secret-branch");
      winA.useDiffPanelStore.getState().selectBranchBaseRef(keepRef, "keep-branch");

      stubBrowserStorage(diffFake.storage);
      vi.resetModules();
      const winB = await import("./diffPanelStore");

      winA.clearDiffPanelEnvironment(env1);
      const afterDiffRevoke = diffFake.data.get(DIFF_PANEL_STORAGE_KEY) ?? "";
      expect(afterDiffRevoke).not.toContain("env-1:t1");
      expect(afterDiffRevoke).not.toContain("secret-branch");
      expect(afterDiffRevoke).toContain("keep-branch");

      winB.useDiffPanelStore.getState().selectBranchBaseRef(t1, "late-branch");
      winB.useDiffPanelStore.getState().selectGitScope(t2, "unstaged");
      const afterStaleDiffRevoke = diffFake.data.get(DIFF_PANEL_STORAGE_KEY) ?? "";
      expect(afterStaleDiffRevoke).not.toContain("env-1:t1");
      expect(afterStaleDiffRevoke).not.toContain("late-branch");
      expect(afterStaleDiffRevoke).not.toContain("env-1:t2");
      expect(afterStaleDiffRevoke).toContain("keep-branch");

      // Single-thread delete in diffPanelStore
      winA.useDiffPanelStore.getState().removeThread(keepRef);
      winB.useDiffPanelStore.getState().selectBranchBaseRef(keepRef, "resurrected-keep");
      const sibKeep: ScopedThreadRef = { environmentId: env2, threadId: ThreadId.make("other") };
      winB.useDiffPanelStore.getState().selectBranchBaseRef(sibKeep, "other-branch");
      const afterDiffThreadDelete = diffFake.data.get(DIFF_PANEL_STORAGE_KEY) ?? "";
      expect(afterDiffThreadDelete).not.toContain("resurrected-keep");
      expect(afterDiffThreadDelete).toContain("other-branch");
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("handles cleanup before local store update without resurrecting pruned entries or clearing dirty quota status", () => {
    const key = "test:panel-cleanup-order:v2";
    const initial = JSON.stringify({
      version: 2,
      state: {
        items: {
          "env-1:big": "a".repeat(200),
          "env-2:keep": "ok",
        },
      },
    });
    const fake = createByteQuotaStorage({
      initial: { [key]: initial },
      maxBytes: key.length + initial.length + 60,
    });
    stubBrowserStorage(fake.storage);
    try {
      let memoryState: { items: Record<string, string> } = { items: {} };
      const controller = createPanelPersistController<{ items: Record<string, string> }>({
        name: key,
        version: 2,
        emptyState: () => ({ items: {} }),
        validateAndMigrate: (raw) =>
          isPlainObject(raw) && isPlainObject(raw.items)
            ? {
                ok: true,
                state: {
                  items: Object.fromEntries(
                    Object.entries(raw.items).filter(
                      (entry): entry is [string, string] => typeof entry[1] === "string",
                    ),
                  ),
                },
              }
            : { ok: false, reason: "corrupt" },
        sanitizeForPersist: (s) => s,
        mergeStates: (stored, local, baseline) => ({
          items: mergePersistedRecord(stored.items, local.items, baseline.items),
        }),
      });
      const hydrated = controller.storage.getItem(key);
      if (hydrated instanceof Promise) throw new Error("Panel hydration must be synchronous");
      memoryState = hydrated?.state ?? { items: {} };
      const disconnect = controller.connect({
        getCurrentPersistedState: () => memoryState,
        applyExternalState: (next) => {
          memoryState = next;
        },
      });

      // Unsaved edit fails quota while env-1:big is still in local memory and storage.
      memoryState = { items: { ...memoryState.items, "env-2:unsaved": "u".repeat(500) } };
      controller.storage.setItem(key, { state: memoryState, version: 2 });
      expect(controller.getStatus()).toMatchObject({
        failed: true,
        pending: true,
        reason: "quota",
      });

      // Cleanup triggers BEFORE local store removes env-1:big.
      controller.pruneStored((stored) => ({
        items: Object.fromEntries(
          Object.entries(stored.items).filter(([k]) => !k.startsWith("env-1:")),
        ),
      }));
      expect(fake.data.get(key)).not.toContain("env-1:big");
      expect(controller.getStatus()).toMatchObject({
        failed: true,
        pending: true,
        reason: "quota",
      });

      // Discard the oversized edit and perform an unrelated write before local store drops env-1:big:
      // unchanged env-1:big must stay absent from storage instead of being treated as a new addition.
      const { "env-2:unsaved": _discarded, ...withoutOversized } = memoryState.items;
      memoryState = { items: { ...withoutOversized, "env-2:keep": "updated" } };
      controller.storage.setItem(key, { state: memoryState, version: 2 });
      expect(fake.data.get(key)).toContain("updated");
      expect(fake.data.get(key)).not.toContain("env-1:big");
      expect(controller.getStatus()).toMatchObject({
        failed: false,
        pending: false,
        reason: null,
      });

      // Now local store completes its own cleanup of env-1:big cleanly.
      const { "env-1:big": _pruned, ...finalItems } = memoryState.items;
      memoryState = { items: finalItems };
      controller.storage.setItem(key, { state: memoryState, version: 2 });
      expect(fake.data.get(key)).not.toContain("env-1:big");
      expect(controller.getStatus()).toMatchObject({
        failed: false,
        pending: false,
        reason: null,
      });
      disconnect();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("bounds deletion records, preserves backwards compatibility, and supports explicit prune targets", () => {
    const key = "test:panel-bounds:v2";
    const createController = (
      storage: Storage,
      limits?: { readonly maxDeletedKeys?: number; readonly maxDeletedEnvironments?: number },
    ) => {
      stubBrowserStorage(storage);
      let memoryState: { items: Record<string, string> } = { items: {} };
      const controller = createPanelPersistController<{ items: Record<string, string> }>({
        name: key,
        version: 2,
        emptyState: () => ({ items: {} }),
        validateAndMigrate: (raw) =>
          isPlainObject(raw) && isPlainObject(raw.items)
            ? {
                ok: true,
                state: {
                  items: Object.fromEntries(
                    Object.entries(raw.items).filter(
                      (entry): entry is [string, string] => typeof entry[1] === "string",
                    ),
                  ),
                },
              }
            : { ok: false, reason: "corrupt" },
        sanitizeForPersist: (s) => s,
        mergeStates: (stored, local, baseline) => ({
          items: mergePersistedRecord(stored.items, local.items, baseline.items),
        }),
        ...limits,
      });
      const loaded = controller.storage.getItem(key);
      if (loaded instanceof Promise) throw new Error("Panel hydration must be synchronous");
      if (loaded) memoryState = loaded.state;
      const disconnect = controller.connect({
        getCurrentPersistedState: () => memoryState,
        applyExternalState: (next) => {
          memoryState = next;
        },
      });
      return {
        controller,
        getState: () => memoryState,
        setItems: (items: Record<string, string>) => {
          memoryState = { items };
          controller.storage.setItem(key, { state: memoryState, version: 2 });
        },
        disconnect,
      };
    };

    try {
      // Malformed meta entries are ignored without marking valid v2 state corrupt.
      const compatFake = createByteQuotaStorage({
        initial: {
          [key]: JSON.stringify({
            version: 2,
            state: { items: { "env-1:ok": "alive" } },
            meta: {
              revision: "bad",
              deletedKeys: { __proto__: 9, "env-1:bad": -3, "env-1:valid": 4 },
              deletedEnvironments: { "env-old": 2, "bad\nenv": 5 },
            },
          }),
        },
      });
      const compat = createController(compatFake.storage);
      expect(compat.controller.getStatus()).toMatchObject({
        failed: false,
        corrupt: false,
        incompatible: false,
      });
      expect(compat.getState()).toEqual({ items: { "env-1:ok": "alive" } });
      compat.disconnect();

      // Bounded deletion records retain only the newest revisions and env revocation subsumes scoped keys (including colons).
      const boundedFake = createByteQuotaStorage();
      const tab = createController(boundedFake.storage, {
        maxDeletedKeys: 3,
        maxDeletedEnvironments: 2,
      });
      tab.setItems({
        "env-1:t1:sub": "v1",
        "env-2:k1": "v",
        "env-2:k2": "v",
        "env-2:k3": "v",
        "env-2:k4": "v",
        "env-2:k5": "v",
        "env-3:t1": "v",
        "env-4:t1": "v",
      });
      for (const delKey of [
        "env-1:t1:sub",
        "env-2:k1",
        "env-2:k2",
        "env-2:k3",
        "env-2:k4",
        "env-2:k5",
      ]) {
        const next = { ...tab.getState().items };
        delete next[delKey];
        tab.setItems(next);
        tab.controller.pruneStored((stored) => {
          const rest = { ...stored.items };
          delete rest[delKey];
          return { items: rest };
        });
      }
      const afterKeyDeletes = JSON.parse(boundedFake.data.get(key)!) as {
        meta: { deletedKeys: Record<string, number> };
      };
      expect(Object.keys(afterKeyDeletes.meta.deletedKeys).toSorted()).toEqual([
        "env-2:k3",
        "env-2:k4",
        "env-2:k5",
      ]);

      // Revoking env-2 subsumes all env-2:* key tombstones and env cap bounds deletedEnvironments to 2 newest.
      for (const envId of ["env-1", "env-3", "env-2"]) {
        tab.controller.pruneStored(
          (stored) => ({
            items: Object.fromEntries(
              Object.entries(stored.items).filter(([k]) => !k.startsWith(`${envId}:`)),
            ),
          }),
          { environmentIds: [envId] },
        );
      }
      const afterEnvRevokes = JSON.parse(boundedFake.data.get(key)!) as {
        meta: {
          deletedKeys?: Record<string, number>;
          deletedEnvironments: Record<string, number>;
        };
      };
      expect(afterEnvRevokes.meta.deletedKeys).toBeUndefined();
      expect(Object.keys(afterEnvRevokes.meta.deletedEnvironments).toSorted()).toEqual([
        "env-2",
        "env-3",
      ]);

      // Same window that performed deletion can deliberately re-create a key afterward.
      tab.setItems({ "env-2:fresh": "recreated" });
      expect(boundedFake.data.get(key)).toContain("recreated");
      tab.disconnect();

      // Explicit target records a deletion even on empty storage, blocking a stale sibling window.
      const emptyFake = createByteQuotaStorage();
      const winA = createController(emptyFake.storage);
      const winB = createController(emptyFake.storage);
      winA.controller.pruneStored((stored) => stored, { environmentIds: ["env-unseen"] });
      winB.setItems({ "env-unseen:t1": "stale-secret", "env-live:t1": "ok" });
      expect(emptyFake.data.get(key)).not.toContain("env-unseen:t1");
      expect(emptyFake.data.get(key)).not.toContain("stale-secret");
      expect(emptyFake.data.get(key)).toContain("env-live:t1");
      expect(winB.getState().items["env-unseen:t1"]).toBeUndefined();

      // After clearStorage resets storage back to rev 0, a subsequent delete still blocks stale windows.
      winA.controller.storage.removeItem(key);
      winB.setItems({ "env-live:after-clear": "v1" });
      const winD = createController(emptyFake.storage);
      winA.controller.pruneStored(
        (stored) => {
          const rest = { ...stored.items };
          delete rest["env-live:after-clear"];
          return { items: rest };
        },
        { keys: ["env-live:after-clear"] },
      );
      winD.setItems({ "env-live:after-clear": "zombie-after-clear" });
      expect(emptyFake.data.get(key)).not.toContain("zombie-after-clear");

      winA.disconnect();
      winB.disconnect();
      winD.disconnect();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
