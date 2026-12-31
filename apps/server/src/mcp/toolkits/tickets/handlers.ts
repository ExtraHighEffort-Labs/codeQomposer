import {
  OrchestratorMcpFailure,
  type TicketAction,
  type TicketError,
  ticketOverlaps,
  type TicketReadInput,
  type TicketState,
} from "@t3tools/contracts";
import { TICKET_CHILD_TOOLS } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";

import { clip, readCall, taskProgress, tasksToSettle } from "../../../tickets/TicketHistory.ts";
import { TicketOrchestrationService } from "../../../tickets/TicketOrchestrationService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { type Caller, readCaller } from "../../threadAccess.ts";
import { TicketsToolkit } from "./tools.ts";

const denied = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "This thread cannot use that ticket tool.",
  });
const refused = ({ message }: TicketError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** The active Lead, a spec editor or a ticket child, when the tool belongs to that role. */
const authorize = Effect.fn("TicketsToolkit.authorize")(function* (
  role?: "lead" | "spec" | "child",
) {
  const caller = yield* readCaller();
  const { scope, caller: thread } = caller;
  const child = scope.thread?.subagent === true;
  if (
    !scope.thread ||
    !thread ||
    thread.activeRunId === null ||
    (role !== undefined && (role === "child") !== child) ||
    (thread.lineage.relationshipToParent === "subagent") !== child ||
    !(
      scope.capabilities.has(child ? "ticket-child" : "tickets") ||
      (!child && role !== "lead" && scope.capabilities.has("ticket-spec"))
    )
  )
    return yield* denied();
  return { caller, thread };
});

const isSpecAction = ({ type }: TicketAction) => type === "spec_write" || type === "spec_update";

type ChildAction = Extract<TicketAction, { type: (typeof TICKET_CHILD_TOOLS)[number] }>;
const make = Effect.gen(function* () {
  const service = yield* TicketOrchestrationService;
  const execute = Effect.fn("TicketsToolkit.execute")(function* (
    action: TicketAction,
    role: "lead" | "spec" | "child",
  ) {
    const { caller, thread } = yield* authorize(role);
    const state = yield* service.execute(caller, action).pipe(Effect.mapError(refused));
    if (state.projectId !== thread.projectId || !state.spec) return yield* denied();
    return { state, version: state.spec.version, threadId: thread.id, caller };
  });

  // The change is already saved, so a failed diff read must not report the call as failed.
  const unsettled = Effect.fn("TicketsToolkit.unsettled")(function* (
    caller: Caller,
    state: TicketState,
    fromVersion: number,
    toVersion: number,
  ) {
    const view = { view: "diff", version: toVersion } as const;
    const diff = yield* service.read(caller, view).pipe(
      Effect.map(({ text, total, next }) =>
        next === undefined
          ? text
          : `${text}\n[${next} of ${total} characters shown. Read the rest with ${readCall({ ...view, offset: next })}.]`,
      ),
      Effect.orElseSucceed(() => `Read the change with ${readCall(view)}.`),
    );
    return { fromVersion, toVersion, tickets: tasksToSettle(state).map(({ id }) => id), diff };
  });

  const lead = Effect.fn("TicketsToolkit.lead")(function* (
    action: Exclude<TicketAction, ChildAction>,
  ) {
    const { state, version, threadId, caller } = yield* execute(
      action,
      isSpecAction(action) ? "spec" : "lead",
    );
    const leads = state.threadId === threadId;
    if (!leads && !state.specWriters?.includes(threadId)) return yield* denied();
    const { reconciliation, tickets } = state;
    return {
      version,
      paused: state.paused,
      tickets: tickets.map((ticket) => {
        const { id, issue } = ticket;
        const overlaps = ticketOverlaps(tickets, ticket).map((overlap) => overlap.ticket.id);
        return {
          id,
          ...taskProgress(state, ticket),
          ...(issue
            ? {
                issue: clip(
                  issue,
                  240,
                  `Read the rest with ${readCall({ view: "tasks", ticketId: id })}.`,
                ),
              }
            : {}),
          ...(overlaps.length ? { overlaps } : {}),
        };
      }),
      // Only the Lead can settle the change.
      ...(reconciliation && leads
        ? { reconcile: yield* unsettled(caller, state, reconciliation.fromVersion, version) }
        : {}),
    };
  });
  const child = Effect.fn("TicketsToolkit.child")(function* (action: ChildAction) {
    const { state, version, threadId } = yield* execute(action, "child");
    const ticket = state.tickets.find((record) => record.childThreadId === threadId);
    if (!ticket) return yield* denied();
    return { ticketId: ticket.id, status: ticket.status, version };
  });
  const read = Effect.fn("TicketsToolkit.read")(function* (input: TicketReadInput) {
    const { caller } = yield* authorize();
    return yield* service.read(caller, input).pipe(Effect.mapError(refused));
  });

  return {
    spec_write: McpToolAccess.actsAsCaller((input) => lead({ ...input, type: "spec_write" })),
    spec_update: McpToolAccess.actsAsCaller((input) => lead({ ...input, type: "spec_update" })),
    ticket_create: McpToolAccess.actsAsCaller((input) => lead({ ...input, type: "ticket_create" })),
    ticket_dispatch: McpToolAccess.actsAsCaller((input) =>
      lead({ ...input, type: "ticket_dispatch" }),
    ),
    ticket_reply: McpToolAccess.actsAsCaller((input) => lead({ ...input, type: "ticket_reply" })),
    ticket_sync_spec: McpToolAccess.actsAsCaller((input) =>
      lead({ ...input, type: "ticket_sync_spec" }),
    ),
    ticket_verify: McpToolAccess.actsAsCaller((input) => lead({ ...input, type: "ticket_verify" })),
    ticket_update: McpToolAccess.actsAsCaller((input) => lead({ ...input, type: "ticket_update" })),
    ticket_edit: McpToolAccess.actsAsCaller((input) => lead({ ...input, type: "ticket_edit" })),
    ticket_cancel: McpToolAccess.actsAsCaller((input) => lead({ ...input, type: "ticket_cancel" })),
    ticket_reconcile: McpToolAccess.actsAsCaller((input) =>
      lead({ ...input, type: "ticket_reconcile" }),
    ),
    ticket_review: McpToolAccess.actsAsCaller((input) => lead({ ...input, type: "ticket_review" })),
    ticket_progress: McpToolAccess.actsAsCaller((input) =>
      child({ ...input, type: "ticket_progress" }),
    ),
    ticket_message_lead: McpToolAccess.actsAsCaller((input) =>
      child({ ...input, type: "ticket_message_lead" }),
    ),
    ticket_submit_for_review: McpToolAccess.actsAsCaller((input) =>
      child({ ...input, type: "ticket_submit_for_review" }),
    ),
    ticket_read: McpToolAccess.readsAsCaller(read),
  } satisfies McpToolAccess.Handlers<typeof TicketsToolkit.tools>;
});
export const layer = McpToolAccess.toLayer(TicketsToolkit, make);
