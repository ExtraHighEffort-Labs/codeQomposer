import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { visibleSwarm } from "@t3tools/client-runtime/state/tickets";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { create } from "zustand";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { ticketEnvironment } from "~/state/tickets";
import type { TicketTarget } from "./TicketsPanel.logic";

export function useTickets(target: TicketTarget | null) {
  const allowed = useEnvironmentScope(
    target?.threadRef.environmentId ?? null,
    AuthOrchestrationReadScope,
  );
  const ref = allowed && !target?.draft ? target?.threadRef : null;
  const query = useEnvironmentQuery(
    ref
      ? ticketEnvironment.state({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId },
        })
      : null,
  );
  const board =
    ref &&
    query.isSuccess &&
    query.data?.threadId === ref.threadId &&
    query.data.projectId === target?.projectId
      ? query.data
      : null;
  return { allowed, query, board };
}

/** Every Swarm in the project, or null while loading and on servers that keep them per chat. */
export function useProjectSwarms(environmentId: EnvironmentId | null, projectId: ProjectId | null) {
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId ?? NO_ENVIRONMENT),
    (config) => config?.environment.capabilities.sharedSwarms === true,
  );
  const query = useEnvironmentQuery(
    environmentId && projectId && allowed && supported
      ? ticketEnvironment.boards({ environmentId, input: { projectId } })
      : null,
  );
  return {
    swarms: query.isSuccess && query.data?.projectId === projectId ? query.data : null,
    loading: query.isPending && !query.isSuccess && query.error === null,
  };
}

const NO_ENVIRONMENT = "" as EnvironmentId;

// Kept for the session, so switching between Spec and Swarm does not change the board.
const usePicked = create<ReadonlyMap<string, ThreadId>>(() => new Map());

const pickKey = ({ threadRef }: Pick<TicketTarget, "threadRef">) =>
  `${threadRef.environmentId}\0${threadRef.threadId}`;

export function pickSwarm(viewer: TicketTarget, threadId: ThreadId) {
  usePicked.setState((picked) => new Map(picked).set(pickKey(viewer), threadId), true);
}

/** Shows the chat's own or shared Swarm again, once it asked for a new one. */
export function forgetPickedSwarm(threadRef: TicketTarget["threadRef"]) {
  usePicked.setState((picked) => {
    const next = new Map(picked);
    next.delete(pickKey({ threadRef }));
    return next;
  }, true);
}

/** The board a chat's panel shows, which another chat can lead. */
export function useVisibleTickets(viewer: TicketTarget) {
  const { environmentId, threadId } = viewer.threadRef;
  const { swarms, loading } = useProjectSwarms(
    viewer.draft ? null : environmentId,
    viewer.projectId,
  );
  const picked = usePicked((state) => state.get(pickKey(viewer)));
  const lead = swarms && visibleSwarm(swarms, threadId, picked)?.threadId;
  const target: TicketTarget =
    lead && lead !== threadId
      ? { ...viewer, threadRef: scopeThreadRef(environmentId, lead), viewerRef: viewer.threadRef }
      : viewer;
  return { ...useTickets(loading ? null : target), target, swarms, loading };
}
