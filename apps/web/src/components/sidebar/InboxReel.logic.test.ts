import { describe, expect, it } from "vite-plus/test";

import { centreAfterScroll, drawnCards, offsetToReveal } from "./InboxReel.logic";

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** Cards of 264px with a 2px gap, in a window `view` wide. */
const strip = (count: number, scrollLeft: number, view = 1106) => ({
  scrollLeft,
  scrollWidth: Math.max(view, count * 266 - 2),
  clientWidth: view,
});

describe("drawnCards", () => {
  it.each([
    ["one card", 1, 0, 0, [0]],
    ["a short list", 4, 0, 3, range(0, 3)],
    ["the start of a long list", 1000, 0, 0, range(0, 8)],
    ["the end of a long list", 1000, 999, 999, range(991, 999)],
    ["a selected card scrolled off to the left", 1000, 500, 2, [2, ...range(492, 508)]],
    ["a selected card scrolled off to the right", 1000, 500, 998, [...range(492, 508), 998]],
    ["a list that shrank under a scrolled strip", 3, 500, 0, range(0, 2)],
  ])("draws %s", (_, count, centre, selected, expected) => {
    expect(drawnCards(count, centre, selected)).toEqual(expected);
  });
});

describe("centreAfterScroll", () => {
  it.each([
    ["stays while the drawn cards still cover the view", 0, 0, 0],
    ["stays at the last card", 1000 * 266 - 2 - 1106, 999, 999],
    ["follows a longer scroll", 266 * 40, 0, 42],
  ])("%s", (_, scrollLeft, centre, expected) => {
    expect(centreAfterScroll(strip(1000, scrollLeft), 1000, centre)).toBe(expected);
  });
});

describe("offsetToReveal", () => {
  it.each([
    ["leaves a strip that fits alone", strip(4, 0), 4, 3, 0],
    ["leaves a card in view alone", strip(10, 798), 10, 5, 798],
    ["leaves a card in view at the end alone", strip(10, 1552), 10, 6, 1552],
    ["puts the next card last", strip(10, 0), 10, 4, 266],
    ["puts the previous card first", strip(10, 798), 10, 2, 532],
    ["stops at the end", strip(10, 0), 10, 9, 1552],
    ["steps back from the end", strip(10, 1552), 10, 5, 1330],
    ["reaches a far card", strip(1000, 0), 1000, 500, 497 * 266],
    ["steps one card at a time on a phone", strip(4, 0, 350), 4, 1, 266],
  ])("%s", (_, position, count, index, expected) => {
    expect(offsetToReveal(position, count, index)).toBeCloseTo(expected, 5);
  });
});
