import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveThreadConnectionStatus,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import { isListedThreadLineage } from "@t3tools/contracts";
import { buildAttentionItems, type AttentionItem } from "../../state/attention";

type Shell = EnvironmentThreadShell;
function key(thread: Shell) {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

// Rail, inbox and sidebar share an immutable shell snapshot. Only legacy failures need local visits.
const attentionByShells = new WeakMap<
  readonly Shell[],
  { items: AttentionItem[]; legacy: boolean }
>();

function needsLocalVisit(item: AttentionItem) {
  return (
    (item.kind === "failed" || item.kind === "limited") && item.thread.lastVisitedAt === undefined
  );
}

export function sidebarAttention(
  threads: readonly Shell[],
  visits?: Readonly<Record<string, string>>,
) {
  let snapshot = attentionByShells.get(threads);
  if (!snapshot) {
    const items = buildAttentionItems(threads, (thread) => thread.lastVisitedAt);
    snapshot = { items, legacy: items.some(needsLocalVisit) };
    attentionByShells.set(threads, snapshot);
  }
  if (!visits || !snapshot.legacy) return snapshot.items;
  return snapshot.items.filter(
    (item) =>
      !needsLocalVisit(item) ||
      hasUnseenRunFailure({
        latestRun: item.thread.latestRun,
        lastVisitedAt: visits[key(item.thread)],
      }),
  );
}

function parentKey(thread: Shell) {
  if (thread.delegatedFrom) return scopedThreadKey(thread.delegatedFrom);
  const parent = thread.lineage.parentThreadId;
  return parent && scopedThreadKey(scopeThreadRef(thread.environmentId, parent));
}

export function projectActivity(
  threads: readonly Shell[],
  requests: readonly AttentionItem[],
  scope: ReadonlySet<string> | null,
) {
  const inScope = (thread: Shell) =>
    scope === null || scope.has(`${thread.environmentId}:${thread.projectId}`);
  const byThread = new Map<string, AttentionItem[]>();
  const attention: Shell[] = [];
  let count = 0;
  for (const item of requests) {
    if (!inScope(item.thread)) continue;
    count++;
    const id = key(item.thread);
    const items = byThread.get(id);
    if (items) items.push(item);
    else {
      byThread.set(id, [item]);
      attention.push(item.thread);
    }
  }
  const active = threads.filter(
    (t) =>
      t.archivedAt === null &&
      t.deletedAt === null &&
      isListedThreadLineage(t.lineage) &&
      inScope(t) &&
      isThreadWorking(t) &&
      resolveThreadConnectionStatus(t) === null &&
      t.runtime?.status !== "idle" &&
      !t.pendingGuestMessageCount &&
      !byThread.has(key(t)),
  );
  const { rows: working, nested, parentById } = projectThreadTree(active);
  return { byThread, attention, count, working, nested, parentById };
}

// Keep a child under its own project's parent, even if the child updated more recently.
export function projectThreadTree(
  threads: readonly Shell[],
  folded?: ReadonlySet<string>,
  current?: string | null,
  pinned?: ReadonlySet<string>,
) {
  const remaining = new Map(threads.map((t) => [key(t), t]));
  const children = new Map<string, Shell[]>();
  const roots: Shell[] = [];
  for (const thread of threads) {
    const parent = parentKey(thread);
    const owner = parent ? remaining.get(parent) : undefined;
    if (
      parent &&
      owner &&
      owner !== thread &&
      !pinned?.has(key(thread)) &&
      owner.environmentId === thread.environmentId &&
      owner.projectId === thread.projectId
    ) {
      const siblings = children.get(parent);
      if (siblings) siblings.push(thread);
      else children.set(parent, [thread]);
    } else roots.push(thread);
  }
  const nested = new Set<string>();
  const parentById = new Map<string, string>();
  const rows: Shell[] = [];
  const hidden: Shell[] = [];
  const parents = new Set<string>();
  const append = (root: Shell) => {
    const stack = [{ thread: root, depth: 0, closed: false }];
    while (stack.length) {
      const { thread, depth, closed } = stack.pop()!;
      const id = key(thread);
      if (!remaining.delete(id)) continue;
      if (closed && current !== id) hidden.push(thread);
      else {
        rows.push(thread);
        if (depth) {
          nested.add(id);
          parentById.set(id, key(root));
        }
      }
      const descendants = children.get(id);
      if (!descendants) continue;
      if (!depth) parents.add(id);
      for (let i = descendants.length - 1; i >= 0; i--) {
        stack.push({
          thread: descendants[i]!,
          depth: depth + 1,
          closed: closed || (!depth && !!folded?.has(id)),
        });
      }
    }
  };
  for (const root of roots) append(root);
  for (const orphan of remaining.values()) append(orphan);
  return { rows, nested, parents, parentById, hidden };
}
