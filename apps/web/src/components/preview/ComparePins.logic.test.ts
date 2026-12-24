import { COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  beginSending,
  clearPins,
  EMPTY_PIN_DRAFT,
  finishSending,
  keepPinDraft,
  latestPinDraft,
  movePin,
  nudgedSpot,
  openPin,
  PIN_DRAFT_LIMIT,
  pinDraftKey,
  pinPageLabel,
  pinPlacement,
  pinReadiness,
  placePin,
  removePin,
  restorePins,
  spotIn,
  writeNote,
  type PinDraft,
  type PinDraftEntry,
} from "./ComparePins.logic";

const at = "2026-12-17T14:31:00.000Z";
const written = (draft: PinDraft, id: string, note: string) =>
  openPin(writeNote(draft, id, note), null);
const twoNotes = () => {
  const one = written(placePin(EMPTY_PIN_DRAFT, { x: 0.2, y: 0.3 }, "a", at), "a", "Headline");
  return written(placePin(one, { x: 0.7, y: 0.9 }, "b", at), "b", "Guests");
};

describe("compare pin drafts", () => {
  it("never leaves a pin without a note behind", () => {
    const first = placePin(EMPTY_PIN_DRAFT, { x: 0.2, y: 0.3 }, "a", at);
    const moved = placePin(first, { x: 0.6, y: 0.7 }, "b", at);
    expect(moved.pins).toEqual([{ id: "a", x: 0.6, y: 0.7, note: "", createdAt: at }]);
    expect(moved.openId).toBe("a");
    expect(openPin(moved, null)).toMatchObject({ pins: [], openId: null });

    const kept = written(moved, "a", "Headline");
    const blank = placePin(kept, { x: 0.1, y: 0.1 }, "b", at);
    expect(openPin(blank, "a")).toMatchObject({ pins: kept.pins, openId: "a" });
    expect(openPin(writeNote(blank, "b", "   "), null).pins).toEqual(kept.pins);
  });

  it("restores the last removal until the next change", () => {
    const draft = openPin(twoNotes(), "b");
    const removed = removePin(draft, "a");
    expect(removed.pins.map((pin) => pin.id)).toEqual(["b"]);
    expect(restorePins(removed)).toMatchObject({ pins: draft.pins, openId: "b", removed: null });
    expect(restorePins(movePin(removed, "b", { x: 0, y: 0 })).pins).toHaveLength(1);

    const cleared = clearPins(draft);
    expect(cleared).toMatchObject({ pins: [], removed: { count: 2 } });
    expect(restorePins(cleared).pins).toEqual(draft.pins);
    expect(clearPins(placePin(EMPTY_PIN_DRAFT, { x: 0, y: 0 }, "c", at)).removed).toBeNull();
  });

  it("holds the notes still while they send and keeps them unless they went", () => {
    const sending = beginSending(openPin(twoNotes(), "a"));
    expect(sending).toMatchObject({ status: "sending", openId: null });
    for (const change of [
      (draft: PinDraft) => placePin(draft, { x: 0.5, y: 0.5 }, "c", at),
      (draft: PinDraft) => writeNote(draft, "a", "Changed"),
      (draft: PinDraft) => movePin(draft, "a", { x: 0.9, y: 0.9 }),
      (draft: PinDraft) => removePin(draft, "a"),
      clearPins,
      beginSending,
    ]) {
      expect(change(sending)).toBe(sending);
    }
    expect(finishSending(sending, "unsent")).toMatchObject({
      pins: sending.pins,
      status: "unsent",
    });
    expect(finishSending(sending, "sent")).toEqual({ ...EMPTY_PIN_DRAFT, status: "sent" });
    expect(finishSending(twoNotes(), "sent")).toEqual(twoNotes());
  });

  it("sends only notes that are all written and fit one comment", () => {
    const blank = placePin(twoNotes(), { x: 0.5, y: 0.5 }, "c", at);
    expect(pinReadiness(blank.pins)).toMatchObject({ ready: false, unwritten: 2 });
    expect(beginSending(blank)).toBe(blank);

    const long = "x".repeat(COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS);
    const tooLong = written(placePin(twoNotes(), { x: 0.5, y: 0.5 }, "c", at), "c", long);
    expect(pinReadiness(tooLong.pins)).toMatchObject({ ready: false, tooLong: true });
    expect(beginSending(tooLong)).toBe(tooLong);
  });

  it("keeps a bounded set of drafts, newest last, and never drops one that is sending", () => {
    const entry = (id: string, draft: PinDraft): PinDraftEntry => ({
      scope: "env/thread",
      versionId: "version",
      captureId: id,
      draft,
    });
    const busy = beginSending(twoNotes());
    let entries: ReadonlyMap<string, PinDraftEntry> = keepPinDraft(
      new Map(),
      "busy",
      entry("busy", busy),
    );
    for (let index = 0; index <= PIN_DRAFT_LIMIT; index++) {
      entries = keepPinDraft(entries, `k${index}`, entry(`c${index}`, twoNotes()));
    }
    expect(entries.size).toBe(PIN_DRAFT_LIMIT);
    expect(entries.has("busy")).toBe(true);
    expect(entries.has("k0")).toBe(false);

    const newest = written(placePin(EMPTY_PIN_DRAFT, { x: 0, y: 0 }, "n", at), "n", "Newest");
    entries = keepPinDraft(entries, "k1", entry("c1", newest));
    expect([...entries.keys()].at(-1)).toBe("k1");
    expect(latestPinDraft(entries, "env/thread", "version")).toBe(newest);
    expect(latestPinDraft(entries, "env/other", "version")).toBeNull();

    entries = keepPinDraft(entries, "k1", entry("c1", EMPTY_PIN_DRAFT));
    expect(entries.has("k1")).toBe(false);
    expect(pinDraftKey("env/thread", "version", "c1")).not.toBe(
      pinDraftKey("env/thread", "version", "c2"),
    );
  });

  it("keeps pins and their notes on the picture without drifting", () => {
    let spot = { x: 0.98, y: 0.02 };
    for (let step = 0; step < 3; step++) spot = nudgedSpot(spot, "ArrowRight", false)!;
    expect(spot).toEqual({ x: 1, y: 0.02 });
    expect(nudgedSpot({ x: 0.1, y: 0.2 }, "ArrowUp", true)).toEqual({ x: 0.1, y: 0.15 });
    expect(nudgedSpot({ x: 0.1, y: 0.1 }, "Enter", false)).toBeNull();
    let drift = { x: 0, y: 0 };
    for (let step = 0; step < 30; step++) drift = nudgedSpot(drift, "ArrowDown", false)!;
    expect(drift.y).toBe(0.3);

    const box = { left: 100, top: 50, width: 400, height: 200 };
    expect(spotIn(box, 200, 100)).toEqual({ x: 0.25, y: 0.25 });
    expect(spotIn(box, 900, 0)).toEqual({ x: 1, y: 0 });
    expect(spotIn({ ...box, width: 0 }, 200, 100)).toBeNull();

    const corner = { x: 0.957, y: 0.056 };
    expect(pinPlacement(corner, { width: 1319, height: 656 })).toEqual({
      side: "left",
      block: "under",
      leanLeft: false,
      hang: false,
    });
    expect(pinPlacement(corner, { width: 360, height: 225 })).toMatchObject({
      leanLeft: true,
      hang: true,
    });
    expect(pinPlacement({ x: 0.3, y: 0.25 }, { width: 1319, height: 656 }).block).toBe("below");
    expect(pinPlacement({ x: 0.52, y: 0.92 }, { width: 1319, height: 656 })).toMatchObject({
      side: "left",
      block: "above",
    });
  });

  it("labels the page by its local address, within the context record limit", () => {
    const page = { root: "site", route: "/index.html", port: null };
    expect(pinPageLabel({ ...page, port: 5173, route: "/rooms" })).toBe("localhost:5173/rooms");
    expect(pinPageLabel(page)).toBe("site/index.html");
    expect(pinPageLabel({ ...page, root: "" })).toBe("index.html");
    const long = pinPageLabel({ ...page, port: 5173, route: `/${"a".repeat(2_047)}` });
    expect(long).toHaveLength(2_048);
    expect(long.endsWith("…")).toBe(true);
  });
});
