import {
  OrchestratorMcpFailure,
  PositiveInt,
  TicketAction,
  TicketId,
  TicketReadInput,
  TicketReadResult,
  TicketStatus,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const [
  write,
  update,
  create,
  dispatch,
  reply,
  sync,
  verify,
  change,
  progress,
  message,
  submit,
  edit,
  cancel,
  reconcile,
  review,
] = TicketAction.members;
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
        waitsFor: Schema.optionalKey(TicketId),
        overlaps: Schema.optionalKey(Schema.Array(TicketId)),
      }),
    ),
    reconcile: Schema.optionalKey(
      Schema.Struct({
        fromVersion: PositiveInt,
        toVersion: PositiveInt,
        tickets: Schema.Array(TicketId),
        diff: Schema.String,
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
      "Initial Markdown spec with all tickets (T-1, T-2, ...). Eligible work auto-starts unless paused. Never dispatch twice.",
    parameters: write.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("spec_update", {
    ...lead,
    description:
      "Replace spec at expectedVersion. Reports and dispatch wait for ticket_reconcile on all listed tickets.",
    parameters: update.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_create", {
    ...lead,
    description:
      "Add a ticket to a spec. For changes use ticket_edit. Honor the user's provider and isolation.",
    parameters: create.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_dispatch", {
    ...lead,
    description:
      "Start eligible queued work and send updated briefs for one or all. Only the user can resume.",
    parameters: dispatch.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_reply", {
    ...lead,
    description: "Answer a child. Name siblings by ticket ID to share contract changes.",
    parameters: reply.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_sync_spec", {
    ...lead,
    description: "Send current spec to one ticket or all active tickets.",
    parameters: sync.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_verify", {
    ...lead,
    description:
      "Verify integrated work at current specVersion. Use checkIds from ticket_read checks for commands you ran and passed on the integrated commit after submission. waiverReason is for docs only.",
    parameters: verify.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_update", {
    ...lead,
    description: "Request a specific fix after review or give a blocking reason.",
    parameters: change.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_edit", {
    ...lead,
    description:
      "Patch changed fields only. Changing task, checklist, dependsOn or scope reopens submissions. Start locks mode, isolation and target.",
    parameters: edit.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_cancel", {
    ...lead,
    description: "Remove from other dependsOn lists, then cancel before start.",
    parameters: cancel.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_reconcile", {
    ...lead,
    description:
      "Settle a spec change in one call. Give each unsettled ID once with a reason. affected=true reopens with edit. false preserves work and verification.",
    parameters: reconcile.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_review", {
    ...lead,
    description:
      "Independently review integrated work only if user enabled review. Require a pass before ticket_verify.",
    parameters: review.mapFields(Struct.omit(["type"])),
  }),
);
const childTools = Toolkit.make(
  Tool.make("ticket_progress", {
    ...child,
    description: "Report zero-based completed checklist indexes and checked specVersion.",
    parameters: progress.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_message_lead", {
    ...child,
    description: "Ask your Lead or flag a ticket contract mismatch.",
    parameters: message.mapFields(Struct.omit(["type"])),
  }),
  Tool.make("ticket_submit_for_review", {
    ...child,
    description:
      "Once the checklist is complete, send results, tests and checked specVersion for Lead review.",
    parameters: submit.mapFields(Struct.omit(["type"])),
  }),
);
const read = Tool.make("ticket_read", {
  ...common,
  success: TicketReadResult,
  description:
    "Recover trimmed Swarm history, oldest first. Page with offset=next. Read tasks, spec (any version), diff (latest spec), messages (Q&A), checks (ticket_verify IDs) or changes (files, merge check). Last two require ticketId. Workers read their own ticket.",
  parameters: TicketReadInput,
});

export const TicketsToolkit = Toolkit.make(
  ...Object.values(leadTools.tools).map((tool) =>
    tool
      .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
      .annotate(Tool.Readonly, false)
      .annotate(Tool.Destructive, true)
      .annotate(Tool.Idempotent, false)
      .annotate(Tool.OpenWorld, true)
      .annotate(
        McpSchema.EnabledWhen,
        tool.name === "spec_write" || tool.name === "spec_update"
          ? McpInvocationContext.hiddenWithoutTicketSpec
          : McpInvocationContext.hiddenWithoutTickets,
      ),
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
  read
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutTicketAccess),
);
