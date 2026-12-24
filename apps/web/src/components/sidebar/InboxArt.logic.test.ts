import { expect, it } from "vite-plus/test";

import { mooredBoats, SHORE } from "./InboxArt.logic";
import day from "./InboxArtDay.svg?raw";
import night from "./InboxArtNight.svg?raw";

type Point = readonly [x: number, y: number];

const line = (path: string) =>
  Array.from(path.matchAll(/(-?\d+) (\d+)/g), ([, x, y]): Point => [Number(x), Number(y)]);

/** Where a line passes `at` on one axis, as its place on the other. */
function crossing(points: readonly Point[], axis: 0 | 1, at: number) {
  const other = axis === 0 ? 1 : 0;
  const index = points.findIndex(
    (point, i) => i > 0 && (point[axis] - at) * (points[i - 1]![axis] - at) <= 0,
  );
  const [from, to] = [points[index - 1]!, points[index]!];
  return from[other] + ((to[other] - from[other]) * (at - from[axis])) / (to[axis] - from[axis]);
}

it.each([
  ["day", day],
  ["night", night],
])("moors at most four boats, all on open water in the %s scenery", (_, scenery) => {
  expect(scenery).toContain('viewBox="0 0 1234 476"');
  const horizon = Number(/id="water"[^>]* d="M0 (\d+)/.exec(scenery)![1]);
  const headland = line(/id="cape"[^>]* d="([^"]+)V/.exec(scenery)![1]!);
  const bank = line(SHORE);
  const boats = mooredBoats(9);
  expect(boats).toHaveLength(4);
  expect(mooredBoats(0)).toEqual([]);
  for (const { x, y, size } of boats) {
    // The lantern's light reaches lowest and furthest left, and the bow furthest right.
    const [left, right, foot] = [x - 24 * size, x + 21 * size, y + 19 * size];
    expect(y).toBeGreaterThan(horizon);
    expect(right).toBeLessThan(crossing(headland, 1, foot));
    expect(foot).toBeLessThan(Math.min(crossing(bank, 0, left), crossing(bank, 0, right)));
  }
});
