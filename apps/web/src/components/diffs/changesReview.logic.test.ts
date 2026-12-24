import { parsePatchFiles } from "@pierre/diffs/utils/parsePatchFiles";
import { expect, it } from "vite-plus/test";
import { buildFileDiffContentVersion, getRenderablePatch } from "~/lib/diffRendering";

import {
  filePatchTexts,
  guideFiles,
  matchingFiles,
  reconcileReviewMarks,
  selectedReviewFiles,
  reviewStop,
  type ReviewEntry,
} from "./changesReview.logic";

function entry(path: string, body: string): ReviewEntry {
  const diff = parsePatchFiles(
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${body}`,
    { cacheKeyPrefix: path },
  )[0]!.files[0]!;
  return {
    key: path,
    path,
    feature: "Core",
    diff,
    version: buildFileDiffContentVersion(diff),
    pending: false,
    unavailable: false,
    test: false,
    reviewed: false,
    hasPins: false,
    additions: 0,
    deletions: 0,
  };
}

it("retires a mark when the same path changes or disappears, but keeps unaffected files through lazy loading", () => {
  const first = entry("a.ts", "@@ -1 +1 @@\n-before\n+after\n");
  const other = entry("b.ts", "@@ -1 +1 @@\n-old\n+new\n");
  const marks = { [first.key]: first.version, [other.key]: other.version };
  const changed = entry(first.path, "@@ -1 +1 @@\n-before\n+again\n");
  expect(reconcileReviewMarks(marks, [{ ...first, pending: true }, other])).toBe(marks);
  expect(reconcileReviewMarks(marks, [{ ...first, unavailable: true }, other])).toBe(marks);
  const kept = { [other.key]: other.version };
  expect(reconcileReviewMarks(marks, [other])).toEqual(kept);
  const refreshed = reconcileReviewMarks(marks, [changed, other]);
  expect(refreshed).toEqual(kept);
  expect(reconcileReviewMarks(refreshed, [first, other])).toEqual(kept);
});

it("pins the changed side and absolute line in a later hunk, preserving context when copied", () => {
  const patch =
    "@@ -8,2 +8,3 @@\n first\n-old\n+new\n+extra\n@@ -70,2 +71,3 @@\n context\n-previous\n+const count = rows.length;\n+return (i + 1) % count;\n";
  const file = entry("src/cart.ts", patch);
  expect(reviewStop(file)).toEqual({
    kind: "empty",
    range: { start: 73, end: 73, side: "additions", endSide: "additions" },
  });
  const source =
    "diff --git a/src/cart.ts b/src/cart.ts\n--- a/src/cart.ts\n+++ b/src/cart.ts\n" + patch;
  expect(filePatchTexts(source, [file.diff]).get(file.diff)).toBe(source);
  expect(reviewStop({ ...file, test: true })?.kind).toBe("test");
  expect(reviewStop({ ...file, pending: true })).toBeNull();
  const removal = entry("src/delete.ts", "@@ -14,3 +14,1 @@\n keep\n-delete\n-removed\n");
  expect(reviewStop(removal)?.range).toEqual({
    start: 15,
    end: 16,
    side: "deletions",
    endSide: "deletions",
  });
});

it("copies the original patch for each occurrence before sorting or hiding whitespace", () => {
  const blocks = [
    "diff --git a/z b/z\ndeleted file mode 100644\n--- a/z\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n\\ No newline at end of file\n",
    "diff --git a/z b/z\nnew file mode 120000\n--- /dev/null\n+++ b/z\n@@ -0,0 +1 @@\n+target\n\\ No newline at end of file\n",
    "diff --git a/old name b/a\nsimilarity index 100%\nrename from old name\nrename to a\n",
    "diff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -1,2 +1,2 @@ heading\n-old\r\n-a b\r\n+new\r\n+a   b\r\n",
  ];
  const raw = blocks.join("");
  const parsed = getRenderablePatch(raw, "copy", { ignoreWhitespace: true });
  if (parsed?.kind !== "files") throw new Error("Expected file patches");
  const [deleted, added, renamed, edited] = parsed.files;
  const texts = filePatchTexts(raw, parsed.files);
  expect([renamed!, edited!, deleted!, added!].map((file) => texts.get(file))).toEqual([
    blocks[2],
    blocks[3],
    blocks[0],
    blocks[1],
  ]);
  const first = "--- a.ts\n+++ a.ts\n@@ -1,2 +1,2 @@\n--- old\n+++ new\n next\n";
  const second = "--- b.ts\n+++ b.ts\n@@ -1 +1 @@\n-before\n+after \t\n";
  const unified = getRenderablePatch(first + second);
  if (unified?.kind !== "files") throw new Error("Expected a unified diff");
  expect([...filePatchTexts(first + second, unified.files).values()]).toEqual([first, second]);
});

it("keeps a full binary patch and empty file but rejects summaries and incomplete blocks", () => {
  const header =
    "diff --git a/binary b/binary\nindex eaf36c1daccfdf325514461cd1a2ffbc139b5464..588f81adf42660d3b8c01fea6d7bbfd9ebf9f098 100644\n";
  const binary =
    header +
    "GIT binary patch\nliteral 5\nMcmZQzVrJn4001Wd6951J\n\nliteral 4\nLcmZQzWMT#Y01f~L\n\n";
  const empty = "diff --git a/empty b/empty\nnew file mode 100644\nindex 0000000..e69de29\n";
  const raw = binary + empty + header + "Binary files a/binary and b/binary differ\n" + header;
  const parsed = getRenderablePatch(raw, "binary");
  if (parsed?.kind !== "files") throw new Error("Expected file patches");
  const texts = filePatchTexts(raw, parsed.files);
  expect(parsed.files.map((file) => texts.get(file))).toEqual([binary, empty, null, undefined]);
  expect(filePatchTexts(binary.slice(0, -8), [parsed.files[0]!]).size).toBe(0);
  expect(filePatchTexts(raw, parsed.files.slice(1)).size).toBe(0);
});

it("keeps a requested file reachable through combined filters and follows the visible group order", () => {
  const first = entry("ui/view.ts", "@@ -1 +1 @@\n-a\n+b\n");
  const second = { ...first, key: "data", path: "core/store.ts", feature: "State" };
  const third = { ...first, key: "input", path: "ui/input.ts", reviewed: true };
  const test = { ...first, key: "test", path: "test/view.test.ts", test: true, feature: "Tests" };
  const files = [first, second, third, test];
  const filters = {
    focus: null,
    group: "feature" as const,
    query: "",
    hideReviewed: false,
    hideTests: false,
  };
  expect(matchingFiles(files, filters, null)).toEqual([first, third, second, test]);
  const combined = { ...filters, query: "core", hideTests: true, hideReviewed: true };
  expect(matchingFiles(files, combined, null)).toEqual([first, second]);
  expect(matchingFiles(files, combined, test.key)).toEqual([first, second, test]);
  expect(matchingFiles(files, { ...filters, group: "flat" }, null)).toEqual(files);
  expect(selectedReviewFiles(files, third.key, false)).toEqual([third]);
  expect(selectedReviewFiles(files, third.key, true)).toEqual(files);
  expect(selectedReviewFiles([], first.key, false)).toEqual([]);
  expect(selectedReviewFiles([second], first.key, false)).toEqual([second]);
  expect(guideFiles([first, { ...second, unavailable: true }, third, test])).toEqual([
    first,
    third,
    test,
  ]);
});
