import { RunId, ThreadId, type PreviewVersion } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { pairReveal, railChips, roveIndex, splitAddress } from "./CompareShell.logic";

const version = (id: string, number: number): PreviewVersion => ({
  id,
  threadId: ThreadId.make("thread"),
  runId: RunId.make(`run-${id}`),
  tabId: "tab",
  runtime: "server",
  profileId: null,
  root: "",
  route: "/",
  port: 5173,
  siteKey: "site",
  version: number,
  branch: null,
  checkpoint: null,
  width: 1280,
  height: 800,
  scrollX: 0,
  scrollY: 0,
  createdAt: "2026-12-17T14:14:00.000Z",
});

describe("compare room chrome", () => {
  it("lists the chat's versions oldest first, keeping each side through a swap", () => {
    const newestFirst = [version("c", 3), version("b", 2), version("a", 1)];
    const chips = (before: string, after: string, hasLive: boolean) =>
      railChips(newestFirst, before, after, hasLive).map(
        ({ version, side, live }) => `${version.version}:${side ?? "-"}${live ? ":live" : ""}`,
      );
    expect(chips("b", "c", true)).toEqual(["1:-", "2:before", "3:after:live"]);
    expect(chips("c", "a", true)).toEqual(["1:after", "2:-", "3:before:live"]);
    expect(chips("a", "c", false)).toEqual(["1:before", "2:-", "3:after"]);

    const design: PreviewVersion = {
      ...version("d", 2),
      siteKey: "design",
      source: { kind: "design", snapshotId: "d", number: 2 },
    };
    const against = (versions: PreviewVersion[]) =>
      railChips(versions, "d", "c", true).map(({ version, live }) => [version.id, live]);
    expect(against([version("c", 3), version("a", 1), design])).toEqual([
      ["d", false],
      ["a", false],
      ["c", true],
    ]);
    expect(against([design])).toEqual([["d", false]]);
  });

  it("moves roving focus with wrapping, mirrored arrows in RTL, and Home and End", () => {
    expect(roveIndex("ArrowRight", 2, 3, "horizontal")).toBe(0);
    expect(roveIndex("ArrowLeft", 0, 3, "horizontal")).toBe(2);
    expect(roveIndex("ArrowLeft", 0, 3, "horizontal", true)).toBe(1);
    expect(roveIndex("ArrowDown", 0, 3, "horizontal")).toBeNull();
    expect(roveIndex("ArrowUp", 1, 3, "vertical")).toBe(0);
    expect(roveIndex("ArrowUp", -1, 3, "vertical")).toBe(2);
    expect(roveIndex("End", 0, 3, "vertical")).toBe(2);
    expect(roveIndex("Home", 2, 0, "vertical")).toBeNull();
  });

  it("scrolls the rail to show the pair, or After when both don't fit", () => {
    const box = { top: 100, bottom: 300 };
    expect(pairReveal(box, { top: 150, bottom: 170 }, { top: 200, bottom: 220 })).toBe(0);
    expect(pairReveal(box, { top: 330, bottom: 350 }, { top: 200, bottom: 220 })).toBe(50);
    expect(pairReveal(box, { top: 500, bottom: 520 }, { top: 20, bottom: 40 })).toBe(220);
    expect(pairReveal(box, null, { top: 40, bottom: 60 })).toBe(-60);
    expect(pairReveal(box, null, null)).toBe(0);
  });

  it("dims only a dev server address's path", () => {
    expect(splitAddress("localhost:5173/")).toEqual({ host: "localhost:5173", path: "/" });
    expect(splitAddress("127.0.0.1:3000/rooms/harbor")).toEqual({
      host: "127.0.0.1:3000",
      path: "/rooms/harbor",
    });
    expect(splitAddress("apps/site/about.html")).toEqual({
      host: "apps/site/about.html",
      path: "",
    });
    expect(splitAddress("/index.html")).toEqual({ host: "/index.html", path: "" });
  });
});
