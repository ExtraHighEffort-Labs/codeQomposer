import { EnvironmentId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  resolveToolCallDiffTarget,
  selectThreadDiffPanelSelection,
  selectThreadGitRepositoryPath,
  useDiffPanelSessionStore,
  useDiffPanelStore,
} from "./diffPanelStore";

describe("diffPanelStore", () => {
  const previousTurnId = RunId.make("previous");
  const latestTurnId = RunId.make("latest");

  beforeEach(() => {
    useDiffPanelStore.setState({
      byThreadKey: {},
      defaultScope: "branch",
      branchBaseRefByThreadKey: {},
      gitRepositoryPathByThreadKey: {},
    });
    useDiffPanelSessionStore.setState({
      collapsedFileKeysByScopeKey: {},
      knownFileKeysByScopeKey: {},
    });
  });

  it("keeps a tool call selection independent of checkpoints and allows returning to Git changes", () => {
    const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
    const target = {
      threadId: ThreadId.make("child"),
      itemId: TurnItemId.make("edit"),
      revision: "1",
    };
    const store = useDiffPanelStore.getState();
    store.selectToolCall(ref, target);
    store.reconcileTurnSelection(ref, []);
    expect(useDiffPanelStore.getState().byThreadKey[scopedThreadKey(ref)]).toEqual({
      kind: "tool-call",
      ...target,
    });
    store.selectGitScope(ref, "branch");
    expect(useDiffPanelStore.getState().byThreadKey[scopedThreadKey(ref)]).toEqual({
      kind: "branch",
      baseRef: null,
    });
  });

  it("persists only when reconciliation replaces a missing turn", () => {
    const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
    const store = useDiffPanelStore.getState();
    store.selectTurn(ref, previousTurnId, "src/app.ts");
    const { storage } = useDiffPanelStore.persist.getOptions();
    using persistWrite = vi.spyOn(storage!, "setItem");

    store.reconcileTurnSelection(ref, [latestTurnId, previousTurnId]);
    expect(persistWrite).not.toHaveBeenCalled();

    store.reconcileTurnSelection(ref, [latestTurnId]);
    expect(useDiffPanelStore.getState().byThreadKey[scopedThreadKey(ref)]).toMatchObject({
      kind: "turn",
      turnId: latestTurnId,
      filePath: "src/app.ts",
    });
    expect(persistWrite).toHaveBeenCalledOnce();

    store.selectBranchBaseRef(ref, "origin/dev");
    store.selectTurn(ref, latestTurnId);
    store.reconcileTurnSelection(ref, []);
    expect(selectThreadDiffPanelSelection(useDiffPanelStore.getState(), ref)).toEqual({
      kind: "branch",
      baseRef: "origin/dev",
    });
  });

  it("refreshes a live tool-call target when its source item completes", () => {
    const target = {
      threadId: ThreadId.make("child"),
      itemId: TurnItemId.make("edit"),
      revision: "live",
    };
    const now = DateTime.makeUnsafe("2026-10-28T00:00:00Z");
    const row = {
      position: 0,
      visibility: "local" as const,
      sourceThreadId: target.threadId,
      sourceItemId: target.itemId,
      item: {
        id: target.itemId,
        threadId: target.threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running" as const,
        title: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "file_change" as const,
        fileName: "a.ts",
      },
    };
    expect(resolveToolCallDiffTarget(target, [row])).toBe(target);
    const completed = {
      ...row,
      item: { ...row.item, status: "completed" as const, completedAt: now },
    };
    expect(resolveToolCallDiffTarget(target, [completed])).toEqual({
      ...target,
      revision: DateTime.formatIso(now),
    });
    expect(
      resolveToolCallDiffTarget(target, [{ ...completed, sourceThreadId: ThreadId.make("other") }]),
    ).toBe(target);
    expect(resolveToolCallDiffTarget(target, [])).toBe(target);
  });

  it("retains fold choices when a panel consumer returns with fresh defaults", () => {
    const scopeKey = "environment-1:thread-1:branch";
    const defaults = new Set(["src/app.ts", "src/index.ts"]);
    useDiffPanelSessionStore
      .getState()
      .updateCollapsedFileKeys(scopeKey, [...defaults], defaults, (current) => {
        const next = new Set(current);
        next.delete("src/app.ts");
        return next;
      });

    expect(useDiffPanelSessionStore.getState().collapsedFileKeysByScopeKey[scopeKey]).toEqual(
      new Set(["src/index.ts"]),
    );

    useDiffPanelSessionStore
      .getState()
      .updateCollapsedFileKeys(scopeKey, [...defaults], new Set(), (current) => {
        const next = new Set(current);
        next.delete("src/index.ts");
        return next;
      });
    expect(useDiffPanelSessionStore.getState().collapsedFileKeysByScopeKey[scopeKey]).toEqual(
      new Set(),
    );

    useDiffPanelSessionStore
      .getState()
      .updateCollapsedFileKeys(scopeKey, [...defaults], defaults, (current) => current);
    expect(useDiffPanelSessionStore.getState().collapsedFileKeysByScopeKey[scopeKey]).toEqual(
      new Set(),
    );
    expect(defaults).toEqual(new Set(["src/app.ts", "src/index.ts"]));
  });

  it("keeps a thread's Git repository until another checkout is chosen or the thread is removed", () => {
    const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
    const other = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("other") };
    const repository = (threadRef: typeof ref) =>
      selectThreadGitRepositoryPath(useDiffPanelStore.getState(), threadRef);
    const store = useDiffPanelStore.getState();
    store.selectGitRepository(ref, "/work/api");
    expect(repository(ref)).toBe("/work/api");
    expect(repository(other)).toBeNull();
    store.selectGitRepository(ref, null);
    expect(repository(ref)).toBeNull();

    store.selectCommit(ref, "abc123", "/work/web");
    expect(repository(ref)).toBe("/work/web");
    store.selectCommit(ref, "def456", null);
    expect(repository(ref)).toBeNull();

    store.selectGitRepository(other, "/work/api");
    store.removeThread(other);
    expect(repository(other)).toBeNull();
  });

  it("opens threads on the scope picked last and keeps a thread's base ref", () => {
    const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
    const other = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("other") };
    const selection = (threadRef: typeof ref) =>
      selectThreadDiffPanelSelection(useDiffPanelStore.getState(), threadRef);
    const store = useDiffPanelStore.getState();
    expect(selection(other)).toEqual({ kind: "branch", baseRef: null });

    store.selectBranchBaseRef(ref, "origin/dev");
    store.setDefaultScope("latest-turn");
    expect(selection(other)).toEqual({ kind: "latest-turn" });
    store.selectDefaultScope(ref);
    expect(selection(ref)).toEqual({ kind: "latest-turn" });

    store.setDefaultScope("unstaged");
    store.selectGitScope(other, "branch");
    expect(selection(other)).toEqual({ kind: "branch", baseRef: null });
    store.selectDefaultScope(other);
    expect(selection(other)).toEqual({ kind: "unstaged" });

    store.setDefaultScope("branch");
    store.selectDefaultScope(ref);
    expect(selection(ref)).toEqual({ kind: "branch", baseRef: "origin/dev" });
  });
});

interface TestFaultableStorage extends Storage {
  readonly data: Map<string, string>;
  setFailOnSet: (error: Error | null) => void;
  setFailOnGet: (error: Error | null) => void;
}

function createTestStorage(
  initial?: ReadonlyArray<readonly [string, string]>,
): TestFaultableStorage {
  const data = new Map<string, string>(initial);
  let failOnSet: Error | null = null;
  let failOnGet: Error | null = null;
  return {
    data,
    get length() {
      return data.size;
    },
    clear: () => {
      data.clear();
    },
    key: (index) => [...data.keys()][index] ?? null,
    getItem: (key) => {
      if (failOnGet) throw failOnGet;
      return data.get(key) ?? null;
    },
    setItem: (key, value) => {
      if (failOnSet) throw failOnSet;
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
    setFailOnSet: (error) => {
      failOnSet = error;
    },
    setFailOnGet: (error) => {
      failOnGet = error;
    },
  };
}

async function loadIsolatedDiffPanelModule(storage: Storage) {
  vi.resetModules();
  const windowTarget = Object.assign(new EventTarget(), { localStorage: storage });
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", windowTarget);
  const mod = await import("./diffPanelStore");
  return { mod, windowTarget };
}

describe("diffPanelStore persistence reliability", () => {
  const storageKey = "t3code:diff-panel-state:v1";
  const env1 = EnvironmentId.make("env-local");
  const env2 = EnvironmentId.make("env-remote");

  it("migrates supported v1 payloads cleanly and rejects corrupt or newer-incompatible payloads without overwriting", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const refBranch = { environmentId: env1, threadId: ThreadId.make("t-branch") };
    const refCommit = { environmentId: env1, threadId: ThreadId.make("t-commit") };
    const refTurn = { environmentId: env2, threadId: ThreadId.make("t-turn") };

    try {
      // Supported v1 state migrates cleanly without console.error and strips unknown fields.
      const v1Storage = createTestStorage([
        [
          storageKey,
          JSON.stringify({
            version: 1,
            state: {
              byThreadKey: {
                [scopedThreadKey(refBranch)]: {
                  kind: "branch",
                  baseRef: "  release/0.0.031  ",
                  token: "never-persist-me",
                },
                [scopedThreadKey(refCommit)]: { kind: "commit", sha: "abc1234", baseRef: "main" },
                [scopedThreadKey(refTurn)]: {
                  kind: "turn",
                  turnId: "run-1",
                  filePath: "a.ts",
                  repository: "/work/api",
                },
                "env-local:bad": { kind: "invalid-kind" },
              },
              branchBaseRefByThreadKey: {
                [scopedThreadKey(refBranch)]: "release/0.0.031",
                "env-local:bad-ref": 123,
              },
            },
          }),
        ],
      ]);
      const migrated = (await loadIsolatedDiffPanelModule(v1Storage)).mod;
      expect(errorSpy).not.toHaveBeenCalled();
      expect(migrated.getDiffPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        reason: null,
      });
      expect(
        migrated.selectThreadBranchBaseRef(migrated.useDiffPanelStore.getState(), refBranch),
      ).toBe("release/0.0.031");
      expect(migrated.useDiffPanelStore.getState().byThreadKey[scopedThreadKey(refCommit)]).toEqual(
        {
          kind: "commit",
          sha: "abc1234",
          baseRef: "main",
        },
      );
      expect(migrated.useDiffPanelStore.getState().byThreadKey[scopedThreadKey(refTurn)]).toEqual({
        kind: "turn",
        turnId: RunId.make("run-1"),
        filePath: "a.ts",
        revealRequestId: 1,
        repository: "/work/api",
      });
      expect(migrated.useDiffPanelStore.getState().byThreadKey["env-local:bad"]).toBeUndefined();
      expect(v1Storage.getItem(storageKey)!).not.toContain("never-persist-me");

      // Reload twice to confirm upgraded v2 persistence is stable.
      const reopened = (await loadIsolatedDiffPanelModule(v1Storage)).mod;
      expect(
        reopened.selectThreadBranchBaseRef(reopened.useDiffPanelStore.getState(), refBranch),
      ).toBe("release/0.0.031");

      // Newer-incompatible v3 state is rejected safely without overwriting storage or logging errors.
      const v3Raw = JSON.stringify({
        version: 3,
        state: {
          byThreadKey: {
            [scopedThreadKey(refBranch)]: { kind: "branch", baseRef: "release/0.0.031" },
          },
          branchBaseRefByThreadKey: { [scopedThreadKey(refBranch)]: "release/0.0.031" },
        },
      });
      const v3Storage = createTestStorage([[storageKey, v3Raw]]);
      const v3Mod = (await loadIsolatedDiffPanelModule(v3Storage)).mod;
      expect(errorSpy).not.toHaveBeenCalled();
      expect(
        v3Mod.selectThreadBranchBaseRef(v3Mod.useDiffPanelStore.getState(), refBranch),
      ).toBeNull();
      expect(v3Mod.getDiffPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: true,
        incompatible: true,
        corrupt: false,
        reason: "incompatible",
      });
      v3Mod.useDiffPanelStore.getState().selectGitScope(refBranch, "unstaged");
      expect(v3Mod.useDiffPanelStore.getState().byThreadKey[scopedThreadKey(refBranch)]).toEqual({
        kind: "unstaged",
      });
      expect(v3Storage.getItem(storageKey)).toBe(v3Raw);
      expect(v3Mod.flushDiffPanelPersistence()).toEqual({ ok: false, reason: "incompatible" });

      // Corrupt JSON is rejected safely without overwriting storage.
      const corruptRaw = "{corrupt-diff-json";
      const corruptStorage = createTestStorage([[storageKey, corruptRaw]]);
      const corruptMod = (await loadIsolatedDiffPanelModule(corruptStorage)).mod;
      expect(corruptMod.getDiffPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: true,
        incompatible: false,
        corrupt: true,
        reason: "corrupt",
      });
      corruptMod.useDiffPanelStore.getState().selectBranchBaseRef(refBranch, "dev");
      expect(corruptStorage.getItem(storageKey)).toBe(corruptRaw);
      expect(corruptMod.flushDiffPanelPersistence()).toEqual({ ok: false, reason: "corrupt" });
    } finally {
      errorSpy.mockRestore();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("merges disjoint edits across two windows, syncs on storage events, and keeps discards gone", async () => {
    const storage = createTestStorage();
    const refA = { environmentId: env1, threadId: ThreadId.make("mw-a") };
    const refB = { environmentId: env1, threadId: ThreadId.make("mw-b") };
    const refC = { environmentId: env2, threadId: ThreadId.make("mw-c") };

    try {
      const tabA = await loadIsolatedDiffPanelModule(storage);
      const tabB = await loadIsolatedDiffPanelModule(storage);

      tabA.mod.useDiffPanelStore.getState().selectBranchBaseRef(refA, "branch-a");
      tabB.mod.useDiffPanelStore.getState().selectBranchBaseRef(refB, "branch-b");
      tabA.mod.useDiffPanelStore.getState().setDefaultScope("unstaged");

      const persisted = JSON.parse(storage.getItem(storageKey)!) as {
        state: { branchBaseRefByThreadKey: Record<string, string | null> };
      };
      expect(persisted.state.branchBaseRefByThreadKey[scopedThreadKey(refA)]).toBe("branch-a");
      expect(persisted.state.branchBaseRefByThreadKey[scopedThreadKey(refB)]).toBe("branch-b");

      tabB.windowTarget.dispatchEvent(Object.assign(new Event("storage"), { key: storageKey }));
      expect(tabB.mod.selectThreadBranchBaseRef(tabB.mod.useDiffPanelStore.getState(), refA)).toBe(
        "branch-a",
      );

      // TabA discards refA; TabB writes disjoint refC without receiving a storage event.
      tabA.windowTarget.dispatchEvent(Object.assign(new Event("storage"), { key: storageKey }));
      tabA.mod.useDiffPanelStore.getState().removeThread(refA);
      tabB.mod.useDiffPanelStore.getState().selectBranchBaseRef(refC, "branch-c");

      for (let reload = 0; reload < 2; reload += 1) {
        const reopened = (await loadIsolatedDiffPanelModule(storage)).mod;
        expect(reopened.useDiffPanelStore.getState().defaultScope).toBe("unstaged");
        expect(
          reopened.useDiffPanelStore.getState().byThreadKey[scopedThreadKey(refA)],
        ).toBeUndefined();
        expect(
          reopened.selectThreadBranchBaseRef(reopened.useDiffPanelStore.getState(), refB),
        ).toBe("branch-b");
        expect(
          reopened.selectThreadBranchBaseRef(reopened.useDiffPanelStore.getState(), refC),
        ).toBe("branch-c");
      }
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("handles quota, unavailable storage, and environment cleanup cleanly", async () => {
    const storage = createTestStorage();
    const sharedThreadId = ThreadId.make("shared-diff-thread");
    const localRef = { environmentId: env1, threadId: sharedThreadId };
    const remoteRef = { environmentId: env2, threadId: sharedThreadId };

    try {
      const { mod } = await loadIsolatedDiffPanelModule(storage);
      const listener = vi.fn();
      const unsubscribe = mod.subscribeDiffPanelPersistence(listener);

      mod.useDiffPanelStore.getState().selectBranchBaseRef(localRef, "local-base");
      mod.useDiffPanelStore.getState().selectBranchBaseRef(remoteRef, "remote-base");
      const ackRaw = storage.getItem(storageKey)!;

      storage.setFailOnSet(new Error("QuotaExceededError"));
      expect(() =>
        mod.useDiffPanelStore.getState().selectGitScope(localRef, "unstaged"),
      ).not.toThrow();
      expect(mod.useDiffPanelStore.getState().byThreadKey[scopedThreadKey(localRef)]).toEqual({
        kind: "unstaged",
      });
      expect(storage.getItem(storageKey)).toBe(ackRaw);
      expect(mod.getDiffPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: "quota",
      });
      expect(listener).toHaveBeenCalled();
      expect(mod.flushDiffPanelPersistence()).toEqual({ ok: false, reason: "quota" });

      storage.setFailOnSet(null);
      expect(mod.flushDiffPanelPersistence()).toEqual({ ok: true });
      expect(mod.getDiffPanelPersistenceStatus().failed).toBe(false);

      // Environment cleanup removes env1 while preserving env2 with the same threadId.
      mod.useDiffPanelSessionStore
        .getState()
        .updateCollapsedFileKeys(
          `${env1}:t1:branch`,
          ["a.ts"],
          new Set(["a.ts"]),
          (s) => new Set(s),
        );
      mod.useDiffPanelSessionStore
        .getState()
        .updateCollapsedFileKeys(
          `${env2}:t1:branch`,
          ["b.ts"],
          new Set(["b.ts"]),
          (s) => new Set(s),
        );
      mod.clearDiffPanelEnvironment(env1);

      expect(
        mod.useDiffPanelSessionStore.getState().collapsedFileKeysByScopeKey[`${env1}:t1:branch`],
      ).toBeUndefined();
      expect(
        mod.useDiffPanelSessionStore.getState().collapsedFileKeysByScopeKey[`${env2}:t1:branch`],
      ).toEqual(new Set(["b.ts"]));
      const reloaded = (await loadIsolatedDiffPanelModule(storage)).mod;
      expect(
        reloaded.useDiffPanelStore.getState().byThreadKey[scopedThreadKey(localRef)],
      ).toBeUndefined();
      expect(
        reloaded.selectThreadBranchBaseRef(reloaded.useDiffPanelStore.getState(), remoteRef),
      ).toBe("remote-base");
      unsubscribe();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }

    // Unavailable storage preserves current use and reports unavailable.
    try {
      vi.resetModules();
      vi.stubGlobal("window", undefined);
      vi.stubGlobal("localStorage", undefined);
      const unavailableMod = await import("./diffPanelStore");
      expect(unavailableMod.getDiffPanelPersistenceStatus()).toEqual({
        durable: false,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        reason: "unavailable",
      });
      expect(() =>
        unavailableMod.useDiffPanelStore.getState().selectBranchBaseRef(localRef, "main"),
      ).not.toThrow();
      expect(
        unavailableMod.selectThreadBranchBaseRef(
          unavailableMod.useDiffPanelStore.getState(),
          localRef,
        ),
      ).toBe("main");
      expect(unavailableMod.flushDiffPanelPersistence()).toEqual({
        ok: false,
        reason: "unavailable",
      });
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
