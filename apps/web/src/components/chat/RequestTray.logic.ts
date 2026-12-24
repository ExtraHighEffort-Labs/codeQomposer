import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentThreadShell,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import { isListedThreadLineage, type ScopedThreadRef } from "@t3tools/contracts";
import { buildAttentionItems } from "../../state/attention";
import { inboxItemKey } from "../sidebar/InboxReminders.logic";

export interface HandledRequest {
  readonly thread: ScopedThreadRef;
  readonly requestId: string;
  readonly kind: "approval" | "question" | "async" | "child" | "secret" | "link";
  readonly timestamp: string;
}

export interface RequestRow {
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly kind: HandledRequest["kind"] | "private";
  readonly childQuestion?: boolean;
  readonly handledAt?: string;
}

const threadRef = (thread: EnvironmentThreadShell) =>
  scopeThreadRef(thread.environmentId, thread.id);
const requestKey = (ref: ScopedThreadRef, id: string) =>
  JSON.stringify([ref.environmentId, ref.threadId, id]);

export function requestTrayRows(
  threads: readonly EnvironmentThreadShell[],
  handled: readonly HandledRequest[],
) {
  const waiting: RequestRow[] = [];
  const done: RequestRow[] = [];
  const confirmed = new Set<string>();
  if (handled.length) {
    const byThread = new Map(
      threads
        .filter((thread) => thread.archivedAt === null && thread.deletedAt === null)
        .map((thread) => [scopedThreadKey(threadRef(thread)), thread]),
    );
    for (const entry of handled.toSorted((a, b) => b.timestamp.localeCompare(a.timestamp))) {
      const key = requestKey(entry.thread, entry.requestId);
      if (confirmed.has(key) || !byThread.has(scopedThreadKey(entry.thread))) continue;
      const target =
        entry.kind === "child"
          ? resolveListedAncestorThreadRef(entry.thread, threads)
          : entry.thread;
      const thread = byThread.get(scopedThreadKey(target));
      if (!thread || !isListedThreadLineage(thread.lineage)) continue;
      confirmed.add(key);
      done.push({ key, thread, kind: entry.kind, handledAt: entry.timestamp });
    }
  }

  const pending = threads.filter(
    (thread) =>
      thread.hasPendingApprovals || thread.hasPendingUserInput || thread.pendingSubagentRequest,
  );
  // Inbox already resolves which parent or delegated conversation owns a request.
  for (const item of buildAttentionItems(pending, (thread) => thread.updatedAt)) {
    const { kind, thread } = item;
    if (kind !== "approval" && kind !== "question") continue;
    const key = inboxItemKey(item);
    if (kind === "approval" ? !thread.hasPendingApprovals : !thread.hasPendingUserInput) {
      waiting.push({ key, thread, kind: "child", childQuestion: kind === "question" });
      continue;
    }
    const request = thread.source.pendingRuntimeRequest;
    if (request && confirmed.has(requestKey(threadRef(thread), request.id))) continue;
    waiting.push({
      key,
      thread,
      kind:
        kind === "approval"
          ? "approval"
          : request?.userOnly
            ? "private"
            : request?.blocking === false
              ? "async"
              : "question",
    });
  }
  return { waiting, done };
}

// Other conversations expose only the user-only marker. Never open a thread to classify it.
export function privateRequestKind(
  requestId: string | undefined,
  items: readonly Pick<ThreadStructureTurnItem, "id" | "type">[] | undefined,
) {
  const item = items?.findLast((item) => item.id === requestId);
  if (item?.type === "link_request") return "link";
  if (item?.type === "secret_request") return "secret";
  return "private";
}

export function requestSelection(
  { waiting, done }: ReturnType<typeof requestTrayRows>,
  active: ScopedThreadRef | null,
) {
  const here = ({ thread }: RequestRow) =>
    thread.environmentId === active?.environmentId && thread.id === active.threadId;
  const direct = waiting.findIndex((row) => here(row) && row.kind !== "child");
  const index = direct === -1 ? waiting.findIndex(here) : direct;
  return {
    current: waiting[index] ?? done.find(here),
    next: waiting.find((row, i) => i > index && !here(row)) ?? waiting.find((row) => !here(row)),
  };
}
