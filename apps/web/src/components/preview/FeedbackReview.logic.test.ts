import { describe, expect, it } from "vite-plus/test";

import {
  addMask,
  dropIndex,
  movePinTo,
  removeMask,
  replaceMask,
  restoreOrder,
  shareSummary,
  undoMask,
} from "./FeedbackReview.logic";
import { nudgeArea, rectBetween } from "./feedbackAreas";
import type { FeedbackDraft, FeedbackPin, FeedbackRect } from "./feedbackTypes";

const element = {
  tag: "h1",
  label: "Heading",
  rect: { x: 0, y: 0, width: 0.5, height: 0.2 },
  styles: {},
};
const pin = (id: string, withElement = false): FeedbackPin => ({
  id,
  x: 0.5,
  y: 0.5,
  note: `Note ${id}`,
  hidden: false,
  element: withElement ? element : null,
});
const draftOf = (overrides: Partial<FeedbackDraft> = {}): FeedbackDraft => ({
  id: "d",
  frame: {
    runtimeTabId: "t",
    url: "localhost:5173/",
    title: null,
    src: "data:",
    width: 1280,
    height: 800,
  },
  versionId: null,
  versionNumber: 3,
  tabId: null,
  capturedAt: "2026-12-18T10:00:00.000Z",
  hints: { elements: [], fields: [] },
  pins: [pin("a"), pin("b"), pin("c")],
  masks: [],
  hideSensitive: true,
  includeAddress: true,
  includeElements: true,
  ...overrides,
});
const ids = (draft: FeedbackDraft) => draft.pins.map((entry) => entry.id).join("");
const box: FeedbackRect = { x: 0.1, y: 0.1, width: 0.2, height: 0.2 };

describe("feedback review order", () => {
  it.each([
    [0, 2, "bca"],
    [2, 0, "cab"],
    [1, 9, "acb"],
    [1, -3, "bac"],
  ])("moves the pin at %i to %i", (from, to, order) => {
    const draft = draftOf();
    expect(ids(movePinTo(draft, from, to))).toBe(order);
    expect(ids(draft)).toBe("abc");
  });

  it.each([
    [1, 1],
    [5, 0],
  ])("keeps the same draft when %i to %i changes nothing", (from, to) => {
    const draft = draftOf();
    expect(movePinTo(draft, from, to)).toBe(draft);
  });

  it.each([
    [0, 1, "chab"],
    [2, 0, "bhac"],
    [1, 9, "ahbc"],
  ])("moves shown pin %i to %i around a hidden one", (from, to, order) => {
    const hidden = { ...pin("h"), hidden: true };
    const draft = draftOf({ pins: [pin("a"), hidden, pin("c"), pin("b")] });
    const moved = movePinTo(draft, from, to);
    expect(ids(moved)).toBe(order);
    expect(moved.pins[1]).toBe(hidden);
    expect(ids(restoreOrder(moved, ["a", "h", "c", "b"]))).toBe("ahcb");
  });

  it("restores a remembered order and keeps pins it did not know at the end", () => {
    const moved = { ...draftOf(), pins: [pin("c"), pin("a"), pin("d"), pin("b")] };
    expect(ids(restoreOrder(moved, ["a", "b", "c", "gone"]))).toBe("abcd");
    const same = draftOf();
    expect(restoreOrder(same, ["a", "b", "c"])).toBe(same);
  });

  // Rows at 10, 30 and 50 px.
  it.each([
    [0, 5, 0],
    [0, 35, 1],
    [0, 60, 2],
    [2, 5, 0],
    [2, 25, 1],
    [2, 40, 2],
    [1, 45, 1],
    [1, 55, 2],
  ])("drops row %i at pointer %i into place %i", (from, pointer, place) => {
    expect(dropIndex([10, 30, 50], from, pointer)).toBe(place);
  });
});

describe("feedback review covered areas", () => {
  it.each([
    [
      { x: 0.6, y: 0.7 },
      { x: 0.2, y: 0.1 },
      { x: 0.2, y: 0.1, width: 0.4, height: 0.6 },
    ],
    [
      { x: -0.5, y: 0.5 },
      { x: 0.3, y: 1.4 },
      { x: 0, y: 0.5, width: 0.3, height: 0.5 },
    ],
    [{ x: 0.5, y: 0.5 }, { x: 0.505, y: 0.9 }, null],
    [{ x: Number.NaN, y: 0 }, { x: 0.5, y: 0.5 }, null],
  ])("draws the box from %o to %o", (a, b, rect) => {
    expect(rectBetween(a, b)).toEqual(rect);
  });

  it("adds, replaces, removes and undoes boxes without touching the original draft", () => {
    const draft = draftOf();
    const one = addMask(draft, box);
    const two = addMask(one);
    expect(two.masks).toEqual([box, { x: 0.35, y: 0.4, width: 0.3, height: 0.2 }]);
    expect(replaceMask(two, 0, { ...box, x: 0.5 }).masks[0]).toEqual({ ...box, x: 0.5 });
    expect(replaceMask(two, 0, { ...box })).toBe(two);
    expect(removeMask(two, 0).masks).toEqual([two.masks[1]]);
    expect(undoMask(two).masks).toEqual([box]);
    expect(undoMask(draft)).toBe(draft);
    expect(removeMask(draft, 0)).toBe(draft);
    expect(draft.masks).toEqual([]);
  });

  it.each([
    ["ArrowRight", false, false, { ...box, x: 0.11 }],
    ["ArrowUp", true, false, { ...box, y: 0.05 }],
    ["ArrowLeft", true, false, { ...box, x: 0.05 }],
    ["ArrowDown", false, true, { ...box, height: 0.21 }],
    ["ArrowLeft", true, true, { ...box, width: 0.15 }],
    ["Enter", false, false, null],
  ])("%s (coarse %s, resize %s) changes the box", (key, coarse, resize, rect) => {
    expect(nudgeArea(box, key, { coarse, resize })).toEqual(rect);
  });

  it.each([
    [
      { x: 0.9, y: 0, width: 0.1, height: 0.1 },
      "ArrowRight",
      false,
      { x: 0.9, y: 0, width: 0.1, height: 0.1 },
    ],
    [
      { x: 0, y: 0, width: 0.02, height: 0.1 },
      "ArrowLeft",
      true,
      { x: 0, y: 0, width: 0.01, height: 0.1 },
    ],
    [
      { x: 0.8, y: 0, width: 0.2, height: 0.1 },
      "ArrowRight",
      true,
      { x: 0.8, y: 0, width: 0.2, height: 0.1 },
    ],
  ])("keeps %o whole and on the picture after %s", (rect, key, resize, next) => {
    expect(nudgeArea(rect, key, { coarse: true, resize })).toEqual(next);
  });
});

describe("feedback review summary", () => {
  it.each([
    [
      "no fields or elements",
      draftOf(),
      { withElements: 0, fields: 0, elementsShared: false, fieldsBlurred: false },
    ],
    [
      "fields and elements found",
      draftOf({
        pins: [pin("a", true), pin("b")],
        hints: { elements: [element], fields: [box] },
      }),
      { pins: 2, withElements: 1, fields: 1, elementsShared: true, fieldsBlurred: true },
    ],
    [
      "a hidden pin with the only element",
      draftOf({ pins: [{ ...pin("a", true), hidden: true }, pin("b")] }),
      { pins: 1, withElements: 0, elementsShared: false },
    ],
    [
      "both turned off",
      draftOf({
        pins: [pin("a", true)],
        hints: { elements: [element], fields: [box] },
        hideSensitive: false,
        includeElements: false,
      }),
      { withElements: 1, fields: 1, elementsShared: false, fieldsBlurred: false },
    ],
  ])("describes %s accurately", (_, draft, expected) => {
    expect(shareSummary(draft)).toMatchObject(expected);
  });
});
