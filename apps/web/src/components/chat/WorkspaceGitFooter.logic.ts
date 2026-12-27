import type { EnvironmentId, VcsStagedReview, VcsStatusResult } from "@t3tools/contracts";
import { isAbsolutePath, workspaceRelativeFilePath } from "@t3tools/shared/path";

type FileState = NonNullable<VcsStatusResult["workingTree"]["staging"]>[number];

const REVIEW_WAIT_MS = 6_000;
const REVIEW_POLL_MS = 150;

type ShownDiff<Answer> = {
  readonly comparison: string;
  readonly shownHash: (path: string) => string | undefined;
  readonly reviewFor: (path: string) => Answer | null | undefined;
};

/** Waits while the diff loads the file. Null means a review is owed and could not be read. */
export async function awaitReview<Answer>(
  path: string,
  shown: () => ShownDiff<Answer> | "left" | null,
): Promise<Answer | "left" | null | undefined> {
  const asked = shown();
  if (asked === "left") return asked;
  const deadline = Date.now() + REVIEW_WAIT_MS;
  // A refresh can leave the previous patch visible while the next one loads.
  const shownHash = asked?.shownHash(path);
  let answer = asked?.reviewFor(path);
  while (answer === null && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, REVIEW_POLL_MS));
    const now = shown();
    if (now === "left") return now;
    // An owed review is never waived, nor taken from a comparison other than the clicked one.
    const next = now?.comparison === asked?.comparison ? now?.reviewFor(path) : undefined;
    if (next === undefined) return null;
    if (next !== null && shownHash !== undefined && now?.shownHash(path) !== shownHash) return null;
    answer = next;
  }
  return answer;
}

// A whole-path add or reset would replace a user's hunk selection.
export function stagingAction(file: FileState | undefined) {
  if (!file || file.conflicted || file.staged === file.unstaged) return null;
  return file.staged ? "unstage" : "stage";
}

export function stagedTarget(
  environmentId: EnvironmentId,
  cwd: string,
  workspaceMutationId: string | null,
  status: Pick<VcsStatusResult, "isRepo" | "refName" | "isDefaultRef" | "workingTree"> | null,
) {
  const staging = status?.workingTree.staging;
  if (!status?.isRepo || !status.refName || !staging || staging.some((file) => file.conflicted)) {
    return null;
  }
  const paths = staging
    .filter((file) => file.staged)
    .map((file) => file.path)
    .sort();
  if (!paths.length) return null;
  return {
    environmentId,
    cwd,
    workspaceMutationId,
    root: status.workingTree.rootPath,
    branch: status.refName,
    isDefault: status.isDefaultRef,
    paths,
  };
}

export type StagedTarget = NonNullable<ReturnType<typeof stagedTarget>>;

export function isCurrentStagedTarget(
  opened: StagedTarget,
  current: StagedTarget | null,
  allowed: boolean,
) {
  return (
    allowed &&
    current !== null &&
    opened.environmentId === current.environmentId &&
    opened.cwd === current.cwd &&
    opened.root === current.root &&
    opened.branch === current.branch &&
    opened.isDefault === current.isDefault &&
    opened.workspaceMutationId === current.workspaceMutationId &&
    opened.paths.length === current.paths.length &&
    opened.paths.every((path, index) => path === current.paths[index])
  );
}

export function matchesStagedTarget(target: StagedTarget, review: VcsStagedReview) {
  if (
    !review.token.trim() ||
    !review.head.trim() ||
    !review.patch.trim() ||
    !isAbsolutePath(review.cwd) ||
    target.branch !== review.branch ||
    target.paths.length !== review.paths.length
  )
    return false;
  const matchingRoot = target.root
    ? workspaceRelativeFilePath(target.root, review.cwd) === "."
    : workspaceRelativeFilePath(target.cwd, review.cwd) !== null;
  return (
    matchingRoot && review.paths.toSorted().every((path, index) => target.paths[index] === path)
  );
}

export function stagedCommitRequest(
  target: StagedTarget,
  review: VcsStagedReview,
  message: string,
  defaultConfirmed: boolean,
) {
  const trimmed = message.trim();
  if (
    !trimmed ||
    trimmed.length > 10_000 ||
    (target.isDefault && !defaultConfirmed) ||
    !matchesStagedTarget(target, review)
  )
    return null;
  return {
    environmentId: target.environmentId,
    input: { cwd: review.cwd, token: review.token, message: trimmed },
  };
}
