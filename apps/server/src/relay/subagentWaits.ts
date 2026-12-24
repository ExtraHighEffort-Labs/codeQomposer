import type { ThreadId } from "@t3tools/contracts";
import { type SubagentRequestAwareness, subagentUserWait } from "@t3tools/shared/agentAwareness";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";

interface WaitingChild {
  readonly topLevelThreadId: ThreadId;
  alert?: { readonly requestId: string; readonly updatedAt: string };
}

export interface SubagentWait extends SubagentRequestAwareness {
  readonly child: WaitingChild;
  /** The waiting subagent or side chat itself. */
  readonly thread: AgentAwarenessThread;
}

const waitingUser = (thread: AgentAwarenessThread | null) =>
  thread !== null && thread.archivedAt === null ? subagentUserWait(thread) : null;

/**
 * Which subagents and side chats wait on the user, and under which top-level thread. Both the
 * relay and phone alerts show a child's wait on its parent.
 *
 * The helpers are untraced: they run per event inside their caller's span.
 */
export function makeSubagentWaits<E, R>(input: {
  readonly readThread: (threadId: ThreadId) => Effect.Effect<AgentAwarenessThread | null, E, R>;
  /** Publishes the top-level thread again. */
  readonly republish: (threadId: ThreadId) => Effect.Effect<void>;
}) {
  const requests = new Map<ThreadId, WaitingChild>();

  const findTopLevelThreadId = Effect.fnUntraced(function* (child: AgentAwarenessThread) {
    const seen = new Set<ThreadId>([child.id]);
    let current: AgentAwarenessThread | null = child;
    while (
      current?.lineage.relationshipToParent === "subagent" ||
      current?.lineage.sideChat === true
    ) {
      const parentId: ThreadId | null = current.lineage.parentThreadId;
      if (parentId === null || seen.has(parentId)) return null;
      seen.add(parentId);
      current = yield* input.readThread(parentId);
    }
    return current?.id ?? null;
  });

  /** Call with each changed thread, so its parent follows its wait. */
  const track = Effect.fnUntraced(function* (
    threadId: ThreadId,
    threadShell: AgentAwarenessThread | null,
  ) {
    const requestId = waitingUser(threadShell)?.id;
    const previous = requests.get(threadId);
    // An unchanged wait still republishes its parent: a relink catch-up reaches it only here.
    if (threadShell === null || requestId === undefined) {
      if (previous === undefined) return;
      requests.delete(threadId);
      yield* input.republish(previous.topLevelThreadId);
      return;
    }
    const topLevelThreadId =
      previous?.topLevelThreadId ?? (yield* findTopLevelThreadId(threadShell));
    if (topLevelThreadId === null) return;
    if (previous === undefined) requests.set(threadId, { topLevelThreadId });
    yield* input.republish(topLevelThreadId);
  });

  // The map can miss a child's update while publishing is off or the relay is
  // unlinked, so each waiting child is re-read before its parent is published.
  // Pass forget = false unless the parent is published from this answer, or it misses the change.
  const current = Effect.fnUntraced(function* (topLevelThreadId: ThreadId, forget = true) {
    let pending: SubagentWait | null = null;
    for (const [childId, entry] of requests) {
      if (entry.topLevelThreadId !== topLevelThreadId) continue;
      const child = yield* input.readThread(childId);
      const wait = waitingUser(child);
      if (child === null || wait === null) {
        if (forget) requests.delete(childId);
        continue;
      }
      // The newest wait is the one to announce.
      if (pending === null || DateTime.isGreaterThan(child.updatedAt, pending.updatedAt)) {
        pending = {
          child: entry,
          thread: child,
          requestId: wait.id,
          updatedAt: child.updatedAt,
          waitsForInput: wait.waitsForInput,
        };
      }
    }
    return pending;
  });

  return { track, current };
}
