import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NodeId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { OrchestratorMcpTarget } from "./orchestratorMcp.ts";

export const TICKET_FIX_LIMIT = 2;
export const TicketId = Schema.String.check(Schema.isPattern(/^T-[1-9][0-9]{0,3}$/));
export type TicketId = typeof TicketId.Type;
const shortText = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const message = TrimmedNonEmptyString.check(Schema.isMaxLength(8000));
const content = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64000));
const dependencies = Schema.Array(TicketId).check(Schema.isMaxLength(24));
const mode = Schema.Literals(["code", "design"]);
const isolation = Schema.Literals(["worktree", "shared"]);
export const TicketPlan = Schema.Struct({
  title: shortText,
  task: TrimmedNonEmptyString.check(Schema.isMaxLength(16000)),
  checklist: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(1000))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
  ),
  dependsOn: Schema.optionalKey(dependencies),
  mode: Schema.optionalKey(mode),
  isolation: Schema.optionalKey(isolation),
  target: Schema.optionalKey(OrchestratorMcpTarget),
});
export type TicketPlan = typeof TicketPlan.Type;

export const TicketStatus = Schema.Literals([
  "queued",
  "working",
  "talking_to_lead",
  "reviewing",
  "verified",
  "blocked",
]);
export type TicketStatus = typeof TicketStatus.Type;
export const TicketRecord = Schema.Struct({
  ...TicketPlan.fields,
  id: TicketId,
  status: TicketStatus,
  checklist: Schema.Array(Schema.Struct({ text: Schema.String, done: Schema.Boolean })),
  dependsOn: dependencies,
  mode,
  isolation,
  specVersion: PositiveInt,
  dispatchedSpecVersion: Schema.optionalKey(PositiveInt),
  fixes: NonNegativeInt,
  taskId: Schema.optionalKey(NodeId),
  childThreadId: Schema.optionalKey(ThreadId),
  worktree: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  submittedRunId: Schema.optionalKey(RunId),
  evidence: Schema.optionalKey(Schema.String),
  issue: Schema.optionalKey(Schema.String),
});
export type TicketRecord = typeof TicketRecord.Type;
export const TicketMessage = Schema.Struct({
  id: Schema.String,
  ticketId: TicketId,
  from: Schema.Literals(["child", "lead", "human"]),
  text: Schema.String,
  createdAt: IsoDateTime,
});
export type TicketMessage = typeof TicketMessage.Type;
export const TicketSpec = Schema.Struct({
  version: PositiveInt,
  content,
  artifactId: Schema.optionalKey(Schema.String),
  artifactVersion: Schema.optionalKey(PositiveInt),
  publishedSpecVersion: Schema.optionalKey(PositiveInt),
});
export type TicketSpec = typeof TicketSpec.Type;
export const TicketState = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  runId: RunId,
  revision: NonNegativeInt,
  autoDispatch: Schema.Boolean,
  paused: Schema.Boolean,
  spec: Schema.NullOr(TicketSpec),
  tickets: Schema.Array(TicketRecord),
  messages: Schema.Array(TicketMessage),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type TicketState = typeof TicketState.Type;
export class TicketError extends Schema.TaggedError<TicketError>()("TicketError", {
  message: Schema.String,
}) {}

const ticketId = TicketId;
const expectedVersion = PositiveInt;
const action = <const Type extends string, const Fields extends Schema.Struct.Fields>(
  type: Type,
  fields: Fields,
) => Schema.Struct({ type: Schema.Literal(type), ...fields });
export const TicketAction = Schema.Union([
  action("spec_write", {
    content,
    tickets: Schema.Array(TicketPlan).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
  }),
  action("spec_update", { content, expectedVersion }),
  action("ticket_create", { ticket: TicketPlan }),
  action("ticket_dispatch", { ticketId: Schema.optionalKey(ticketId) }),
  action("ticket_reply", { ticketId, message, siblings: Schema.optionalKey(dependencies) }),
  action("ticket_sync_spec", { ticketId: Schema.optionalKey(ticketId) }),
  action("ticket_verify", { ticketId, evidence: message, specVersion: PositiveInt }),
  action("ticket_update", { ticketId, action: Schema.Literals(["fix", "block"]), message }),
  action("ticket_progress", {
    specVersion: PositiveInt,
    completed: Schema.Array(NonNegativeInt).check(Schema.isMaxLength(32)),
    message: Schema.optionalKey(message),
  }),
  action("ticket_message_lead", { message }),
  action("ticket_submit_for_review", { specVersion: PositiveInt, summary: message }),
]);
export type TicketAction = typeof TicketAction.Type;

const threadId = ThreadId;
export const TicketSubscribeInput = Schema.Struct({ threadId });
export type TicketSubscribeInput = typeof TicketSubscribeInput.Type;
export const TicketEditInput = Schema.Struct({ threadId, expectedVersion, content });
export type TicketEditInput = typeof TicketEditInput.Type;
export const TicketResumeInput = Schema.Struct({ threadId, expectedVersion });
export type TicketResumeInput = typeof TicketResumeInput.Type;
export const TicketSteerInput = Schema.Struct({ threadId, ticketId, message });
export type TicketSteerInput = typeof TicketSteerInput.Type;
export const TicketDiffInput = Schema.Struct({ threadId, ticketId });
export type TicketDiffInput = typeof TicketDiffInput.Type;
export const TicketDiff = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      additions: NonNegativeInt,
      deletions: NonNegativeInt,
      patch: Schema.String,
    }),
  ),
  truncated: Schema.Boolean,
});
export type TicketDiff = typeof TicketDiff.Type;
