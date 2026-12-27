import { OrchestratorMcpFailure, type TicketAction } from "@t3tools/contracts";
import { TICKET_CHILD_TOOLS } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";

import { TicketOrchestrationService } from "../../../tickets/TicketOrchestrationService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller } from "../../threadAccess.ts";
import { TicketsToolkit } from "./tools.ts";

const denied = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "This thread cannot use that ticket tool.",
  });

type ChildAction = Extract<TicketAction, { type: (typeof TICKET_CHILD_TOOLS)[number] }>;
const make = Effect.gen(function* () {
  const service = yield* TicketOrchestrationService;
  const execute = Effect.fn("TicketsToolkit.execute")(function* (
    action: TicketAction,
    child: boolean,
  ) {
    const caller = yield* readCaller();
    const { scope, caller: thread } = caller;
    if (
      !scope.thread ||
      !thread ||
      thread.activeRunId === null ||
      (scope.thread.subagent === true) !== child ||
      (thread.lineage.relationshipToParent === "subagent") !== child ||
      !scope.capabilities.has(child ? "ticket-child" : "tickets")
    )
      return yield* denied();
    const state = yield* service
      .execute(caller, action)
      .pipe(
        Effect.mapError(
          ({ message }) => new OrchestratorMcpFailure({ code: "invalid_request", message }),
        ),
      );
    if (state.projectId !== thread.projectId || !state.spec) return yield* denied();
    return { state, version: state.spec.version, threadId: thread.id };
  });

  const lead = Effect.fn("TicketsToolkit.lead")(function* (
    action: Exclude<TicketAction, ChildAction>,
  ) {
    const { state, version, threadId } = yield* execute(action, false);
    if (state.threadId !== threadId) return yield* denied();
    return {
      version,
      paused: state.paused,
      tickets: state.tickets.map(({ id, status, issue }) => ({
        id,
        status,
        ...(issue ? { issue: issue.slice(0, 240) } : {}),
      })),
    };
  });
  const child = Effect.fn("TicketsToolkit.child")(function* (action: ChildAction) {
    const { state, version, threadId } = yield* execute(action, true);
    const ticket = state.tickets.find((record) => record.childThreadId === threadId);
    if (!ticket) return yield* denied();
    return { ticketId: ticket.id, status: ticket.status, version };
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
    ticket_progress: McpToolAccess.actsAsCaller((input) =>
      child({ ...input, type: "ticket_progress" }),
    ),
    ticket_message_lead: McpToolAccess.actsAsCaller((input) =>
      child({ ...input, type: "ticket_message_lead" }),
    ),
    ticket_submit_for_review: McpToolAccess.actsAsCaller((input) =>
      child({ ...input, type: "ticket_submit_for_review" }),
    ),
  } satisfies McpToolAccess.Handlers<typeof TicketsToolkit.tools>;
});
export const layer = McpToolAccess.toLayer(TicketsToolkit, make);
