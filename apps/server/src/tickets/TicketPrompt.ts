import {
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  TicketError,
  type TicketRecord,
  type TicketState,
} from "@t3tools/contracts";
import {
  TICKETS_ROUTING_INSTRUCTIONS,
  TICKET_CHILD_INSTRUCTIONS,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import * as Effect from "effect/Effect";

import type { TicketStore } from "../workflows/TicketStore.ts";

const recentLimit = 6;
const messageLimit = 1100;

// One slot in the next prompt belongs to the incoming Steer message.
export function repliesIncludedOnSteer(board: TicketState, ticketId: string) {
  return board.messages
    .filter((m) => m.ticketId === ticketId)
    .slice(1 - recentLimit)
    .filter((m) => m.from === "lead" && m.text.length <= messageLimit);
}

function ticketPrompt(board: TicketState, child?: TicketRecord) {
  const tickets = child ? [child] : board.tickets;
  const details = {
    specVersion: board.spec?.version ?? 0,
    ...(board.spec ? { spec: board.spec.content.slice(0, 12000) } : {}),
    tickets: tickets.map(
      ({
        id,
        title,
        checklist,
        dependsOn,
        status,
        mode,
        fixes,
        childThreadId,
        issue,
        summary,
      }) => ({
        id,
        title,
        dependsOn,
        status,
        mode,
        fixes,
        childThreadId,
        issue,
        ...(checklist.length
          ? { remaining: checklist.flatMap((item, index) => (item.done ? [] : [index])) }
          : {}),
        summary: summary?.slice(0, 500),
      }),
    ),
    recent: board.messages
      .filter((m) => !child || m.ticketId === child.id)
      .slice(-recentLimit)
      .map(({ ticketId, from, text }) => ({ ticketId, from, text: text.slice(0, messageLimit) })),
  };
  return [
    child ? TICKET_CHILD_INSTRUCTIONS : TICKETS_ROUTING_INSTRUCTIONS,
    ...(child
      ? []
      : [
          board.paused
            ? "Pause after spec. Do not dispatch or implement. Wait for the user to resume."
            : board.spec
              ? "Continue the current spec. Dispatch eligible queued tickets, answer questions and review submitted work."
              : "Auto-dispatch is on. spec_write starts the ready tickets.",
        ]),
    "<codeqomposer_tickets>",
    JSON.stringify(details).replaceAll("<", "\\u003c"),
    "</codeqomposer_tickets>",
  ].join("\n");
}

type Turn = {
  thread: Pick<
    OrchestrationV2AppThread,
    | "id"
    | "projectId"
    | "lineage"
    | "delegatedFrom"
    | "linkOrigin"
    | "interactionMode"
    | "forkedFrom"
  >;
  run: Pick<OrchestrationV2Run, "id" | "design" | "userMessageId">;
  message: Pick<
    OrchestrationV2ConversationMessage,
    | "id"
    | "threadId"
    | "context"
    | "creationSource"
    | "createdBy"
    | "role"
    | "senderThreadId"
    | "linkedSender"
    | "scheduledTaskId"
  >;
};

export function ticketRequest({ thread, run, message }: Turn) {
  if (
    message.id !== run.userMessageId ||
    message.threadId !== thread.id ||
    message.createdBy !== "user" ||
    message.role !== "user" ||
    (message.creationSource !== "web" && message.creationSource !== "mobile") ||
    message.context?.guest ||
    message.senderThreadId ||
    message.linkedSender ||
    message.scheduledTaskId ||
    thread.delegatedFrom ||
    thread.linkOrigin ||
    !isListedThreadLineage(thread.lineage) ||
    thread.lineage.ticket ||
    thread.interactionMode === "plan" ||
    run.design
  )
    return undefined;
  return message.context?.tickets;
}

export const prepareTicketPrompt = Effect.fn("TicketPrompt.prepare")(function* (
  store: Pick<TicketStore["Service"], "read" | "start">,
  input: Turn,
) {
  const { thread, run, message } = input;
  const { projectId, id: threadId, lineage } = thread;
  const request = ticketRequest(input);
  if (request) {
    const board = yield* store.start({
      threadId,
      projectId,
      runId: run.id,
      autoDispatch: request.autoDispatch,
    });
    return ticketPrompt(board);
  }
  if (message.context?.tickets)
    return yield* new TicketError({
      message: "Start Swarm from a regular project chat outside Design or Plan mode.",
    });
  if (thread.delegatedFrom || thread.linkOrigin || message.context?.guest) return "";
  if (lineage.relationshipToParent === "subagent") {
    const { ticket, parentThreadId } = lineage;
    if (!ticket || !parentThreadId) return "";
    const board = yield* store.read(parentThreadId);
    const bound = board?.tickets.find((t) => t.id === ticket.ticketId);
    if (
      !board ||
      !bound ||
      board.projectId !== projectId ||
      bound.mode !== ticket.mode ||
      (bound.childThreadId !== undefined &&
        (bound.childThreadId !== threadId ||
          thread.forkedFrom?.type !== "node" ||
          bound.taskId !== thread.forkedFrom.nodeId))
    )
      return yield* new TicketError({
        message: "This ticket no longer matches its assigned project and thread.",
      });
    return ticketPrompt(board, bound);
  }
  if (thread.interactionMode === "plan" || run.design) return "";
  const board = yield* store.read(threadId);
  if (
    !board ||
    board.projectId !== projectId ||
    (board.tickets.every((t) => t.status === "verified") && board.spec)
  )
    return "";
  return ticketPrompt(board);
});
