import { expect, it } from "vite-plus/test";
import { comparisonDiffLines } from "./ModelComparisonReviewPane.logic";

it("numbers hunk content independently of patch headers and missing newline markers", () => {
  const patch =
    "--- a/a\n+++ b/a\n@@ -1 +1,2 @@\n--- old\n\\ No newline at end of file\n+++ new\n+second\n@@ -18,1 +19,1 @@\n context";
  const lines = comparisonDiffLines(patch);
  expect(lines.map(({ text }) => text).join("\n")).toBe(patch);
  expect(lines.map(({ before, after }) => [before, after])).toEqual([
    [null, null],
    [null, null],
    [null, null],
    [1, null],
    [null, null],
    [null, 1],
    [null, 2],
    [null, null],
    [18, 19],
  ]);
});
