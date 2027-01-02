import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { ChatAttachment, PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "./chatAttachment.ts";
import { DesignSnapshotId } from "./design.ts";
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
  /** A picture's id, or "initials". Any id is allowed, so a client can meet one it can't draw. */
  avatar: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(32), Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)),
  ),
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
  /**
   * Teammates share this chat, because it is or was the role's one chat. Absent on a private chat.
   * A 0.2.1 host sets it only on a second chat that it keeps for the room.
   */
  studio: Schema.optionalKey(Schema.Literal(true)),
  /** The chat was private until then, and what it held before stays so. */
  sharedFrom: Schema.optionalKey(IsoDateTime),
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
  /** A task number is local to its board. Older handoffs always used the sender's board. */
  receiptLeadId: Schema.optionalKey(ThreadId),
  noteIds: Schema.optionalKey(Schema.Array(KnowledgeNoteId).check(Schema.isMaxLength(12))),
  /** A saved design of this chat for the other role to build. Only a person can choose this. */
  designSnapshotId: Schema.optionalKey(DesignSnapshotId),
  /** Builds the design with a Swarm. Absent when the role builds it directly. */
  designSwarm: Schema.optionalKey(Schema.Literals(["auto-dispatch", "pause-after-spec"])),
});
export type ProposeRoleHandoffInput = typeof ProposeRoleHandoffInput.Type;
export const RoleHandoff = Schema.Struct({
  ...ProposeRoleHandoffInput.fields,
  receiptSpecVersion: Schema.optionalKey(PositiveInt),
  receiptLeadTitle: Schema.optionalKey(label(120)),
  id: label(160),
  sourceRoleId: RoleSlug,
  origin: Schema.Literals(["human", "agent"]),
  status: Schema.Literals(["pending", "sent", "dismissed"]),
  targetThreadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
  /** When its role last revised it while it waited. Absent when it never did. */
  updatedAt: Schema.optionalKey(IsoDateTime),
  /** Starts at 1 and grows with each of those revisions. Absent from older hosts. */
  revision: Schema.optionalKey(PositiveInt),
  read: Schema.Boolean,
  /** Auto-collaborate sent it without a person's decision. Only the host sets this. */
  autoApproved: Schema.optionalKey(Schema.Literal(true)),
  /** Auto-collaborate held this pending handoff because it repeats earlier ones. */
  autoPaused: Schema.optionalKey(Schema.Literal(true)),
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
  /** Sends an approved handoff to this role instead. Needs `expectedTargetRoleId`. */
  targetRoleId: Schema.optionalKey(RoleSlug),
  /** The recipient the person was shown. An approval fails when the saved one differs. */
  expectedTargetRoleId: Schema.optionalKey(RoleSlug),
  /** The revision the person was shown. Either decision fails once the role revised it since. */
  expectedRevision: RoleHandoff.fields.revision,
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
  /** The host can change a handoff's recipient on approval. Older hosts would ignore the change. */
  handoffRedirect: Schema.optionalKey(Schema.Literal(true)),
  /** The host honors `designSwarm`. Older hosts would drop it and build the design directly. */
  designSwarm: Schema.optionalKey(Schema.Literal(true)),
  /** The host honors a post's `targetRoleId` and `delivery`. Older hosts route on its text alone. */
  studioTarget: Schema.optionalKey(Schema.Literal(true)),
  /** The host sends a post's `attachments`. Older hosts would drop them without a word. */
  studioAttachments: Schema.optionalKey(Schema.Literal(true)),
  /** Older hosts accept a role edit but discard the avatar field. */
  roleAvatars: Schema.optionalKey(Schema.Literal(true)),
});
export type RoleTeam = typeof RoleTeam.Type;

export const StudioRoomInput = Schema.Struct({ projectId: ProjectId });
export type StudioRoomInput = typeof StudioRoomInput.Type;
export const StudioSendInput = Schema.Struct({
  projectId: ProjectId,
  /** Reused when a client retries the same post. */
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  /** The host refuses an empty message without attachments. */
  text: TrimmedString.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
  /** Pending uploads. The host copies them into the chat of the role that answers. */
  attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  noteIds: ProposeRoleHandoffInput.fields.noteIds,
  /** Who answers unless the text opens with a mention. The lead when absent. */
  targetRoleId: Schema.optionalKey(RoleSlug),
  /** `steer` joins the turn the role is running, if it can take one. Otherwise the post waits. */
  delivery: Schema.optionalKey(Schema.Literals(["queue", "steer"])),
});
export type StudioSendInput = typeof StudioSendInput.Type;
/** Stops one role's chat, or the whole team without `threadId`, and any automatic handoff from it. */
export const StudioStopInput = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
  /** The newest run the person was shown in `threadId`, so a late stop spares a newer one. */
  expectedLatestRunId: Schema.optionalKey(RunId),
});
export type StudioStopInput = typeof StudioStopInput.Type;
/** A message to the team, with the answer of the role it went to. */
export const StudioPost = Schema.Struct({
  id: Schema.String,
  threadId: ThreadId,
  messageId: MessageId,
  roleId: RoleSlug,
  roleName: Schema.String,
  /** Who wrote the text. Absent for a person's post. */
  author: Schema.optionalKey(Schema.Literals(["human", "agent"])),
  /** The role a handoff came from. */
  sourceRoleId: Schema.optionalKey(RoleSlug),
  /** The chat a handoff came from, which its commit and receipt belong to. */
  sourceThreadId: Schema.optionalKey(ThreadId),
  /** Empty when only files were sent. */
  text: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  createdAt: IsoDateTime,
  noteIds: Schema.optionalKey(Schema.Array(KnowledgeNoteId)),
  handoffId: Schema.optionalKey(RoleHandoff.fields.id),
  autoApproved: RoleHandoff.fields.autoApproved,
  commitSha: RoleHandoff.fields.commitSha,
  receiptId: RoleHandoff.fields.receiptId,
  receiptLeadId: RoleHandoff.fields.receiptLeadId,
  reply: Schema.optionalKey(Schema.String),
  /** When the answer last moved on or ended. Absent before there is one, and from older hosts. */
  replyAt: Schema.optionalKey(IsoDateTime),
  /** When the work ended, with or without an answer. Only on a completed or failed post. */
  finishedAt: Schema.optionalKey(IsoDateTime),
  status: Schema.Literals(["pending", "working", "completed", "failed", "cancelled"]),
  runId: Schema.optionalKey(RunId),
  error: Schema.optionalKey(Schema.String),
  designs: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ id: DesignSnapshotId, number: PositiveInt, title: Schema.String }),
    ),
  ),
  files: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ path: Schema.String, added: NonNegativeInt, removed: NonNegativeInt }),
    ),
  ),
  specVersion: Schema.optionalKey(PositiveInt),
  /** Handoffs the role drafted while answering. */
  suggestions: Schema.optionalKey(Schema.Array(RoleHandoff)),
});
export type StudioPost = typeof StudioPost.Type;
export const StudioRoomState = Schema.Struct({
  projectId: ProjectId,
  posts: Schema.Array(StudioPost),
  /** Pending room handoffs whose original post is outside the visible timeline. */
  pendingHandoffs: Schema.optionalKey(Schema.Array(RoleHandoff)),
});
export type StudioRoomState = typeof StudioRoomState.Type;
export class RoleError extends Schema.TaggedError<RoleError>()("RoleError", {
  message: Schema.String,
}) {}
