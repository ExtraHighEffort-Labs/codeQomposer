import type { VcsStatusResult } from "@t3tools/contracts";

export interface ThreadCheckout {
  readonly state: "branch" | "detached" | "preparing" | "missing" | "no-git";
  readonly branch: string | null;
  readonly worktree: boolean;
  /** The folder the agent works in, unless its worktree has none yet. */
  readonly path: string | null;
}

/**
 * Where the open conversation works. The folder's own Git status wins over the branch the
 * conversation recorded, which goes stale when someone switches branches outside the app.
 */
export function resolveThreadCheckout(input: {
  readonly recordedBranch: string | null;
  readonly worktreePath: string | null;
  readonly projectRoot: string | null;
  readonly preparingWorktree: boolean;
  readonly status: Pick<VcsStatusResult, "isRepo" | "refName"> | null;
}): ThreadCheckout | null {
  const { recordedBranch, worktreePath, status } = input;
  if (worktreePath === null && input.preparingWorktree) {
    return { state: "preparing", branch: recordedBranch, worktree: true, path: null };
  }
  const worktree = worktreePath !== null;
  const where = { worktree, path: worktreePath ?? input.projectRoot };
  if (status === null) {
    return recordedBranch === null ? null : { state: "branch", branch: recordedBranch, ...where };
  }
  if (!status.isRepo) {
    return worktree
      ? { state: "missing", branch: recordedBranch, ...where }
      : { state: "no-git", branch: null, ...where };
  }
  return status.refName === null
    ? { state: "detached", branch: null, ...where }
    : { state: "branch", branch: status.refName, ...where };
}
