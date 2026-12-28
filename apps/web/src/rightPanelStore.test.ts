import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, RunId, ThreadId, INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useClosedViewStore } from "./closedViewStore";
import {
  hostRightPanel,
  isPreviewFileSurface,
  migratePersistedRightPanelState,
  pullRequestSurface,
  pullRequestSurfaceId,
  withPullRequestUrlHost,
  selectActiveRightPanel,
  selectActiveRightPanelSurface,
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const refB = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-B"));

beforeEach(() => {
  useClosedViewStore.setState({ entries: [] });
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    terminalObservationsByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
});

async function reloadRightPanelStore() {
  const { storage, name } = useRightPanelStore.persist.getOptions();
  const persisted = await storage!.getItem(name!);
  expect(persisted).not.toBeNull();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  await storage!.setItem(name!, persisted!);
  await useRightPanelStore.persist.rehydrate();
  expect(useRightPanelStore.persist.hasHydrated()).toBe(true);
}

describe("rightPanelStore", () => {
  it("opens a hosted side chat's panel actions in its parent's panel until unhosted", () => {
    const store = useRightPanelStore.getState();
    const unhost = hostRightPanel(refB, refA);
    store.openFile(refB, "src/app.ts");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "file:src/app.ts",
    );
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB).surfaces,
    ).toEqual([]);
    unhost();
    store.openFile(refB, "src/app.ts");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refB)?.id).toBe(
      "file:src/app.ts",
    );
  });

  it("preserves the current preview when a side question opens and closes", () => {
    const store = useRightPanelStore.getState();
    const active = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.openBrowser(refA, "test-page");
    store.openThread(refA, refB.threadId);
    expect(active().activeSurfaceId).toBe("browser:test-page");
    expect(active().inlineQuestion).toBe(refB.threadId);
    store.selectMainChat(refA);
    expect(active().mainChatSelected).toBe(true);
    store.activateSurface(refA, "thread:" + refB.threadId);
    expect(active().mainChatSelected).toBeUndefined();
    expect(active().activeSurfaceId).toBe("browser:test-page");
    store.selectMainChat(refA);
    store.closeSurface(refA, "thread:" + refB.threadId);
    expect(active().inlineQuestion).toBeUndefined();
    expect(active().mainChatSelected).toBeUndefined();
    expect(active().activeSurfaceId).toBe("browser:test-page");
    store.close(refA);
    store.openThread(refA, refB.threadId);
    expect(active().activeSurfaceId).toBe("thread:" + refB.threadId);
    store.selectMainChat(refA);
    expect(active().mainChatSelected).toBe(true);
    store.openThread(refA, refB.threadId);
    expect(active().mainChatSelected).toBeUndefined();
  });

  it("records single and bulk tab closes, newest first", () => {
    const store = useRightPanelStore.getState();
    const pr = pullRequestSurface({
      projectId: "project-a",
      repository: "pingdotgg/t3code",
      number: 42,
    });
    store.openFile(refA, "src/app.ts");
    store.open(refA, "device");
    store.openPullRequest(refA, pr);
    store.open(refA, "diff");
    store.closeSurface(refA, pr.id);
    store.closeSurfacesToRight(refA, "device");
    store.closeOtherSurfaces(refA, "file:src/app.ts");
    expect(
      useClosedViewStore
        .getState()
        .entries.map((entry) => (entry.kind === "panel-tab" ? entry.surface.id : null)),
    ).toEqual(["device", "diff", pr.id]);
  });

  it("closes Changes back to the initiating surface, even when its tab has moved", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "studio");
    store.open(refA, "files");
    store.activateSurface(refA, "browser:studio");
    store.open(refA, "diff");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).changes,
    ).toEqual({
      returnTo: "browser:studio",
      docked: true,
    });
    store.moveSurface(refA, "diff", 1);
    store.open(refA, "diff");
    store.closeSurface(refA, "diff");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "browser:studio",
    );

    store.close(refA);
    store.open(refA, "diff");
    store.closeSurface(refA, "diff");
    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.isOpen).toBe(false);
    expect(state.surfaces.map((surface) => surface.id)).toEqual(["browser:studio", "files"]);
  });

  it("browses versions in place and keeps explicit copies independent from the live tab", () => {
    const store = useRightPanelStore.getState();
    const selected = { versionId: "first", version: 1 };
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.openBrowser(refA, "live");
    store.openBrowser(refA, "live", selected);
    expect(state().surfaces).toMatchObject([{ id: "browser:live", snapshot: selected }]);
    store.openSnapshot(refA, selected, true);
    store.openBrowser(refA, "live");
    expect(state().surfaces[0]).not.toHaveProperty("snapshot");
    expect(state().surfaces[1]).toMatchObject({ kind: "snapshot", snapshot: selected });
    store.reconcileBrowserSurfaces(refA, []);
    expect(state().surfaces).toHaveLength(1);
    store.openSnapshot(refA, selected, false);
    store.openSnapshot(refA, { versionId: "second", version: 2 }, false);
    expect(state().surfaces).toMatchObject([
      { id: "snapshot:first", snapshot: selected },
      { id: "snapshot:history", snapshot: { versionId: "second", version: 2 } },
    ]);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB).surfaces,
    ).toEqual([]);
  });

  it("gives each host/device its own tab and preserves renamed tabs", () => {
    const store = useRightPanelStore.getState();
    const android = {
      hostId: "nucbox",
      deviceId: "emulator-5580",
      name: "Pixel",
      platform: "android",
    } as const;
    const ios = { hostId: "macmini", deviceId: "ios-1", name: "iPhone", platform: "ios" } as const;
    store.open(refA, "device");
    store.openDevice(refA, android);
    store.open(refA, "device");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toHaveLength(2);
    store.openDevice(refA, ios);
    let state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      "device:nucbox:emulator-5580",
      "device:macmini:ios-1",
    ]);
    store.renameDevice(refA, "device:nucbox:emulator-5580", "Android test", "Device");
    store.openDevice(refA, android);
    state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces).toHaveLength(2);
    expect(state.surfaces[0]).toMatchObject({ title: "Android test", target: android });
    expect(state.activeSurfaceId).toBe("device:nucbox:emulator-5580");
    store.closeSurface(refA, state.activeSurfaceId!);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toEqual([expect.objectContaining({ target: ios })]);
  });

  it.each(["one"])("keeps device tabs dismissed across reload after closing %s", (mode) => {
    const store = useRightPanelStore.getState();
    const target = {
      hostId: "nucbox",
      deviceId: "emulator-5580",
      name: "Pixel",
      platform: "android",
    } as const;
    store.open(refA, "files");
    store.openDevice(refA, target);
    if (mode === "one") store.closeSurface(refA, "device:nucbox:emulator-5580");
    if (mode === "all") store.closeAllSurfaces(refA);
    if (mode === "others") store.closeOtherSurfaces(refA, "files");
    if (mode === "right") store.closeSurfacesToRight(refA, "files");
    const persisted = JSON.parse(
      JSON.stringify({ byThreadKey: useRightPanelStore.getState().byThreadKey }),
    );
    useRightPanelStore.setState(migratePersistedRightPanelState(persisted));
    store.openDevice(refA, target, true);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.some(
        (surface) => surface.kind === "device",
      ),
    ).toBe(false);
    store.openDevice(refA, target);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.some(
        (surface) => surface.kind === "device",
      ),
    ).toBe(true);
  });

  it("closes a stopped device's tabs in that environment without dismissing them", () => {
    const store = useRightPanelStore.getState();
    const target = {
      hostId: "nucbox",
      deviceId: "emulator-5580",
      name: "Pixel",
      platform: "android",
    } as const;
    const otherEnv = scopeThreadRef("env-2" as EnvironmentId, ThreadId.make("thread-A"));
    for (const ref of [refA, refB, otherEnv]) store.openDevice(ref, target);
    store.closeStoppedDevice("env-1", target);
    const deviceIds = (ref: typeof refA) =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces.map(
        (surface) => surface.id,
      );
    expect([deviceIds(refA), deviceIds(refB), deviceIds(otherEnv)]).toEqual([
      [],
      [],
      ["device:nucbox:emulator-5580"],
    ]);
    store.openDevice(refA, target, true);
    expect(deviceIds(refA)).toEqual(["device:nucbox:emulator-5580"]);
  });

  const completedDiff = { kind: "diff", turnId: RunId.make("turn-1") } as const;
  const linkedPullRequest = pullRequestSurface({
    projectId: "project-a",
    repository: "pingdotgg/t3code",
    number: 42,
  });

  it.each([
    { order: "diff-first", surface: linkedPullRequest },
    { order: "pull-request-first", surface: linkedPullRequest },
  ])(
    "prioritizes $surface.kind over browser and diff with $order delivery",
    ({ order, surface }) => {
      const store = useRightPanelStore.getState();
      store.openBrowser(refA, "existing-browser");
      const revision = store.getUserActionRevision(refA);
      const requests = order === "diff-first" ? [completedDiff, surface] : [surface, completedDiff];
      for (const surface of requests) store.openProactive(refA, surface, revision);
      store.reconcileBrowserSurfaces(refA, ["existing-browser", "agent-browser"]);

      expect(
        selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA),
      ).toEqual(surface);

      store.open(refA, "diff");
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
    },
  );

  it.each([
    { choice: "file", choose: () => useRightPanelStore.getState().openFile(refA, "src/app.ts") },
    { choice: "hide", choose: () => useRightPanelStore.getState().close(refA) },
  ])("keeps a later $choice choice when automatic requests arrive", ({ choose }) => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    const revision = store.getUserActionRevision(refA);
    choose();
    const chosen = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);

    expect(store.openProactive(refA, completedDiff, revision)).toBe(false);
    expect(store.openProactive(refA, linkedPullRequest, revision)).toBe(false);
    expect(
      store.openProactive(refA, { id: "pull-requests", kind: "pull-requests" }, revision),
    ).toBe(false);
    const { isOpen, activeSurfaceId, surfaces } = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect({ isOpen, activeSurfaceId, surfaces }).toEqual({
      isOpen: chosen.isOpen,
      activeSurfaceId: chosen.activeSurfaceId,
      surfaces: chosen.surfaces,
    });
  });

  it.each([
    { name: "Linked items", surface: { id: "pull-requests", kind: "pull-requests" } as const },
    { name: "linked pull request", surface: linkedPullRequest },
  ])(
    "keeps a closed proactive $name tab closed when the thread is revisited",
    async ({ surface }) => {
      const store = useRightPanelStore.getState();
      expect(store.openProactive(refA, surface, store.getUserActionRevision(refA))).toBe(true);

      store.closeSurface(refA, surface.id);
      await reloadRightPanelStore();
      expect(store.openProactive(refA, surface, store.getUserActionRevision(refA))).toBe(false);
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();
    },
  );

  it("offers each completed diff once across dismissal, panel changes, and reload", async () => {
    const store = useRightPanelStore.getState();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state().changes?.docked).toBe(true);
    store.setMaximized(refA, true);
    expect(state().changes?.docked).toBe(false);
    store.setMaximized(refA, false);
    expect(state().changes?.docked).toBe(true);

    store.close(refA);
    expect(state().changes).toBeUndefined();
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    store.open(refA, "files");
    store.openFile(refA, "src/app.ts");
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("file");

    store.closeAllSurfaces(refA);
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    const otherEnvironment = scopeThreadRef("env-2" as EnvironmentId, refA.threadId);
    for (const ref of [refB, otherEnvironment]) {
      expect(store.openProactive(ref, completedDiff, store.getUserActionRevision(ref))).toBe(true);
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, ref)).toBe("diff");
    }

    const nextTurn = { ...completedDiff, turnId: RunId.make("turn-2") };
    expect(store.openProactive(refA, nextTurn, store.getUserActionRevision(refA))).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");

    const completedWhileOpen = { ...completedDiff, turnId: RunId.make("turn-3") };
    const existingDiff = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual(
      existingDiff,
    );
    store.closeSurface(refA, "diff");
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    // A later storage migration must preserve the dismissal, just like an ordinary reload.
    const { storage, name, version } = useRightPanelStore.persist.getOptions();
    const persisted = await storage!.getItem(name!);
    await storage!.setItem(name!, { ...persisted!, version: version! - 1 });
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    expect(
      store.openProactive(
        refA,
        { ...completedDiff, turnId: RunId.make("turn-4") },
        store.getUserActionRevision(refA),
      ),
    ).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
    store.closeSurface(refA, "diff");
    store.open(refA, "diff");
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
  });

  it("does not treat resource reconciliation as a manual choice", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "src/app.ts");
    const revision = store.getUserActionRevision(refA);
    store.reconcileBrowserSurfaces(refA, ["agent-browser"]);
    store.reconcileFileSurfaces(refA, false);

    expect(store.openProactive(refA, completedDiff, revision)).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
  });

  it("opens subagents proactively once per key, preserves dismissal across reload, and allows proactive diff after settle", async () => {
    const store = useRightPanelStore.getState();
    const activePanel = () =>
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA);
    const rev = () => store.getUserActionRevision(refA);
    const initialRevision = rev();

    expect(store.openProactive(refA, { kind: "subagents", key: "c1" }, initialRevision)).toBe(true);
    expect(activePanel()).toBe("subagents");
    expect(store.openProactive(refA, completedDiff, initialRevision)).toBe(true);
    expect(activePanel()).toBe("diff");
    store.open(refA, "subagents");
    expect(
      store.openProactive(refA, { kind: "diff", turnId: RunId.make("turn-2") }, initialRevision),
    ).toBe(false);
    expect(activePanel()).toBe("subagents");

    store.closeSurface(refA, "diff");
    store.closeSurface(refA, "subagents");
    await reloadRightPanelStore();
    expect(store.openProactive(refA, { kind: "subagents", key: "c1" }, rev())).toBe(false);
    expect(activePanel()).toBeNull();
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2" }, rev())).toBe(true);
    expect(activePanel()).toBe("subagents");

    store.close(refA);
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2" }, rev())).toBe(false);
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2,c3" }, rev())).toBe(true);
    expect(activePanel()).toBe("subagents");

    store.closeSurface(refA, "subagents");
    expect(store.openProactive(refA, { kind: "subagents", key: "c1,c2" }, rev())).toBe(false);
    expect(activePanel()).toBeNull();
    // A follow-up joins its child's entry, which was offered under its spawn record id.
    expect(
      store.openProactive(refA, { kind: "subagents", key: "c1|c4|thread:k1,c2,c3" }, rev()),
    ).toBe(false);
    // Its child stays seen once the spawn record drops out of the loaded window.
    expect(store.openProactive(refA, { kind: "subagents", key: "c4|thread:k1" }, rev())).toBe(
      false,
    );
    expect(activePanel()).toBeNull();
  });

  it("shows a design once per request, also after the tab closes and the app reloads", async () => {
    const store = useRightPanelStore.getState();
    const activePanel = () =>
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA);

    store.openRequestedDesign(refA, "request-1");
    await reloadRightPanelStore();
    expect(activePanel()).toBe("design");

    store.closeSurface(refA, "design");
    await reloadRightPanelStore();
    store.openRequestedDesign(refA, "request-1");
    expect(activePanel()).toBeNull();

    store.openRequestedDesign(refA, "request-2");
    expect(activePanel()).toBe("design");
  });

  it("keeps saved linked threads it can show and drops surfaces it cannot", () => {
    const linked = {
      id: "linked-thread:stale-id",
      kind: "linked-thread",
      viaEnvironmentId: "env-1",
      environmentId: "env-b",
      threadId: "there",
      label: "fs-17",
    };
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "linked-thread:stale-id",
          surfaces: [
            linked,
            { ...linked, id: "linked-thread:no-thread", threadId: undefined },
            { id: "hologram:1", kind: "hologram" },
            null,
            { id: "role", kind: "role" },
            { id: "diff", kind: "diff" },
          ],
        },
      },
    });
    expect(selectThreadRightPanelState(migrated.byThreadKey, refA)).toEqual({
      isOpen: true,
      // The saved id no longer names a surface, so the first one left is shown.
      activeSurfaceId: "linked-thread:env-1:env-b:there",
      surfaces: [
        {
          id: "linked-thread:env-1:env-b:there",
          kind: "linked-thread",
          viaEnvironmentId: "env-1",
          environmentId: "env-b",
          threadId: "there",
          label: "fs-17",
          title: null,
        },
        { id: "role", kind: "role" },
        { id: "diff", kind: "diff" },
      ],
    });
  });

  it("opens a side chat or subagent once per thread, and never the panel's own thread", () => {
    const store = useRightPanelStore.getState();
    const child = ThreadId.make("child");
    store.openThread(refA, child);
    store.open(refA, "diff");
    store.openThread(refA, child);
    store.openThread(refA, refA.threadId);
    const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(panel.surfaces.map((surface) => surface.id)).toEqual(["thread:child", "diff"]);
    expect(panel.activeSurfaceId).toBe("thread:child");
  });

  // regression: #56014 a starting subagent switched an active side chat to the Subagents tab
  it("keeps an active side chat in front when subagents are offered proactively", () => {
    const store = useRightPanelStore.getState();
    store.openThread(refA, ThreadId.make("side"));
    const revisionAtTurnStart = store.getUserActionRevision(refA);
    store.openProactive(refA, { kind: "subagents", key: "c1" }, revisionAtTurnStart);
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "thread:side",
    );
  });

  it("adds the subagents tab behind an active side chat, and in front of one that shows no composer", () => {
    const store = useRightPanelStore.getState();
    store.openThread(refA, ThreadId.make("side"));
    const revision = store.getUserActionRevision(refA);
    expect(store.openProactive(refA, { kind: "subagents", key: "c1" }, revision)).toBe(true);
    const behind = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(behind.surfaces.map((surface) => surface.id)).toEqual(["thread:side", "subagents"]);
    expect(behind.activeSurfaceId).toBe("thread:side");

    store.closeSurface(refA, "subagents");
    store.openProactive(
      refA,
      { kind: "subagents", key: "c1,c2", activeThreadYields: true },
      store.getUserActionRevision(refA),
    );
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "subagents",
    );
  });

  // regression: a Source PR in a GitHub checkout opened as a GitHub PR "not found"
  it("takes a host-less pull request's host from its URL", () => {
    const sourcePullRequest = {
      projectId: "project-a",
      repository: "pingdotgg/t3code",
      number: 49038,
      url: "https://source.tanstack.com/@pingdotgg/t3code/pull/49038",
    };
    const hosted = pullRequestSurface({ ...sourcePullRequest, host: "source.tanstack.com" });
    expect(withPullRequestUrlHost(sourcePullRequest)).toEqual({
      ...sourcePullRequest,
      host: "source.tanstack.com",
    });
    expect(withPullRequestUrlHost({ ...sourcePullRequest, host: "github.com" }).host).toBe(
      "github.com",
    );

    const hostless = { ...sourcePullRequest, id: pullRequestSurfaceId(sourcePullRequest) };
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: hostless.id,
          surfaces: [{ ...hostless, kind: "pull-request" }],
        },
      },
    });
    const panel = selectThreadRightPanelState(migrated.byThreadKey, refA);
    expect(panel.surfaces).toEqual([hosted]);
    expect(panel.activeSurfaceId).toBe(hosted.id);

    // Saved beside the hosted tab of the same PR, the two become one, keeping the active tab.
    const both = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: hostless.id,
          surfaces: [
            { ...hosted, detailTab: "summary" },
            { ...hostless, kind: "pull-request", detailTab: "code" },
          ],
        },
      },
    });
    const merged = selectThreadRightPanelState(both.byThreadKey, refA);
    expect(merged.surfaces).toEqual([{ ...hosted, detailTab: "code" }]);
    expect(merged.activeSurfaceId).toBe(hosted.id);
  });

  it("keeps side chat tabs saved before they became thread surfaces", () => {
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "side-chat:side",
          surfaces: [
            { id: "diff", kind: "diff" },
            { id: "side-chat:side", kind: "side-chat", threadId: "side" },
            { id: "side-chat:gone", kind: "side-chat" },
            { id: "thread:stale", kind: "thread", threadId: "sub" },
          ],
        },
      },
    });
    expect(selectThreadRightPanelState(migrated.byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "thread:side",
      surfaces: [
        { id: "diff", kind: "diff" },
        { id: "thread:side", kind: "thread", threadId: "side" },
        { id: "thread:sub", kind: "thread", threadId: "sub" },
      ],
    });
  });

  it.each([
    { kind: "plan", isOpen: true },
    { kind: "plans", isOpen: true },
    { kind: "agents", isOpen: true },
    { kind: "agents", isOpen: false },
  ])("drops $kind with isOpen=$isOpen and falls back", ({ kind, isOpen }) => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen,
            activeSurfaceId: kind,
            surfaces: [{ id: kind, kind }],
          },
          "env-1:thread-B": {
            isOpen,
            activeSurfaceId: kind,
            surfaces: [
              { id: kind, kind },
              { id: "diff", kind: "diff" },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: false,
          activeSurfaceId: null,
          surfaces: [],
        },
        "env-1:thread-B": {
          isOpen: kind === "plans" ? false : isOpen,
          activeSurfaceId: kind === "plans" ? null : "diff",
          surfaces: [{ id: "diff", kind: "diff" }],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("persists only a close, so saved open entries fall back to open by default", () => {
    expect(
      migratePersistedRightPanelState({
        threadPanelVisibilityByThreadKey: {
          "env-1:thread-A": { inlineOpen: false, popoverOpen: true },
          "env-1:thread-B": { inlineOpen: true, popoverOpen: true },
        },
      }),
    ).toEqual({
      byThreadKey: {},
      threadPanelVisibilityByThreadKey: {
        "env-1:thread-A": { inlineOpen: false, popoverOpen: false },
      },
    });
  });

  it("opens and closes thread details for both presentations, and remembers a close across reloads", async () => {
    const visibility = (ref: typeof refA) => {
      const byKey = useRightPanelStore.getState();
      return {
        pinned: selectThreadPanelOpen(byKey, ref, "inline"),
        floating: selectThreadPanelOpen(byKey, ref, "popover"),
      };
    };
    const toggle = (presentation: "inline" | "popover") =>
      useRightPanelStore.getState().toggleThreadPanel(refA, presentation);
    // A new chat pins the card where it fits and never floats it unasked.
    expect(visibility(refA)).toEqual({ pinned: true, floating: false });
    toggle("inline");
    await reloadRightPanelStore();
    expect(visibility(refA)).toEqual({ pinned: false, floating: false });
    expect(visibility(refB)).toEqual({ pinned: true, floating: false });
    toggle("popover");
    expect(visibility(refA)).toEqual({ pinned: true, floating: true });
    await reloadRightPanelStore();
    expect(visibility(refA)).toEqual({ pinned: true, floating: false });
    toggle("popover");
    toggle("popover");
    expect(visibility(refA)).toEqual({ pinned: false, floating: false });
    // Putting the floating card away, as a tap outside does on a phone, is not a close.
    toggle("popover");
    useRightPanelStore.getState().hideFloatingThreadPanel(refA);
    expect(visibility(refA)).toEqual({ pinned: true, floating: false });
    await reloadRightPanelStore();
    expect(visibility(refA)).toEqual({ pinned: true, floating: false });
  });

  it("hides floating thread details for the right panel and brings them back", () => {
    const store = useRightPanelStore.getState();
    const floating = () => selectThreadPanelOpen(useRightPanelStore.getState(), refA, "popover");
    store.toggleThreadPanel(refA, "popover");
    store.open(refA, "diff");
    expect(floating()).toBe(false);
    store.close(refA);
    expect(floating()).toBe(true);

    // Asked for beside the open panel, they stay while it changes tab, and after it closes.
    store.open(refA, "diff");
    store.toggleThreadPanel(refA, "popover");
    store.openThread(refA, ThreadId.make("child-1"));
    expect(floating()).toBe(true);
    // Hiding it beside the panel is not a close; the close button is.
    store.toggleThreadPanel(refA, "popover");
    expect(floating()).toBe(false);
    store.close(refA);
    expect(floating()).toBe(true);
    store.open(refA, "diff");
    store.setThreadPanelOpen(refA, false);
    store.close(refA);
    expect(floating()).toBe(false);
  });

  it("hides a pinned card beside the right panel until it is asked for", () => {
    const store = useRightPanelStore.getState();
    const pinned = (ref = refA) =>
      selectThreadPanelOpen(useRightPanelStore.getState(), ref, "inline");
    expect(pinned()).toBe(true);
    store.open(refA, "diff");
    expect(pinned()).toBe(false);
    expect(pinned(refB)).toBe(true);
    store.toggleThreadPanel(refA, "inline");
    expect(pinned()).toBe(true);
    store.close(refA);
    expect(pinned()).toBe(true);
    // The next panel starts without it again.
    store.open(refA, "diff");
    expect(pinned()).toBe(false);
  });

  it("walks a folder browser up and back down in one tab", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.openFile(refA, "README.md");
    store.openFile(refA, "apps/web/src");

    store.navigateFolder(refA, "file:apps/web/src", "apps", "apps/web/src");
    expect(state().activeSurfaceId).toBe("file:apps");
    expect(state().surfaces).toEqual([
      expect.objectContaining({ id: "file:README.md" }),
      expect.objectContaining({
        id: "file:apps",
        relativePath: "apps",
        folderTrail: "apps/web/src",
      }),
    ]);

    store.navigateFolder(refA, "file:apps", "", "apps/web/src");
    expect(state().surfaces.map((surface) => surface.id)).toEqual(["file:README.md", "files"]);
    expect(state().surfaces[1]).toEqual({
      id: "files",
      kind: "files",
      folderTrail: "apps/web/src",
    });

    store.navigateFolder(refA, "files", "apps/web/src", "apps/web/src");
    expect(state().activeSurfaceId).toBe("file:apps/web/src");
    expect(state().surfaces[1]).toEqual({
      id: "file:apps/web/src",
      kind: "file",
      relativePath: "apps/web/src",
      revealLine: null,
      revealRequestId: 1,
    });
  });

  it("replaces the standalone explorer with peer file surfaces", () => {
    useRightPanelStore.getState().open(refA, "files");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "README.md");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:README.md",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: expect.any(Number),
        },
        {
          id: "file:README.md",
          kind: "file",
          relativePath: "README.md",
          revealLine: null,
          revealRequestId: expect.any(Number),
        },
      ],
    });
  });

  it("reuses a file preview while preserving files opened permanently", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.open(refA, "files");
    store.openFile(refA, "src/index.ts", undefined, "preview");
    store.openFile(refA, "README.md", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual(["file:README.md"]);

    store.openFile(refA, "README.md");
    store.openFile(refA, "src/app.ts", undefined, "preview");
    store.openFile(refA, "README.md", undefined, "preview");
    store.openFile(refA, "package.json", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:README.md",
      "file:package.json",
    ]);
    expect(state().activeSurfaceId).toBe("file:package.json");
    store.keepFile(refA, "package.json");
    expect(
      state().surfaces.find((surface) => surface.id === "file:package.json"),
    ).not.toHaveProperty("tabMode");
    store.openFile(refA, "src/other.ts", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:README.md",
      "file:package.json",
      "file:src/other.ts",
    ]);
    expect(useClosedViewStore.getState().entries).toEqual([]);
  });

  it("keeps hosted and trailing-slash file previews consistently with openFile", () => {
    const store = useRightPanelStore.getState();
    const unhost = hostRightPanel(refB, refA);
    try {
      store.openFile(refB, "src/hosted.ts/", undefined, "preview");
      const preview = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
      expect(preview).toBeDefined();
      expect(isPreviewFileSurface(preview!)).toBe(true);

      store.keepFile(refB, "src/hosted.ts/");
      const kept = selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA);
      expect(kept).toBeDefined();
      expect(kept).not.toHaveProperty("tabMode");
      expect(isPreviewFileSurface(kept!)).toBe(false);
    } finally {
      unhost();
    }
  });

  it("validates persisted file tabMode values and caps preview tabs to one per thread", () => {
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "file:src/second.ts",
          surfaces: [
            {
              id: "attachment:att-1",
              kind: "file",
              relativePath: "README.md",
              revealLine: null,
              revealRequestId: 0,
              tabMode: "preview",
              attachment: {
                type: "file",
                id: "att-1",
                name: "README.md",
                mimeType: "text/markdown",
                sizeBytes: 12,
              },
            },
            {
              id: 123,
              kind: "file",
              relativePath: "src/malformed.ts",
              revealLine: null,
              revealRequestId: 0,
              tabMode: "preview",
            },
            {
              id: "file:src/kept.ts",
              kind: "file",
              relativePath: "src/kept.ts",
              revealLine: null,
              revealRequestId: 1,
              tabMode: "kept",
            },
            {
              id: "file:src/invalid.ts",
              kind: "file",
              relativePath: "src/invalid.ts",
              revealLine: null,
              revealRequestId: 2,
              tabMode: "bogus",
            },
            {
              id: "file:src/first.ts",
              kind: "file",
              relativePath: "src/first.ts",
              revealLine: null,
              revealRequestId: 3,
              tabMode: "preview",
            },
            {
              id: "file:src/second.ts",
              kind: "file",
              relativePath: "src/second.ts",
              revealLine: null,
              revealRequestId: 4,
              tabMode: "preview",
            },
          ],
        },
      },
    });
    const surfaces = migrated.byThreadKey["env-1:thread-A"]?.surfaces ?? [];
    expect(surfaces.filter(isPreviewFileSurface).map((surface) => surface.id)).toEqual([
      "file:src/second.ts",
    ]);
    for (const surface of surfaces) {
      if (surface.id === "file:src/second.ts") {
        expect(surface).toMatchObject({ tabMode: "preview" });
      } else {
        expect(surface).not.toHaveProperty("tabMode");
      }
    }
  });

  it("keeps a workspace file preview when an attachment shares its name", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.openAttachment(refA, {
      type: "file",
      id: "att-readme",
      name: "README.md",
      mimeType: "text/markdown",
      sizeBytes: 12,
    });
    store.openFile(refA, "README.md", undefined, "preview");
    store.keepFile(refA, "README.md");
    store.openFile(refA, "src/other.ts", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "attachment:att-readme",
      "file:README.md",
      "file:src/other.ts",
    ]);
  });

  it("updates line reveal requests when reopening a file surface", () => {
    useRightPanelStore.getState().openFile(refA, "src/index.ts", 42);
    const requestId = () => {
      const surface = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
      if (surface?.kind !== "file") return expect.unreachable();
      return surface.revealRequestId;
    };
    const first = requestId();
    useRightPanelStore.getState().openFile(refA, "src/index.ts", 87, undefined, "note-1");
    expect(requestId()).toBeGreaterThan(first);

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: 87,
          revealRequestId: expect.any(Number),
          revealCommentId: "note-1",
        },
      ],
    });

    useRightPanelStore.getState().openFile(refA, "src/index.ts");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: expect.any(Number),
        },
      ],
    });
  });

  it("settles a file's line reveal only for the request that made it", () => {
    const fileSurface = () => {
      const surface = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
      if (surface?.kind !== "file") return expect.unreachable();
      return surface;
    };
    useRightPanelStore.getState().openFile(refA, "README.md", 12);
    const stale = fileSurface().revealRequestId;
    useRightPanelStore.getState().openFile(refA, "README.md", 30);

    useRightPanelStore.getState().settleFileReveal(refA, "README.md", stale);
    expect(fileSurface().revealLine).toBe(30);

    useRightPanelStore
      .getState()
      .settleFileReveal(refA, "README.md", fileSurface().revealRequestId);
    expect(fileSurface()).toMatchObject({ relativePath: "README.md", revealLine: null });
  });

  it("tracks one surface per pull request", () => {
    const first = { projectId: "project-a", repository: "pingdotgg/t3code", number: 4909 };
    const second = { projectId: "project-a", repository: "pingdotgg/t3code", number: 4910 };
    useRightPanelStore.getState().openPullRequest(refA, first);
    useRightPanelStore.getState().openPullRequest(refA, second);
    const url = "https://gitlab.example.com/pingdotgg/t3code/-/merge_requests/4909";
    useRightPanelStore.getState().openPullRequest(refA, { ...first, url });
    useRightPanelStore.getState().openPullRequest(refA, first);

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      pullRequestSurfaceId(first),
      pullRequestSurfaceId(second),
    ]);
    expect(state.activeSurfaceId).toBe(pullRequestSurfaceId(first));
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({ url });
    expect(state.surfaces[1]).not.toHaveProperty("url");
    expect(state.surfaces[0]).not.toHaveProperty("revealUrl");
  });

  it("tracks split panes and the active pane within a terminal surface", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().splitTerminal(refA, "terminal:term-1", "term-2");

    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-1", "term-2"],
      activeTerminalId: "term-2",
    });

    useRightPanelStore.getState().activateTerminal(refA, "terminal:term-1", "term-1");
    useRightPanelStore.getState().closeTerminal(refA, "terminal:term-1", "term-1");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-2"],
      activeTerminalId: "term-2",
    });
  });

  it("closing the final terminal pane removes its surface and closes the panel", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeTerminal(refA, "terminal:term-1", "term-1");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("closing the active surface activates a neighboring surface", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeSurface(refA, "terminal:term-1");

    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "browser:tab-a",
    );
  });

  it("hides the panel when browser reconciliation removes its last session tab", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "tab-a");
    store.reconcileBrowserSurfaces(refA, []);
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });

    store.openBrowser(refA, "tab-b");
    store.open(refA, "diff");
    store.reconcileBrowserSurfaces(refA, []);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({ isOpen: true, activeSurfaceId: "diff" });
  });

  it("skips the store write when browser reconciliation changes nothing", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "tab-a");
    let writes = 0;
    const unsubscribe = useRightPanelStore.subscribe(() => {
      writes += 1;
    });
    store.reconcileBrowserSurfaces(refA, ["tab-a"]);
    store.reconcileBrowserSurfaces(refA, ["tab-a", "tab-hidden"], new Set(["tab-hidden"]));
    store.reconcileBrowserSurfaces(refB, []);
    unsubscribe();
    expect(writes).toBe(0);
  });

  it("skips the store write when file reconciliation changes nothing", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    store.openFile(refA, "src/app.ts");
    let writes = 0;
    const unsubscribe = useRightPanelStore.subscribe(() => {
      writes += 1;
    });
    store.reconcileFileSurfaces(refA, true);
    store.reconcileFileSurfaces(refA, false);
    store.reconcileFileSurfaces(refA, false);
    store.reconcileFileSurfaces(refB, false);
    unsubscribe();
    expect(writes).toBe(1);
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [{ id: "diff", kind: "diff" }],
      changes: { returnTo: "file:src/app.ts", docked: true },
    });
  });

  it("drops panel terminals the server stopped listing, even behind another tab", () => {
    const store = useRightPanelStore.getState();
    store.openTerminal(refA, "term-1");
    store.splitTerminal(refA, "terminal:term-1", "term-2");
    store.openTerminal(refA, "term-3");
    store.openTerminal(refA, "term-4");
    store.open(refA, "diff");
    store.openTerminal(refB, "term-1");
    const revision = store.getUserActionRevision(refA);
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    const surfaceIds = () => state().surfaces.map((surface) => surface.id);

    // The first listing is a baseline; term-4 is not listed yet, as right after this client opens it.
    store.reconcileTerminalSurfaces(refA, ["term-1", "term-2", "term-3"], "manager-1");
    expect(surfaceIds()).toEqual(["terminal:term-1", "terminal:term-3", "terminal:term-4", "diff"]);

    // An unchanged listing, such as a summary update, writes nothing.
    const unchanged = useRightPanelStore.getState();
    store.reconcileTerminalSurfaces(refA, ["term-3", "term-2", "term-1", "other"], "manager-1");
    expect(useRightPanelStore.getState()).toBe(unchanged);

    // Another thread's listing, as while the user is away from this one, leaves it alone.
    store.reconcileTerminalSurfaces(refB, [], "manager-1");
    store.reconcileTerminalSurfaces(refA, ["term-1", "term-4"], "manager-1");
    expect(state()).toMatchObject({
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [
        { id: "terminal:term-1", terminalIds: ["term-1"], activeTerminalId: "term-1" },
        { id: "terminal:term-4" },
        { id: "diff" },
      ],
    });

    // A different manager can list nothing before old sessions reattach.
    store.reconcileTerminalSurfaces(refA, [], "manager-2");
    expect(surfaceIds()).toEqual(["terminal:term-1", "terminal:term-4", "diff"]);
    store.reconcileTerminalSurfaces(refA, ["term-1", "term-4"], "manager-2");
    store.reconcileTerminalSurfaces(refA, [], "manager-2");
    expect(state()).toMatchObject({
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [{ id: "diff" }],
    });
    expect(store.getUserActionRevision(refA)).toBe(revision);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB).surfaces,
    ).toMatchObject([{ id: "terminal:term-1" }]);
  });

  it("moves a surface to a new index and keeps it there through browser reconciliation", () => {
    const store = useRightPanelStore.getState();
    store.openTerminal(refA, "term-1");
    store.openBrowser(refA, "tab-a");
    store.open(refA, "diff");
    const revision = store.getUserActionRevision(refA);
    const surfaceIds = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.map(
        (surface) => surface.id,
      );

    store.moveSurface(refA, "browser:tab-a", 0);
    expect(surfaceIds()).toEqual(["browser:tab-a", "terminal:term-1", "diff"]);
    store.moveSurface(refA, "browser:tab-a", 2);
    expect(surfaceIds()).toEqual(["terminal:term-1", "diff", "browser:tab-a"]);
    store.moveSurface(refA, "browser:tab-a", 0);

    store.reconcileBrowserSurfaces(refA, ["tab-a", "tab-b"]);
    expect(surfaceIds()).toEqual(["browser:tab-a", "terminal:term-1", "diff", "browser:tab-b"]);
    store.moveSurfaces(refA, ["terminal:term-1", "diff"], "browser:tab-b");
    expect(surfaceIds()).toEqual(["browser:tab-a", "browser:tab-b", "terminal:term-1", "diff"]);
    store.moveSurfaces(refA, ["terminal:term-1", "diff"], "browser:tab-a");
    expect(surfaceIds()).toEqual(["terminal:term-1", "diff", "browser:tab-a", "browser:tab-b"]);
    expect(store.getUserActionRevision(refA)).toBe(revision);
  });

  it("promotes a moved preview file tab without altering unmoved previews", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.open(refA, "diff");
    store.openFile(refA, "README.md");
    store.openFile(refA, "src/preview.ts", undefined, "preview");

    store.moveSurfaces(refA, ["diff"], "file:README.md");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:README.md",
      "diff",
      "file:src/preview.ts",
    ]);
    const stillPreview = state().surfaces.find((surface) => surface.id === "file:src/preview.ts");
    expect(stillPreview).toBeDefined();
    expect(isPreviewFileSurface(stillPreview!)).toBe(true);

    store.moveSurfaces(refA, ["file:src/preview.ts"], "file:src/preview.ts");
    const afterNoop = state().surfaces.find((surface) => surface.id === "file:src/preview.ts");
    expect(afterNoop).toBeDefined();
    expect(isPreviewFileSurface(afterNoop!)).toBe(true);

    store.moveSurfaces(refA, ["file:src/preview.ts"], "file:README.md");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:src/preview.ts",
      "file:README.md",
      "diff",
    ]);
    const promoted = state().surfaces.find((surface) => surface.id === "file:src/preview.ts");
    expect(promoted).toBeDefined();
    expect(promoted).not.toHaveProperty("tabMode");
    expect(isPreviewFileSurface(promoted!)).toBe(false);

    store.openFile(refA, "src/next.ts", undefined, "preview");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:src/preview.ts",
      "file:README.md",
      "diff",
      "file:src/next.ts",
    ]);
  });
});

interface TestFaultableStorage extends Storage {
  readonly data: Map<string, string>;
  setFailOnSet: (error: Error | null) => void;
  setFailOnGet: (error: Error | null) => void;
  setFailOnRemove: (error: Error | null) => void;
}

function createTestStorage(
  initial?: ReadonlyArray<readonly [string, string]>,
): TestFaultableStorage {
  const data = new Map<string, string>(initial);
  let failOnSet: Error | null = null;
  let failOnGet: Error | null = null;
  let failOnRemove: Error | null = null;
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
      if (failOnRemove) throw failOnRemove;
      data.delete(key);
    },
    setFailOnSet: (error) => {
      failOnSet = error;
    },
    setFailOnGet: (error) => {
      failOnGet = error;
    },
    setFailOnRemove: (error) => {
      failOnRemove = error;
    },
  };
}

function createSimulatedWindow(storage: Storage) {
  return Object.assign(new EventTarget(), { localStorage: storage });
}

async function loadIsolatedRightPanelModule(storage: Storage) {
  vi.resetModules();
  const windowTarget = createSimulatedWindow(storage);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", windowTarget);
  const mod = await import("./rightPanelStore");
  return { mod, windowTarget };
}

function dispatchWindowStorageEvent(targetWindow: EventTarget, key: string | null) {
  targetWindow.dispatchEvent(Object.assign(new Event("storage"), { key }));
}

describe("rightPanelStore persistence reliability", () => {
  const storageKey = "t3code:right-panel-state:v2";
  const env1 = "env-local" as EnvironmentId;
  const env2 = "env-remote" as EnvironmentId;

  it("merges disjoint edits across two windows, refreshes on storage events, and keeps discards gone", async () => {
    const storage = createTestStorage();
    const threadA = scopeThreadRef(env1, ThreadId.make("multi-a"));
    const threadB = scopeThreadRef(env1, ThreadId.make("multi-b"));
    const threadC = scopeThreadRef(env2, ThreadId.make("multi-c"));

    try {
      const tabA = await loadIsolatedRightPanelModule(storage);
      const tabB = await loadIsolatedRightPanelModule(storage);

      tabA.mod.useRightPanelStore.getState().openFile(threadA, "src/a.ts");

      // Disjoint write from tabB without receiving a storage event must not drop threadA.
      tabB.mod.useRightPanelStore.getState().openFile(threadB, "src/b.ts");
      tabB.mod.useRightPanelStore.getState().setThreadPanelOpen(threadB, true);
      const persistedAfterDisjoint = JSON.parse(storage.getItem(storageKey)!) as {
        version: number;
        state: { byThreadKey: Record<string, unknown> };
      };
      expect(persistedAfterDisjoint.state.byThreadKey[scopedThreadKey(threadA)]).toBeDefined();
      expect(persistedAfterDisjoint.state.byThreadKey[scopedThreadKey(threadB)]).toBeDefined();
      expect(
        tabB.mod.selectThreadPanelOpen(tabB.mod.useRightPanelStore.getState(), threadB, "popover"),
      ).toBe(true);

      // Storage event refreshes tabB with threadA while preserving tabB's ephemeral popover state.
      dispatchWindowStorageEvent(tabB.windowTarget, storageKey);
      expect(
        tabB.mod.selectActiveRightPanelSurface(
          tabB.mod.useRightPanelStore.getState().byThreadKey,
          threadA,
        )?.id,
      ).toBe("file:src/a.ts");
      expect(
        tabB.mod.selectThreadPanelOpen(tabB.mod.useRightPanelStore.getState(), threadB, "popover"),
      ).toBe(true);

      // The right panel opening and closing in the other window moves the card aside and back.
      const floating = () =>
        tabB.mod.selectThreadPanelOpen(tabB.mod.useRightPanelStore.getState(), threadB, "popover");
      dispatchWindowStorageEvent(tabA.windowTarget, storageKey);
      tabA.mod.useRightPanelStore.getState().close(threadB);
      dispatchWindowStorageEvent(tabB.windowTarget, storageKey);
      tabA.mod.useRightPanelStore.getState().show(threadB);
      dispatchWindowStorageEvent(tabB.windowTarget, storageKey);
      expect(floating()).toBe(false);
      tabA.mod.useRightPanelStore.getState().close(threadB);
      dispatchWindowStorageEvent(tabB.windowTarget, storageKey);
      expect(floating()).toBe(true);
      tabA.mod.useRightPanelStore.getState().show(threadB);

      // A close in the other window closes this window's floating card too.
      tabA.mod.useRightPanelStore.getState().setThreadPanelOpen(threadB, false);
      dispatchWindowStorageEvent(tabB.windowTarget, storageKey);
      expect(
        tabB.mod.selectThreadPanelOpen(tabB.mod.useRightPanelStore.getState(), threadB, "popover"),
      ).toBe(false);

      // TabA intentionally discards threadA; tabB edits disjoint threadC without a storage event.
      dispatchWindowStorageEvent(tabA.windowTarget, storageKey);
      tabA.mod.useRightPanelStore.getState().removeThread(threadA);
      tabB.mod.useRightPanelStore.getState().open(threadC, "diff");

      // Reload twice: discarded threadA stays gone while threadB and threadC survive.
      for (let reload = 0; reload < 2; reload += 1) {
        const reopened = await loadIsolatedRightPanelModule(storage);
        const byKey = reopened.mod.useRightPanelStore.getState().byThreadKey;
        expect(byKey[scopedThreadKey(threadA)]).toBeUndefined();
        expect(reopened.mod.selectActiveRightPanelSurface(byKey, threadB)?.id).toBe(
          "file:src/b.ts",
        );
        expect(reopened.mod.selectActiveRightPanelSurface(byKey, threadC)?.id).toBe("diff");
      }

      // Clearing storage resets baseline to empty rather than dropping a subsequent sibling write.
      const tabClearA = await loadIsolatedRightPanelModule(storage);
      const tabClearB = await loadIsolatedRightPanelModule(storage);
      await tabClearB.mod.useRightPanelStore.persist.clearStorage();
      tabClearA.mod.useRightPanelStore.getState().open(threadA, "files");
      tabClearB.mod.useRightPanelStore.getState().open(threadB, "diff");
      const afterClear = await loadIsolatedRightPanelModule(storage);
      expect(
        afterClear.mod.selectActiveRightPanelSurface(
          afterClear.mod.useRightPanelStore.getState().byThreadKey,
          threadA,
        )?.id,
      ).toBe("files");
      expect(
        afterClear.mod.selectActiveRightPanelSurface(
          afterClear.mod.useRightPanelStore.getState().byThreadKey,
          threadB,
        )?.id,
      ).toBe("diff");
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("preserves current use on quota and unavailable storage errors and exposes status/flush API", async () => {
    const storage = createTestStorage();
    const ref = scopeThreadRef(env1, ThreadId.make("quota-thread"));
    try {
      const { mod } = await loadIsolatedRightPanelModule(storage);
      const listener = vi.fn();
      const unsubscribe = mod.subscribeRightPanelPersistence(listener);

      expect(mod.getRightPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        reason: null,
      });

      mod.useRightPanelStore.getState().openFile(ref, "src/acknowledged.ts");
      const acknowledgedRaw = storage.getItem(storageKey)!;

      storage.setFailOnSet(new Error("QuotaExceededError"));
      expect(() => mod.useRightPanelStore.getState().open(ref, "diff")).not.toThrow();
      expect(
        mod.selectActiveRightPanelSurface(mod.useRightPanelStore.getState().byThreadKey, ref)?.id,
      ).toBe("diff");
      expect(storage.getItem(storageKey)).toBe(acknowledgedRaw);
      expect(mod.getRightPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: true,
        failed: true,
        incompatible: false,
        corrupt: false,
        reason: "quota",
      });
      expect(listener).toHaveBeenCalled();
      expect(mod.flushRightPanelPersistence()).toEqual({ ok: false, reason: "quota" });

      storage.setFailOnSet(null);
      expect(mod.flushRightPanelPersistence()).toEqual({ ok: true });
      expect(mod.getRightPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        reason: null,
      });

      const reloaded = await loadIsolatedRightPanelModule(storage);
      expect(
        reloaded.mod.selectActiveRightPanelSurface(
          reloaded.mod.useRightPanelStore.getState().byThreadKey,
          ref,
        )?.id,
      ).toBe("diff");
      unsubscribe();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }

    // Blocked storage getter (SecurityError) and missing storage still allow in-memory use.
    try {
      vi.resetModules();
      const blockedWindow = new EventTarget();
      Object.defineProperty(blockedWindow, "localStorage", {
        configurable: true,
        get() {
          throw new DOMException("Storage disabled", "SecurityError");
        },
      });
      vi.stubGlobal("window", blockedWindow);
      vi.stubGlobal("localStorage", undefined);
      const blockedMod = await import("./rightPanelStore");
      expect(blockedMod.getRightPanelPersistenceStatus()).toEqual({
        durable: false,
        pending: false,
        failed: false,
        incompatible: false,
        corrupt: false,
        reason: "unavailable",
      });
      expect(() => blockedMod.useRightPanelStore.getState().open(ref, "diff")).not.toThrow();
      expect(
        blockedMod.selectActiveRightPanelSurface(
          blockedMod.useRightPanelStore.getState().byThreadKey,
          ref,
        )?.id,
      ).toBe("diff");
      expect(blockedMod.flushRightPanelPersistence()).toEqual({
        ok: false,
        reason: "unavailable",
      });
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("rejects corrupt and newer-incompatible state without overwriting while migrating supported old state", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ref = scopeThreadRef(env1, ThreadId.make("compat-thread"));
    const neighborRef = scopeThreadRef(env1, ThreadId.make("neighbor-thread"));

    try {
      // Corrupt JSON is rejected without overwriting, even across subsequent edits and flush.
      const corruptRaw = "{broken-json";
      const corruptStorage = createTestStorage([[storageKey, corruptRaw]]);
      const corruptMod = (await loadIsolatedRightPanelModule(corruptStorage)).mod;
      expect(corruptMod.useRightPanelStore.persist.hasHydrated()).toBe(true);
      expect(corruptMod.getRightPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: true,
        incompatible: false,
        corrupt: true,
        reason: "corrupt",
      });
      corruptMod.useRightPanelStore.getState().open(ref, "diff");
      expect(
        corruptMod.selectActiveRightPanelSurface(
          corruptMod.useRightPanelStore.getState().byThreadKey,
          ref,
        )?.id,
      ).toBe("diff");
      expect(corruptStorage.getItem(storageKey)).toBe(corruptRaw);
      expect(corruptMod.flushRightPanelPersistence()).toEqual({ ok: false, reason: "corrupt" });
      expect(corruptStorage.getItem(storageKey)).toBe(corruptRaw);

      // Newer-incompatible version (v18) is rejected without overwriting or logging migration error.
      const futureRaw = JSON.stringify({
        version: 18,
        state: {
          byThreadKey: {
            [scopedThreadKey(ref)]: {
              isOpen: true,
              activeSurfaceId: "future:widget",
              surfaces: [{ id: "future:widget", kind: "future-widget" }],
            },
          },
        },
      });
      const futureStorage = createTestStorage([[storageKey, futureRaw]]);
      const futureMod = (await loadIsolatedRightPanelModule(futureStorage)).mod;
      expect(futureMod.getRightPanelPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: true,
        incompatible: true,
        corrupt: false,
        reason: "incompatible",
      });
      futureMod.useRightPanelStore.getState().open(ref, "files");
      expect(
        futureMod.selectActiveRightPanelSurface(
          futureMod.useRightPanelStore.getState().byThreadKey,
          ref,
        )?.id,
      ).toBe("files");
      expect(futureStorage.getItem(storageKey)).toBe(futureRaw);
      expect(futureMod.flushRightPanelPersistence()).toEqual({
        ok: false,
        reason: "incompatible",
      });
      expect(errorSpy).not.toHaveBeenCalled();

      // Current version with entry-level corruption and extra optional fields recovers valid neighbors.
      const mixedStorage = createTestStorage([
        [
          storageKey,
          JSON.stringify({
            version: 17,
            state: {
              byThreadKey: {
                [scopedThreadKey(neighborRef)]: {
                  isOpen: true,
                  activeSurfaceId: "diff",
                  surfaces: [
                    { id: "diff", kind: "diff", futureTabHint: "split" },
                    { id: "unknown:1", kind: "unknown-kind" },
                  ],
                },
                "env-local:corrupt-entry": "not-an-object",
              },
              futureStoreField: { compatible: true },
            },
          }),
        ],
      ]);
      const mixedMod = (await loadIsolatedRightPanelModule(mixedStorage)).mod;
      expect(mixedMod.getRightPanelPersistenceStatus().failed).toBe(false);
      expect(
        mixedMod.selectThreadRightPanelState(
          mixedMod.useRightPanelStore.getState().byThreadKey,
          neighborRef,
        ).surfaces,
      ).toEqual([{ id: "diff", kind: "diff" }]);
      expect(
        mixedMod.useRightPanelStore.getState().byThreadKey["env-local:corrupt-entry"],
      ).toBeUndefined();

      // Version 16 saved an open side chat under its own kind; it comes back as a thread tab.
      const sideChatStorage = createTestStorage([
        [
          storageKey,
          JSON.stringify({
            version: 16,
            state: {
              byThreadKey: {
                [scopedThreadKey(ref)]: {
                  isOpen: true,
                  activeSurfaceId: "side-chat:side",
                  surfaces: [
                    { id: "agent-run", kind: "agent-run" },
                    { id: "side-chat:side", kind: "side-chat", threadId: "side" },
                  ],
                },
              },
            },
          }),
        ],
      ]);
      const sideChatMod = (await loadIsolatedRightPanelModule(sideChatStorage)).mod;
      expect(sideChatMod.getRightPanelPersistenceStatus().failed).toBe(false);
      expect(
        sideChatMod.selectThreadRightPanelState(
          sideChatMod.useRightPanelStore.getState().byThreadKey,
          ref,
        ),
      ).toEqual({
        isOpen: true,
        activeSurfaceId: "thread:side",
        surfaces: [
          { id: "agent-run", kind: "agent-run" },
          { id: "thread:side", kind: "thread", threadId: "side" },
        ],
      });
    } finally {
      errorSpy.mockRestore();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("isolates environments and never stores private browser tabs or credentials", async () => {
    const storage = createTestStorage();
    const sharedThreadId = ThreadId.make("same-thread-id");
    const localRef = scopeThreadRef(env1, sharedThreadId);
    const remoteRef = scopeThreadRef(env2, sharedThreadId);
    const privateOnlyRef = scopeThreadRef(env1, ThreadId.make("private-only"));

    try {
      const { mod } = await loadIsolatedRightPanelModule(storage);
      const store = mod.useRightPanelStore.getState();

      store.openFile(localRef, "src/local.ts");
      const { applyPreviewServerSnapshot } = await import("./previewStateStore");
      applyPreviewServerSnapshot(localRef, {
        threadId: localRef.threadId,
        tabId: "tab-private",
        profileId: INCOGNITO_BROWSER_PROFILE_ID,
        navStatus: { _tag: "Idle" },
        canGoBack: false,
        canGoForward: false,
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      const unhost = mod.hostRightPanel(privateOnlyRef, localRef);
      try {
        store.openBrowser(privateOnlyRef, "tab-private");
        expect(storage.getItem(storageKey)).not.toContain("tab-private");
      } finally {
        unhost();
      }
      store.openBrowser(localRef, "tab-private");
      store.openBrowser(privateOnlyRef, "tab-secret", undefined, { private: true });
      store.openPullRequest(localRef, {
        projectId: "proj-1",
        host: "alice:secret-host-pw@GitHub.COM",
        repository: "acme/app",
        number: 7,
        url: "https://alice:secret-pw@github.com/acme/app/pull/7?token=topsecret&tab=files#issuecomment-2",
        revealUrl: "https://alice:secret-pw@github.com/acme/app/pull/7?access_token=abc#c1",
      });
      store.openAttachment(localRef, {
        type: "file",
        id: "att-1",
        name: "spec.pdf",
        mimeType: "application/pdf",
        sizeBytes: 128,
        previewUrl: "https://host.example/file?sig=signed-secret-token",
      });
      store.openFile(remoteRef, "src/remote.ts");
      store.openPullRequest(mod.PULL_REQUESTS_PANEL_REF, {
        environmentId: env1,
        projectId: "proj-1",
        repository: "acme/app",
        number: 9,
      });
      store.openPullRequest(mod.PULL_REQUESTS_PANEL_REF, {
        environmentId: env2,
        projectId: "proj-2",
        repository: "acme/other",
        number: 10,
      });

      // Private tab remains usable in memory during the session.
      expect(
        mod
          .selectThreadRightPanelState(mod.useRightPanelStore.getState().byThreadKey, localRef)
          .surfaces.some((s) => s.id === "browser:tab-private"),
      ).toBe(true);
      expect(
        mod.selectActiveRightPanelSurface(
          mod.useRightPanelStore.getState().byThreadKey,
          privateOnlyRef,
        )?.id,
      ).toBe("browser:tab-secret");

      // Storage must contain zero private tabs, zero credentials/tokens, and zero signed previewUrls.
      const raw = storage.getItem(storageKey)!;
      expect(raw).not.toContain("tab-private");
      expect(raw).not.toContain("tab-secret");
      expect(raw).not.toContain("private-only");
      expect(raw).not.toContain("secret-pw");
      expect(raw).not.toContain("secret-host-pw");
      expect(raw).not.toContain("topsecret");
      expect(raw).not.toContain("access_token");
      expect(raw).not.toContain("signed-secret-token");
      expect(raw).toContain("tab=files");
      expect(raw).toContain("#issuecomment-2");

      // reconcileBrowserSurfaces marks private tabs so they stay out of storage too.
      store.reconcileBrowserSurfaces(
        remoteRef,
        ["tab-pub", "tab-incog"],
        undefined,
        undefined,
        new Set(["tab-incog"]),
      );
      expect(storage.getItem(storageKey)!).toContain("tab-pub");
      expect(storage.getItem(storageKey)!).not.toContain("tab-incog");

      // Clearing env1 removes env1 threads and cross-env PR surfaces while preserving env2.
      mod.clearRightPanelEnvironment(env1);
      expect(
        mod.selectThreadRightPanelState(
          mod.useRightPanelStore.getState().byThreadKey,
          mod.PULL_REQUESTS_PANEL_REF,
        ).surfaces,
      ).toHaveLength(1);

      const reloaded = await loadIsolatedRightPanelModule(storage);
      expect(
        reloaded.mod.useRightPanelStore.getState().byThreadKey[scopedThreadKey(localRef)],
      ).toBeUndefined();
      expect(
        reloaded.mod
          .selectThreadRightPanelState(
            reloaded.mod.useRightPanelStore.getState().byThreadKey,
            remoteRef,
          )
          .surfaces.map((s) => s.id),
      ).toEqual(["file:src/remote.ts", "browser:tab-pub"]);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
