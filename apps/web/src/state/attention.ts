import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import { isListedThreadLineage, isProviderNativeSubagentThread } from "@t3tools/contracts";

/**
 * True while the app cannot address a server yet: its saved connections are still loading, or its
 * first connection attempt is under way. A read then fails before it reaches the server, so it is
 * not a failed read; it waits, and the list says it is still checking.
 */
export function awaitingFirstConnection(
  catalogReady: boolean | undefined,
  phase: string | undefined,
): boolean {
  return catalogReady === false || phase === "connecting";
}

export type AttentionKind =
  /** An agent waits for a permission decision. */
  | "approval"
  /** An agent asked a question. */
  | "question"
  /** A guest message waits to be sent or dismissed. */
  | "request"
  /** The latest run failed and nobody has looked since. */
  | "failed"
  /** The latest run stopped at a usage limit. */
  | "limited";

export interface AttentionItem {
  readonly key: string;
  readonly kind: AttentionKind;
  readonly thread: EnvironmentThreadShell;
  readonly conversation?: EnvironmentThreadShell;
  readonly requests?: readonly AttentionItem[];
}

const ORDER: Record<AttentionKind, number> = {
  approval: 0,
  question: 1,
  request: 2,
  failed: 3,
  limited: 3,
};

type Shell = EnvironmentThreadShell;
const threadKey = (thread: Shell) => `${thread.environmentId}:${thread.id}`;
const itemKey = (thread: Shell, kind: AttentionKind) => `${threadKey(thread)}:${kind}`;

// Match the shell roll-up. Provider-native workers ask on the parent, and the
// coordinator answers ordinary subagent questions without involving the user.
function asksUser(thread: Shell) {
  if (thread.lineage.sideChat) return true;
  const { source } = thread;
  if (isProviderNativeSubagentThread(source)) return false;
  if (thread.hasPendingUserInput && !source.pendingRuntimeRequest?.userOnly) return false;
  return source.activityRunStatus !== undefined
    ? source.activityRunStatus !== null
    : source.status === "preparing" ||
        source.status === "starting" ||
        source.status === "running" ||
        source.status === "waiting";
}

export function buildAttentionItems(
  threads: ReadonlyArray<Shell>,
  lastVisitedAt: (thread: Shell) => string | null | undefined,
): AttentionItem[] {
  const byThread = new Map<string, Shell>();
  for (const thread of threads) {
    if (thread.archivedAt === null && thread.deletedAt === null)
      byThread.set(threadKey(thread), thread);
  }
  const groups = new Map<
    string,
    { thread: Shell; kind: AttentionKind; requests: AttentionItem[] }
  >();
  const represented = new Set<string>();
  const add = (thread: Shell, kind: AttentionKind, conversation = thread) => {
    const key = itemKey(conversation, kind);
    const group = groups.get(key) ?? { thread: conversation, kind, requests: [] };
    group.requests.push({
      key: itemKey(thread, kind),
      kind,
      thread,
      ...(conversation !== thread ? { conversation } : {}),
    });
    groups.set(key, group);
  };
  const addRequest = (thread: Shell, kind: "approval" | "question") => {
    represented.add(itemKey(thread, kind));
    let owner = thread;
    const seen = new Set<Shell>();
    while (!isListedThreadLineage(owner.lineage) || owner.delegatedFrom) {
      if (seen.has(owner)) return;
      seen.add(owner);
      const delegated = isListedThreadLineage(owner.lineage) && owner.delegatedFrom;
      const parent = delegated
        ? byThread.get(`${delegated.environmentId}:${delegated.threadId}`)
        : byThread.get(`${owner.environmentId}:${owner.lineage.parentThreadId}`);
      if (!parent?.pendingSubagentRequest) break;
      if (kind === "approval" && parent.pendingSubagentRequest !== "approval") break;
      represented.add(itemKey(parent, kind));
      // Delegated questions keep their own conversation. Approvals open inline on the parent.
      if (delegated && kind === "question") break;
      owner = parent;
    }
    if (isListedThreadLineage(owner.lineage)) add(thread, kind, owner);
  };
  for (const thread of byThread.values()) {
    const listed = isListedThreadLineage(thread.lineage);
    if (listed) {
      if (thread.delegatedFrom && thread.pendingSubagentRequest) {
        const { environmentId, threadId } = thread.delegatedFrom;
        const parent = byThread.get(`${environmentId}:${threadId}`);
        if (parent)
          represented.add(
            itemKey(parent, thread.pendingSubagentRequest === "approval" ? "approval" : "question"),
          );
      }
      if ((thread.pendingGuestMessageCount ?? 0) > 0) add(thread, "request");
      if (
        hasUnseenRunFailure({ latestRun: thread.latestRun, lastVisitedAt: lastVisitedAt(thread) })
      )
        add(thread, thread.runtime?.lastErrorClass === "usage_limit" ? "limited" : "failed");
    }
    if (!thread.hasPendingApprovals && !thread.hasPendingUserInput) continue;
    if (!listed && !asksUser(thread)) continue;
    if (thread.hasPendingApprovals) addRequest(thread, "approval");
    if (thread.hasPendingUserInput) addRequest(thread, "question");
  }
  // A partial shell list may contain the relay without its worker. Never add it
  // again when we have a concrete request or a decision on the parent itself.
  for (const thread of byThread.values()) {
    if (!thread.pendingSubagentRequest || !isListedThreadLineage(thread.lineage)) continue;
    const kind = thread.pendingSubagentRequest === "approval" ? "approval" : "question";
    if (!represented.has(itemKey(thread, kind))) addRequest(thread, kind);
  }
  const items = Array.from(groups, ([key, { thread, kind, requests }]) =>
    requests.length === 1 && requests[0]!.thread === thread
      ? requests[0]!
      : { key, kind, thread, requests },
  );
  return items.toSorted(
    (a, b) =>
      ORDER[a.kind] - ORDER[b.kind] ||
      b.thread.updatedAt.localeCompare(a.thread.updatedAt) ||
      a.key.localeCompare(b.key),
  );
}

export function attentionRequests(items: readonly AttentionItem[]) {
  return items.flatMap((item) => item.requests ?? [item]);
}
