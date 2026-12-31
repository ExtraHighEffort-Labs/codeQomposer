import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { visibleSwarm } from "@t3tools/client-runtime/state/tickets";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  hasKnowledgeMapping,
  type HostResourcesSnapshot,
  KNOWLEDGE_NOTE_PAGE_SIZE,
  type ProjectId,
  type ProjectRole,
  type StudioPost,
  type ThreadId,
} from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import { formatBytes } from "~/lib/formatBytes";
import { useFeatures } from "~/state/features";
import { knowledgeEnvironment } from "~/state/knowledge";
import { environmentHostPressureAtom, environmentPresentations } from "~/state/presentation";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useProjectSwarms, useTickets } from "../tickets/useTickets";
import { boardProgress, shelfNotes, shelfThread } from "./studioProps.logic";

const NO_THREAD = "" as ThreadId;

interface StudioPropsInput {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly roles: readonly ProjectRole[];
  readonly posts: readonly StudioPost[];
}

function useBoard({ environmentId, projectId, roles }: Omit<StudioPropsInput, "posts">) {
  const { swarm: enabled } = useFeatures(environmentId);
  const { swarms, loading } = useProjectSwarms(enabled ? environmentId : null, projectId);
  // Servers without shared Swarms keep the board in the Lead's own chat.
  const leadThreadId = swarms
    ? visibleSwarm(swarms, swarms.current ?? NO_THREAD)?.threadId
    : roles.find((role) => !role.archived && role.workspaceMode === "swarm")?.primaryThreadId;
  const threadRef =
    enabled && !loading && leadThreadId ? scopeThreadRef(environmentId, leadThreadId) : null;
  const { board, query } = useTickets(threadRef && { threadRef, projectId });
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  return {
    enabled,
    allowed,
    loading: loading || (query.isPending && !query.isSuccess && query.error === null),
    error: query.error,
    title: swarms?.boards.find((entry) => entry.threadId === leadThreadId)?.title ?? null,
    threadRef,
    board,
  };
}

function useShelf({
  environmentId,
  projectId,
}: Pick<StudioPropsInput, "environmentId" | "projectId">) {
  const { knowledge: enabled } = useFeatures(environmentId);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canReadThreads = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canAttach = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const allowed = canReadThreads && canReadFiles;
  const mapped = settings !== null && hasKnowledgeMapping(settings, projectId);
  const query = useEnvironmentQuery(
    enabled && allowed && mapped
      ? knowledgeEnvironment.state({ environmentId, input: { projectId } })
      : null,
  );
  const state = query.isSuccess && query.data?.connected ? query.data : null;
  return {
    enabled,
    allowed,
    canAttach,
    mapped: settings === null || mapped,
    unavailable: query.isSuccess && query.data?.connected === false,
    error: query.error,
    state,
  };
}

function subscribeToVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

/** Reads memory once per visit to the room. Only `watch`, for an open card, keeps it current. */
function useMemory(environmentId: EnvironmentId) {
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const [watching, watch] = useState(false);
  const visible = useSyncExternalStore(subscribeToVisibility, () => !document.hidden);
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(environmentId),
  )?.memory;
  const input = { environmentId, input: {} };
  const { data, error } = useEnvironmentQuery(
    allowed && connected && visible
      ? watching
        ? serverEnvironment.liveHostResources(input)
        : serverEnvironment.hostResources(input)
      : null,
  );
  // Holds the number while one query takes over from the other.
  const [last, setLast] = useState<{
    readonly environmentId: EnvironmentId;
    readonly sample: HostResourcesSnapshot;
  } | null>(null);
  if (!connected) {
    if (last) setLast(null);
  } else if (data && (last?.sample !== data || last.environmentId !== environmentId)) {
    setLast({ environmentId, sample: data });
  }
  const held = last?.environmentId === environmentId ? last.sample : null;
  return {
    allowed,
    connected,
    failed: error !== null,
    sample: allowed && connected && error === null ? (data ?? held) : null,
    low: pressure === "elevated" || pressure === "severe",
    watch,
  };
}

/** What the corkboard, the bookshelf and Nori show. A label is absent until its number is known. */
export function useStudioProps({ environmentId, projectId, roles, posts }: StudioPropsInput) {
  const gt = useGT();
  const swarm = useBoard({ environmentId, projectId, roles });
  const knowledge = useShelf({ environmentId, projectId });
  const memory = useMemory(environmentId);

  const progress = swarm.board && boardProgress(swarm.board);
  const shelf = knowledge.state && shelfNotes(knowledge.state.notes, posts);
  const more = (knowledge.state?.notes.length ?? 0) >= KNOWLEDGE_NOTE_PAGE_SIZE;
  const count = shelf?.counts.total ?? 0;
  const noteCount = more
    ? gt`${{ count }}+ notes`
    : gt`${plural({ count }, { one: part`${{ count }} note`, other: part`${{ count }} notes` })}`;

  return {
    environmentId,
    projectId,
    roles,
    posts,
    boardLabel: progress?.tickets.length
      ? `${progress.verified}/${progress.tickets.length}`
      : undefined,
    knowledgeLabel: shelf ? noteCount : undefined,
    headroomLabel: memory.sample ? formatBytes(memory.sample.availableMemoryBytes) : undefined,
    swarm: { ...swarm, progress },
    knowledge: {
      ...knowledge,
      shelf,
      threadId: shelfThread(roles, posts, swarm.threadRef?.threadId ?? null),
    },
    memory,
  };
}

export type StudioPropsData = ReturnType<typeof useStudioProps>;
