import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  threadRuntimeCanArchive,
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
  type ThreadStructure,
  type ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import {
  formatSubagentDisplayTitle,
  subagentCardDetail,
} from "@t3tools/client-runtime/state/subagent-display";
import {
  isOrchestrationV2WorkActive,
  PROVIDER_DISPLAY_NAMES,
  type OrchestrationV2Subagent,
  type OrchestrationV2PlanStep,
  type OrchestrationV2ProjectedTurnItem,
  type ProviderInstanceId,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { createTurnAttemptResolver } from "../../session-logic";
import type { AgentActions, AgentRun } from "./AgentRuns";

export type LiveAgentStatus =
  | "working"
  | "waiting"
  | "done"
  | "stopped"
  | "failed"
  | "preparing"
  | "offline"
  | "idle";

export type AgentRowStatus = LiveAgentStatus | "answer" | "approval" | "settled" | "archived";

const statuses = {
  running: "working",
  queued: "preparing",
  starting: "preparing",
  preparing: "preparing",
  rolled_back: "stopped",
  pending: "preparing",
  completed: "done",
  failed: "failed",
  waiting: "waiting",
  cancelled: "stopped",
  interrupted: "stopped",
  idle: "idle",
} as const;

export interface LiveAgent {
  readonly id: string;
  readonly name: string;
  readonly status: LiveAgentStatus;
  readonly providerInstanceId: ProviderInstanceId;
  readonly model: string | null;
  readonly child: OrchestrationV2Subagent | null;
  readonly run?: AgentRun | undefined;
}

export interface LiveRunSource {
  readonly thread: EnvironmentThreadShell | null;
  readonly projection: ThreadStructure | null;
  readonly runId: RunId | null | undefined;
  readonly status: LiveAgentStatus;
}

export function liveAgentTarget(
  child: LiveAgent["child"],
  lead: EnvironmentThreadShell,
): ScopedThreadRef | null {
  if (!child) return { environmentId: lead.environmentId, threadId: lead.id };
  if (child.threadId !== lead.id) return null;
  if (child.remoteChild) {
    return child.remoteChild.environmentId === lead.environmentId &&
      child.remoteChild.threadId === lead.id
      ? null
      : child.remoteChild;
  }
  return child.childThreadId && child.childThreadId !== lead.id
    ? { environmentId: lead.environmentId, threadId: child.childThreadId }
    : null;
}

function agentThreadStatus(
  shell: EnvironmentThreadShell,
  fallback: LiveAgentStatus,
): AgentRowStatus {
  if (shell.archivedAt !== null) return "archived";
  if (shell.hasPendingApprovals || shell.pendingSubagentRequest === "approval") return "approval";
  if (shell.hasPendingUserInput || shell.pendingSubagentRequest === "user_input") return "answer";
  if (shell.source.activityRunStatus) return statuses[shell.source.activityRunStatus];
  const current = shell.runtime?.status;
  if (current && threadRuntimeIsActive(shell.runtime)) return statuses[current];
  if (fallback === "working" || fallback === "waiting" || fallback === "preparing") return fallback;
  if (shell.settledOverride === "settled") return "settled";
  return current && current !== "idle" ? statuses[current] : fallback;
}

export function liveAgentRow(
  agent: LiveAgent,
  lead: EnvironmentThreadShell,
  shell: EnvironmentThreadShell | null,
  connected: boolean,
): { status: AgentRowStatus; canOrganize: boolean } {
  if (!connected || agent.status === "offline") return { status: "offline", canOrganize: false };
  const target = liveAgentTarget(agent.child, lead);
  if (
    !target ||
    !shell ||
    shell.deletedAt !== null ||
    target.environmentId !== shell.environmentId ||
    target.threadId !== shell.id ||
    (agent.child?.remoteChild
      ? shell.delegatedFrom?.environmentId !== lead.environmentId ||
        shell.delegatedFrom.threadId !== lead.id
      : agent.child &&
        (shell.lineage.parentThreadId !== lead.id ||
          shell.lineage.relationshipToParent !== "subagent"))
  )
    return { status: agent.status, canOrganize: false };
  const status = agentThreadStatus(shell, agent.status);
  return {
    status,
    canOrganize:
      (status === "done" ||
        status === "idle" ||
        status === "stopped" ||
        status === "failed" ||
        status === "settled" ||
        status === "archived") &&
      threadRuntimeCanArchive(shell.runtime) &&
      !threadRuntimeIsActive(shell.runtime) &&
      !shell.source.pendingRuntimeRequest,
  };
}

export function canStopLiveAgent(child: OrchestrationV2Subagent) {
  if (
    !child.childThreadId ||
    child.childThreadId === child.threadId ||
    child.workflow ||
    child.remoteChild ||
    !child.startedAt ||
    !isOrchestrationV2WorkActive(child.status)
  )
    return false;
  return (
    child.origin === "app_owned" ||
    (child.driver === "claudeAgent" &&
      child.runId !== null &&
      child.nativeTaskRef?.strength === "strong" &&
      child.nativeTaskRef.nativeId !== null)
  );
}

export function liveRunAgents(
  { thread, projection, runId, status }: LiveRunSource,
  hidden: ReadonlySet<string>,
  unnamed: string,
  family?: AgentActions | null,
): LiveAgent[] {
  if (!thread) return [];
  const current = projection?.thread.id === thread.id ? projection : null;
  const run = current?.runs.find((run) => run.id === runId);
  const agents: LiveAgent[] = [
    {
      id: "lead:" + thread.id,
      name: thread.title,
      status,
      child: null,
      providerInstanceId: run?.providerInstanceId ?? thread.providerInstanceId,
      model: (run ?? thread).modelSelection.model,
    },
  ];
  if (!current) return agents;
  const rolledBack = new Set(
    current.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const known =
    family &&
    family.main.environmentId === thread.environmentId &&
    family.main.threadId === thread.id
      ? new Map(family.runs.map((run) => [run.agent.id, run]))
      : null;
  for (const child of current.subagents) {
    if (child.threadId !== thread.id || (child.runId && rolledBack.has(child.runId))) continue;
    const target = liveAgentTarget(child, thread);
    if (target ? hidden.has(threadKey(target)) : child.childThreadId || child.remoteChild) continue;
    const match = known?.get(child.id);
    const worker =
      match?.ref?.environmentId === target?.environmentId &&
      match?.ref?.threadId === target?.threadId
        ? match
        : undefined;
    agents.push({
      id: child.id,
      child: worker?.agent ?? child,
      run: worker,
      name:
        worker?.title ??
        formatSubagentDisplayTitle(
          child.title?.trim() || child.remoteChild?.title || child.workflow?.name || unnamed,
        ),
      status: statuses[worker?.status ?? child.status],
      providerInstanceId: child.providerInstanceId,
      model: child.executedModel ?? child.model ?? child.modelSelection?.model ?? null,
    });
  }
  return agents;
}

export type AgentFilter = "all" | "pending" | "working" | "history";

export function agentGroup(agent: LiveAgent): Exclude<AgentFilter, "all"> {
  if (agent.run?.needs) return "pending";
  return agent.status === "working" || agent.status === "preparing" || agent.status === "waiting"
    ? "working"
    : "history";
}

export function visibleAgentRows(
  agents: readonly LiveAgent[],
  filter: AgentFilter,
  search: string,
) {
  const query = search.trim().toLowerCase();
  const rank = { pending: 0, working: 1, history: 2 };
  const workers = agents
    .filter((agent) => {
      const { child, run } = agent;
      if (!child || (filter !== "all" && agentGroup(agent) !== filter)) return false;
      return (
        !query ||
        [
          agent.name,
          agent.providerInstanceId,
          PROVIDER_DISPLAY_NAMES[child.driver],
          run?.provider,
          agent.model,
          child.prompt,
          run?.detail,
          child.progress,
          child.result,
        ].some((field) => field?.toLowerCase().includes(query))
      );
    })
    .toSorted((a, b) => rank[agentGroup(a)] - rank[agentGroup(b)]);
  const byId = new Map(workers.map((agent) => [agent.id, agent]));
  const children = new Map<string, LiveAgent[]>();
  const roots: LiveAgent[] = [];
  for (const agent of workers) {
    const parent = byId.get(agent.child!.parentNodeId);
    if (!parent || parent.child?.runId !== agent.child?.runId) {
      roots.push(agent);
      continue;
    }
    const group = children.get(parent.id) ?? [];
    group.push(agent);
    children.set(parent.id, group);
  }
  const rows: { agent: LiveAgent; depth: number }[] = [];
  const seen = new Set<string>();
  function visit(agent: LiveAgent, depth: number) {
    if (seen.has(agent.id)) return;
    seen.add(agent.id);
    rows.push({ agent, depth });
    for (const child of children.get(agent.id) ?? []) visit(child, depth + 1);
  }
  for (const root of roots) visit(root, 0);
  // A cyclic provider hierarchy must not hide an actionable worker.
  for (const worker of workers) visit(worker, 0);
  return rows;
}

type RunCommand = Extract<ThreadStructureTurnItem, { type: "command_execution" }>;
type RunEdit = Extract<ThreadStructureTurnItem, { type: "file_change" }>;

export function liveRunActivity(
  projection: ThreadStructure | null,
  runId: RunId | null | undefined,
) {
  const commands: RunCommand[] = [];
  const edits: RunEdit[] = [];
  const updates = new Map<string, Set<string>>();
  const owner = new Map<string, string>();
  const leadUpdates = new Map<string, string>();
  let steps: readonly OrchestrationV2PlanStep[] | undefined;
  let brief: string | undefined;
  const run = projection?.runs.find((entry) => entry.id === runId);
  if (projection && run && run.status !== "rolled_back") {
    const resolve = run.activeAttemptId ? createTurnAttemptResolver(projection) : null;
    for (const { item, visibility, sourceThreadId } of projection.visibleTurnItems) {
      if (
        visibility !== "local" ||
        item.threadId !== projection.thread.id ||
        sourceThreadId !== projection.thread.id ||
        item.runId !== runId
      )
        continue;
      if (
        item.type === "user_message" &&
        item.messageId === run.userMessageId &&
        !item.workflowScript &&
        item.createdBy === "user"
      ) {
        brief = item.text;
      }
      if (item.type === "assistant_message" && !item.streaming) leadUpdates.set(item.messageId, "");
      if (item.toolNonExecutionKind) continue;
      if (
        item.type !== "todo_list" &&
        item.type !== "file_change" &&
        item.type !== "command_execution" &&
        item.type !== "subagent"
      )
        continue;
      const attempt = resolve?.(item);
      if (attempt && attempt.id !== run.activeAttemptId) continue;
      if (item.type === "todo_list") steps = item.steps;
      if (item.type === "command_execution") commands.push(item);
      if (item.type === "file_change" && (item.status === "running" || item.status === "completed"))
        edits.push(item);
      if (item.type === "subagent") {
        owner.set(item.id, item.subagentId);
        const history = updates.get(item.subagentId) ?? new Set<string>();
        if (item.progress) history.add(item.progress);
        updates.set(item.subagentId, history);
      }
    }
    if (steps === undefined) {
      const plan = projection.plans.findLast(
        (entry) =>
          entry.threadId === projection.thread.id &&
          entry.runId === runId &&
          entry.kind === "todo_list" &&
          entry.status !== "superseded",
      );
      if (plan?.kind === "todo_list") steps = plan.steps;
    }
    for (const message of projection.messages) {
      if (
        message.threadId !== projection.thread.id ||
        message.runId !== runId ||
        message.notification ||
        message.workflowScript ||
        message.streaming
      )
        continue;
      if (brief === "" && message.id === run.userMessageId && message.createdBy === "user")
        brief = message.text;
      else if (message.role === "assistant" && leadUpdates.has(message.id))
        leadUpdates.set(message.id, message.text);
    }
  }
  return { steps: steps ?? [], commands, edits, owner, updates, leadUpdates, brief };
}

export function liveAgentDetail(
  activity: ReturnType<typeof liveRunActivity>,
  agent: LiveAgent,
  timeline: readonly OrchestrationV2ProjectedTurnItem[] = [],
) {
  const { child } = agent;
  // Paged snapshots can hold a completed reply only on its timeline item.
  const replies = new Map(activity.leadUpdates);
  for (const { item, visibility } of timeline) {
    if (
      visibility === "local" &&
      item.type === "assistant_message" &&
      !item.streaming &&
      replies.has(item.messageId) &&
      item.text.trim()
    )
      replies.set(item.messageId, item.text);
  }
  const updates = child
    ? [...(activity.updates.get(child.id) ?? []), child.progress, child.result]
    : [...replies.values()];
  const files = new Set<string>();
  for (const edit of activity.edits) {
    const owner = edit.parentItemId && activity.owner.get(edit.parentItemId);
    if ((owner ?? null) !== (child?.id ?? null)) continue;
    for (const path of edit.changes?.length
      ? edit.changes.map((change) => change.path)
      : [edit.fileName])
      files.add(path);
  }
  return {
    brief: child ? child.prompt : activity.brief,
    updates: [...new Set(updates.map(subagentCardDetail).filter((entry) => entry !== null))],
    files: [...files],
  };
}
