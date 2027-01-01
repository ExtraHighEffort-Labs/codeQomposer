import {
  allowsSwarm,
  isListedThreadLineage,
  isSwarmOpen,
  type OrchestrationV2ThreadShell,
  type ProviderInstanceId,
  type ThreadId,
  type TicketError,
  type TicketState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type {
  ProjectionStoreV2Error,
  ProjectionStoreV2Shape,
} from "../orchestration-v2/ProjectionStore.ts";
import type { TicketStore } from "../workflows/TicketStore.ts";
import { ticketRequest } from "../tickets/TicketPrompt.ts";

type Access = "tickets" | "ticket-spec" | "ticket-child" | "design-child";

/** Whether a board's Lead can still be reached in the board's project on this machine. */
export const isLiveLead = (
  board: Pick<TicketState, "projectId">,
  lead: OrchestrationV2ThreadShell | null,
): lead is OrchestrationV2ThreadShell =>
  lead !== null &&
  lead.deletedAt === null &&
  lead.archivedAt === null &&
  (!lead.handoff || lead.handoff.state === "failed") &&
  lead.projectId === board.projectId;

export const ticketAccess = Effect.fn("mcp.ticketAccess")(
  function* (
    projections: Pick<ProjectionStoreV2Shape, "getThreadShell" | "getThreadRecords">,
    store: Pick<TicketStore["Service"], "read" | "editable" | "activeShared">,
    threadId: ThreadId,
    provider: ProviderInstanceId,
    preparing: boolean,
  ): Effect.fn.Return<Access | undefined, ProjectionStoreV2Error | TicketError> {
    const thread = yield* projections.getThreadShell(threadId);
    if (
      !thread ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      thread.linkOrigin ||
      thread.delegatedFrom ||
      thread.activeRunId === null ||
      thread.providerInstanceId !== provider
    )
      return undefined;

    const { parentThreadId, relationshipToParent, ticket } = thread.lineage;
    if (relationshipToParent !== "subagent") {
      if (ticket || !isListedThreadLineage(thread.lineage) || thread.interactionMode === "plan")
        return undefined;
      const board = yield* store.read(threadId);
      // An idle chat without a spec can lose the project before its next turn.
      const current = board && !board.spec ? yield* store.activeShared(thread.projectId) : null;
      const replaced = current && current.threadId !== threadId && isSwarmOpen(current);
      const leads = board !== null && !replaced && isSwarmOpen(board);
      // A Swarm of its own comes first. Only a person's grant on the shared board counts here.
      const shared = leads ? null : yield* store.editable(thread.projectId, threadId);
      if (!board && !shared && !preparing) return undefined;
      if (board && (board.threadId !== threadId || board.projectId !== thread.projectId))
        return undefined;
      // The first provider session can be prepared before turn startup persists the board.
      const { runs, messages } = yield* projections.getThreadRecords(
        threadId,
        ["runs", "messages"],
        {
          runIds: [thread.activeRunId],
          messageRunIds: [thread.activeRunId],
          messageRoles: ["user"],
        },
      );
      const run = runs.find(({ id }) => id === thread.activeRunId);
      const message = messages.find(({ id }) => id === run?.userMessageId);
      if (
        !run ||
        run.providerInstanceId !== provider ||
        !allowsSwarm(run.design) ||
        !message ||
        message.context?.guest
      )
        return undefined;
      if (leads) return "tickets";
      const editor =
        shared !== null && isLiveLead(shared, yield* projections.getThreadShell(shared.threadId));
      if (replaced && !preparing) return editor ? "ticket-spec" : undefined;
      if (ticketRequest({ thread, run, message })) {
        return editor && isSwarmOpen(shared) ? "ticket-spec" : "tickets";
      }
      return editor ? "ticket-spec" : undefined;
    }

    if (!ticket || !parentThreadId || thread.forkedFrom?.type !== "node") return undefined;
    const board = yield* store.read(parentThreadId);
    if (
      !board ||
      board.closedAt !== undefined ||
      board.threadId !== parentThreadId ||
      board.projectId !== thread.projectId
    ) {
      return undefined;
    }
    const assigned = board.tickets.find(({ id }) => id === ticket.ticketId);
    if (!assigned || assigned.mode !== ticket.mode) return undefined;

    const { runs } = yield* projections.getThreadRecords(threadId, ["runs"], {
      runIds: [thread.activeRunId],
    });
    const run = runs.find(({ id }) => id === thread.activeRunId);
    if (!run || run.providerInstanceId !== provider) return undefined;
    // A fix after completion starts a new task in the original bound child.
    const originalTaskId = thread.forkedFrom.nodeId;
    const taskId = run.delegatedTaskId ?? originalTaskId;
    const { thread: parent, subagents } = yield* projections.getThreadRecords(
      parentThreadId,
      ["subagents"],
      {
        subagentIds: [taskId],
      },
    );
    const task = subagents.find(({ id }) => id === taskId);
    if (
      parent.projectId !== thread.projectId ||
      parent.archivedAt !== null ||
      parent.deletedAt !== null ||
      task?.origin !== "app_owned" ||
      task.threadId !== parentThreadId ||
      task.childThreadId !== threadId ||
      task.remoteChild ||
      task.completionDelivery?.state === "disposed" ||
      (task.status !== "pending" && task.status !== "running" && task.status !== "waiting")
    )
      return undefined;

    // Dispatch publishes lineage first. Only a first launch can precede the board binding.
    const binding = assigned.childThreadId === threadId && assigned.taskId === originalTaskId;
    if (
      !binding &&
      !(
        originalTaskId === taskId &&
        assigned.status === "queued" &&
        assigned.childThreadId === undefined &&
        assigned.taskId === undefined
      )
    )
      return undefined;
    return ticket.mode === "design" ? "design-child" : "ticket-child";
  },
  Effect.orElseSucceed(() => undefined),
);
