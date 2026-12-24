import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  browserMiniPlayerSource,
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "./previewMiniPlayerStore";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const tabA = browserMiniPlayerSource("tab-a");
const tabB = browserMiniPlayerSource("tab-b");

beforeEach(() => {
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
});

const player = () =>
  selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, refA);

describe("previewMiniPlayerStore", () => {
  it("ignores stale updates after the floating tab changes", () => {
    const { open, move, setMinimized } = usePreviewMiniPlayerStore.getState();
    open(refA, tabA);
    open(refA, tabB);
    move(refA, "browser:tab-a", { x: 100, y: 100 });
    setMinimized(refA, "browser:tab-a", true);

    expect(player()).toEqual({
      source: tabB,
      position: null,
      width: null,
      minimized: null,
    });
  });

  it("keeps a minimized player minimized until the person asks to see it", () => {
    const { open, close, resize, setMinimized } = usePreviewMiniPlayerStore.getState();
    open(refA, tabA);
    setMinimized(refA, "browser:tab-a", true);
    // An agent's reveal, of the same tab or the next one, is not the person asking.
    open(refA, tabA);
    open(refA, tabB);
    expect(player()).toMatchObject({ source: tabB, minimized: true });

    open(refA, tabB, { expanded: true });
    expect(player()?.minimized).toBe(false);
    resize(refA, "browser:tab-b", 400);
    expect(player()).toMatchObject({ width: 400, minimized: false });

    close(refA);
    open(refA, tabB);
    expect(player()?.minimized).toBeNull();
  });
});
