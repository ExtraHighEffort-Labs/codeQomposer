import { EnvironmentId, type VcsStagedReview } from "@t3tools/contracts";
import { assert, it, vi } from "vite-plus/test";
import {
  awaitReview,
  isCurrentStagedTarget,
  matchesStagedTarget,
  stagedCommitRequest,
  stagedTarget,
  stagingAction,
} from "./WorkspaceGitFooter.logic";

const environmentId = EnvironmentId.make("remote");
const partial = { path: "a.ts", staged: true, unstaged: true, conflicted: false };
const staged = { ...partial, path: "b.ts", unstaged: false };
const unstaged = { ...partial, path: "other.ts", staged: false };
const status = {
  isRepo: true,
  isDefaultRef: true,
  refName: "trunk",
  workingTree: {
    rootPath: "C:/repo",
    staging: [partial, unstaged, staged],
    files: [],
    insertions: 0,
    deletions: 0,
  },
};
const review: VcsStagedReview = {
  cwd: "C:\\repo",
  branch: "trunk",
  head: "a".repeat(40),
  paths: ["b.ts", "a.ts"],
  patch: "diff --git a/a.ts b/a.ts\n+staged\n",
  token: "snapshot",
};

it("protects a partial index entry while allowing its staged lines in a reviewed commit", () => {
  assert.isNull(stagingAction(partial));
  assert.equal(stagingAction(staged), "unstage");
  assert.equal(stagingAction(unstaged), "stage");
  const target = stagedTarget(environmentId, "C:/repo/client", null, status);
  assert.isNotNull(target);
  assert.isNull(stagedCommitRequest(target, review, "Ship", false));
  assert.isNull(stagedCommitRequest(target, review, "  ", true));
  assert.deepEqual(stagedCommitRequest(target, review, " Ship\n\nDetails ", true), {
    environmentId,
    input: { cwd: review.cwd, token: review.token, message: "Ship\n\nDetails" },
  });
});

it("blocks stale or incomplete previews, even with the same staged count", () => {
  const target = stagedTarget(environmentId, "C:/repo/client", "rev1", {
    ...status,
    isDefaultRef: false,
  });
  assert.isNotNull(target);
  assert.isNotNull(stagedCommitRequest(target, review, "Review", false));
  for (const change of [
    { branch: "another" },
    { cwd: "C:/repo-2" },
    { cwd: "C:/repo/client" },
    { paths: ["b.ts", "other.ts"] },
    { paths: ["a.ts", "a.ts"] },
    { paths: ["b.ts"] },
    { head: "" },
    { patch: " " },
    { token: "" },
  ]) {
    assert.isFalse(matchesStagedTarget(target, { ...review, ...change }));
  }
  const conflict = { ...unstaged, conflicted: true };
  assert.isNull(stagingAction(conflict));
  for (const staging of [[staged, conflict], [unstaged], []]) {
    assert.isNull(
      stagedTarget(environmentId, "C:/repo", null, {
        ...status,
        workingTree: { ...status.workingTree, staging },
      }),
    );
  }
});

it("retires a review on access loss or a different destination, revision or selection", () => {
  const opened = stagedTarget(environmentId, "C:/repo/client", "rev1", status);
  assert.isNotNull(opened);
  assert.isTrue(isCurrentStagedTarget(opened, { ...opened, paths: [...opened.paths] }, true));
  assert.isFalse(isCurrentStagedTarget(opened, opened, false));
  assert.isFalse(isCurrentStagedTarget(opened, null, true));
  for (const change of [
    { environmentId: EnvironmentId.make("local") },
    { cwd: "C:/repo/other" },
    { root: "C:/repo/client" },
    { branch: "fix" },
    { isDefault: false },
    { workspaceMutationId: "rev2" },
    { paths: ["a.ts", "other.ts"] },
  ]) {
    assert.isFalse(isCurrentStagedTarget(opened, { ...opened, ...change }, true));
  }
});

it("waits for the diff to answer before staging, and not forever", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  let comparison = "uncommitted";
  let answer: string | null | undefined = null;
  let displayed: string | undefined;
  const ask = () =>
    awaitReview("a.ts", () => ({
      comparison,
      shownHash: () => displayed,
      reviewFor: () => answer,
    }));
  const loaded = ask();
  await vi.advanceTimersByTimeAsync(2_000);
  answer = "revision";
  await vi.advanceTimersByTimeAsync(1_000);
  assert.equal(await loaded, "revision");

  displayed = "revision";
  answer = null;
  const unchanged = ask();
  answer = displayed;
  await vi.advanceTimersByTimeAsync(1_000);
  assert.equal(await unchanged, "revision");

  answer = null;
  const refreshing = ask();
  displayed = "replacement";
  answer = displayed;
  await vi.advanceTimersByTimeAsync(1_000);
  assert.isNull(await refreshing);

  displayed = undefined;
  answer = null;
  const unanswered = ask();
  await vi.advanceTimersByTimeAsync(7_000);
  assert.isNull(await unanswered);

  const dropped = ask();
  answer = undefined;
  await vi.advanceTimersByTimeAsync(1_000);
  assert.isNull(await dropped);

  answer = null;
  const switched = ask();
  comparison = "changes";
  answer = "other revision";
  await vi.advanceTimersByTimeAsync(1_000);
  assert.isNull(await switched);

  answer = undefined;
  assert.isUndefined(await ask());
  vi.useRealTimers();
});
