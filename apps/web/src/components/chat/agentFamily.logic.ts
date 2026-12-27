import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell, ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  formatSubagentDisplayTitle,
  subagentCardDetail,
} from "@t3tools/client-runtime/state/subagent-display";
import { deriveThreadTurnSubagents } from "@t3tools/client-runtime/state/thread-subagents";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Subagent,
  type ProviderInstanceId,
  type ScopedThreadRef,
  type TicketRecord,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { AgentActions, AgentFamily, AgentRun } from "./AgentRuns";

export function runsOutsideTickets(
  runs: readonly AgentRun[],
  lead: ScopedThreadRef,
  tickets: readonly Pick<TicketRecord, "childThreadId">[],
) {
  const children = new Set(tickets.map((ticket) => ticket.childThreadId));
  return runs.filter(
    ({ needs, ref }) =>
      needs !== null || ref?.environmentId !== lead.environmentId || !children.has(ref.threadId),
  );
}

export function sideQuestionAction(
  family: Pick<AgentActions, "selected" | "onSideQuestion"> | null,
  mainAction: (() => void) | null,
  sideOpen: boolean,
) {
  if (sideOpen) return null;
  return family?.selected ? family.onSideQuestion : mainAction;
}

export function completedChildReply(
  run: Pick<AgentRun, "status" | "ref" | "latestRunId">,
  items: readonly OrchestrationV2ProjectedTurnItem[],
): string | null {
  if (!run.ref || !run.latestRunId || run.status !== "completed") return null;
  const { threadId } = run.ref;
  const message = items.findLast(
    ({ visibility, sourceThreadId, item }) =>
      visibility === "local" &&
      sourceThreadId === threadId &&
      item.threadId === threadId &&
      item.runId === run.latestRunId &&
      item.type === "assistant_message",
  )?.item;
  return message?.type === "assistant_message" &&
    message.status === "completed" &&
    !message.streaming &&
    (!message.phase || message.phase === "final_answer")
    ? message.text.trim() || null
    : null;
}

function currentStatus(
  agent: OrchestrationV2Subagent,
  child: EnvironmentThreadShell | null,
): AgentRun["status"] {
  if (!child) return agent.status;
  const shell = child.source;
  const status =
    shell.activityRunStatus ??
    (shell.latestRunId && !isOrchestrationV2WorkActive(agent.status) ? shell.status : agent.status);
  switch (status) {
    case "queued":
    case "preparing":
    case "starting":
      return "pending";
    case "rolled_back":
      return "interrupted";
    default:
      return status;
  }
}

function currentActivity(
  agent: OrchestrationV2Subagent,
  child: EnvironmentThreadShell | null,
  status: AgentRun["status"],
): OrchestrationV2Subagent {
  if (!child) return agent;
  const {
    latestVisibleMessage: message,
    latestRunStartedAt: start,
    latestRunCompletedAt: end,
  } = child.source;
  const previous = DateTime.toEpochMillis(agent.updatedAt);
  const resumed = start && DateTime.toEpochMillis(start) > previous;
  const laterReply =
    message?.role === "assistant" &&
    DateTime.toEpochMillis(message.updatedAt) > previous &&
    (!resumed || DateTime.toEpochMillis(message.updatedAt) >= DateTime.toEpochMillis(start))
      ? message
      : null;
  // The delegation record can still describe a successful first run after a child follow-up stops.
  if (resumed || (status !== agent.status && !isOrchestrationV2WorkActive(agent.status))) {
    const active = isOrchestrationV2WorkActive(status);
    return {
      ...agent,
      startedAt: start ?? null,
      completedAt: active ? null : (end ?? null),
      updatedAt: (active ? null : end) ?? laterReply?.updatedAt ?? start ?? agent.updatedAt,
      result: status === "completed" ? (laterReply?.text ?? null) : null,
      progress: active ? (laterReply?.text ?? "") : "",
    };
  }
  if (!laterReply) return agent;
  if (status === "completed")
    return { ...agent, result: laterReply.text, updatedAt: laterReply.updatedAt };
  if (isOrchestrationV2WorkActive(status))
    return { ...agent, progress: laterReply.text, updatedAt: laterReply.updatedAt };
  return agent;
}

export function deriveAgentFamily(input: {
  main: ScopedThreadRef;
  mainTitle: string;
  following: ScopedThreadRef | null;
  projection: Pick<ThreadStructure, "runs" | "subagents"> & {
    messages: readonly Pick<
      ThreadStructure["messages"][number],
      "id" | "delegatedCompletion" | "notification"
    >[];
  };
  hidden: ReadonlySet<string>;
  shell: (ref: ScopedThreadRef) => EnvironmentThreadShell | null;
  question: (ref: ScopedThreadRef) => string | null;
  provider: (id: ProviderInstanceId, ref: ScopedThreadRef | null) => string;
}): AgentFamily | null {
  const { main, mainTitle, following, projection, hidden } = input;
  if (hidden.has(threadKey(main))) return null;
  const rolledBack = new Set(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const unique = new Map<string, OrchestrationV2Subagent>();
  for (const agent of projection.subagents) {
    if (
      agent.threadId !== main.threadId ||
      agent.workflow ||
      agent.childThreadId === main.threadId ||
      (agent.runId && rolledBack.has(agent.runId))
    )
      continue;
    const key = agent.remoteChild
      ? "remote:" + threadKey(agent.remoteChild)
      : agent.childThreadId
        ? "thread:" + agent.childThreadId
        : "node:" + agent.id;
    const prior = unique.get(key);
    if (
      !prior ||
      DateTime.toEpochMillis(agent.updatedAt) >= DateTime.toEpochMillis(prior.updatedAt)
    )
      unique.set(key, agent);
  }
  const runs = new Map<OrchestrationV2Subagent["id"], AgentRun>();
  const subagents: OrchestrationV2Subagent[] = [];
  for (const agent of unique.values()) {
    if (runs.has(agent.id)) continue;
    const ref = agent.remoteChild
      ? { environmentId: agent.remoteChild.environmentId, threadId: agent.remoteChild.threadId }
      : agent.childThreadId
        ? { environmentId: main.environmentId, threadId: agent.childThreadId }
        : null;
    if (ref && hidden.has(threadKey(ref))) continue;
    const child = ref ? input.shell(ref) : null;
    if (
      ref &&
      (!child ||
        child.archivedAt !== null ||
        child.deletedAt !== null ||
        child.environmentId !== ref.environmentId ||
        (agent.remoteChild &&
          (child.delegatedFrom?.environmentId !== main.environmentId ||
            child.delegatedFrom.threadId !== main.threadId)) ||
        child.id !== ref.threadId)
    )
      continue;
    const status = currentStatus(agent, child);
    const needs = child?.hasPendingApprovals
      ? "approval"
      : child?.hasPendingUserInput
        ? "answer"
        : null;
    const provider = input.provider(child?.providerInstanceId ?? agent.providerInstanceId, ref);
    const current = currentActivity(agent, child, status);
    const detail =
      needs === "answer" && ref
        ? input.question(ref)
        : needs
          ? null
          : isOrchestrationV2WorkActive(status)
            ? current.progress
            : (current.result ?? current.progress);
    runs.set(agent.id, {
      agent: current,
      taskStartedAt: agent.startedAt,
      latestRunId: child?.source.latestRunId ?? null,
      ref,
      status,
      needs,
      provider,
      title: formatSubagentDisplayTitle(agent.title?.trim() || child?.title || provider),
      detail: subagentCardDetail(detail)?.slice(0, 240) ?? null,
    });
    subagents.push(status === agent.status ? agent : { ...agent, status });
  }
  const selected = following
    ? ([...runs.values()].find(
        (run) =>
          run.ref?.environmentId === following.environmentId &&
          run.ref.threadId === following.threadId,
      ) ?? null)
    : null;
  if (following && !selected) return null;
  if (!subagents.length) return null;
  // A delivery is part of the original request unless it starts another group of its own.
  const launchIds = new Set(subagents.map((agent) => agent.runId));
  const deliveryIds = new Set(
    projection.messages
      .filter((message) => {
        if (message.delegatedCompletion)
          return launchIds.has(message.delegatedCompletion.parentRunId);
        const source = message.notification?.source;
        if (source?.kind === "delegated_task") return source.taskIds.some((id) => runs.has(id));
        return (
          source?.kind === "subagent" &&
          source.childThreadId &&
          unique.has("thread:" + source.childThreadId)
        );
      })
      .map((message) => message.id),
  );
  const requests = deliveryIds.size
    ? projection.runs.filter((run) => launchIds.has(run.id) || !deliveryIds.has(run.userMessageId))
    : projection.runs;
  // Following an older child pins that turn even after the main thread moves on.
  const turn = deriveThreadTurnSubagents(
    selected
      ? { runs: [], subagents: subagents.filter((agent) => agent.runId === selected.agent.runId) }
      : { runs: requests, subagents },
  );
  if (!turn || (!selected && !turn.latestTurn && !turn.liveCount)) return null;
  return { main, mainTitle, selected, runs: turn.subagents.map((agent) => runs.get(agent.id)!) };
}
