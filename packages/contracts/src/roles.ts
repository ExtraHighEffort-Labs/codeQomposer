import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { KnowledgeNoteId, validKnowledgeSegment } from "./knowledge.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import { TicketId } from "./tickets.ts";

export const RoleSlug = Schema.String.check(
  Schema.isMaxLength(48),
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  Schema.makeFilter((value) => validKnowledgeSegment(value + ".md")),
);
const label = (limit: number) =>
  TrimmedNonEmptyString.check(Schema.isMaxLength(limit), Schema.isPattern(/^[^\p{Cc}]+$/u));
// Hosts now keep one chat per role and store "continuous". A 0.1.1 host still acts on its value, so
// an edit has to send back the one it was given.
const SessionCadence = Schema.Literals(["continuous", "fresh-per-task"]).pipe(
  Schema.catchDecoding(() => Effect.succeedSome("continuous" as const)),
  Schema.withDecodingDefaultKey(Effect.succeed("continuous" as const)),
);
export const ROLE_MCP_SERVER_LIMIT = 64;
export const ROLE_INSTRUCTIONS_LIMIT = 4_000;
export const RoleCardDraft = Schema.Struct({
  slug: RoleSlug,
  name: label(64),
  shortLabel: label(6),
  modelSelection: Schema.NullOr(ModelSelection),
  permissionMode: Schema.Union([RuntimeMode, Schema.Literal("read-only")]),
  workspaceMode: Schema.Literals(["code", "design", "swarm"]),
  sessionCadence: SessionCadence,
  autoRefreshMemory: Schema.Boolean,
  allowedMcpServers: Schema.optionalKey(
    Schema.Array(label(128)).check(Schema.isMaxLength(ROLE_MCP_SERVER_LIMIT)),
  ),
  instructions: Schema.String.check(
    Schema.isMaxLength(ROLE_INSTRUCTIONS_LIMIT),
    Schema.makeFilter((s) => s.trim().length > 0 && !s.includes("\0")),
  ),
});
export type RoleCardDraft = typeof RoleCardDraft.Type;

export const RoleRef = Schema.Struct({ projectId: ProjectId, roleId: RoleSlug });
export type RoleRef = typeof RoleRef.Type;
export const RoleThreadRef = Schema.Struct({ projectId: ProjectId, threadId: ThreadId });
export type RoleThreadRef = typeof RoleThreadRef.Type;

export const ProjectRole = Schema.Struct({
  ...RoleCardDraft.fields,
  projectId: ProjectId,
  id: RoleSlug,
  rolePath: KnowledgeNoteId,
  /** The role's working memory. Absent on hosts that predate role memory and chat resets. */
  memoryPath: Schema.optionalKey(KnowledgeNoteId),
  guidanceStatus: Schema.optionalKey(Schema.Literals(["missing", "invalid", "unreadable"])),
  revision: NonNegativeInt,
  primaryThreadId: Schema.NullOr(ThreadId),
  archived: Schema.Boolean,
  unread: NonNegativeInt,
});
export type ProjectRole = typeof ProjectRole.Type;

export const SaveRoleInput = Schema.Struct({
  projectId: ProjectId,
  role: RoleCardDraft,
  expectedRevision: Schema.NullOr(NonNegativeInt),
  requestId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
});
export type SaveRoleInput = typeof SaveRoleInput.Type;
export const ArchiveRoleInput = Schema.Struct({
  ...RoleRef.fields,
  expectedRevision: NonNegativeInt,
  archived: Schema.Boolean,
});
export type ArchiveRoleInput = typeof ArchiveRoleInput.Type;
export const RoleOpenInput = Schema.Struct({
  ...RoleRef.fields,
  /** Ignored. Clients send false so a 0.1.1 host also returns the role's one chat. */
  fresh: Schema.optionalKey(Schema.Boolean),
});
export type RoleOpenInput = typeof RoleOpenInput.Type;
/** Archives the role's chat and starts a clean one. Fails if the role has since moved to another chat. */
export const ResetRoleChatInput = Schema.Struct({
  ...RoleRef.fields,
  expectedThreadId: ThreadId,
});
export type ResetRoleChatInput = typeof ResetRoleChatInput.Type;
/** Makes one of the role's earlier chats its chat again. The current one moves to the history. */
export const RestoreRoleChatInput = Schema.Struct({
  ...RoleRef.fields,
  threadId: ThreadId,
  expectedThreadId: Schema.NullOr(ThreadId),
});
export type RestoreRoleChatInput = typeof RestoreRoleChatInput.Type;
export const RoleBinding = Schema.Struct({
  roleId: RoleSlug,
  threadId: ThreadId,
  unread: Schema.optionalKey(NonNegativeInt),
  /** Handoffs drafted in this chat that wait for a decision. Absent when there are none. */
  pendingHandoffs: Schema.optionalKey(NonNegativeInt),
  title: Schema.optionalKey(Schema.String),
  archived: Schema.optionalKey(Schema.Boolean),
  updatedAt: Schema.optionalKey(IsoDateTime),
});
export type RoleBinding = typeof RoleBinding.Type;

export const ROLE_MEMORY_LIMIT = 8_000;
export const RoleMemory = Schema.Struct({
  ...RoleRef.fields,
  path: KnowledgeNoteId,
  content: Schema.String,
  /** Hash of the file. Null until something is saved. */
  revision: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(IsoDateTime),
  /** False when the project's Strict write policy leaves updates to Refresh now. */
  automatic: Schema.Boolean,
});
export type RoleMemory = typeof RoleMemory.Type;
export const SaveRoleMemoryInput = Schema.Struct({
  ...RoleRef.fields,
  content: Schema.String.check(
    Schema.isMaxLength(ROLE_MEMORY_LIMIT),
    Schema.makeFilter((s) => !s.includes("\0")),
  ),
  expectedRevision: RoleMemory.fields.revision,
});
export type SaveRoleMemoryInput = typeof SaveRoleMemoryInput.Type;
export const RoleMemoryRefresh = Schema.Struct({
  status: Schema.Literals(["updated", "unchanged"]),
  /** Fallback means no text generation model answered, so only marked lines and handoffs were kept. */
  source: Schema.Literals(["model", "fallback"]),
});
export type RoleMemoryRefresh = typeof RoleMemoryRefresh.Type;

const summary = TrimmedNonEmptyString.check(Schema.isMaxLength(1_600));
export const ProposeRoleHandoffInput = Schema.Struct({
  ...RoleThreadRef.fields,
  targetRoleId: RoleSlug,
  summary,
  commitSha: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{7,40}$/i))),
  receiptId: Schema.optionalKey(
    TicketId.annotate({ description: "Verified Swarm task ID from this chat (e.g. T-1)." }),
  ),
  noteIds: Schema.optionalKey(Schema.Array(KnowledgeNoteId).check(Schema.isMaxLength(12))),
});
export type ProposeRoleHandoffInput = typeof ProposeRoleHandoffInput.Type;
export const RoleHandoff = Schema.Struct({
  ...ProposeRoleHandoffInput.fields,
  receiptSpecVersion: Schema.optionalKey(PositiveInt),
  id: label(160),
  sourceRoleId: RoleSlug,
  origin: Schema.Literals(["human", "agent"]),
  status: Schema.Literals(["pending", "sent", "dismissed"]),
  targetThreadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
  read: Schema.Boolean,
});
export type RoleHandoff = typeof RoleHandoff.Type;

export const ROLE_HANDOFF_PAGE_SIZE = 50;
export const ReadRoleHandoffsInput = Schema.Struct({
  ...RoleThreadRef.fields,
  handoffIds: Schema.Array(RoleHandoff.fields.id).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(ROLE_HANDOFF_PAGE_SIZE),
  ),
});
export type ReadRoleHandoffsInput = typeof ReadRoleHandoffsInput.Type;

// Only the authenticated client can decide. Proposal tools never accept a decision.
export const DecideRoleHandoffInput = Schema.Struct({
  ...RoleThreadRef.fields,
  handoffId: RoleHandoff.fields.id,
  decision: Schema.Literals(["approve", "dismiss"]),
  expectedSummary: Schema.optionalKey(summary),
  summary: Schema.optionalKey(summary),
});
export type DecideRoleHandoffInput = typeof DecideRoleHandoffInput.Type;

export const RoleTeamInput = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
});
export type RoleTeamInput = typeof RoleTeamInput.Type;
export const RoleTeam = Schema.Struct({
  projectId: ProjectId,
  roles: Schema.Array(ProjectRole),
  bindings: Schema.Array(RoleBinding),
  handoffs: Schema.Array(RoleHandoff),
});
export type RoleTeam = typeof RoleTeam.Type;
export class RoleError extends Schema.TaggedError<RoleError>()("RoleError", {
  message: Schema.String,
}) {}
