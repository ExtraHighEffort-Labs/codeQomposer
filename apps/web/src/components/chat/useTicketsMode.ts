import {
  isListedThreadLineage,
  ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { swarmStart } from "@t3tools/client-runtime/state/tickets";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useQuietThreadProjection } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useProjectSwarms, useTickets } from "../tickets/useTickets";
import { hasTicketRequest } from "./composerSend.logic";

const UNFINISHED: ReadonlySet<string> = new Set(ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES);

/** A locally authored turn or a person's transfer enrolls this thread. Forks may display a parent's messages. */
export function useTicketLead(thread: ScopedThreadRef | null): boolean {
  const projection = useQuietThreadProjection(thread)?.projection;
  const threadId = thread?.threadId;
  const { swarms } = useProjectSwarms(
    thread?.environmentId ?? null,
    projection?.thread.projectId ?? null,
  );
  if (!projection || projection.thread.id !== threadId) return false;
  const { lineage, delegatedFrom, linkOrigin } = projection.thread;
  if (delegatedFrom || linkOrigin || lineage.ticket || !isListedThreadLineage(lineage))
    return false;
  if (swarms?.boards.some((board) => board.threadId === threadId)) return true;
  // A chat that handed its Swarm to another one no longer leads. A new request is not listed yet.
  if (swarms && !projection.runs.some((run) => UNFINISHED.has(run.status))) return false;
  return hasTicketRequest(threadId, projection.messages, projection.runs);
}

/** The Swarm the composer of `thread` can start. A chat not sent yet has no board to follow. */
export function useSwarmStart(
  thread: ScopedThreadRef,
  projectId: ProjectId | null,
  leads: boolean,
) {
  const { board } = useTickets(leads && projectId ? { threadRef: thread, projectId } : null);
  const sequential = useAtomValue(
    serverEnvironment.configValueAtom(thread.environmentId),
    (config) => config?.environment.capabilities.sequentialSwarms === true,
  );
  return swarmStart({ leads, sequential, board });
}

export function useTicketsMode(thread: ScopedThreadRef | null): boolean {
  const enrolled = useTicketLead(thread);
  const projectId = useQuietThreadProjection(thread)?.projection.thread.projectId ?? null;
  const { swarms } = useProjectSwarms(thread?.environmentId ?? null, projectId);
  const visible = swarms?.boards.some((board) => board.available) ?? false;
  const selected = useComposerDraftStore((state) =>
    thread
      ? state.getComposerDraft(thread)?.tickets?.environmentId === thread.environmentId
      : false,
  );
  return selected || enrolled || visible;
}
