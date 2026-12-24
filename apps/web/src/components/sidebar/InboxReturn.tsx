import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowLeft, Inbox, X } from "lucide-react";
import { createContext, use, useState, type ReactNode } from "react";
import { inbox } from "./conversationNavigatorState";

export type InboxView = "inbox" | "snoozed" | "history";
export type InboxFilter = "all" | "approval" | "question" | "request" | "stopped";
export interface InboxPosition {
  view: InboxView;
  filter: InboxFilter;
  query: string;
  scope: string;
  selected: string | null;
  index: number;
  oldest: boolean;
  focus: boolean;
  machine: string;
  conversation: string;
}

interface Handoff {
  thread: ScopedThreadRef;
  position: InboxPosition;
}

const HandoffContext = createContext<{
  saved: Handoff | null;
  save: (state: Handoff | null) => void;
} | null>(null);

export function InboxHandoff({ children }: { children: ReactNode }) {
  const [saved, save] = useState<Handoff | null>(null);
  return <HandoffContext value={{ saved, save }}>{children}</HandoffContext>;
}

export function useInboxHandoff() {
  return use(HandoffContext);
}

export function InboxReturn({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const handoff = useInboxHandoff();
  const gt = useGT();
  const thread = handoff?.saved?.thread;
  if (
    !handoff ||
    !thread ||
    thread.environmentId !== threadRef?.environmentId ||
    thread.threadId !== threadRef.threadId
  )
    return null;
  return (
    <div className="cq-inbox-return">
      <button
        type="button"
        data-inbox-return=""
        onClick={(event) => inbox.openWithPayload(event.currentTarget)}
      >
        <ArrowLeft size={14} aria-hidden />
        <Inbox size={16} aria-hidden />
        {gt`Back to inbox`}
      </button>
      <button type="button" aria-label={gt`Dismiss`} onClick={() => handoff.save(null)}>
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}
