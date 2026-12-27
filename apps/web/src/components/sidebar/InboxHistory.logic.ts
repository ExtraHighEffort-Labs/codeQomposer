import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isListedThreadLineage,
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { AttentionItem } from "../../state/attention";

type Outcome = "answered" | "allowed" | "declined" | "session" | "thread" | "always" | "cancelled";

export interface InboxDecision {
  readonly key: string;
  readonly thread: ScopedThreadRef;
  readonly state: "sending" | "sent" | "failed";
  readonly outcome: Outcome | undefined;
  readonly error?: string;
  readonly timestamp: string;
}

export function decisionKey(thread: ScopedThreadRef, requestId: RuntimeRequestId) {
  return JSON.stringify(["decision", thread.environmentId, thread.threadId, requestId]);
}

// A slow reply must stay locked even if more than a page of newer decisions arrives.
export function recordDecision(book: readonly InboxDecision[], decision: InboxDecision) {
  const current = book.find((entry) => entry.key === decision.key);
  if (current?.state === "sent" || (current?.state === "sending" && decision.state === "sending")) {
    return book;
  }
  let settled = 0;
  return [decision, ...book.filter((entry) => entry.key !== decision.key)].filter(
    (entry) => entry.state === "sending" || ++settled <= 100,
  );
}

interface HistoryEntry {
  readonly item: AttentionItem;
  readonly timestamp: string;
  readonly outcome: Outcome;
}

export function inboxHistory(
  threads: readonly EnvironmentThreadShell[],
  decisions: readonly InboxDecision[],
): HistoryEntry[] {
  const listed = new Map(
    threads.flatMap((thread) =>
      thread.archivedAt === null &&
      thread.deletedAt === null &&
      isListedThreadLineage(thread.lineage)
        ? [[JSON.stringify([thread.environmentId, thread.id]), thread] as const]
        : [],
    ),
  );
  const entries: HistoryEntry[] = [];
  for (const decision of decisions) {
    if (decision.state !== "sent" || !decision.outcome) continue;
    const { environmentId, threadId } = decision.thread;
    const thread = listed.get(JSON.stringify([environmentId, threadId]));
    if (!thread) continue;
    entries.push({
      item: {
        key: decision.key,
        kind: decision.outcome === "answered" ? "question" : "approval",
        thread,
      },
      timestamp: decision.timestamp,
      outcome: decision.outcome,
    });
  }
  return entries.sort(
    (a, b) =>
      Date.parse(b.timestamp) - Date.parse(a.timestamp) || a.item.key.localeCompare(b.item.key),
  );
}
