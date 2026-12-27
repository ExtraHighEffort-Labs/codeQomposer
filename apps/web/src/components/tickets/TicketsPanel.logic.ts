import type {
  ProjectId,
  ScopedThreadRef,
  TicketRecord,
  TicketSpec,
  TicketState,
} from "@t3tools/contracts";
import { createStore } from "zustand/vanilla";

export interface TicketTarget {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly draft?: boolean;
}

export interface BoardProps extends TicketTarget {
  readonly board: TicketState;
}

export function steerDraftKey(
  { threadRef, projectId, board }: TicketTarget & { readonly board: Pick<TicketState, "runId"> },
  ticketId: TicketRecord["id"],
) {
  return JSON.stringify([
    threadRef.environmentId,
    projectId,
    threadRef.threadId,
    board.runId,
    ticketId,
  ]);
}

interface SteerDraft {
  readonly text: string;
  readonly sending: boolean;
}

export function createSteerDrafts() {
  const store = createStore<ReadonlyMap<string, SteerDraft>>(() => new Map());

  function update(key: string, draft: SteerDraft | null) {
    const next = new Map(store.getState());
    if (draft) next.set(key, draft);
    else next.delete(key);
    store.setState(next, true);
  }

  function edit(key: string, text: string) {
    update(key, text ? { text, sending: false } : null);
  }

  function beginSend(key: string) {
    const draft = store.getState().get(key);
    if (!draft || draft.sending || !draft.text.trim()) return null;
    const pending = { ...draft, sending: true };
    update(key, pending);
    return {
      message: draft.text.trim(),
      finish(success: boolean) {
        if (store.getState().get(key) === pending) update(key, success ? null : draft);
      },
    };
  }

  return { store, edit, beginSend };
}

type Receipt = Pick<
  TicketRecord,
  "status" | "specVersion" | "checklist" | "evidence" | "isolation" | "worktree"
>;

export function isVerified(version: number, ticket: Receipt) {
  return (
    ticket.status === "verified" &&
    ticket.specVersion === version &&
    Boolean(ticket.evidence?.trim()) &&
    ticket.checklist.every((item) => item.done)
  );
}

export function readyForReview(version: number, tickets: readonly Receipt[]) {
  // The server checks worktree integration before accepting a verification receipt.
  return tickets.length > 0 && tickets.every((ticket) => isVerified(version, ticket));
}

export type SpecDraft = Pick<TicketSpec, "version" | "content">;

export function specEdit(draft: SpecDraft, current: SpecDraft) {
  if (
    draft.version !== current.version ||
    draft.content === current.content ||
    !draft.content.trim()
  )
    return null;
  return { content: draft.content, expectedVersion: draft.version };
}
