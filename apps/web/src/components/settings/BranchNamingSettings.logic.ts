import type { BranchNamingMode, ThreadNamingMode } from "@t3tools/contracts";
import { formatGeneratedBranchName, WORKTREE_BRANCH_PREFIX } from "@t3tools/shared/git";
import { deriveLocalBranchName } from "@t3tools/shared/localNaming";

export interface WorktreeBranchPreview {
  /** The branch a new worktree starts on, before its first message is in. */
  readonly starting: string;
  /** What the branch becomes after the first message; null when the model writes the whole name. */
  readonly renamed: string | null;
  /** Local names are certain; AI-assisted ones only show the shape the model's words take. */
  readonly certain: boolean;
  /** A taken name gets `-1`, `-2`…; custom names are kept exactly, so they get no number. */
  readonly numbered: boolean;
}

const STATIC = { mode: "static", instructions: "" } as const;

/** The prefix as Git will see it, by the same rule a new branch name goes through. */
export function cleanBranchPrefix(prefix: string): string {
  const shown = formatGeneratedBranchName("x", { ...STATIC, prefix });
  return shown === "x" ? "" : shown.slice(0, -2);
}

/** Mirrors ThreadLaunchService: a temporary name while it starts, renamed after the first message. */
export function previewWorktreeBranch(input: {
  readonly threadNamingMode: ThreadNamingMode;
  readonly branchNamingMode: BranchNamingMode;
  readonly prefix: string;
  readonly message: string;
  /** Words standing in for the ones a text model would pick. */
  readonly exampleWords: string;
  /** Standing in for the random code a new worktree's first branch gets. */
  readonly token: string;
}): WorktreeBranchPreview {
  const starting =
    input.branchNamingMode === "static"
      ? formatGeneratedBranchName(input.token, { ...STATIC, prefix: input.prefix })
      : `${WORKTREE_BRANCH_PREFIX}/${input.token}`;
  if (input.threadNamingMode === "local") {
    return {
      starting,
      renamed: deriveLocalBranchName(input.message, input.prefix),
      certain: true,
      numbered: true,
    };
  }
  if (input.branchNamingMode === "custom") {
    return { starting, renamed: null, certain: false, numbered: false };
  }
  return {
    starting,
    renamed:
      input.branchNamingMode === "static"
        ? formatGeneratedBranchName(input.exampleWords, { ...STATIC, prefix: input.prefix })
        : formatGeneratedBranchName(`feat/${input.exampleWords}`, {
            mode: "semantic",
            prefix: input.prefix,
            instructions: "",
          }),
    certain: false,
    numbered: true,
  };
}
