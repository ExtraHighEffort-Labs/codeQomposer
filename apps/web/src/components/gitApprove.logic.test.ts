import { SourceControlProviderKind, type VcsStatusResult } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveApproveActions } from "./gitApprove.logic";

const forge = {
  kind: SourceControlProviderKind.make("github"),
  name: "GitHub",
  baseUrl: "https://github.com",
};
const base: VcsStatusResult = {
  isRepo: true,
  sourceControlProvider: forge,
  hasPrimaryRemote: true,
  isDefaultRef: false,
  refName: "feature/cards",
  hasWorkingTreeChanges: true,
  workingTree: { files: [], insertions: 0, deletions: 0 },
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 0,
  aheadOfDefaultCount: 0,
  pr: null,
};
const pr = {
  number: 7,
  title: "Cards",
  url: "https://github.com/acme/app/pull/7",
  baseRef: "main",
  headRef: "feature/cards",
  state: "open",
} as const;
const free = { busy: false, canWrite: true };
const clean = { hasWorkingTreeChanges: false };
const onDefault = { isDefaultRef: true, refName: "trunk" };

describe("resolveApproveActions", () => {
  it.each([
    ["feature, dirty", {}, "Approve & PR", { kind: "commit", action: "commit_push_pr" }],
    ["feature, committed", { ...clean, aheadCount: 2 }, "Approve & PR", { action: "create_pr" }],
    [
      "feature, pushed without a PR",
      { ...clean, aheadOfDefaultCount: 2 },
      "Approve & PR",
      { action: "create_pr" },
    ],
    ["feature, nothing done", clean, "Approve & PR", null],
    ["open PR, dirty", { pr }, "Approve & update PR", { action: "commit_push" }],
    [
      "open PR, committed",
      { ...clean, aheadCount: 1, pr },
      "Approve & update PR",
      { action: "push" },
    ],
    [
      "open PR, up to date",
      { ...clean, pr },
      "View PR",
      { kind: "view", target: "panel", url: pr.url, number: pr.number },
    ],
    ["default, dirty", onDefault, "Approve & push", { kind: "commit", action: "commit_push" }],
    [
      "default, committed",
      { ...onDefault, ...clean, aheadCount: 1 },
      "Approve & push",
      { kind: "run", action: "push" },
    ],
    ["default, nothing done", { ...onDefault, ...clean }, "Approve & push", null],
    ["no remote, dirty", { hasPrimaryRemote: false }, "Approve & commit", { action: "commit" }],
    [
      "no remote, clean",
      { ...clean, hasPrimaryRemote: false },
      "Publish repository",
      { kind: "publish" },
    ],
    [
      "unknown host",
      { sourceControlProvider: { ...forge, kind: SourceControlProviderKind.make("unknown") } },
      "Approve & push",
      { action: "commit_push" },
    ],
    ["behind, dirty", { behindCount: 1 }, "Approve & commit", { action: "commit" }],
    ["behind, clean", { ...clean, behindCount: 1 }, "Approve & push", null],
    ["detached", { refName: null }, "Approve", null],
  ] as const)("%s", (_name, status, label, step) => {
    const { main } = resolveApproveActions({ ...base, ...status }, free);
    expect(main.label).toBe(label);
    if (step === null) expect(main.step).toBeNull();
    else expect(main.step).toMatchObject(step);
    expect(main.hint).not.toBe("");
  });

  it("offers a branch and pull request from the default branch only while there is work to commit", () => {
    const dirty = resolveApproveActions({ ...base, ...onDefault }, free).newBranch;
    expect(dirty?.step).toMatchObject({ action: "commit_push_pr", newBranch: true });
    const committed = resolveApproveActions(
      { ...base, ...onDefault, ...clean, aheadCount: 1 },
      free,
    ).newBranch;
    expect(committed?.step).toBeNull();
    expect(committed?.hint).toContain("branch picker");
  });

  it("holds everything but viewing without permission or while Git runs", () => {
    for (const access of [
      { busy: false, canWrite: false },
      { busy: true, canWrite: true },
    ]) {
      const held = resolveApproveActions({ ...base, pr }, access);
      expect(held.main).toMatchObject({ label: "Approve & update PR", step: null });
      expect(held.view?.step).toEqual({
        kind: "view",
        target: "panel",
        url: pr.url,
        number: pr.number,
      });
    }
  });
});
