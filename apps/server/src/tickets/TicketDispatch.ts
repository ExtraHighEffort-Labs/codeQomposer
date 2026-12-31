import {
  isLiveSubagentShell,
  isTicketSettled,
  type OrchestrationV2ThreadShell,
  type ThreadId,
  TicketError,
  type TicketRecord,
  type TicketState,
} from "@t3tools/contracts";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { Caller } from "../mcp/threadAccess.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { isLocalTicketTarget, reviewFindings } from "../workflows/ticketState.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import { admitTickets } from "./TicketAdmission.ts";
import { dispatchPrompt, reworkPrompt } from "./TicketContext.ts";
import { leadCheckout, leadHead } from "./TicketIntegration.ts";

export const reconcileFirst = (version: number) =>
  new TicketError({
    message: `Spec v${version} is not reconciled yet. Call ticket_reconcile first.`,
  });

// Match the dedicated delegateTask namespace even when a provider session has been replaced.
const boardScope = (context: Caller, board: TicketState) => ({
  ...context.scope,
  requestNamespace: board.threadId,
});

function launchIdentity(context: Caller, board: TicketState, ticket: TicketRecord) {
  const clientRequestId = `${board.runId}:${ticket.id}`;
  const commandId = OrchestratorMcpService.stableCommandId({
    scope: boardScope(context, board),
    operation: `delegate-ticket-${ticket.id}`,
    requestKey: clientRequestId,
  });
  return {
    clientRequestId,
    taskId: derive.delegatedTaskNode({ commandId }),
    childThreadId: derive.delegatedTaskThread({ commandId }),
  };
}

/** Names one change to one task. Every later change moves its spec, plan or latest message. */
function changeRequest(board: TicketState, ticket: TicketRecord, attempt: number) {
  const latest = board.messages.findLast((message) => message.ticketId === ticket.id);
  // A routed rejection keeps its own name, whatever is said about the task before it is recorded.
  const reviewTaskId = ticket.rework?.reviewTaskId;
  const clientRequestId = (
    reviewTaskId
      ? ["ticket:rejection", ticket.id, reviewTaskId]
      : [
          "ticket:change",
          ticket.id,
          board.spec?.version ?? 0,
          ticket.planVersion ?? 1,
          latest?.id ?? "start",
        ]
  )
    .concat(attempt ? [`retry-${attempt}`] : [])
    .join(":");
  return {
    clientRequestId,
    commandId: OrchestratorMcpService.stableCommandId({
      scope: { requestNamespace: board.threadId },
      operation: "thread-send",
      requestKey: clientRequestId,
    }),
  };
}

/**
 * The change's accepted send, or the ID its next send must use. A refused send keeps its receipt,
 * so only then does a new ID follow. Counted IDs let a crash find the accepted one again.
 */
export const nextChange = Effect.fn("TicketDispatch.nextChange")(function* (
  threads: Pick<Caller["threads"], "receiptStatus">,
  board: TicketState,
  ticket: TicketRecord,
) {
  for (let attempt = 0; ; attempt++) {
    const request = changeRequest(board, ticket, attempt);
    const status = yield* threads.receiptStatus(request.commandId).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Could not read worker delivery receipt", { cause }),
      ),
      Effect.mapError(
        () =>
          new TicketError({
            message: "Could not confirm whether the worker received the change. Retry.",
          }),
      ),
    );
    if (status !== "rejected") return { ...request, delivered: status === "accepted" };
  }
});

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

/** A launch can create the child just before the board records it, so ask the Lead's threads. */
const hasLaunchedChild = Effect.fn("TicketDispatch.hasLaunchedChild")(function* (
  threads: Pick<Caller["threads"], "getThreadShell" | "listAppOwnedChildThreadIds">,
  leadId: ThreadId,
  ticketId: string,
) {
  const ids = yield* threads.listAppOwnedChildThreadIds(leadId);
  const shells = yield* Effect.forEach(ids, (id) => threads.getThreadShell(id), {
    concurrency: 4,
  });
  return shells.some(
    (shell) =>
      shell !== null && shell.deletedAt === null && shell.lineage.ticket?.ticketId === ticketId,
  );
});

/** Refuses a change that would miss a worker the board has not recorded yet. */
export const assertNotLaunched = Effect.fn("TicketDispatch.assertNotLaunched")(function* (
  threads: Parameters<typeof hasLaunchedChild>[0],
  board: TicketState,
  ticketId: string,
) {
  const ticket = board.tickets.find((item) => item.id === ticketId);
  if (!ticket || ticket.childThreadId) return;
  const started = yield* hasLaunchedChild(threads, board.threadId, ticketId).pipe(
    Effect.tapError((error) => Effect.logWarning("Ticket launch lookup failed", error._tag)),
    Effect.mapError(
      () => new TicketError({ message: "Could not check whether this task has started. Retry." }),
    ),
  );
  if (started) {
    return yield* new TicketError({
      message: `A worker for ${ticketId} is already starting. Retry once the Lead has dispatched it.`,
    });
  }
});

const readChild = Effect.fn("TicketDispatch.readChild")(function* (
  context: Caller,
  childThreadId: ThreadId,
) {
  return yield* context.threads.getThreadShell(childThreadId).pipe(
    Effect.tapError((error) => Effect.logWarning("Ticket child lookup failed", error._tag)),
    Effect.mapError(() => new TicketError({ message: "Could not check the ticket thread." })),
  );
});

/** Unstarted tasks, and started ones with an undelivered change, whose dependencies are settled. */
function readyTickets(board: TicketState, ticketId: string | undefined) {
  const version = board.spec?.version ?? 0;
  return board.tickets.filter((ticket) => {
    if (ticketId !== undefined && ticket.id !== ticketId) return false;
    const waiting = ticket.childThreadId
      ? ticket.rework?.sent === false && ticket.status !== "blocked"
      : ticket.status === "queued" || (ticketId === ticket.id && ticket.status === "blocked");
    return (
      waiting &&
      ticket.dependsOn.every((id) =>
        board.tickets.some((item) => item.id === id && isTicketSettled(version, item)),
      )
    );
  });
}

export const makeDispatch = Effect.gen(function* () {
  const store = yield* TicketStore.TicketStore;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const projects = yield* ProjectService.ProjectService;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;

  const sendChange = Effect.fn("TicketDispatch.sendChange")(function* (
    context: Caller,
    board: TicketState,
    ticket: TicketRecord,
    child: OrchestrationV2ThreadShell,
  ) {
    const { clientRequestId, delivered } = yield* nextChange(context.threads, board, ticket);
    // A retry can word the same change differently, and a replay with other text is refused.
    if (delivered) return;
    const { rework } = ticket;
    const message = yield* reworkPrompt({
      store,
      board,
      ticket: rework?.reviewTaskId
        ? { ...ticket, rework: { ...rework, reason: reviewFindings(rework.reason) } }
        : ticket,
      designing: child.design?.mode === "design",
      ...(ticket.dispatchedSpecVersion !== undefined && {
        fromVersion: ticket.dispatchedSpecVersion,
      }),
    });
    yield* orchestrator
      .sendToThread(boardScope(context, board), {
        threadId: child.id,
        mode: child.status === "preparing" ? "queue" : "auto",
        clientRequestId,
        message,
      })
      .pipe(
        Effect.mapError(
          (error) =>
            new TicketError({
              message: `Could not deliver the change to this task (${error.code}). Check its thread.`,
            }),
        ),
      );
  });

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
    const { spec, reconciliation } = board;
    if (!spec) return yield* new TicketError({ message: "Write the spec first." });
    // Reconciliation decides what a child launched before the spec edit has to change.
    if (!reconciliation && !ticket.childThreadId && ticket.dispatchedSpecVersion !== spec.version) {
      if (context.caller?.id !== board.threadId) {
        return yield* new TicketError({
          message: "Ask the Lead to retry ticket_dispatch to sync the current spec.",
        });
      }
      yield* sendChange(context, board, ticket, child);
    }
    return yield* store.apply(
      board.threadId,
      {
        type: "bind",
        ticketId: ticket.id,
        specVersion: reconciliation
          ? (ticket.dispatchedSpecVersion ?? reconciliation.fromVersion)
          : spec.version,
        taskId,
        childThreadId,
        ...(child.worktreePath ? { worktree: child.worktreePath } : {}),
      },
      board.revision,
    );
  });

  /** Binds children whose launch was cut short, so the next change reaches them as rework. */
  const adopt = Effect.fn("TicketDispatch.adopt")(function* (context: Caller, board: TicketState) {
    let state = board;
    for (const ticket of board.tickets) {
      if (ticket.status !== "queued" || ticket.dispatchedSpecVersion === undefined) continue;
      const unchanged = state;
      state = yield* readChild(context, launchIdentity(context, board, ticket).childThreadId).pipe(
        Effect.flatMap((child) =>
          child ? bind(context, unchanged, ticket, child) : Effect.succeed(unchanged),
        ),
        // Dispatch meets the same problem later and blocks the task with its reason.
        Effect.orElseSucceed(() => unchanged),
      );
    }
    return state;
  });

  const launch = Effect.fn("TicketDispatch.launch")(function* (
    context: Caller,
    board: TicketState,
    ticket: TicketRecord,
  ) {
    const { spec } = board;
    const { target } = ticket;
    if (!spec) return yield* new TicketError({ message: "Write the spec first." });
    if (!isLocalTicketTarget(board, target)) {
      return yield* new TicketError({
        message: "Tickets must run in this project and environment.",
      });
    }
    const { clientRequestId, childThreadId } = launchIdentity(context, board, ticket);
    // Recover a committed delegation if its caller disconnected before the bind.
    let child = yield* readChild(context, childThreadId);
    if (!child) {
      const task = yield* dispatchPrompt({ store, threads: context.threads, board, ticket });
      // Persist before delegation: the worker can commit before we get a chance to bind it.
      const lead = yield* readChild(context, board.threadId);
      const reviewBaseSha =
        lead && !ticket.reviewBaseSha && ticket.dispatchedSpecVersion === undefined
          ? yield* leadCheckout({ projects, lead }).pipe(
              Effect.flatMap((cwd) => leadHead(git, cwd)),
              Effect.orElseSucceed(() => undefined),
            )
          : undefined;
      yield* store.apply(
        board.threadId,
        {
          type: "prepare",
          ticketId: ticket.id,
          specVersion: spec.version,
          ...(reviewBaseSha && { reviewBaseSha }),
        },
        board.revision,
      );
      // Bind the task immediately. Provider start queues it by this ticket identity alongside
      // direct delegates, so a full machine never blocks the board lock or hides cancellation.
      const result = yield* orchestrator
        .delegateTask(
          context.scope,
          {
            mode: "async",
            clientRequestId,
            isolation: ticket.isolation,
            title: `${ticket.id} · ${ticket.title}`,
            task,
            role: ticket.mode === "design" ? "design" : "implementation",
            ...(target ? { target } : {}),
          },
          { ticket: { ticketId: ticket.id, mode: ticket.mode } },
        )
        .pipe(Effect.result);
      child = yield* readChild(context, childThreadId);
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

  const deliver = Effect.fn("TicketDispatch.deliver")(function* (
    context: Caller,
    board: TicketState,
    ticket: TicketRecord,
    childThreadId: ThreadId,
  ) {
    const child = yield* readChild(context, childThreadId);
    if (!board.spec || !child || !ownsChild(board, ticket, child)) {
      return yield* new TicketError({ message: "The ticket thread is unavailable." });
    }
    const issue = recoveryIssue(ticket, child);
    if (issue) {
      return yield* store.apply(
        board.threadId,
        { type: "recover", ticketId: ticket.id, issue },
        board.revision,
      );
    }
    yield* sendChange(context, board, ticket, child);
    return yield* store.apply(
      board.threadId,
      { type: "reworked", ticketId: ticket.id, specVersion: board.spec.version },
      board.revision,
    );
  });

  /** Records deliveries a crash hid, before a new message on the task gives them another id. */
  const settleDelivered = Effect.fn("TicketDispatch.settleDelivered")(function* (
    context: Caller,
    board: TicketState,
  ) {
    const { spec } = board;
    if (!spec || board.paused || board.reconciliation) return board;
    let state = board;
    for (const ticket of board.tickets) {
      if (ticket.rework?.sent !== false || ticket.status === "blocked") continue;
      if (!(yield* nextChange(context.threads, board, ticket)).delivered) continue;
      const unchanged = state;
      state = yield* store
        .apply(
          board.threadId,
          { type: "reworked", ticketId: ticket.id, specVersion: spec.version },
          state.revision,
        )
        .pipe(Effect.orElseSucceed(() => unchanged));
    }
    return state;
  });

  const dispatch = Effect.fn("TicketDispatch.dispatch")(function* (
    context: Caller,
    board: TicketState,
    ticketId?: string,
  ) {
    if (board.paused) return yield* new TicketError({ message: "Waiting for the user to resume." });
    if (!board.spec) return yield* new TicketError({ message: "Write the spec first." });
    if (board.reconciliation) return yield* reconcileFirst(board.spec.version);
    if (ticketId && !board.tickets.some((t) => t.id === ticketId)) {
      return yield* new TicketError({ message: "Unknown ticket." });
    }
    const start = (state: TicketState, ticket: TicketRecord) =>
      (ticket.childThreadId
        ? deliver(context, state, ticket, ticket.childThreadId)
        : launch(context, state, ticket)
      ).pipe(
        Effect.catch((error) =>
          store.apply(state.threadId, {
            type: "block",
            ticketId: ticket.id,
            issue: error.message,
          }),
        ),
      );
    let state = board;
    const attempted = new Set<string>();
    // A running child keeps changing files, so it hears first and holds back overlapping starts.
    for (const ticket of readyTickets(state, ticketId)) {
      if (!ticket.childThreadId) continue;
      const child = yield* readChild(context, ticket.childThreadId).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (!child || !childBusy(child)) continue;
      attempted.add(ticket.id);
      state = yield* start(state, ticket);
    }
    for (;;) {
      const waiting = readyTickets(state, ticketId).filter(({ id }) => !attempted.has(id));
      const [next] = admitTickets(state, waiting);
      if (!next) return state;
      attempted.add(next.id);
      state = yield* start(state, next);
    }
  });
  return { adopt, bind, dispatch, settleDelivered };
});
