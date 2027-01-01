import { RunId, ThreadId, type PreviewVersion } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  dayHeading,
  historyDays,
  historyPrompt,
  initialFocusId,
  openDayKeys,
  revealDelta,
  shortCheckpoint,
} from "./PreviewVersionHistory.logic";

it("shows complete numbered notes alongside typed text without exposing internal links", () => {
  const link = "[#1 (429, 313 px) cheeks](t3-context://v1/preview-annotation/pin)";
  const comment =
    "#1 (429, 313 px) <div> [1,2 30×40 px] rounder cheeks\n#2 (2, 5 px) fluffier ears";
  expect(historyPrompt("Please fix " + link, (id) => (id === "pin" ? comment : undefined))).toBe(
    "Please fix #1 rounder cheeks\n#2 fluffier ears",
  );
  expect(historyPrompt(link)).toBe("#1 cheeks");
  expect(historyPrompt("[cat](https://example.com) (1, 2 px)")).toBe(
    "[cat](https://example.com) (1, 2 px)",
  );
});

// Local wall-clock times, so day grouping holds in every time zone.
const at = (day: number, hour: number, year = 2026) => new Date(year, 11, day, hour, 14);

function version(id: string, number: number, savedAt: Date): PreviewVersion {
  return {
    id,
    threadId: ThreadId.make("inn"),
    runId: RunId.make(`run-${id}`),
    tabId: "page",
    runtime: "server",
    profileId: null,
    root: "",
    route: "/",
    port: 5173,
    siteKey: "inn-main",
    version: number,
    branch: "main",
    checkpoint: null,
    width: 754,
    height: 734,
    scrollX: 0,
    scrollY: 0,
    createdAt: savedAt.toISOString(),
  };
}

// Newest first, as the server lists them.
const third = version("c", 3, at(17, 15));
const second = version("b", 2, at(17, 14));
const first = version("a", 1, at(16, 9));
const versions = [third, second, first];

const flags = (selectedId: string | null, liveId: string | null) =>
  historyDays(versions, selectedId, liveId).map((day) => [
    day.key,
    day.entries.map(
      (entry) =>
        `${entry.version.id}${entry.viewing ? " viewing" : ""}${entry.live ? " live" : ""}${entry.current ? " current" : ""}`,
    ),
  ]);

describe("version history", () => {
  it("reads newest first by local day and marks what Preview shows", () => {
    // An older snapshot in Preview: gold on it, the live page keeps its own mark.
    expect(flags("a", "c")).toEqual([
      ["2026-12-17", ["c live", "b"]],
      ["2026-12-16", ["a viewing current"]],
    ]);
    // The live page in Preview is not a snapshot.
    expect(flags("c", "c")).toEqual([
      ["2026-12-17", ["c live current", "b"]],
      ["2026-12-16", ["a"]],
    ]);
    // Nothing of this site in Preview: the live version still describes the site.
    expect(flags(null, "c")).toEqual([
      ["2026-12-17", ["c live current", "b"]],
      ["2026-12-16", ["a"]],
    ]);
    // A selection from elsewhere and no live tab leave every card collapsed.
    expect(flags("gone", null)).toEqual([
      ["2026-12-17", ["c", "b"]],
      ["2026-12-16", ["a"]],
    ]);
    expect(historyDays(versions, null, null)[0]?.at).toBe(third.createdAt);
  });

  it("unfolds the newest day, the most recent versions and the day Preview shows", () => {
    const saved = (day: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        version(`${day}-${index}`, day * 100 - index, at(day, 20 - index)),
      );
    const open = (list: PreviewVersion[], shown: string | null = null) => [
      ...openDayKeys(historyDays(list, null, null), [shown]),
    ];
    const busy = [...saved(17, 8), ...saved(16, 2), ...saved(15, 3)];
    expect(open(busy)).toEqual(["2026-12-17"]);
    expect(open(busy, "15-1")).toEqual(["2026-12-17", "2026-12-15"]);
    expect(open([...saved(17, 2), ...saved(16, 3), ...saved(15, 1)])).toEqual([
      "2026-12-17",
      "2026-12-16",
    ]);
  });

  it("focuses the card Preview shows, else the newest version", () => {
    expect(initialFocusId(versions, "a", "c")).toBe("a");
    expect(initialFocusId(versions, null, "b")).toBe("b");
    expect(initialFocusId(versions, "gone", null)).toBe("c");
    expect(initialFocusId([], null, null)).toBeNull();
  });

  it.each([
    [at(17, 9), { relative: "today", name: "Thursday", date: "Dec 17" }],
    [at(16, 23), { relative: "yesterday", name: "Wednesday", date: "Dec 16" }],
    [at(11, 8), { relative: null, name: "Friday", date: "Dec 11" }],
    [at(10, 8), { relative: null, name: "December 10", date: null }],
    [at(30, 8, 2025), { relative: null, name: "December 30, 2025", date: null }],
    [at(18, 8), { relative: null, name: "December 18", date: null }],
  ])("names the day of %s", (day, heading) => {
    expect(dayHeading(day, at(17, 15).getTime(), "en-US")).toEqual(heading);
  });

  it.each([
    ["a41c09e5f3b2d8c7e6a1", "a41c09e"],
    ["refs/t3/checkpoints/thread/turn/12", "12"],
    ["3f2a9c1e-7b4d-4e8a-9c2f-1d5e6b7a8c9d", "3f2a9c1"],
    ["checkpoint-2/", "checkpoint-2"],
  ])("shortens checkpoint %s", (checkpoint, short) => {
    expect(shortCheckpoint(checkpoint)).toBe(short);
  });

  it.each([
    [{ top: 120, bottom: 300 }, 0],
    [{ top: 40, bottom: 200 }, -60],
    [{ top: 400, bottom: 560 }, 60],
    [{ top: 450, bottom: 1000 }, 350],
  ])("scrolls %o into the list by %d", (item, delta) => {
    expect(revealDelta(item, { top: 100, bottom: 500 })).toBe(delta);
  });
});
