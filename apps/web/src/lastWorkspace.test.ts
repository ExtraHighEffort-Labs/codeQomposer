import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { DraftId } from "./composerDraftStore";
import {
  consumeStartupWorkspaceRouting,
  isStartupWorkspaceEligible,
  markStartupWorkspaceBypassed,
  observeInitialStartupRoute,
  readLastWorkspaceState,
  readReopenLastWorkspacePreference,
  resetStartupWorkspaceGateForTests,
  writeLastWorkspaceTarget,
  writeReopenLastWorkspacePreference,
} from "./lastWorkspace";
import {
  LAST_WORKSPACE_STORAGE_KEY,
  REOPEN_LAST_WORKSPACE_STORAGE_KEY,
} from "./lastWorkspace.logic";

function createStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

function setupStorage() {
  const storage = createStorageStub();
  const listeners = new Map<string, Set<EventListener>>();
  const testWindow = {
    localStorage: storage,
    addEventListener: (type: string, listener: EventListener) => {
      const set = listeners.get(type) ?? new Set<EventListener>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: EventListener) => {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent: (event: Event) => {
      for (const listener of listeners.get(event.type) ?? []) {
        listener(event);
      }
      return true;
    },
  } as unknown as Window & typeof globalThis;

  vi.stubGlobal("window", testWindow);
  vi.stubGlobal("localStorage", storage);
  resetStartupWorkspaceGateForTests();

  return {
    storage,
    [Symbol.dispose]() {
      resetStartupWorkspaceGateForTests();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    },
  };
}

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const P_1 = ProjectId.make("proj-1");
const T_1 = ThreadId.make("thread-1");
const T_2 = ThreadId.make("thread-2");
const D_1 = DraftId.make("draft-1");

describe("lastWorkspace persistence and startup gate", () => {
  it("persists identifiers only and supports reversible opt-out in Settings", () => {
    using env = setupStorage();

    expect(readReopenLastWorkspacePreference()).toBe(true);
    expect(
      writeLastWorkspaceTarget({
        kind: "thread",
        environmentId: ENV_LOCAL,
        threadId: T_1,
        projectId: P_1,
      }),
    ).toBe(true);

    const raw = env.storage.getItem(LAST_WORKSPACE_STORAGE_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!) as Record<string, unknown>;
    expect(Object.keys(parsed).toSorted()).toEqual(["entries", "version"]);
    expect(parsed).toEqual({
      version: 1,
      entries: [
        {
          kind: "thread",
          environmentId: ENV_LOCAL,
          threadId: T_1,
          projectId: P_1,
        },
      ],
    });

    // Opting out clears stored identifiers and prevents further writes.
    writeReopenLastWorkspacePreference(false);
    expect(readReopenLastWorkspacePreference()).toBe(false);
    expect(env.storage.getItem(REOPEN_LAST_WORKSPACE_STORAGE_KEY)).toBe("false");
    expect(env.storage.getItem(LAST_WORKSPACE_STORAGE_KEY)).toBeNull();
    expect(
      writeLastWorkspaceTarget({
        kind: "draft",
        environmentId: ENV_LOCAL,
        projectId: P_1,
        draftId: D_1,
      }),
    ).toBe(false);
    expect(readLastWorkspaceState()).toBeNull();

    // Re-enabling reverses opt-out and records new workspace identifiers cleanly.
    writeReopenLastWorkspacePreference(true);
    expect(readReopenLastWorkspacePreference()).toBe(true);
    expect(
      writeLastWorkspaceTarget({
        kind: "draft",
        environmentId: ENV_LOCAL,
        projectId: P_1,
        draftId: D_1,
      }),
    ).toBe(true);
    expect(
      writeLastWorkspaceTarget({
        kind: "thread",
        environmentId: ENV_REMOTE,
        threadId: T_2,
        projectId: P_1,
      }),
    ).toBe(true);
    // Retains the local workspace behind the newer remote one for safe offline fallback.
    expect(readLastWorkspaceState()).toEqual({
      version: 1,
      entries: [
        { kind: "thread", environmentId: ENV_REMOTE, threadId: T_2, projectId: P_1 },
        { kind: "draft", environmentId: ENV_LOCAL, projectId: P_1, draftId: D_1 },
      ],
    });
  });

  it("never overwrites corrupt or unreadable storage on read and degrades safely on write failures", () => {
    using env = setupStorage();

    for (const badValue of [
      "not-json",
      '{"version":99,"entries":[]}',
      '{"version":1,"entries":[{"kind":"thread","environmentId":"","threadId":"t1"}]}',
    ]) {
      env.storage.setItem(LAST_WORKSPACE_STORAGE_KEY, badValue);
      const setItemSpy = vi.spyOn(env.storage, "setItem");
      const removeItemSpy = vi.spyOn(env.storage, "removeItem");
      expect(readLastWorkspaceState()).toBeNull();
      expect(
        writeLastWorkspaceTarget({ kind: "project", environmentId: ENV_LOCAL, projectId: P_1 }),
      ).toBe(false);
      expect(setItemSpy).not.toHaveBeenCalled();
      expect(removeItemSpy).not.toHaveBeenCalled();
      expect(env.storage.getItem(LAST_WORKSPACE_STORAGE_KEY)).toBe(badValue);
      setItemSpy.mockRestore();
      removeItemSpy.mockRestore();
    }

    env.storage.clear();
    vi.spyOn(env.storage, "getItem").mockImplementationOnce(() => {
      throw new Error("storage blocked");
    });
    expect(readLastWorkspaceState()).toBeNull();

    vi.spyOn(env.storage, "setItem").mockImplementationOnce(() => {
      throw new Error("quota exceeded");
    });
    expect(
      writeLastWorkspaceTarget({
        kind: "project",
        environmentId: ENV_LOCAL,
        projectId: P_1,
      }),
    ).toBe(false);
  });

  it("enforces one-shot startup gate across root launch, deep links, and welcome bypass", () => {
    using _env = setupStorage();

    observeInitialStartupRoute({ pathname: "/" });
    expect(isStartupWorkspaceEligible()).toBe(true);
    consumeStartupWorkspaceRouting();
    expect(isStartupWorkspaceEligible()).toBe(false);

    resetStartupWorkspaceGateForTests();
    observeInitialStartupRoute({ pathname: "/settings/general" });
    expect(isStartupWorkspaceEligible()).toBe(false);

    resetStartupWorkspaceGateForTests();
    observeInitialStartupRoute({ pathname: "/" });
    expect(isStartupWorkspaceEligible()).toBe(true);
    markStartupWorkspaceBypassed();
    expect(isStartupWorkspaceEligible()).toBe(false);
  });
});
