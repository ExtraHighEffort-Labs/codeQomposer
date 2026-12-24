import { describe, expect, it } from "vite-plus/test";

import { feedbackReadiness, mayBeSent, thumbCrop, thumbLayout } from "./FeedbackComposer.logic";
import type { FeedbackElement, FeedbackPin } from "./feedbackTypes";

const element = (rect: FeedbackElement["rect"]): FeedbackElement => ({
  tag: "h1",
  label: "Heading",
  rect,
  styles: {},
});
const pin = (id: string, note: string, extra: Partial<FeedbackPin> = {}): FeedbackPin => ({
  id,
  x: 0.5,
  y: 0.5,
  note,
  hidden: false,
  element: null,
  ...extra,
});

describe("feedback thumbnails", () => {
  it.each([
    {
      name: "centres a fixed box on a bare point",
      frame: { width: 1400, height: 1000 },
      at: { x: 0.5, y: 0.5, element: null },
      crop: { x: 0.4, y: 0.4125, width: 0.2, height: 0.175 },
    },
    {
      name: "keeps a point near the corner inside the frame",
      frame: { width: 1400, height: 1000 },
      at: { x: 0.99, y: 0.01, element: null },
      crop: { x: 0.8, y: 0, width: 0.2, height: 0.175 },
    },
    {
      name: "frames an element with room around it, in the thumbnail shape",
      frame: { width: 1000, height: 1000 },
      at: { x: 0.9, y: 0.9, element: element({ x: 0.1, y: 0.1, width: 0.4, height: 0.1 }) },
      crop: { x: 0.05, y: 0, width: 0.5, height: 0.3125 },
    },
    {
      name: "shrinks to the whole frame when the element is bigger than it",
      frame: { width: 800, height: 400 },
      at: { x: 0.5, y: 0.5, element: element({ x: 0, y: 0, width: 1, height: 1 }) },
      crop: { x: 0.1, y: 0, width: 0.8, height: 1 },
    },
  ])("$name", ({ frame, at, crop }) => {
    const result = thumbCrop(frame, at);
    for (const key of ["x", "y", "width", "height"] as const) {
      expect(result[key]).toBeCloseTo(crop[key], 6);
    }
    expect((result.width * frame.width) / (result.height * frame.height)).toBeCloseTo(1.6, 6);
  });

  it("points the thumbnail spot at the pin inside the crop", () => {
    const layout = thumbLayout({ x: 0.25, y: 0.5, width: 0.5, height: 0.25 }, { x: 0.5, y: 0.5 });
    expect(layout).toEqual({
      image: { width: "200%", height: "400%", left: "-50%", top: "-200%" },
      spot: { left: "50%", top: "0%" },
    });
  });
});

describe("pins an unanswered send carried", () => {
  it("names only those, however they changed since", () => {
    const attempts = [{ comment: "#1", pins: [pin("a", "Old note")], choices: "" }];
    expect(["a", "b"].map((id) => mayBeSent({ attempts }, id))).toEqual([true, false]);
    expect(mayBeSent({}, "a")).toBe(false);
  });
});

describe("feedback readiness", () => {
  it.each([
    { name: "no pins", pins: [], expected: { status: "empty" } },
    {
      name: "blank notes block review by their list number, hidden ones do not",
      pins: [pin("a", "", { hidden: true }), pin("b", "Change it"), pin("c", "   ")],
      expected: { status: "unwritten", numbers: [3] },
    },
    {
      name: "every note written",
      pins: [pin("a", "Change it"), pin("b", "Remove Book")],
      expected: { status: "ready", count: 2 },
    },
    {
      name: "only shown pins count",
      pins: [pin("a", "Change it"), pin("b", "Remove Book", { hidden: true })],
      expected: { status: "ready", count: 1 },
    },
    {
      name: "every pin hidden",
      pins: [pin("a", "Change it", { hidden: true }), pin("b", "", { hidden: true })],
      expected: { status: "hidden" },
    },
  ])("$name", ({ pins, expected }) => {
    expect(feedbackReadiness(pins)).toEqual(expected);
  });
});
