import type { RuntimeRequestId, ScopedThreadRef } from "@t3tools/contracts";
import { createContext, use, useEffect, type ReactNode } from "react";
import { create } from "zustand";
import { decisionKey, recordDecision, type InboxDecision } from "./InboxHistory.logic";
import { useRequestHandled } from "../chat/RequestFrame";

// One book for the Inbox and the sidebar rows, so a request answered in one is locked in the other.
const useDecisionBook = create<readonly InboxDecision[]>(() => []);
export const InboxSentContext = createContext<((key: string) => void) | undefined>(undefined);

// The book lives with the signed-in workspace, outside the dismissible dialog.
export function InboxDecisions({ children }: { children: ReactNode }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the shared book outlives this component and must end with the workspace
  useEffect(() => () => useDecisionBook.setState([], true), []);
  return children;
}

export function useInboxDecisionLog() {
  return useDecisionBook();
}

export function useInboxDecision(thread: ScopedThreadRef, requestId: RuntimeRequestId) {
  const handled = useRequestHandled();
  const onSent = use(InboxSentContext);
  const key = decisionKey(thread, requestId);
  const decision = useDecisionBook((rows) => rows.find((entry) => entry.key === key));
  function record(
    next: InboxDecision["state"],
    outcome?: InboxDecision["outcome"],
    error?: string,
  ) {
    const before = useDecisionBook.getState();
    const after = recordDecision(before, {
      key,
      thread: { environmentId: thread.environmentId, threadId: thread.threadId },
      state: next,
      outcome,
      ...(error ? { error } : {}),
      timestamp: new Date().toISOString(),
    });
    if (before === after) return false;
    useDecisionBook.setState(after, true);
    if (next === "sent") {
      handled({ thread, requestId, kind: outcome === "answered" ? "question" : "approval" });
      onSent?.(key);
    }
    return true;
  }
  return { state: decision?.state, error: decision?.error, record };
}
