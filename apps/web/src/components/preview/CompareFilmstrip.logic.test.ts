import { describe, expect, it } from "vite-plus/test";
import {
  edgeSpeed,
  nearerHandle,
  nearestSlot,
  placeHandle,
  revealScroll,
  stepHandle,
} from "./CompareFilmstrip.logic";

describe("compare filmstrip", () => {
  it("moves one handle, swapping the two only when it lands on the other", () => {
    const pair = { before: 1, after: 2 };
    expect(placeHandle(pair, "before", 0)).toEqual({ before: 0, after: 2 });
    expect(placeHandle(pair, "before", 2)).toEqual({ before: 2, after: 1 });
    expect(placeHandle(pair, "after", 1)).toEqual({ before: 2, after: 1 });
    expect(placeHandle(pair, "after", 2)).toBe(pair);
    // A newer Before keeps its role: the pair is never put back in date order.
    expect(placeHandle({ before: 0, after: 1 }, "before", 3)).toEqual({ before: 3, after: 1 });
  });

  it.each([
    ["an arrow hops over the other handle", 0, 1, 1, 4, 2],
    ["an arrow with only the other handle beyond it stays", 1, 2, 2, 3, 1],
    ["Home stops just short of the other handle", 3, 0, 0, 4, 1],
    ["End stops just short of the other handle", 0, 3, 3, 4, 2],
    ["Home next to the other handle stays", 1, 0, 0, 3, 1],
    ["a free version is taken as is", 2, 0, 3, 4, 0],
    ["a jump past the end stops at the newest", 2, 9, 0, 4, 3],
  ])("steps a handle by keyboard: %s", (_case, current, target, other, count, expected) => {
    expect(stepHandle(current, target, other, count)).toBe(expected);
  });

  it("moves the nearer handle to a clicked version, Before on a tie", () => {
    expect(nearerHandle({ before: 0, after: 4 }, 3)).toBe("after");
    expect(nearerHandle({ before: 0, after: 4 }, 1)).toBe("before");
    expect(nearerHandle({ before: 0, after: 4 }, 2)).toBe("before");
    expect(nearerHandle({ before: 4, after: 0 }, 3)).toBe("before");
    expect(nearerHandle({ before: 0, after: 4 }, 4)).toBeNull();
  });

  it("drops a dragged handle on the version nearest the pointer", () => {
    const centers = [50, 210, 370];
    expect(nearestSlot(-40, centers)).toBe(0);
    expect(nearestSlot(289, centers)).toBe(1);
    expect(nearestSlot(291, centers)).toBe(2);
    expect(nearestSlot(900, centers)).toBe(2);
  });

  it("scrolls the film as little as possible to show the pair", () => {
    const after = { start: 700, end: 900 };
    expect(revealScroll({ start: 450, end: 900 }, after, 400, 600)).toBe(400);
    expect(revealScroll({ start: 700, end: 1300 }, after, 400, 600)).toBe(700);
    expect(revealScroll({ start: 100, end: 600 }, after, 400, 600)).toBe(100);
    // Wider than the view: the version that moved stays in sight.
    expect(revealScroll({ start: 0, end: 1500 }, { start: 1300, end: 1500 }, 400, 600)).toBe(900);
    expect(revealScroll({ start: 0, end: 1500 }, { start: 100, end: 300 }, 400, 600)).toBe(100);
  });

  it("scrolls faster the deeper a drag goes into either edge, up to a limit", () => {
    expect(edgeSpeed(500, 0, 1000)).toBe(0);
    expect(edgeSpeed(36, 0, 1000)).toBeCloseTo(-0.3);
    expect(edgeSpeed(1000, 0, 1000)).toBeCloseTo(0.6);
    expect(edgeSpeed(5000, 0, 1000)).toBeCloseTo(1.2);
    // A narrow film keeps each edge zone to a third of itself.
    expect(edgeSpeed(45, 0, 90)).toBe(0);
  });
});
