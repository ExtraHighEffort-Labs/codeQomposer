import {
  OrchestratorMcpFailure,
  PositiveInt,
  TicketAction,
  TicketId,
  TicketStatus,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const [write, update, create, dispatch, reply, sync, verify, change, progress, message, submit] =
  TicketAction.members;
const common = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, ThreadManagementService],
};
const lead = {
  ...common,
  success: Schema.Struct({
    version: PositiveInt,
    paused: Schema.Boolean,
    tickets: Schema.Array(
      Schema.Struct({
        id: TicketId,
        status: TicketStatus,
        issue: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
};
const child = {
  ...common,
  success: Schema.Struct({ ticketId: TicketId, status: TicketStatus, version: PositiveInt }),
};

const leadTools = Toolkit.make(
  Tool.make("spec_write", {
    ...lead,
    description:
      "Write the initial Markdown spec with all tickets. IDs start at T-1 in order. Eligible tickets start automatically unless paused. Do not dispatch twice.",
    parameters: write.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("spec_update", {
    ...lead,
    description:
      "Replace the full spec at expectedVersion and sync the change. Recheck acceptance against the new version.",
    parameters: update.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_create", {
    ...lead,
    description:
      "Add one new ticket to an existing spec. Respect the user's provider and isolation choices.",
    parameters: create.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_dispatch", {
    ...lead,
    description:
      "Start eligible queued work, optionally for one ticket. Only the user can lift a pause.",
    parameters: dispatch.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_reply", {
    ...lead,
    description: "Answer a ticket's child. Include sibling ticket IDs to share a contract change.",
    parameters: reply.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_sync_spec", {
    ...lead,
    description: "Send the current spec to one ticket or all active tickets.",
    parameters: sync.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_verify", {
    ...lead,
    description:
      "Verify a reviewed ticket against the current specVersion with independent evidence.",
    parameters: verify.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_update", {
    ...lead,
    description: "Request a specific fix after review or block the ticket with a reason.",
    parameters: change.mapFields(Struct.omit(["type"])),
  }),
);
const childTools = Toolkit.make(
  Tool.make("ticket_progress", {
    ...child,
    description:
      "Report completed checklist indexes starting at zero. Use the specVersion you checked.",
    parameters: progress.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_message_lead", {
    ...child,
    description: "Ask your Lead a question or flag a contract mismatch on your ticket.",
    parameters: message.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_submit_for_review", {
    ...child,
    description:
      "After completing your checklist, submit results and test evidence for Lead review with the specVersion you checked.",
    parameters: submit.mapFields(Struct.omit(["type"])),
  }),
);

export const TicketsToolkit = Toolkit.make(
  ...Object.values(leadTools.tools).map((tool) =>
    tool
      .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
      .annotate(Tool.Readonly, false)
      .annotate(Tool.Destructive, true)
      .annotate(Tool.Idempotent, false)
      .annotate(Tool.OpenWorld, true)
      .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutTickets),
  ),
  ...Object.values(childTools.tools).map((tool) =>
    tool
      .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
      .annotate(Tool.Readonly, false)
      .annotate(Tool.Destructive, false)
      .annotate(Tool.Idempotent, false)
      .annotate(Tool.OpenWorld, false)
      .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutTicketChild),
  ),
);
