import { describe, expect, it } from "vite-plus/test";

import { resolveCardPoint, snapCardPoint, toCardPosition } from "./threadDetailsCardPosition";

const card = { width: 300, height: 400 };
const wide = { width: 1600, height: 900, top: 40 };
const small = { width: 800, height: 500, top: 40 };

describe("thread details card position", () => {
  it("keeps a saved place on screen, against the side it was left at", () => {
    const saved = toCardPosition({ left: 1200, top: 450 }, card, wide);
    expect(resolveCardPoint(saved, card, wide)).toEqual({ left: 1200, top: 450 });
    expect(resolveCardPoint(saved, card, small)).toEqual({ left: 400, top: 100 });
    expect(resolveCardPoint(saved, card, { width: 280, height: 300, top: 40 })).toEqual({
      left: 0,
      top: 40,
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
