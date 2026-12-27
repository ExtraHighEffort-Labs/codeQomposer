import {
  isLiveSubagentShell,
  type OrchestrationV2ThreadShell,
  TicketError,
  type TicketRecord,
  type TicketSpec,
  type TicketState,
} from "@t3tools/contracts";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { Caller } from "../mcp/threadAccess.ts";
import { isLocalTicketTarget } from "../workflows/ticketState.ts";
import * as TicketStore from "../workflows/TicketStore.ts";

// Match the dedicated delegateTask namespace even when a provider session has been replaced.
function launchIdentity(context: Caller, board: TicketState, ticket: TicketRecord) {
  const clientRequestId = `${board.runId}:${ticket.id}`;
  const commandId = OrchestratorMcpService.stableCommandId({
    scope: { ...context.scope, requestNamespace: board.threadId },
    operation: `delegate-ticket-${ticket.id}`,
    requestKey: clientRequestId,
  });
  return {
    clientRequestId,
    taskId: derive.delegatedTaskNode({ commandId }),
    childThreadId: derive.delegatedTaskThread({ commandId }),
  };
}

export function ownsChild(
  board: TicketState,
  ticket: TicketRecord,
  child: OrchestrationV2ThreadShell,
) {
  return (
    child.projectId === board.projectId &&
    child.delegatedFrom == null &&
    (!child.handoff || child.handoff.state === "failed") &&
    (ticket.worktree === undefined || child.worktreePath === ticket.worktree) &&
    child.deletedAt === null &&
    child.archivedAt === null &&
    child.lineage.relationshipToParent === "subagent" &&
    child.lineage.parentThreadId === board.threadId &&
    child.lineage.ticket?.ticketId === ticket.id &&
    child.lineage.ticket.mode === ticket.mode &&
    child.id === ticket.childThreadId &&
    child.forkedFrom?.type === "node" &&
    child.forkedFrom.nodeId === ticket.taskId
  );
}

export function childBusy(child: OrchestrationV2ThreadShell) {
  return Boolean(
    child.activeRunId ||
    child.handoffBlocked ||
    isLiveSubagentShell(child) ||
    child.runningSubagentCount,
  );
}

// A held queue blocks a handoff, but does not make a stopped child active.
export function stoppedChild(child: OrchestrationV2ThreadShell) {
  return (
    (child.status === "cancelled" || child.status === "failed" || child.status === "interrupted") &&
    !child.activeRunId &&
    !isLiveSubagentShell(child) &&
    !child.runningSubagentCount
  );
}

export function recoveryIssue(ticket: TicketRecord, child: OrchestrationV2ThreadShell) {
  if (stoppedChild(child)) {
    return `The delegated run ended (${child.status}). Steer the child to resume and resubmit.`;
  }
  if (childBusy(child)) return undefined;
  if (
    ticket.status === "reviewing" &&
    child.status === "completed" &&
    child.latestRunId !== ticket.submittedRunId
  ) {
    return "The latest run differs from the submission. Steer the child for a fresh submission.";
  }
  return undefined;
}

function prompt(ticket: TicketRecord, spec: TicketSpec) {
  return [
    `${ticket.id} · ${ticket.title} · Spec v${spec.version}`,
    ticket.task,
    "Acceptance checklist",
    ...ticket.checklist.map(({ text }, index) => `[${index}] ${text}`),
    "Use the spec for context. Work only on this ticket.",
    spec.content,
  ].join("\n");
}

export const makeDispatch = Effect.gen(function* () {
  const store = yield* TicketStore.TicketStore;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;

  const bind = Effect.fn("TicketDispatch.bind")(function* (
    context: Caller,
    board: TicketState,
    ticket: TicketRecord,
    child: OrchestrationV2ThreadShell,
  ) {
    const { taskId, childThreadId } = launchIdentity(context, board, ticket);
    if (!ownsChild(board, { ...ticket, taskId, childThreadId }, child)) {
      return yield* new TicketError({ message: "The delegated thread does not own this ticket." });
    }
    const spec = board.spec;
    if (!spec) return yield* new TicketError({ message: "Write the spec first." });
    if (!ticket.childThreadId && ticket.dispatchedSpecVersion !== spec.version) {
      if (context.caller?.id !== board.threadId) {
        return yield* new TicketError({
          message: "Ask the Lead to retry ticket_dispatch to sync the current spec.",
        });
      }
      yield* orchestrator
        .sendToThread(
          { ...context.scope, requestNamespace: board.threadId },
          {
            threadId: childThreadId,
            mode: child.status === "preparing" ? "queue" : "auto",
            clientRequestId: `ticket:bind:${ticket.id}:${spec.version}`,
            message: `[${ticket.id} · Spec v${spec.version} · Lead] Check your scope against the current spec.\n${spec.content}`,
          },
        )
        .pipe(
          Effect.mapError(
            (error) =>
              new TicketError({
                message: `Could not sync the current spec (${error.code}). Retry dispatch.`,
              }),
          ),
        );
    }
    return yield* store.apply(
      board.threadId,
      {
        type: "bind",
        ticketId: ticket.id,
        specVersion: spec.version,
        taskId,
        childThreadId,
        ...(child.worktreePath ? { worktree: child.worktreePath } : {}),
      },
      board.revision,
    );
  });

  const launch = Effect.fn("TicketDispatch.launch")(function* (
    context: Caller,
    board: TicketState,
    ticket: TicketRecord,
    spec: TicketSpec,
  ) {
    const { target } = ticket;
    if (!isLocalTicketTarget(board, target)) {
      return yield* new TicketError({
        message: "Tickets must run in this project and environment.",
      });
    }
    const { clientRequestId, childThreadId } = launchIdentity(context, board, ticket);
    const readChild = context.threads.getThreadShell(childThreadId).pipe(
      Effect.tapError((error) => Effect.logWarning("Ticket child lookup failed", error._tag)),
      Effect.mapError(() => new TicketError({ message: "Could not check the ticket thread." })),
    );
    // Recover a committed delegation if its caller disconnected before the bind.
    let child = yield* readChild;
    if (!child) {
      // Remember the prompt version even if delegation commits but binding is interrupted.
      yield* store.apply(
        board.threadId,
        { type: "prepare", ticketId: ticket.id, specVersion: spec.version },
        board.revision,
      );
      const result = yield* orchestrator
        .delegateTask(
          context.scope,
          {
            mode: "async",
            clientRequestId,
            isolation: ticket.isolation,
            title: `${ticket.id} · ${ticket.title}`,
            task: prompt(ticket, spec),
            role: ticket.mode === "design" ? "design" : "implementation",
            ...(target ? { target } : {}),
          },
          { ticket: { ticketId: ticket.id, mode: ticket.mode } },
        )
        .pipe(Effect.result);
      child = yield* readChild;
      if (!child) {
        return yield* new TicketError({
          message:
            result._tag === "Failure"
              ? `Delegation failed (${result.failure.code}). Check provider and workspace access.`
              : "Delegation did not create the expected local thread.",
        });
      }
    }
    const latest = yield* store.read(board.threadId);
    const current = latest?.tickets.find((item) => item.id === ticket.id);
    if (!latest || !current || latest.runId !== board.runId) {
      return yield* new TicketError({ message: "The ticket board changed during dispatch." });
    }
    const bound = yield* bind(context, latest, current, child);
    const issue = recoveryIssue(current, child);
    if (issue) {
      return yield* store.apply(bound.threadId, {
        type: "recover",
        ticketId: ticket.id,
        issue,
      });
    }
    return bound;
  });

  const dispatch = Effect.fn("TicketDispatch.dispatch")(function* (
    context: Caller,
    board: TicketState,
    ticketId?: string,
  ) {
    if (board.paused) return yield* new TicketError({ message: "Waiting for the user to resume." });
    if (!board.spec) return yield* new TicketError({ message: "Write the spec first." });
    if (ticketId && !board.tickets.some((t) => t.id === ticketId)) {
      return yield* new TicketError({ message: "Unknown ticket." });
    }
    let state = board;
    for (const { id } of board.tickets) {
      if (ticketId && id !== ticketId) continue;
      const ticket = state.tickets.find((t) => t.id === id);
      if (!ticket || ticket.childThreadId) continue;
      if (ticket.status !== "queued" && !(ticketId === id && ticket.status === "blocked")) continue;
      if (
        !ticket.dependsOn.every((dependency) =>
          state.tickets.some(
            (t) =>
              t.id === dependency &&
              t.status === "verified" &&
              t.specVersion === board.spec?.version,
          ),
        )
      )
        continue;
      if (state.spec?.version !== board.spec.version) {
        return yield* new TicketError({
          message: "The spec changed during dispatch. Sync and retry.",
        });
      }
      state = yield* launch(context, state, ticket, board.spec).pipe(
        Effect.catch((error) =>
          store.apply(board.threadId, {
            type: "block",
            ticketId: id,
            issue: error.message,
          }),
        ),
      );
    }
    return state;
  });
  return { bind, dispatch };
});
