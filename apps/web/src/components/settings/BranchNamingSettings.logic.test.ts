import { deriveLocalBranchName } from "@t3tools/shared/localNaming";
import { describe, expect, it } from "vite-plus/test";

import { cleanBranchPrefix, previewWorktreeBranch } from "./BranchNamingSettings.logic";

const base = {
  message: "Where is the archive filter defined?",
  exampleWords: "archive-filter",
  token: "4b1e9c07",
} as const;

describe("previewWorktreeBranch", () => {
  it.each([
    {
      label: "static AI naming prefixes both names",
      threadNamingMode: "ai",
      branchNamingMode: "static",
      prefix: "work",
      expected: { starting: "work/4b1e9c07", renamed: "work/archive-filter", numbered: true },
    },
    {
      label: "a blank prefix leaves both names bare",
      threadNamingMode: "ai",
      branchNamingMode: "static",
      prefix: "",
      expected: { starting: "4b1e9c07", renamed: "archive-filter", numbered: true },
    },
    {
      label: "semantic naming ignores the prefix and starts on t3/",
      threadNamingMode: "ai",
      branchNamingMode: "semantic",
      prefix: "work",
      expected: { starting: "t3/4b1e9c07", renamed: "feat/archive-filter", numbered: true },
    },
    {
      label: "custom naming keeps the model's exact name, so none is shown",
      threadNamingMode: "ai",
      branchNamingMode: "custom",
      prefix: "work",
      expected: { starting: "t3/4b1e9c07", renamed: null, numbered: false },
    },
  ] as const)("$label", ({ threadNamingMode, branchNamingMode, prefix, expected }) => {
    expect(
      previewWorktreeBranch({ ...base, threadNamingMode, branchNamingMode, prefix }),
    ).toMatchObject({ ...expected, certain: false });
  });

  it.each([
    { branchNamingMode: "semantic", prefix: "work", starting: "t3/4b1e9c07" },
    { branchNamingMode: "static", prefix: "", starting: "4b1e9c07" },
    { branchNamingMode: "custom", prefix: "", starting: "t3/4b1e9c07" },
  ] as const)(
    "local naming takes the $branchNamingMode mode's start and the prefix $prefix",
    ({ branchNamingMode, prefix, starting }) => {
      const preview = previewWorktreeBranch({
        ...base,
        threadNamingMode: "local",
        branchNamingMode,
        prefix,
      });
      expect(preview).toEqual({
        starting,
        renamed: deriveLocalBranchName(base.message, prefix),
        certain: true,
        numbered: true,
      });
      expect(
        preview.renamed?.startsWith(prefix ? `${prefix}/where-is-the-archive` : "where-is"),
      ).toBe(true);
    },
  );
});

describe("cleanBranchPrefix", () => {
  it.each([
    ["work", "work"],
    ["", ""],
    [" feat // my work! ", "feat/my-work"],
    ["***", ""],
  ])("%j becomes %j", (prefix, expected) => {
    expect(cleanBranchPrefix(prefix)).toBe(expected);
  });
});
