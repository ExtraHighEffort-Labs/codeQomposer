import { referenceNotes } from "@t3tools/client-runtime/state/role-handoffs";
import { isSwarmNote } from "@t3tools/client-runtime/state/swarm-knowledge";
import {
  isKnowledgeDesignNoteId,
  type KnowledgeNote,
  type ProjectRole,
  type StudioPost,
  type ThreadId,
  type TicketState,
} from "@t3tools/contracts";

import { isVerified, liveTickets, mergeState } from "../tickets/TicketsPanel.logic";

export function boardProgress(board: TicketState) {
  const tickets = liveTickets(board.tickets);
  const version = board.spec?.version ?? 0;
  return {
    tickets,
    verified: tickets.filter((ticket) => isVerified(version, ticket)).length,
    mergeable: tickets.filter((ticket) => mergeState(board, ticket)?.type === "ready").length,
  };
}

/**
 * The shelf's notes. `shared` can go to any role, those the room used last first. A role's memory
 * stays apart because only that role may read it, and role instructions are left out.
 */
export function shelfNotes(notes: readonly KnowledgeNote[], posts: readonly StudioPost[]) {
  const used = new Map<string, number>();
  posts.forEach((post, index) => post.noteIds?.forEach((id) => used.set(id, index)));
  const shared = referenceNotes(notes).sort(
    (left, right) => (used.get(right.id) ?? -1) - (used.get(left.id) ?? -1),
  );
  const memories = notes.filter((note) => note.roleMemory !== undefined);
  const designs = shared.filter((note) => isKnowledgeDesignNoteId(note.id)).length;
  const specs = shared.filter(isSwarmNote).length;
  return {
    shared,
    memories,
    counts: {
      designs,
      specs,
      memories: memories.length,
      notes: shared.length - designs - specs,
      total: shared.length + memories.length,
    },
  };
}

/** A chat of this project whose side panel can show shared notes. */
export function shelfThread(
  roles: readonly ProjectRole[],
  posts: readonly StudioPost[],
  board: ThreadId | null,
): ThreadId | null {
  const chats = roles.filter((role) => !role.archived && role.primaryThreadId !== null);
  const lead = chats.find((role) => role.workspaceMode === "swarm") ?? chats[0];
  return lead?.primaryThreadId ?? board ?? posts.at(-1)?.threadId ?? null;
}
