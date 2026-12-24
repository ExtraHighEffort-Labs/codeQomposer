import { type VcsStatusResult } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  buildMenuItems,
  getGitActionDisabledReason,
  isExcludedFromCommit,
  resolveQuickAction,
  shownCheckout,
  toggleCommitExclusion,
} from "./gitActions.ts";

function status(overrides: Partial<VcsStatusResult> = {}): VcsStatusResult {
  return {
    isRepo: true,
    hasPrimaryRemote: true,
    isDefaultRef: false,
    refName: "feature/test",
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
    hasUpstream: true,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
    ...overrides,
  };
}

describe("git action copy", () => {
  it.each([
    {
      checkout: "a branch",
      shown: status({ headSha: "abc" }),
      sent: { expectedBranch: "feature/test", expectedHead: "abc" },
    },
    { checkout: "an unborn branch", shown: status(), sent: { expectedBranch: "feature/test" } },
    {
      checkout: "a detached HEAD",
      shown: status({ refName: null, headSha: "abc" }),
      sent: { expectedHead: "abc" },
    },
  ])("states the shown checkout of $checkout", ({ shown, sent }) => {
    expect(shownCheckout(shown)).toEqual(sent);
  });

  it("offers creating a PR after the feature branch has been fully pushed", () => {
    const pushed = status({ aheadCount: 0, behindCount: 0, aheadOfDefaultCount: 1 });
    expect(resolveQuickAction(pushed, false)).toMatchObject({
      disabled: false,
      kind: "run_action",
      action: "create_pr",
    });
    expect(resolveQuickAction({ ...pushed, isDefaultRef: true }, false, true).disabled).toBe(true);
  });

  it.each([
    { tracking: "with an upstream", hasUpstream: true },
    { tracking: "without an upstream", hasUpstream: false },
  ])("pushes existing commits from a clean default branch $tracking", ({ hasUpstream }) => {
    const cleanDefaultBranch = status({
      refName: "main",
      isDefaultRef: true,
      hasUpstream,
      aheadCount: 1,
    });
    expect(resolveQuickAction(cleanDefaultBranch, false, true)).toMatchObject({
      disabled: false,
      kind: "run_action",
      action: "push",
    });
  });

  it("disables push and PR actions when tracking a local branch with no remote", () => {
    const localTracking = status({ hasPrimaryRemote: false, hasUpstream: true, aheadCount: 1 });
    const items = buildMenuItems(localTracking, false, false);
    const pushItem = items.find((item) => item.id === "push");
    const prItem = items.find((item) => item.id === "pr");
    expect(pushItem?.disabled).toBe(true);
    expect(prItem?.disabled).toBe(true);
    expect(
      getGitActionDisabledReason({
        item: pushItem!,
        gitStatus: localTracking,
        isBusy: false,
        hasOriginRemote: false,
      }),
    ).toBe('Add an "origin" remote before pushing.');
    expect(
      resolveQuickAction({ ...localTracking, hasWorkingTreeChanges: true }, false, false, false),
    ).toMatchObject({ kind: "run_action", action: "commit", disabled: false });
    expect(resolveQuickAction(localTracking, false, false, false)).toMatchObject({
      kind: "show_hint",
      disabled: true,
    });
    expect(
      resolveQuickAction(
        { ...localTracking, aheadCount: 0, aheadOfDefaultCount: 1 },
        false,
        false,
        false,
      ),
    ).toMatchObject({ kind: "show_hint", disabled: true });
  });
});

describe("commit selection", () => {
  it("keeps what was left out while a new folder is listed as one row or file by file", () => {
    const files = ["big/a", "big/sub/b", "other"];
    const included = (excluded: ReadonlySet<string>, rows: string[]) =>
      rows.filter((row) => !isExcludedFromCommit(row, excluded));

    const oneFile = toggleCommitExclusion(new Set(), "big/a", files);
    expect(included(oneFile, ["big/", "other"])).toEqual(["other"]);
    expect(included(oneFile, files)).toEqual(["big/sub/b", "other"]);

    const folder = toggleCommitExclusion(new Set(), "big/", ["big/", "other"]);
    expect(included(folder, [...files, "big/later"])).toEqual(["other"]);

    // Picking one file back leaves the rest of the folder out.
    const some = toggleCommitExclusion(folder, "big/a", files);
    expect(included(some, files)).toEqual(["big/a", "other"]);
    expect(included(some, ["big/", "other"])).toEqual(["other"]);
    // Picking the folder row back includes all of it.
    expect(toggleCommitExclusion(some, "big/", ["big/", "other"])).toEqual(new Set());
  });
});
