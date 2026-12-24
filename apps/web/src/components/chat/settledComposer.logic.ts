import { sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { msg } from "gt-react";

import type { Thread } from "../../types";

export const UNSETTLE_FIRST = msg("Unsettle this conversation first.");

/** A settled thread takes no messages until it is unsettled. Side chats and subagent threads do. */
export function isClosedBySettling(thread: Thread | null | undefined): boolean {
  return (
    thread?.settledOverride === "settled" &&
    thread.archivedAt === null &&
    sideThreadKindOf(thread) === null &&
    // A run that started anyway still needs its composer, which holds Stop.
    threadRuntimeCanArchive(thread.runtime)
  );
}

/** The merged pull request to name beside a settled thread, unless another one is unfinished. */
export function mergedPullRequestNumber(thread: Pick<Thread, "pullRequests">): number | null {
  const links = visibleThreadPullRequests(thread.pullRequests);
  if (links.some((link) => link.snapshot === null || link.snapshot.state === "open")) return null;
  return links.findLast((link) => link.snapshot?.state === "merged")?.number ?? null;
}
