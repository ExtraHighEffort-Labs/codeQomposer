import { expect, it } from "vite-plus/test";

import { resolveThreadCheckout } from "./threadCheckout";

const base = {
  recordedBranch: "feature/totals",
  worktreePath: null,
  projectRoot: "/repo",
  preparingWorktree: false,
  status: null,
};
const on = (refName: string | null) => ({ isRepo: true, refName });

it.each([
  {
    name: "the recorded branch until the checkout answers",
    input: {},
    expected: { state: "branch", branch: "feature/totals", worktree: false, path: "/repo" },
  },
  {
    name: "a branch switched outside the app",
    input: { status: on("hotfix") },
    expected: { state: "branch", branch: "hotfix", worktree: false, path: "/repo" },
  },
  {
    name: "a separate worktree by its own folder",
    input: { worktreePath: "/w/totals", status: on("feature/totals") },
    expected: { state: "branch", branch: "feature/totals", worktree: true, path: "/w/totals" },
  },
  {
    name: "a detached HEAD without the recorded branch",
    input: { status: on(null) },
    expected: { state: "detached", branch: null, worktree: false, path: "/repo" },
  },
  {
    name: "a worktree being set up, not the project's branch",
    input: { preparingWorktree: true, status: on("main") },
    expected: { state: "preparing", branch: "feature/totals", worktree: true, path: null },
  },
  {
    name: "a worktree whose folder is gone",
    input: { worktreePath: "/w/totals", status: { isRepo: false, refName: null } },
    expected: { state: "missing", branch: "feature/totals", worktree: true, path: "/w/totals" },
  },
  {
    name: "a project without Git",
    input: { recordedBranch: null, status: { isRepo: false, refName: null } },
    expected: { state: "no-git", branch: null, worktree: false, path: "/repo" },
  },
  {
    name: "nothing before anything is known",
    input: { recordedBranch: null },
    expected: null,
  },
])("shows $name", ({ input, expected }) => {
  expect(resolveThreadCheckout({ ...base, ...input })).toEqual(expected);
});
