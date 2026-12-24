import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell as Shell,
} from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { toSortableTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { isListedThreadLineage } from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import { buildAttentionItems, type AttentionItem } from "../../state/attention";

type Visits = Readonly<Record<string, string>>;
type Projects = readonly Pick<EnvironmentProject, "id" | "environmentId" | "archivedAt">[];

interface HomeActivity {
  readonly recent: Shell | null;
  readonly requests: readonly AttentionItem[];
  readonly working: readonly Shell[];
}

const engagement = new WeakMap<Shell, number>();
const activityByShells = new WeakMap<
  readonly Shell[],
  {
    visits: Visits | null;
    projects: Projects;
    delegated: ReadonlySet<string>;
    activity: HomeActivity;
  }
>();

export function selectHomeWorkspace(
  shells: readonly Shell[],
  visits: Visits,
  projects: Projects,
  delegated: ReadonlySet<string>,
): HomeActivity {
  const cached = activityByShells.get(shells);
  if (
    cached?.projects === projects &&
    cached.delegated === delegated &&
    (cached.visits === null || cached.visits === visits)
  )
    return cached.activity;

  // Only older servers omit the visit. An explicit null marks a conversation unread.
  let localVisits: Visits | null = null;
  const visited = (thread: Shell) => {
    if (thread.lastVisitedAt !== undefined) return thread.lastVisitedAt;
    localVisits = visits;
    return visits[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))];
  };
  const active = new Set<string>();
  for (const { environmentId, id, archivedAt } of projects) {
    if (archivedAt == null) active.add(scopedProjectKey(scopeProjectRef(environmentId, id)));
  }
  const pending: Shell[] = [];
  const working: Shell[] = [];
  let recent: Shell | null = null;
  let latest = -1;
  for (const thread of shells) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    // Include relays and workers before filtering to listed conversations.
    if (
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest ||
      (thread.pendingGuestMessageCount ?? 0) > 0 ||
      thread.latestRun?.status === "failed"
    )
      pending.push(thread);
    if (!isListedThreadLineage(thread.lineage)) continue;
    if (
      isThreadWorking(thread) &&
      (thread.runtime?.status !== "idle" ||
        backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks))
    )
      working.push(thread);
    if (
      (thread.visibleItemCount === 0 &&
        !thread.latestUserMessageAt &&
        !thread.source.latestVisibleMessage) ||
      !active.has(scopedProjectKey(thread)) ||
      (delegated.size > 0 &&
        delegated.has(threadKey(scopeThreadRef(thread.environmentId, thread.id))))
    )
      continue;
    let engaged = engagement.get(thread);
    if (engaged === undefined) {
      const { latestUserAuthoredMessageAt: authored = thread.latestUserMessageAt } = thread;
      engaged = Math.max(
        thread.opens?.openedAt ?? 0,
        toSortableTimestamp(visited(thread) ?? undefined) ?? 0,
        toSortableTimestamp(authored ?? undefined) ?? 0,
      );
      if (thread.lastVisitedAt !== undefined) engagement.set(thread, engaged);
    }
    if (engaged > latest || (engaged === latest && recent && thread.updatedAt > recent.updatedAt)) {
      latest = engaged;
      recent = thread;
    }
  }
  working.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const activity = { recent, requests: buildAttentionItems(pending, visited), working };
  activityByShells.set(shells, { visits: localVisits, projects, delegated, activity });
  return activity;
}
