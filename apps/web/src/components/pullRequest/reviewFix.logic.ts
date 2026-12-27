import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "@t3tools/client-runtime/thread-pull-requests";
import type {
  PullRequestDetail,
  PullRequestRef,
  ScopedProjectRef,
  VcsStatusLocalResult,
} from "@t3tools/contracts";

type ReviewTarget = Pick<PullRequestDetail, "number" | "repository" | "projectId" | "url">;

export function reviewFixLink(reference: PullRequestRef, detail: ReviewTarget) {
  const link = sourceControlClients.parseChangeRequestUrl(detail.url)?.link;
  if (
    !link ||
    detail.projectId !== reference.projectId ||
    detail.number !== reference.number ||
    detail.repository.toLowerCase() !== reference.repository.toLowerCase() ||
    !threadPullRequestKeysEqual(link, {
      host: reference.host ?? link.host,
      repository: reference.repository,
      number: reference.number,
    })
  )
    return null;
  return link;
}

type ReviewThread = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "projectId"
  | "id"
  | "archivedAt"
  | "updatedAt"
  | "pullRequests"
  | "linkedPullRequest"
> & { readonly lineage?: { readonly sideChat?: boolean | undefined } | null };

export function linkedReviewThread(
  threads: ReadonlyArray<ReviewThread>,
  project: ScopedProjectRef,
  link: NonNullable<ReturnType<typeof reviewFixLink>>,
) {
  let latest: ReviewThread | undefined;
  for (const thread of threads) {
    if (
      thread.environmentId !== project.environmentId ||
      thread.projectId !== project.projectId ||
      thread.archivedAt !== null ||
      thread.lineage?.sideChat ||
      (latest && latest.updatedAt >= thread.updatedAt)
    )
      continue;
    if (
      visibleThreadPullRequests(threadPullRequestsOf(thread)).some((candidate) =>
        threadPullRequestKeysEqual(candidate, link),
      )
    )
      latest = thread;
  }
  return latest?.id;
}

export function matchesReviewCheckout(
  status: Pick<VcsStatusLocalResult, "isRepo" | "refName" | "headSha" | "hasWorkingTreeChanges">,
  branch: string,
  headSha: string | undefined,
) {
  return (
    status.isRepo &&
    status.refName === branch &&
    !status.hasWorkingTreeChanges &&
    !!headSha &&
    status.headSha === headSha
  );
}
