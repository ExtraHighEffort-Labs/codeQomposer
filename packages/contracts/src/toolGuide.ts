import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ToolGuideRule = Schema.Literals(["allow", "ask", "off"]);
export type ToolGuideRule = typeof ToolGuideRule.Type;

export const ToolGuideAccess = Schema.Literals(["read", "write", "unknown"]);
export type ToolGuideAccess = typeof ToolGuideAccess.Type;

export const ToolGuideServerStatus = Schema.Literals(["connected", "auth", "unavailable"]);
export type ToolGuideServerStatus = typeof ToolGuideServerStatus.Type;

export const ToolGuideEventKind = Schema.Literals(["rule", "test", "allow", "ask", "off", "deny"]);
export type ToolGuideEventKind = typeof ToolGuideEventKind.Type;

export const ToolGuideTool = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  description: Schema.String,
  access: ToolGuideAccess,
  rule: ToolGuideRule,
});
export type ToolGuideTool = typeof ToolGuideTool.Type;

export const ToolGuideServer = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  account: Schema.NullOr(Schema.String),
  status: ToolGuideServerStatus,
  managed: Schema.Boolean,
  tools: Schema.Array(ToolGuideTool),
});
export type ToolGuideServer = typeof ToolGuideServer.Type;

export const ToolGuideApproval = Schema.Struct({
  id: Schema.String,
  threadId: ThreadId,
  tool: Schema.String,
  at: Schema.String,
});
export type ToolGuideApproval = typeof ToolGuideApproval.Type;

export const ToolGuideEvent = Schema.Struct({
  id: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  at: Schema.String,
  tool: Schema.String,
  kind: ToolGuideEventKind,
  detail: Schema.String,
});
export type ToolGuideEvent = typeof ToolGuideEvent.Type;

export const ToolGuideSnapshot = Schema.Struct({
  servers: Schema.Array(ToolGuideServer),
  revision: Schema.String,
  events: Schema.Array(ToolGuideEvent),
  pending: Schema.Array(ToolGuideApproval),
});
export type ToolGuideSnapshot = typeof ToolGuideSnapshot.Type;

const target = {
  projectId: ProjectId,
  threadId: ThreadId,
};
export const ToolGuideTarget = Schema.Struct({
  ...target,
  onlyPending: Schema.optional(Schema.Boolean),
});
export type ToolGuideTarget = typeof ToolGuideTarget.Type;

export const ToolGuideChange = Schema.Struct({
  tool: TrimmedNonEmptyString,
  rule: ToolGuideRule,
});
export type ToolGuideChange = typeof ToolGuideChange.Type;

export const ToolGuideApplyInput = Schema.Struct({
  ...target,
  serverId: TrimmedNonEmptyString,
  revision: Schema.String,
  changes: Schema.Array(ToolGuideChange),
});
export type ToolGuideApplyInput = typeof ToolGuideApplyInput.Type;

export const ToolGuideAnswerInput = Schema.Struct({
  ...target,
  id: TrimmedNonEmptyString,
  allow: Schema.Boolean,
});
export type ToolGuideAnswerInput = typeof ToolGuideAnswerInput.Type;

export const ToolGuideTestInput = Schema.Struct({
  ...target,
  serverId: TrimmedNonEmptyString,
});
export type ToolGuideTestInput = typeof ToolGuideTestInput.Type;

export const ToolGuideTestResult = Schema.Struct({
  ok: Schema.Boolean,
  at: Schema.String,
  durationMs: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  count: NonNegativeInt,
  detail: Schema.String,
});
export type ToolGuideTestResult = typeof ToolGuideTestResult.Type;

export class ToolGuideError extends Schema.TaggedError<ToolGuideError>()("ToolGuideError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
