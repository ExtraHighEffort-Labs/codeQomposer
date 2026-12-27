import { parsePatchFiles } from "@pierre/diffs/utils/parsePatchFiles";
import { expect, it } from "vite-plus/test";
import { buildFileDiffContentVersion, getRenderablePatch } from "~/lib/diffRendering";

import {
  filePatchTexts,
  guideFiles,
  matchingFiles,
  selectedReviewFiles,
  reviewStop,
  type ReviewEntry,
} from "./changesReview.logic";
import { boundReviews, isReviewed, reconcileReviewMarks, reviewMark } from "./reviewMarks";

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
    unshown: null,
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
  const marks = { [first.key]: reviewMark(first), [other.key]: reviewMark(other) };
  const changed = entry(first.path, "@@ -1 +1 @@\n-before\n+again\n");
  expect(reconcileReviewMarks(marks, [{ ...first, pending: true }, other])).toBe(marks);
  expect(reconcileReviewMarks(marks, [{ ...first, unavailable: true }, other])).toBe(marks);
  const kept = { [other.key]: reviewMark(other) };
  expect(reconcileReviewMarks(marks, [other])).toEqual(kept);
  const refreshed = reconcileReviewMarks(marks, [changed, other]);
  expect(refreshed).toEqual(kept);
  expect(reconcileReviewMarks(refreshed, [first, other])).toEqual(kept);
});

it("keeps review progress while patches load, and drops it only for content that changed", () => {
  const seen = { ...entry("a.ts", "@@ -1 +1 @@\n-before\n+after\n"), print: "blob-1" };
  const mark = reviewMark(seen);
  const pending = { ...seen, version: 0, pending: true };
  // Coming back to the tab lists every file again before its patch is read.
  expect(isReviewed(mark, pending)).toBe(true);
  // Same counts, new content: an agent edited the reviewed line again.
  expect(isReviewed(mark, { ...pending, print: "blob-2" })).toBe(false);
  expect(isReviewed(mark, { ...seen, version: seen.version + 1, print: "blob-2" })).toBe(false);
  // A commit renames the content without changing the patch.
  const committed = { ...seen, print: "commit-1" };
  const waiting = { ...pending, print: "commit-1" };
  expect(reconcileReviewMarks({ [seen.key]: mark }, [waiting])).toEqual({ [seen.key]: mark });
  expect(isReviewed(mark, committed)).toBe(true);

  const unseen = reviewMark({ ...pending, unavailable: true });
  expect(unseen.version).toBeNull();
  expect(isReviewed(unseen, seen)).toBe(true);
  expect(isReviewed(unseen, { ...seen, print: "blob-2" })).toBe(false);
});

it("never shows a file without a fingerprint as reviewed until its content is known", () => {
  const shown = { ...entry("bun.lock", "@@ -1 +1 @@\n-1.0\n+1.1\n"), read: 1 };
  const again = { ...entry("bun.lock", "@@ -1 +1 @@\n-1.0\n+1.2\n"), read: 2 };
  const pending = { ...shown, version: 0, pending: true, read: 2 };
  const mark = reviewMark(shown);
  // Same line counts, read again: the mark waits for the patch and counts for nothing until then.
  expect(isReviewed(mark, pending)).toBe(false);
  expect(reconcileReviewMarks({ [shown.key]: mark }, [pending])).toEqual({ [shown.key]: mark });
  expect(isReviewed(mark, { ...shown, read: 2 })).toBe(true);
  expect(isReviewed(mark, again)).toBe(false);
  expect(reconcileReviewMarks({ [shown.key]: mark }, [again])).toEqual({});

  const large = { ...shown, unavailable: true, patch: "patch-1" };
  expect(isReviewed(reviewMark(large), { ...large, read: 2 })).toBe(true);
  expect(isReviewed(reviewMark(large), { ...large, read: 2, patch: "patch-2" })).toBe(false);
  // Marked before it was opened: good for this reading of the list only.
  const unopened = { ...pending, read: 1 };
  expect(isReviewed(reviewMark(unopened), unopened)).toBe(true);
  expect(isReviewed(reviewMark(unopened), pending)).toBe(false);
});

it("asks for a new look at whitespace that was hidden, and keeps marks of files it hides", () => {
  const full = { ...entry("a.py", "@@ -1,2 +1,2 @@\n-a\n-b\n+  a\n+c\n"), print: "blob-1" };
  const hidden = {
    ...entry("a.py", "@@ -1,2 +1,2 @@\n   a\n-b\n+c\n"),
    print: "blob-1",
    whitespaceHidden: true,
  };
  const mark = reviewMark(hidden);
  expect(isReviewed(mark, { ...hidden, pending: true })).toBe(true);
  expect(isReviewed(mark, full)).toBe(false);
  expect(isReviewed(mark, { ...full, pending: true })).toBe(false);
  expect(isReviewed(mark, { ...hidden, whitespaceHidden: false })).toBe(true);
  expect(isReviewed(reviewMark(full), hidden)).toBe(true);

  const marks = { "spaces.py": reviewMark(full), [hidden.key]: mark };
  expect(reconcileReviewMarks(marks, [hidden], true)).toBe(marks);
  expect(reconcileReviewMarks(marks, [hidden])).toEqual({ [hidden.key]: mark });
});

it("keeps the newest reviews within bounds and never the one just saved out", () => {
  const review = (savedAt: number, count: number) => ({
    savedAt,
    finished: false,
    marks: Object.fromEntries(Array.from({ length: count }, (_, i) => [`f${i}`, { version: i }])),
  });
  const many = Object.fromEntries(
    Array.from({ length: 80 }, (_, i) => [`c${i}`, review(i, 1)] as const),
  );
  const bounded = boundReviews(many);
  expect(Object.keys(bounded)).toHaveLength(60);
  expect(bounded.c79).toBeDefined();
  expect(bounded.c0).toBeUndefined();
  expect(Object.keys(boundReviews({ old: review(1, 10), huge: review(2, 9_000) }))).toEqual([
    "huge",
  ]);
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
});

it("walks every changed file once, key stops first, in an order loading does not move", () => {
  const at = (path: string, change: Partial<ReviewEntry> = {}) => ({
    ...entry("x.ts", "@@ -1 +1 @@\n-a\n+b\n"),
    key: path,
    path,
    ...change,
  });
  const files = [
    at("a/one.ts"),
    at("a/two.ts", { unavailable: true, unshown: "large" }),
    at("bun.lock"),
    at("b/three.ts"),
    at("b/three.test.ts", { test: true }),
    at("c/logo.png", { unshown: "binary" }),
    at("c/useSearch.ts"),
    at("d/four.ts"),
    at("d/five.test.ts", { test: true }),
  ];
  const { stops, keyStops } = guideFiles(files);
  expect(keyStops).toBe(4);
  expect(stops.map((file) => file.path)).toEqual([
    "c/useSearch.ts",
    "a/one.ts",
    "a/two.ts",
    "b/three.test.ts",
    "b/three.ts",
    "d/four.ts",
    "d/five.test.ts",
    "bun.lock",
    "c/logo.png",
  ]);
  const loading = files.map((file) => ({ ...file, pending: true, unavailable: false }));
  expect(guideFiles(loading).stops.map((file) => file.key)).toEqual(stops.map((f) => f.key));
});
