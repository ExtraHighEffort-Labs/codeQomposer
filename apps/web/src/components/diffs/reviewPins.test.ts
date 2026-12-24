import { parsePatchFiles } from "@pierre/diffs/utils/parsePatchFiles";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { composerTargetKey, useComposerDraftStore } from "~/composerDraftStore";
import {
  collectInlineContextIds,
  stripInlineContextReferences,
} from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { createMemoryStorage } from "~/lib/storage";
import { buildFileReviewComment } from "~/reviewCommentContext";
import { createReviewPinSession } from "./reviewPins";

const target = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("review") };
const path = "src/example.ts";
const fileDiff = parsePatchFiles(
  [
    "diff --git a/src/example.ts b/src/example.ts",
    "--- a/src/example.ts",
    "+++ b/src/example.ts",
    "@@ -12,3 +12,3 @@",
    " start",
    "-old",
    "-previous",
    "+current",
    "+next",
  ].join("\n"),
  { cacheKeyPrefix: "pin-test" },
)[0]!.files[0]!;
const branch = {
  target,
  sectionId: "branch",
  sectionTitle: "Branch changes",
  scopeKey: "branch-main-tip",
  scopeSelection: { kind: "branch", baseRef: "main" },
} as const;
const input = {
  fileKey: path,
  fileDiff,
  range: { start: 14, end: 13, side: "deletions" },
} as const;

it("keeps pins and unfinished edits with their thread and comparison through reload", () => {
  const storage = createMemoryStorage();
  const key = composerTargetKey(target);
  const session = createReviewPinSession(key, storage);
  const pins = session.bind(branch);
  expect(pins.begin(input)).toBe(true);
  pins.change("No longer used?");
  expect(pins.begin({ ...input, text: "Another question" })).toBe(false);
  pins.save("No longer used?");
  const saved = session.bind(branch).notes[0]!;
  expect(saved.diff).toContain("-old\n-previous");
  expect(saved.selection).toEqual({ start: 13, end: 14, side: "deletions", endSide: "deletions" });
  pins.edit(saved);
  pins.change("What happened to these values?");
  session.flush();
  const restored = createReviewPinSession(key, storage);
  const remote = createReviewPinSession(
    composerTargetKey({ ...target, environmentId: EnvironmentId.make("remote") }),
    storage,
  );
  expect(remote.bind(branch).notes).toEqual([]);
  const elsewhere = { ...branch, scopeKey: "branch-dev-tip" };
  expect(restored.bind(elsewhere).draft).toBeNull();
  expect(restored.bind(branch).draft?.text).toBe("What happened to these values?");
  const undo = restored.bind(branch).save("Are these values still needed?");
  expect(restored.bind(branch).notes[0]?.text).toBe("Are these values still needed?");
  undo?.();
  expect(restored.bind(branch).notes).toEqual([saved]);
  const undoRemove = restored.bind(branch).remove(saved.id);
  expect(restored.bind(branch).notes).toEqual([]);
  undoRemove?.();
  restored.bind(branch).edit(saved);
  restored.bind(branch).cancel();
  expect(restored.bind(branch).notes).toEqual([saved]);
  expect(restored.bind(branch).draft).toBeNull();
  restored.bind(branch).reset();
  restored.flush();
  expect(createReviewPinSession(key, storage).bind(branch).notes).toEqual([]);
});

it("only stages on request and reconciles edited or deleted pins without changing other chat context", () => {
  const composer = useComposerDraftStore.getState();
  const unrelated = buildFileReviewComment({
    id: "unrelated",
    filePath: "doc.md",
    startLine: 1,
    endLine: 1,
    text: "Also check this",
    contents: "title",
  });
  const session = createReviewPinSession(composerTargetKey(target), createMemoryStorage());
  try {
    composer.setPrompt(target, "Keep this prompt");
    composer.addReviewComment(target, unrelated);
    const pins = session.bind(branch);
    const tree = session.bind({
      ...branch,
      scopeKey: "unstaged",
      sectionId: "unstaged",
      scopeSelection: { kind: "unstaged" },
    });
    pins.begin(input);
    pins.save("Please check");
    tree.begin({
      ...input,
      range: { start: 13, end: 14, side: "additions" },
      text: "Test this case",
    });
    expect(tree.stage()).toBe(false);
    expect(composer.getComposerDraft(target)?.reviewComments).toEqual([unrelated]);
    tree.save("Test this case");
    const [before, after] = session.bind(branch).notes;
    expect(before?.scopeSelection).toEqual(branch.scopeSelection);
    expect(after?.diff).toContain("+current\n+next");
    expect(pins.stage()).toBe(true);
    const initial = composer.getComposerDraft(target)!;
    expect(initial.prompt).toContain("Keep this prompt");
    expect(initial.reviewComments).toHaveLength(3);
    expect(initial.reviewComments[1]).not.toHaveProperty("scopeKey");
    pins.stage();
    expect(composer.getComposerDraft(target)?.prompt).toEqual(initial.prompt);
    pins.edit(before!);
    pins.save("Revised");
    tree.remove(after!.id);
    pins.stage();
    const updated = composer.getComposerDraft(target)!;
    expect(updated.reviewComments).toEqual([
      unrelated,
      expect.objectContaining({ id: before!.id, text: "Revised" }),
    ]);
    expect(updated.prompt).toContain("Keep this prompt");
    pins.reset();
    expect(composer.getComposerDraft(target)).toEqual(updated);

    composer.setReviewComments(target, []);
    composer.setPrompt(target, "");
    pins.begin(input);
    pins.save("Recheck");
    expect(pins.stage("Address these changes.")).toBe(true);
    const prompt = composer.getComposerDraft(target)!.prompt;
    expect(stripInlineContextReferences(prompt).trim()).toBe("Address these changes.");
    expect(collectInlineContextIds(prompt)).toHaveLength(1);
  } finally {
    session.flush();
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  }
});
