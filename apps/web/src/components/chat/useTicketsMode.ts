import { isListedThreadLineage, type ScopedThreadRef } from "@t3tools/contracts";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useQuietThreadProjection } from "../../state/entities";
import { hasTicketRequest } from "./composerSend.logic";

/** Only a locally authored turn can enroll this thread. Forks may display a parent's messages. */
export function useTicketLead(thread: ScopedThreadRef | null): boolean {
  const projection = useQuietThreadProjection(thread)?.projection;
  const threadId = thread?.threadId;
  if (!projection || projection.thread.id !== threadId) return false;
  const { lineage, delegatedFrom, linkOrigin } = projection.thread;
  if (delegatedFrom || linkOrigin || lineage.ticket || !isListedThreadLineage(lineage))
    return false;
  return hasTicketRequest(threadId, projection.messages, projection.runs);
}

export function useTicketsMode(thread: ScopedThreadRef | null): boolean {
  const enrolled = useTicketLead(thread);
  const selected = useComposerDraftStore((state) =>
    thread
      ? state.getComposerDraft(thread)?.tickets?.environmentId === thread.environmentId
      : false,
  );
  return selected || enrolled;
}
