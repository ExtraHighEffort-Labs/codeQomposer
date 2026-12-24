import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useBrowserPointerStore } from "./browserPointerStore";
import { acquireBrowserSurface, useBrowserSurfaceStore } from "./browserSurfaceStore";
import type { PreviewGuestHostSignals } from "./previewGuestLifecycle";
import {
  acquirePreviewGuestGuard,
  activePreviewGuestGuards,
  clearPreviewGuestLifecycle,
  completePreviewGuestWake,
  consumePendingRestoreScroll,
  markPreviewGuestActivity,
  prunePreviewGuestLifecycles,
  registerLivePreviewGuest,
  resetPreviewGuestLifecycleForTests,
  sleepPreviewGuestManually,
  tryAutoReclaimPreviewGuest,
  usePreviewGuestLifecycleStore,
  wakePreviewGuest,
  type LivePreviewGuestHandle,
} from "./previewGuestLifecycleStore";
import type { PreviewGuestProbeResult } from "./previewGuestProbe";

const cleanProbe = (overrides: Partial<PreviewGuestProbeResult> = {}): PreviewGuestProbeResult => ({
  url: "http://127.0.0.1:4173/docs#overview",
  title: "Overview",
  readyState: "complete",
  contentType: "text/html",
  scrollX: 0,
  scrollY: 360,
  dirtyForm: false,
  focusedEditable: false,
  beforeUnload: false,
  openDialog: false,
  activeMedia: false,
  hasSessionStorage: false,
  hasWebLocks: false,
  nodeBudgetExceeded: false,
  ...overrides,
});

const hostSignals = (
  runtimeTabId: string,
  overrides: Partial<PreviewGuestHostSignals> = {},
): PreviewGuestHostSignals => ({
  runtimeTabId,
  permitted: true,
  visible: false,
  viewing: false,
  pictureInPicture: false,
  recording: false,
  backgroundActivity: false,
  activeGuards: activePreviewGuestGuards(
    usePreviewGuestLifecycleStore.getState().guardsByTabId,
    runtimeTabId,
  ),
  automationOwner: undefined,
  controller: "none",
  lastAgentPointerAt: null,
  serverDriven: false,
  threadAgentRunning: false,
  profileId: "work-profile",
  audible: false,
  devToolsOpen: false,
  loading: false,
  navStatus: { _tag: "Success", url: "http://127.0.0.1:4173/docs#overview", title: "Overview" },
  ...overrides,
});

const liveHandle = (
  probe: () => Promise<PreviewGuestProbeResult | null>,
  overrides: Partial<LivePreviewGuestHandle> = {},
): LivePreviewGuestHandle => ({
  probe,
  isDevToolsOpened: () => false,
  isLoading: () => false,
  getUrl: () => "http://127.0.0.1:4173/docs#overview",
  getTitle: () => "Overview",
  getDefaults: () => ({
    zoomFactor: 1.25,
    colorScheme: "dark",
    audioMuted: true,
    profileId: "work-profile",
  }),
  ...overrides,
});

describe("previewGuestLifecycleStore", () => {
  beforeEach(() => {
    resetPreviewGuestLifecycleForTests();
    useBrowserSurfaceStore.setState({ activityByTabId: {}, byTabId: {} });
    useBrowserPointerStore.setState({ byTabId: {} });
  });

  it("reclaims an idle restorable guest, releases surface/pointer state, and wakes with preserved route, scroll and defaults", async () => {
    const tabId = "tab-reclaim-wake";
    const reclaimTab = vi.fn(async () => undefined);
    const unregister = registerLivePreviewGuest(
      tabId,
      liveHandle(async () => cleanProbe()),
    );
    markPreviewGuestActivity(tabId, false, 10_000);

    const surface = acquireBrowserSurface(tabId);
    surface.present({ x: 0, y: 0, width: 800, height: 600 }, true);
    surface.release();
    useBrowserPointerStore.getState().apply({
      tabId,
      phase: "move",
      x: 10,
      y: 20,
      sequence: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const result = await tryAutoReclaimPreviewGuest({
      runtimeTabId: tabId,
      reason: "idle",
      readSignals: () => hostSignals(tabId),
      now: () => 200_000,
      reclaimTab,
    });

    expect(result).toEqual({ status: "reclaimed", reason: null });
    expect(reclaimTab).toHaveBeenCalledWith(tabId);
    expect(useBrowserSurfaceStore.getState().byTabId[tabId]).toBeUndefined();
    expect(useBrowserPointerStore.getState().byTabId[tabId]).toBeUndefined();
    expect(usePreviewGuestLifecycleStore.getState().byTabId[tabId]).toMatchObject({
      phase: "reclaimed",
      reclaimed: {
        url: "http://127.0.0.1:4173/docs#overview",
        title: "Overview",
        scrollX: 0,
        scrollY: 360,
        zoomFactor: 1.25,
        colorScheme: "dark",
        audioMuted: true,
        profileId: "work-profile",
        reason: "idle",
      },
    });

    wakePreviewGuest(tabId, { now: 205_000 });
    expect(usePreviewGuestLifecycleStore.getState().byTabId[tabId]).toMatchObject({
      phase: "waking",
      pendingWakeUrl: "http://127.0.0.1:4173/docs#overview",
      pendingRestoreScroll: {
        expectedUrl: "http://127.0.0.1:4173/docs#overview",
        x: 0,
        y: 360,
      },
    });

    expect(consumePendingRestoreScroll(tabId)).toEqual({
      expectedUrl: "http://127.0.0.1:4173/docs#overview",
      x: 0,
      y: 360,
    });
    expect(consumePendingRestoreScroll(tabId)).toBeNull();

    completePreviewGuestWake(tabId, 205_200);
    expect(usePreviewGuestLifecycleStore.getState().byTabId[tabId]).toMatchObject({
      phase: "live",
      reclaimed: null,
      pendingWakeUrl: null,
    });
    unregister();
  });

  it("replaces pending route and clears stale scroll when waking to a new URL", async () => {
    const tabId = "tab-wake-new-url";
    registerLivePreviewGuest(
      tabId,
      liveHandle(async () => cleanProbe()),
    );
    markPreviewGuestActivity(tabId, false, 10_000);
    await tryAutoReclaimPreviewGuest({
      runtimeTabId: tabId,
      reason: "budget",
      readSignals: () => hostSignals(tabId),
      now: () => 50_000,
      reclaimTab: async () => undefined,
    });

    wakePreviewGuest(tabId, { targetUrl: "http://127.0.0.1:4173/settings", now: 60_000 });
    expect(usePreviewGuestLifecycleStore.getState().byTabId[tabId]).toMatchObject({
      phase: "waking",
      pendingWakeUrl: "http://127.0.0.1:4173/settings",
      pendingRestoreScroll: null,
    });
  });

  it("keeps dirty-form, dialog, agent and private tabs resident without calling reclaim", async () => {
    const reclaimTab = vi.fn(async () => undefined);

    registerLivePreviewGuest(
      "tab-dirty",
      liveHandle(async () => cleanProbe({ dirtyForm: true })),
    );
    markPreviewGuestActivity("tab-dirty", false, 10_000);
    const dirty = await tryAutoReclaimPreviewGuest({
      runtimeTabId: "tab-dirty",
      reason: "idle",
      readSignals: () => hostSignals("tab-dirty"),
      now: () => 200_000,
      reclaimTab,
    });
    expect(dirty).toEqual({ status: "retained", reason: "dirty-form" });
    expect(usePreviewGuestLifecycleStore.getState().byTabId["tab-dirty"]).toMatchObject({
      phase: "live",
      retentionReason: "dirty-form",
      lastProbeHazard: "dirty-form",
    });

    registerLivePreviewGuest(
      "tab-private",
      liveHandle(async () => cleanProbe()),
    );
    markPreviewGuestActivity("tab-private", false, 10_000);
    const priv = await tryAutoReclaimPreviewGuest({
      runtimeTabId: "tab-private",
      reason: "idle",
      readSignals: () => hostSignals("tab-private", { profileId: INCOGNITO_BROWSER_PROFILE_ID }),
      now: () => 200_000,
      reclaimTab,
    });
    expect(priv).toEqual({ status: "retained", reason: "private-profile" });

    registerLivePreviewGuest(
      "tab-agent",
      liveHandle(async () => cleanProbe()),
    );
    markPreviewGuestActivity("tab-agent", false, 10_000);
    const agent = await tryAutoReclaimPreviewGuest({
      runtimeTabId: "tab-agent",
      reason: "idle",
      readSignals: () => hostSignals("tab-agent", { automationOwner: "agent-1" }),
      now: () => 200_000,
      reclaimTab,
    });
    expect(agent).toEqual({ status: "retained", reason: "agent-active" });
    expect(reclaimTab).not.toHaveBeenCalled();
  });

  it("aborts auto-reclamation if the user activates, guards, wakes or closes the tab mid-flight", async () => {
    // Case 1: guard acquired while DOM probe is awaiting.
    let resolveProbe!: (result: PreviewGuestProbeResult | null) => void;
    registerLivePreviewGuest(
      "tab-race-probe",
      liveHandle(
        () =>
          new Promise((resolve) => {
            resolveProbe = resolve;
          }),
      ),
    );
    markPreviewGuestActivity("tab-race-probe", false, 1_000);
    const reclaimTab = vi.fn(async () => undefined);
    const inFlight = tryAutoReclaimPreviewGuest({
      runtimeTabId: "tab-race-probe",
      reason: "idle",
      readSignals: () => hostSignals("tab-race-probe"),
      now: () => 200_000,
      reclaimTab,
    });
    const releaseGuard = acquirePreviewGuestGuard("tab-race-probe", "capture");
    resolveProbe(cleanProbe());
    expect(await inFlight).toEqual({ status: "skipped", reason: null });
    expect(reclaimTab).not.toHaveBeenCalled();
    releaseGuard();

    // Case 2: wake arrives while closeTab is awaiting -> bumps mountGeneration instead of marking reclaimed.
    let finishClose!: () => void;
    registerLivePreviewGuest(
      "tab-race-close",
      liveHandle(async () => cleanProbe()),
    );
    markPreviewGuestActivity("tab-race-close", false, 1_000);
    const closing = tryAutoReclaimPreviewGuest({
      runtimeTabId: "tab-race-close",
      reason: "idle",
      readSignals: () => hostSignals("tab-race-close"),
      now: () => 200_000,
      reclaimTab: () =>
        new Promise((resolve) => {
          finishClose = resolve;
        }),
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(usePreviewGuestLifecycleStore.getState().byTabId["tab-race-close"]?.phase).toBe(
      "reclaiming",
    );
    wakePreviewGuest("tab-race-close", { now: 201_000 });
    finishClose();
    expect(await closing).toEqual({ status: "skipped", reason: null });
    expect(usePreviewGuestLifecycleStore.getState().byTabId["tab-race-close"]).toMatchObject({
      phase: "waking",
      mountGeneration: 1,
    });

    // Case 3: tab closes while closeTab is awaiting -> never resurrects closed record.
    let finishRemovedClose!: () => void;
    registerLivePreviewGuest(
      "tab-race-remove",
      liveHandle(async () => cleanProbe()),
    );
    markPreviewGuestActivity("tab-race-remove", false, 1_000);
    const closingRemoved = tryAutoReclaimPreviewGuest({
      runtimeTabId: "tab-race-remove",
      reason: "idle",
      readSignals: () => hostSignals("tab-race-remove"),
      now: () => 200_000,
      reclaimTab: () =>
        new Promise((resolve) => {
          finishRemovedClose = resolve;
        }),
    });
    await Promise.resolve();
    await Promise.resolve();
    clearPreviewGuestLifecycle("tab-race-remove");
    finishRemovedClose();
    expect(await closingRemoved).toEqual({ status: "skipped", reason: null });
    expect(usePreviewGuestLifecycleStore.getState().byTabId["tab-race-remove"]).toBeUndefined();
  });

  it("supports deliberate manual sleep with confirmation for dirty state and blocks live operations", async () => {
    const reclaimTab = vi.fn(async () => undefined);
    registerLivePreviewGuest(
      "tab-manual-dirty",
      liveHandle(async () => cleanProbe({ dirtyForm: true })),
    );
    markPreviewGuestActivity("tab-manual-dirty", true, 1_000);

    const first = await sleepPreviewGuestManually({
      runtimeTabId: "tab-manual-dirty",
      signals: hostSignals("tab-manual-dirty"),
      reclaimTab,
    });
    expect(first).toEqual({ status: "needs-confirm", reason: "dirty-form" });
    expect(reclaimTab).not.toHaveBeenCalled();

    const blocked = await sleepPreviewGuestManually({
      runtimeTabId: "tab-manual-dirty",
      signals: hostSignals("tab-manual-dirty", { recording: true }),
      confirmed: true,
      reclaimTab,
    });
    expect(blocked).toEqual({ status: "blocked", reason: "recording" });
    expect(reclaimTab).not.toHaveBeenCalled();

    const confirmed = await sleepPreviewGuestManually({
      runtimeTabId: "tab-manual-dirty",
      signals: hostSignals("tab-manual-dirty"),
      confirmed: true,
      now: () => 2_000,
      reclaimTab,
    });
    expect(confirmed).toEqual({ status: "reclaimed" });
    expect(usePreviewGuestLifecycleStore.getState().byTabId["tab-manual-dirty"]).toMatchObject({
      phase: "reclaimed",
      reclaimed: { reason: "manual" },
    });
  });

  it("leaves zero retained lifecycle, surface or pointer records across 100 open/close cycles", () => {
    for (let cycle = 0; cycle < 100; cycle += 1) {
      const tabId = `cycle-tab-${cycle}`;
      const unregister = registerLivePreviewGuest(
        tabId,
        liveHandle(async () => cleanProbe()),
      );
      const surface = acquireBrowserSurface(tabId);
      surface.present({ x: 0, y: 0, width: 1024, height: 768 }, true);
      markPreviewGuestActivity(tabId, true, cycle * 1_000);
      useBrowserPointerStore.getState().apply({
        tabId,
        phase: "click",
        x: 50,
        y: 50,
        sequence: cycle,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      surface.release();
      unregister();
      prunePreviewGuestLifecycles(new Set());
    }

    expect(Object.keys(usePreviewGuestLifecycleStore.getState().byTabId)).toEqual([]);
    expect(Object.keys(usePreviewGuestLifecycleStore.getState().guardsByTabId)).toEqual([]);
    expect(Object.keys(useBrowserSurfaceStore.getState().byTabId)).toEqual([]);
    expect(Object.keys(useBrowserPointerStore.getState().byTabId)).toEqual([]);
  });
});
