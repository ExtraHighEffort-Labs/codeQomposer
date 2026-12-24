import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { closeTab, createTab, stopBrowserRecording } = vi.hoisted(() => ({
  closeTab: vi.fn<(tabId: string) => Promise<void>>(async () => undefined),
  createTab: vi.fn<() => Promise<void>>(),
  stopBrowserRecording: vi.fn(async () => null),
}));

vi.mock("~/components/preview/previewBridge", () => ({
  previewBridge: { closeTab, createTab },
}));

vi.mock("./browserRecording", () => ({
  stopBrowserRecording,
}));

import { acquireDesktopTab, reclaimDesktopTab } from "./desktopTabLifetime";
import { useBrowserPointerStore } from "./browserPointerStore";
import { acquireBrowserSurface, useBrowserSurfaceStore } from "./browserSurfaceStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";

describe("desktopTabLifetime", () => {
  beforeEach(() => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    useBrowserSurfaceStore.setState({ activityByTabId: {}, byTabId: {} });
    useBrowserPointerStore.setState({ byTabId: {} });
    closeTab.mockClear();
    createTab.mockClear();
    stopBrowserRecording.mockClear();
    vi.stubGlobal("window", globalThis);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("waits for an in-flight close before recreating a reacquired tab", async () => {
    vi.useFakeTimers();
    let resolveClose: (() => void) | undefined;
    createTab.mockResolvedValue(undefined);
    closeTab.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveClose = resolve;
      }),
    );

    const initial = acquireDesktopTab("tab_close_reacquire");
    await initial.ready;
    initial.release();
    await vi.advanceTimersByTimeAsync(0);

    expect(closeTab).toHaveBeenCalledWith("tab_close_reacquire");

    const reacquired = acquireDesktopTab("tab_close_reacquire");
    expect(createTab).toHaveBeenCalledTimes(1);

    resolveClose?.();
    await reacquired.ready;
    expect(createTab).toHaveBeenCalledTimes(2);
  });

  it("releases surface and pointer state after a closed desktop tab settles", async () => {
    vi.useFakeTimers();
    createTab.mockResolvedValue(undefined);
    const tabId = "tab_closed_asset_cleanup";
    const lease = acquireDesktopTab(tabId);
    await lease.ready;

    const surface = acquireBrowserSurface(tabId);
    surface.present({ x: 0, y: 0, width: 800, height: 600 }, true);
    surface.release();
    useBrowserPointerStore.getState().apply({
      tabId,
      phase: "click",
      x: 120,
      y: 240,
      sequence: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    lease.release();
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    await Promise.resolve();

    expect(useBrowserSurfaceStore.getState().byTabId[tabId]).toBeUndefined();
    expect(useBrowserPointerStore.getState().byTabId[tabId]).toBeUndefined();
  });

  it("serializes reclaim close before waking with preserved zoom and color scheme", async () => {
    vi.useFakeTimers();
    let finishReclaimClose: (() => void) | undefined;
    createTab.mockResolvedValue(undefined);
    closeTab.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishReclaimClose = resolve;
      }),
    );

    const initial = acquireDesktopTab("tab_reclaim_order");
    await initial.ready;

    const reclaiming = reclaimDesktopTab("tab_reclaim_order");
    await Promise.resolve();
    expect(closeTab).toHaveBeenCalledWith("tab_reclaim_order");

    initial.release();
    await vi.advanceTimersByTimeAsync(0);
    const woken = acquireDesktopTab("tab_reclaim_order", undefined, {
      zoomFactor: 1.5,
      colorScheme: "dark",
    });
    expect(createTab).toHaveBeenCalledTimes(1);

    finishReclaimClose?.();
    await reclaiming;
    await woken.ready;
    expect(createTab).toHaveBeenLastCalledWith("tab_reclaim_order", {
      zoomFactor: 1.5,
      colorScheme: "dark",
    });

    woken.release();
    await vi.advanceTimersByTimeAsync(0);
  });
});
