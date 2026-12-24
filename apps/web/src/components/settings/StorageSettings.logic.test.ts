import type { WorktreeCleanupRules } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  activeRemovalRules,
  cleanupChanges,
  cleanupRulesPatch,
  rulesAfterSave,
  widenedRules,
  type WorktreeRuleKey,
} from "./StorageSettings.logic";

const saved: WorktreeCleanupRules = {
  worktreeKeepWhen: "uncommitted-changes",
  worktreeAfterDays: 14,
  worktreeSettledAfterDays: null,
  worktreeOnMerge: false,
  worktreeOnDelete: true,
  worktreeUnchanged: false,
  worktreeLimit: 20,
};
const none = new Set<WorktreeRuleKey>();

describe("cleanupChanges", () => {
  it("opening the editor, or drafting the saved values back, changes nothing", () => {
    expect(cleanupChanges(saved, {}, none)).toEqual([]);
    expect(cleanupChanges(saved, { worktreeAfterDays: 14, worktreeOnDelete: true }, none)).toEqual(
      [],
    );
  });

  it("lists drafted changes in display order and patches only those", () => {
    const changes = cleanupChanges(
      saved,
      { worktreeKeepWhen: "tracked-changes", worktreeOnDelete: false, worktreeAfterDays: 14 },
      none,
    );
    expect(changes.map(({ key }) => key)).toEqual(["worktreeOnDelete", "worktreeKeepWhen"]);
    expect(cleanupRulesPatch(changes)).toEqual({
      worktreeOnDelete: false,
      worktreeKeepWhen: "tracked-changes",
    });
  });

  it("counts a value drafted over machines that disagree as a change on every one", () => {
    const changes = cleanupChanges(
      saved,
      { worktreeAfterDays: 14 },
      new Set(["worktreeAfterDays"]),
    );
    expect(changes).toEqual([{ key: "worktreeAfterDays", before: 14, after: 14, mixed: true }]);
  });
});

describe("widenedRules", () => {
  it.each([
    { label: "turning a rule on", patch: { worktreeOnMerge: true }, widened: ["worktreeOnMerge"] },
    { label: "a shorter age", patch: { worktreeAfterDays: 7 }, widened: ["worktreeAfterDays"] },
    { label: "a longer age", patch: { worktreeAfterDays: 30 }, widened: [] },
    {
      label: "settled at 0 days",
      patch: { worktreeSettledAfterDays: 0 },
      widened: ["worktreeSettledAfterDays"],
    },
    { label: "a lower limit", patch: { worktreeLimit: 10 }, widened: ["worktreeLimit"] },
    { label: "a higher limit", patch: { worktreeLimit: 30 }, widened: [] },
    { label: "turning a rule off", patch: { worktreeOnDelete: false }, widened: [] },
    {
      label: "protecting only tracked edits",
      patch: { worktreeKeepWhen: "tracked-changes" },
      widened: ["worktreeKeepWhen"],
    },
    {
      label: "protecting any local files",
      patch: { worktreeKeepWhen: "any-local-files" },
      widened: [],
    },
  ] as const)("$label", ({ patch, widened }) => {
    expect(widenedRules(saved, { ...saved, ...patch })).toEqual(widened);
  });
});

describe("rulesAfterSave", () => {
  const machine: WorktreeCleanupRules = { ...saved, worktreeOnMerge: true, worktreeAfterDays: 3 };

  it("a project that inherits takes its machine's rules, and one that is off removes nothing", () => {
    expect(rulesAfterSave({ current: saved, machine, draft: {}, mode: "inherit" })).toEqual(
      machine,
    );
    const off = rulesAfterSave({
      current: saved,
      machine,
      draft: { worktreeOnMerge: true },
      mode: "off",
    });
    expect(activeRemovalRules(off)).toEqual([]);
    expect(off.worktreeKeepWhen).toBe(machine.worktreeKeepWhen);
  });

  it("custom rules start from the rules in force and take the draft", () => {
    expect(
      rulesAfterSave({ current: saved, machine, draft: { worktreeOnMerge: true }, mode: "custom" }),
    ).toEqual({ ...saved, worktreeOnMerge: true });
  });

  it("going from off back to inherit is what can make worktrees removable", () => {
    const before = rulesAfterSave({ current: saved, machine, draft: {}, mode: "off" });
    const after = rulesAfterSave({ current: before, machine, draft: {}, mode: "inherit" });
    expect(widenedRules(before, after)).toEqual([
      "worktreeOnDelete",
      "worktreeOnMerge",
      "worktreeAfterDays",
      "worktreeLimit",
    ]);
  });
});

describe("activeRemovalRules", () => {
  it("counts settled at 0 days as on", () => {
    expect(activeRemovalRules({ ...saved, worktreeSettledAfterDays: 0 })).toEqual([
      "worktreeOnDelete",
      "worktreeAfterDays",
      "worktreeSettledAfterDays",
      "worktreeLimit",
    ]);
  });
});
