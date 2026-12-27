import { describe, expect, it } from "vite-plus/test";

import { elementAt, elementFor } from "./feedbackAreas";
import { elementTitle, keyedBounds, nudge, spotOn, visiblePins } from "./FeedbackCanvas.logic";
import type { FeedbackElement, FeedbackPin } from "./feedbackTypes";

const element = (label: string, x: number, y: number, width: number, height: number) =>
  ({ tag: "div", label, rect: { x, y, width, height }, styles: {} }) satisfies FeedbackElement;

const pin = (id: string, hidden = false): FeedbackPin => ({
  id,
  x: 0.5,
  y: 0.5,
  note: "",
  hidden,
  element: null,
});

describe("elementAt", () => {
  const page = element("Page", 0, 0, 1, 1);
  const bar = element("Booking bar", 0.1, 0.5, 0.8, 0.1);
  const guests = element("Guests field", 0.5, 0.5, 0.2, 0.1);
  const empty = element("Collapsed", 0.2, 0.2, 0, 0.2);

  it.each([
    ["picks the smallest element under the spot", { x: 0.55, y: 0.55 }, "Guests field"],
    ["falls back to a containing element", { x: 0.2, y: 0.55 }, "Booking bar"],
    ["includes the edge", { x: 0.7, y: 0.6 }, "Guests field"],
    ["ignores zero-size bounds", { x: 0.2, y: 0.3 }, "Page"],
  ])("%s", (_name, spot, label) => {
    expect(elementAt([page, bar, guests, empty], spot)?.label).toBe(label);
  });

  it("returns null over empty space", () => {
    expect(elementAt([bar, guests], { x: 0.05, y: 0.05 })).toBeNull();
  });

  it.each([
    ["one it nearly matches", { x: 0.48, y: 0.48, width: 0.25, height: 0.14 }, "Guests field"],
    ["the closest one around it", { x: 0.11, y: 0.51, width: 0.1, height: 0.05 }, "Booking bar"],
  ])("ties an area to %s", (_name, area, label) => {
    expect(elementFor([page, bar, guests, empty], area)?.label).toBe(label);
  });

  it("draws each box once and skips empty ones", () => {
    const twin = element("Guests label", 0.5, 0.5, 0.2, 0.1);
    expect(keyedBounds([bar, guests, twin, empty]).map((entry) => entry.element.label)).toEqual([
      "Booking bar",
      "Guests field",
    ]);
  });
});

describe("spotOn", () => {
  const box = { left: 100, top: 50, width: 400, height: 200 };
  it.each([
    [300, 150, { x: 0.5, y: 0.5 }],
    [0, 0, { x: 0, y: 0 }],
    [900, 900, { x: 1, y: 1 }],
    [133.3333, 50, { x: 0.0833, y: 0 }],
  ])("maps (%d, %d) onto the picture", (clientX, clientY, spot) => {
    expect(spotOn(box, clientX, clientY)).toEqual(spot);
  });

  it("refuses a box with no size", () => {
    expect(spotOn({ ...box, width: 0 }, 1, 1)).toBeNull();
  });
});

describe("nudge", () => {
  it.each([
    ["ArrowRight", false, { x: 0.51, y: 0.5 }],
    ["ArrowLeft", true, { x: 0.45, y: 0.5 }],
    ["ArrowDown", false, { x: 0.5, y: 0.51 }],
    ["ArrowUp", true, { x: 0.5, y: 0.45 }],
    ["Enter", false, null],
  ])("%s (coarse %s)", (key, coarse, spot) => {
    expect(nudge({ x: 0.5, y: 0.5 }, key, coarse)).toEqual(spot);
  });

  it("stays on the picture", () => {
    expect(nudge({ x: 0.99, y: 0.02 }, "ArrowRight", true)).toEqual({ x: 1, y: 0.02 });
    expect(nudge({ x: 0.5, y: 0.02 }, "ArrowUp", true)).toEqual({ x: 0.5, y: 0 });
  });
});

describe("visiblePins", () => {
  const pins = [pin("a"), pin("b", true), pin("c")];
  it.each([
    ["shows unhidden pins with list numbers", true, null, ["a:1", "c:3"]],
    ["keeps the selected hidden pin", true, "b", ["a:1", "b:2", "c:3"]],
    ["hides all when pins are off", false, null, []],
    ["keeps only the selected pin when pins are off", false, "c", ["c:3"]],
  ])("%s", (_name, showPins, selected, expected) => {
    expect(
      visiblePins(pins, showPins, selected).map((entry) => `${entry.pin.id}:${entry.number}`),
    ).toEqual(expected);
  });
});

describe("elementTitle", () => {
  it.each([
    [{ label: "Heading", tag: "H1" }, "Heading · h1"],
    [{ label: " ", tag: "a" }, "a"],
    [{ label: "Book", tag: "" }, "Book"],
  ])("titles %o", (input, title) => {
    expect(elementTitle(input)).toBe(title);
  });
});
