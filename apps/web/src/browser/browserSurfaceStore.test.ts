import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  acquireBrowserSurface,
  disposeBrowserSurface,
  pruneBrowserSurfaces,
  useBrowserSurfaceStore,
} from "./browserSurfaceStore";

describe("browserSurfaceStore", () => {
  beforeEach(() => {
    useBrowserSurfaceStore.setState({ activityByTabId: {}, byTabId: {} });
  });

  it("ignores updates and releases from a stale surface lease", () => {
    const tabId = "leased-browser-surface";
    const staleRect = { x: 0, y: 0, width: 500, height: 700 };
    const liveRect = { x: 10, y: 20, width: 900, height: 640 };
    const staleLease = acquireBrowserSurface(tabId);
    staleLease.present(staleRect, true);

    const liveLease = acquireBrowserSurface(tabId);
    liveLease.present(liveRect, true);
    expect(staleLease.present(staleRect, true)).toBe(false);
    staleLease.release();

    expect(useBrowserSurfaceStore.getState().byTabId[tabId]).toMatchObject({
      rect: liveRect,
      visible: true,
    });
  });

  it("removes unowned closed surfaces while leaving active owned surfaces intact", () => {
    const owned = acquireBrowserSurface("owned-tab");
    owned.present({ x: 0, y: 0, width: 640, height: 480 }, true);
    const closed = acquireBrowserSurface("closed-tab");
    closed.present({ x: 0, y: 0, width: 640, height: 480 }, true);
    closed.release();

    disposeBrowserSurface("owned-tab");
    disposeBrowserSurface("closed-tab");
    expect(useBrowserSurfaceStore.getState().byTabId["owned-tab"]).toBeDefined();
    expect(useBrowserSurfaceStore.getState().byTabId["closed-tab"]).toBeUndefined();

    const stale = acquireBrowserSurface("stale-tab");
    stale.present({ x: 0, y: 0, width: 400, height: 300 }, true);
    stale.release();
    pruneBrowserSurfaces(new Set(["owned-tab"]));
    expect(useBrowserSurfaceStore.getState().byTabId["stale-tab"]).toBeUndefined();
    expect(useBrowserSurfaceStore.getState().byTabId["owned-tab"]).toBeDefined();
    owned.release();
  });
});
