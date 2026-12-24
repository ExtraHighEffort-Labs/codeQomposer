import { describe, expect, it } from "vite-plus/test";
import { swipeKeyPosition, swipeView } from "./CompareSwipe.logic";
import type { CompareImage } from "./compareTypes";

const frame = (overrides: Partial<CompareImage> = {}): CompareImage => ({
  id: "4c8f1f9e-8a52-4d0f-9b5e-0d1c6a4f2b10",
  width: 1280,
  height: 800,
  scrollX: 0,
  scrollY: 0,
  src: "data:image/png;base64,AAAA",
  ...overrides,
});

describe("CompareSwipe", () => {
  it("distinguishes exact and scaled dividers and keeps different page positions apart", () => {
    const cases: Array<[CompareImage | null, CompareImage | null, boolean, unknown]> = [
      [frame(), frame(), true, { kind: "split" }],
      [null, null, true, { kind: "none" }],
      [null, frame(), false, { kind: "apart", reason: "no-before" }],
      [frame(), null, true, { kind: "apart", reason: "no-after" }],
      [frame({ width: 559, height: 466 }), frame(), false, { kind: "scaled", taller: "before" }],
      [frame(), frame({ height: 720 }), false, { kind: "scaled", taller: "before" }],
      [frame(), frame({ width: 754 }), true, { kind: "scaled", taller: "after" }],
      [frame({ width: 559, scrollX: 4 }), frame(), false, { kind: "apart", reason: "scroll" }],
      [frame(), frame({ height: 720, scrollY: 120 }), false, { kind: "apart", reason: "scroll" }],
      [
        frame({ width: 559, scrollY: null }),
        frame(),
        false,
        { kind: "apart", reason: "scroll-unknown" },
      ],
      [frame(), frame({ scrollY: 1200 }), false, { kind: "apart", reason: "scroll" }],
      [frame({ scrollY: null }), frame(), false, { kind: "apart", reason: "scroll-unknown" }],
      [frame(), frame(), false, { kind: "apart", reason: "unaligned" }],
      // The caller lines footers up by the page's bottom even when the scroll offsets differ.
      [frame({ scrollY: 300 }), frame({ scrollY: 1200 }), true, { kind: "split" }],
    ];
    for (const [before, after, aligned, view] of cases)
      expect(swipeView(before, after, aligned)).toEqual(view);
    expect(swipeView(frame(), frame({ width: 754 }), false, false)).toEqual({
      kind: "apart",
      reason: "size",
    });
  });

  it("moves the divider in whole steps and keeps it between 0 and 100", () => {
    const cases: Array<[string, boolean, number, number | null]> = [
      ["ArrowRight", false, 44, 45],
      ["ArrowLeft", false, 44, 43],
      ["ArrowUp", false, 44.37, 45],
      ["ArrowDown", false, 44.37, 44],
      ["ArrowRight", true, 44, 50],
      ["ArrowLeft", true, 44, 40],
      ["ArrowLeft", true, 50, 40],
      ["PageUp", false, 44, 50],
      ["PageDown", false, 3, 0],
      ["ArrowRight", false, 100, 100],
      ["ArrowLeft", true, 0, 0],
      ["Home", false, 44, 0],
      ["End", true, 44, 100],
      ["ArrowRight", false, Number.NaN, 51],
      ["Enter", false, 44, null],
      ["b", true, 44, null],
    ];
    for (const [key, coarse, position, next] of cases)
      expect(swipeKeyPosition(key, coarse, position), `${key} from ${position}`).toBe(next);
  });
});
