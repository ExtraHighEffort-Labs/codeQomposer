import {
  CommandId,
  MessageId,
  TicketError,
  type TicketRecord,
  type TicketState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { Caller } from "../mcp/threadAccess.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import { ownsChild, reconcileFirst } from "./TicketDispatch.ts";

/**
 * Keeps one continuation queued behind a running Lead until the current spec is reconciled, so a
 * Lead that ends its turn early starts once more per spec version. Call it after either changes.
 */
export const updateResume = Effect.fn("TicketMessaging.updateResume")(
  function* (
    threads: Pick<Caller["threads"], "dispatch" | "getThreadRecords">,
    board: TicketState,
    leadRunning: boolean,
  ) {
    const { threadId, spec, reconciliation } = board;
    const prefix = `ticket-resume:${board.runId}:`;
    const current = spec && reconciliation ? `${prefix}${spec.version}` : undefined;
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
      runStatuses: ["queued"],
    });
    for (const run of runs) {
      if (!run.userMessageId.startsWith(prefix) || run.userMessageId === current) continue;
      yield* threads
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`ticket-resume-cancel:${run.id}`),
          threadId,
          runId: run.id,
        })
        .pipe(Effect.ignoreCause({ log: true }));
    }
    if (!spec || !current || !leadRunning) return;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(current),
      messageId: MessageId.make(current),
      threadId,
      text: `Continue the Swarm. Spec v${spec.version} is not reconciled yet, so call ticket_reconcile first.`,
      notification: {
        source: { kind: "system" },
        outcome: "updated",
        summary: `The Swarm spec changed to v${spec.version}`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  },
  // The board already shows the pending reconciliation, so a lost reminder must not fail the edit.
  (effect) => effect.pipe(Effect.ignoreCause({ log: true })),
);

export const makeMessaging = Effect.gen(function* () {
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const store = yield* TicketStore.TicketStore;

  const relay = Effect.fn("TicketMessaging.relay")(
    function* (
      context: Caller,
      board: TicketState,
      ticket: TicketRecord,
      text: string,
      kind: "message" | "sync" = "message",
    ) {
      const sender = context.caller;
      const fromLead = sender?.id === board.threadId;
      if (fromLead && board.tickets.find((t) => t.id === ticket.id)?.status === "blocked") {
        return board;
      }
      const threadId = fromLead ? ticket.childThreadId : board.threadId;
      if (!sender || !threadId || (!fromLead && !ownsChild(board, ticket, sender))) {
        return yield* new TicketError({ message: "No ticket conversation is available." });
      }
      const destination = yield* context.threads.getThreadShell(threadId).pipe(
        Effect.tapError((error) => Effect.logWarning("Ticket recipient lookup failed", error._tag)),
        Effect.mapError(() => new TicketError({ message: "Could not read the receiving thread." })),
      );
      if (
        !destination ||
        destination.id !== threadId ||
        destination.deletedAt !== null ||
        destination.archivedAt !== null ||
        (destination.handoff && destination.handoff.state !== "failed") ||
        destination.projectId !== board.projectId ||
        destination.lineage.rootThreadId !== sender.lineage.rootThreadId ||
        (fromLead && !ownsChild(board, ticket, destination))
      ) {
        return yield* new TicketError({ message: "The receiving ticket thread is unavailable." });
      }
      const key = `ticket:${kind}:${ticket.id}:${board.revision}`;
      const message = `[${ticket.id} · Spec v${board.spec?.version} · ${fromLead ? "Lead" : "Child"}] ${text}`;
      if (!fromLead) {
        // A worker can report to its own lead even when its provider supports a lower mode.
        const commandId = OrchestratorMcpService.stableCommandId({
          scope: context.scope,
          operation: "ticket-report",
          requestKey: key,
        });
        yield* context.threads
          .sendToThread({
            commandId,
            messageId: MessageId.make(`message:${commandId}`),
            projectId: board.projectId,
            threadId: board.threadId,
            senderThreadId: sender.id,
            createdBy: "agent",
            creationSource: "mcp",
            attachments: [],
            text: message,
            mode: "auto",
          })
          .pipe(
            Effect.tapError((error) =>
              Effect.logWarning("Ticket report delivery failed", error._tag),
            ),
            Effect.mapError(
              () =>
                new TicketError({ message: "Could not deliver this report to the ticket lead." }),
            ),
          );
        return board;
      }
      yield* orchestrator
        .sendToThread(context.scope, {
          threadId,
          mode: "auto",
          clientRequestId: key,
          message,
        })
        .pipe(
          Effect.mapError(
            (failure) =>
              new TicketError({ message: `Ticket message delivery failed (${failure.code}).` }),
          ),
        );
      return board;
    },
    (effect, _context, board, ticket) =>
      effect.pipe(
        Effect.catch((error) =>
          store.apply(
            board.threadId,
            {
              type: "block",
              ticketId: ticket.id,
              issue: error.message,
            },
            board.revision,
          ),
        ),
      ),
  );

  const reply = Effect.fn("TicketMessaging.reply")(function* (
    context: Caller,
    board: TicketState,
    ids: readonly string[],
    text: string,
  ) {
    const recipients = Array.from(new Set(ids), (id) => board.tickets.find((t) => t.id === id));
    if (
      recipients.some((t) => !t?.childThreadId || t.status === "blocked" || t.status === "verified")
    ) {
      return yield* new TicketError({ message: "Choose active tickets on this board." });
    }
    let state = board;
    for (const ticket of recipients) {
      if (!ticket) continue;
      state = yield* store.apply(
        state.threadId,
        {
          type: "message",
          from: "lead",
          ticketId: ticket.id,
          text,
        },
        state.revision,
      );
      state = yield* relay(context, state, ticket, text);
    }
    return state;
  });

  const sync = Effect.fn("TicketMessaging.sync")(function* (
    context: Caller,
    board: TicketState,
    ticketId?: string,
  ) {
    if (!board.spec) return yield* new TicketError({ message: "Write the spec first." });
    if (board.reconciliation) return yield* reconcileFirst(board.spec.version);
    const active = board.tickets.filter(
      (t) =>
        (!ticketId || t.id === ticketId) &&
        t.childThreadId &&
        t.status !== "blocked" &&
        t.status !== "verified",
    );
    if (ticketId && !active.length) {
      return yield* new TicketError({ message: "Choose a running ticket on this board." });
    }
    let state = board;
    const instruction = "Check your scope against the current spec.";
    for (const ticket of active) {
      if (ticket.status === "reviewing") {
        state = yield* store.apply(
          state.threadId,
          { type: "message", from: "lead", ticketId: ticket.id, text: instruction },
          state.revision,
        );
      }
      state = yield* relay(context, state, ticket, `${instruction}\n${board.spec.content}`, "sync");
    }
    return state;
  });
  return { relay, reply, sync };
});
