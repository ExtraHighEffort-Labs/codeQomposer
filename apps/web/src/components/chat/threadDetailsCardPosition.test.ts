import { describe, expect, it } from "vite-plus/test";

import {
  resizeCard,
  resolveCardPoint,
  snapCardPoint,
  toCardPosition,
} from "./threadDetailsCardPosition";

const card = { width: 300, height: 400 };
const wide = { left: 0, right: 1600, bottom: 900, top: 40 };
const small = { left: 0, right: 800, bottom: 500, top: 40 };

describe("thread details card position", () => {
  it("keeps a saved place on screen, against the side it was left at", () => {
    const saved = toCardPosition({ left: 1200, top: 450 }, card, wide);
    expect(resolveCardPoint(saved, card, wide)).toEqual({ left: 1200, top: 450 });
    expect(resolveCardPoint(saved, card, small)).toEqual({ left: 400, top: 100 });
    expect(resolveCardPoint(saved, card, { left: 0, right: 280, bottom: 300, top: 40 })).toEqual({
      left: 0,
      top: 40,
    });
  });

  it("holds opposite edges in place and fits even a workspace smaller than the minimum", () => {
    const start = { ...card, left: 50, top: 60 };
    expect(resizeCard(start, "se", 800, 800, small)).toEqual({
      left: 50,
      top: 60,
      width: 750,
      height: 440,
    });
    expect(resizeCard(start, "nw", 800, 800, small)).toEqual({
      left: 78,
      top: 316,
      width: 272,
      height: 144,
    });
    const tiny = { left: 40, right: 260, top: 50, bottom: 140 };
    expect(resizeCard(start, "nw", -800, -800, tiny)).toEqual({
      left: 40,
      top: 50,
      width: 220,
      height: 90,
    });
  });

  it.each([
    [
      { left: 5, top: 50 },
      { left: 12, top: 52 },
    ],
    [
      { left: 1290, top: 490 },
      { left: 1288, top: 488 },
    ],
    [
      { left: 100, top: 200 },
      { left: 100, top: 200 },
    ],
  ])("settles a card released at %j", (released, settled) => {
    expect(snapCardPoint(released, card, wide)).toEqual(settled);
  });
});
