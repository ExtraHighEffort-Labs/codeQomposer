import { expect, it } from "vite-plus/test";

import { levelScrollDelta } from "./ComposerModelEffort.logic";

const row = { left: 100, right: 400 };

it.each([
  ["stays put while the level clears both fades", { left: 150, right: 200 }, 0],
  ["scrolls forward until the level clears the end fade", { left: 350, right: 420 }, 44],
  ["scrolls back until the level clears the start fade", { left: 90, right: 140 }, -34],
  ["shows the start of a level wider than the row", { left: 80, right: 480 }, -44],
])("%s", (_, item, delta) => {
  expect(levelScrollDelta(row, item, 24)).toBe(delta);
});
