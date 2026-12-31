import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { DesignSnapshotId } from "./design.ts";
import type { ServerSettings } from "./settings.ts";

const rootIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const KnowledgeRootId = Schema.String.check(Schema.isPattern(rootIdPattern));
export type KnowledgeRootId = typeof KnowledgeRootId.Type;

export const validKnowledgeSegment = (part: string) =>
  part.length > 0 &&
  part.length <= 255 &&
  !part.startsWith(".") &&
  part.trim() === part &&
  !part.endsWith(".") &&
  !/[\p{Cc}<>:"/\\|?*~]/u.test(part) &&
  !/^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(part);

// IDs are portable between clients. Filesystem access still requires a fresh server-side scope check.
export const KnowledgeNoteId = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter((value) => {
    const [root, ...parts] = value.split("/");
    return (
      rootIdPattern.test(root ?? "") &&
      parts.length > 0 &&
      parts.every(validKnowledgeSegment) &&
      /^.+\.md$/i.test(parts.at(-1) ?? "")
    );
  }),
);
export type KnowledgeNoteId = typeof KnowledgeNoteId.Type;

export const KnowledgeFolder = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter((folder) => folder === "." || folder.split("/").every(validKnowledgeSegment)),
);
export type KnowledgeFolder = typeof KnowledgeFolder.Type;
export const KnowledgeRoot = Schema.Struct({
  id: KnowledgeRootId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
});
export type KnowledgeRoot = typeof KnowledgeRoot.Type;
export const KnowledgeMapping = Schema.Struct({
  rootId: KnowledgeRootId,
  folder: KnowledgeFolder,
  writable: Schema.Boolean,
});
export type KnowledgeMapping = typeof KnowledgeMapping.Type;
export const KnowledgePolicy = Schema.Literals(["strict", "balanced", "auto"]);
export type KnowledgePolicy = typeof KnowledgePolicy.Type;
const budget = Schema.Int.check(Schema.isBetween({ minimum: 300, maximum: 2000 }));
export const KnowledgeProject = Schema.Struct({
  internal: Schema.optionalKey(Schema.Boolean),
  mappings: Schema.Array(KnowledgeMapping).check(Schema.isMaxLength(32)),
  pins: Schema.Array(KnowledgeNoteId).check(Schema.isMaxLength(32)),
  policy: KnowledgePolicy,
  budget,
});
export type KnowledgeProject = typeof KnowledgeProject.Type;
export const KNOWLEDGE_INTERNAL_ROOT_ID = "cq-internal";
export const knowledgeRoleNoteId = (roleId: string) =>
  `${KNOWLEDGE_INTERNAL_ROOT_ID}/roles/${roleId}.md`;
/** A role ID has no dot, so this never collides with another role's instructions. */
export const knowledgeRoleMemoryNoteId = (roleId: string) =>
  `${KNOWLEDGE_INTERNAL_ROOT_ID}/roles/${roleId}.memory.md`;
/** Copies of saved designs, which only the server writes. Other notes under `designs/` stay ordinary. */
export const isKnowledgeDesignNoteId = (id: string) =>
  /^cq-internal\/designs\/[0-9a-f]{12}\/design-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.md$/i.test(
    id,
  );
export const DEFAULT_KNOWLEDGE_PROJECT: KnowledgeProject = {
  mappings: [],
  pins: [],
  policy: "balanced",
  budget: 600,
  internal: true,
};

// A legacy read-only project must not acquire a writable destination on upgrade.
export function internalKnowledgeEnabled(project?: KnowledgeProject) {
  return (
    project?.internal ??
    (!project?.mappings.length || project.mappings.some((entry) => entry.writable))
  );
}

type KnowledgeSettings = Pick<
  ServerSettings,
  "knowledgeRoots" | "projectSettingsOverrides" | "knowledgeLinkedRootIds"
>;
function linked(settings: KnowledgeSettings, id: string) {
  return (
    id !== KNOWLEDGE_INTERNAL_ROOT_ID &&
    (settings.knowledgeRoots?.some((root) => root.id === id) ||
      settings.knowledgeLinkedRootIds?.includes(id) === true)
  );
}

export function hasKnowledgeMapping(settings: KnowledgeSettings, projectId: ProjectId): boolean {
  const project = settings.projectSettingsOverrides[projectId]?.knowledge;
  return (
    internalKnowledgeEnabled(project) ||
    !!project?.mappings.some(({ rootId }) => linked(settings, rootId))
  );
}

export function hasKnowledgeWriteMapping(settings: KnowledgeSettings, projectId: ProjectId) {
  const project = settings.projectSettingsOverrides[projectId]?.knowledge;
  const destination = project?.mappings.find((entry) => entry.writable);
  return destination ? linked(settings, destination.rootId) : internalKnowledgeEnabled(project);
}

export function knowledgeCitation(id: KnowledgeNoteId) {
  return "[[" + id.split("/").at(-1)!.replace(/\.md$/i, "") + "]]";
}

export const KnowledgeSelection = Schema.Struct({
  include: Schema.Array(KnowledgeNoteId).check(Schema.isMaxLength(64)),
  /**
   * Set only by older clients that list automatic notes after the manual ones. Their list is exact.
   * Without it every entry is a manual attachment and automatic matches are added.
   */
  explicitCount: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 64 })),
  ),
  exclude: Schema.Array(KnowledgeNoteId).check(Schema.isMaxLength(128)),
});
export type KnowledgeSelection = typeof KnowledgeSelection.Type;

export const KnowledgeNote = Schema.Struct({
  id: KnowledgeNoteId,
  title: Schema.String,
  summary: Schema.String,
  links: Schema.Array(Schema.String),
  modifiedAt: Schema.Finite,
  pinned: Schema.Boolean,
  /** The project has a role card that owns this note. */
  roleGuidance: Schema.optionalKey(Schema.Literal(true)),
  /** The ID of the role whose working memory this is. */
  roleMemory: Schema.optionalKey(Schema.String),
  /** Present only on Spec snapshots that the server wrote to the internal vault. */
  swarmThreadId: Schema.optionalKey(ThreadId),
  swarmSpecVersion: Schema.optionalKey(NonNegativeInt),
  /** Present only on saved designs that the server wrote to the internal vault. */
  design: Schema.optionalKey(
    Schema.Struct({
      threadId: ThreadId,
      snapshotId: DesignSnapshotId,
      /** D2 is 2. */
      number: PositiveInt,
      approved: Schema.Boolean,
    }),
  ),
});
export type KnowledgeNote = typeof KnowledgeNote.Type;
export const KnowledgeMatch = Schema.Struct({
  note: KnowledgeNote,
  snippet: Schema.String,
  /** Hash of the full note the snippet came from. Matches KnowledgeDocument.revision. */
  revision: Schema.optionalKey(Schema.String),
});
export type KnowledgeMatch = typeof KnowledgeMatch.Type;
export const KnowledgeDocument = Schema.Struct({
  note: KnowledgeNote,
  content: Schema.String,
  revision: Schema.String,
});
export type KnowledgeDocument = typeof KnowledgeDocument.Type;

const roleId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export const KnowledgeCitationRecord = Schema.Struct({
  noteId: KnowledgeNoteId,
  title: Schema.String,
  revision: Schema.String,
  citation: Schema.String,
  via: Schema.Literals(["pinned", "auto", "explicit", "tool"]),
  snippet: Schema.optionalKey(Schema.String),
});
export type KnowledgeCitationRecord = typeof KnowledgeCitationRecord.Type;
/** What one run received. Notes and tokens already in the session are not counted again. */
export const KnowledgeTurnReceipt = Schema.Struct({
  runId: RunId,
  notes: Schema.Array(KnowledgeCitationRecord),
  mapTokens: NonNegativeInt,
  deliveredTokens: NonNegativeInt,
  roleId: Schema.optionalKey(roleId),
});
export type KnowledgeTurnReceipt = typeof KnowledgeTurnReceipt.Type;

const receiptId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const receipt = {
  id: receiptId,
  projectId: ProjectId,
  threadId: ThreadId,
  noteId: KnowledgeNoteId,
  title: Schema.String,
  status: Schema.Literals(["pending", "applied", "dismissed", "undone"]),
  createdAt: IsoDateTime,
};
export const KnowledgeReceipt = Schema.Struct({
  ...receipt,
  before: Schema.NullOr(Schema.String),
  after: Schema.String,
});
export type KnowledgeReceipt = typeof KnowledgeReceipt.Type;
export const KnowledgeReceiptInfo = Schema.Struct({
  ...receipt,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type KnowledgeReceiptInfo = typeof KnowledgeReceiptInfo.Type;
const captureScopeKey = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
export const KNOWLEDGE_NOTE_PAGE_SIZE = 300;
/** The longest note this app writes or copies. Longer ones from another editor are read-only. */
export const KNOWLEDGE_MAX_NOTE_BYTES = 256_000;
const KnowledgeLinkTarget = Schema.Struct({
  id: KnowledgeNote.fields.id,
  title: KnowledgeNote.fields.title,
  swarmThreadId: KnowledgeNote.fields.swarmThreadId,
  swarmSpecVersion: KnowledgeNote.fields.swarmSpecVersion,
  design: KnowledgeNote.fields.design,
});
export const KnowledgeState = Schema.Struct({
  connected: Schema.Boolean,
  captureTarget: Schema.optionalKey(
    Schema.Struct({ rootId: KnowledgeRootId, folder: KnowledgeFolder, scopeKey: captureScopeKey }),
  ),
  policy: KnowledgePolicy,
  budget,
  mapTokens: NonNegativeInt,
  notes: Schema.Array(KnowledgeNote),
  /** Only link identities beyond the note browser page, from the same project snapshot. */
  moreLinkTargets: Schema.optionalKey(Schema.Array(KnowledgeLinkTarget)),
  receipts: Schema.Array(KnowledgeReceiptInfo),
  turnReceipts: Schema.optionalKey(Schema.Array(KnowledgeTurnReceipt)),
  warnings: Schema.Array(Schema.String),
});
export type KnowledgeState = typeof KnowledgeState.Type;
export const KnowledgeLookup = Schema.Struct({
  map: Schema.String,
  mapTokens: NonNegativeInt,
  pins: Schema.Array(KnowledgeMatch),
  matches: Schema.Array(KnowledgeMatch),
});
export type KnowledgeLookup = typeof KnowledgeLookup.Type;

export class KnowledgeError extends Schema.TaggedError<KnowledgeError>()("KnowledgeError", {
  message: Schema.String,
}) {}

export const KnowledgeSubscribeInput = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
  receiptRunIds: Schema.optionalKey(Schema.Array(RunId).check(Schema.isMaxLength(64))),
  includeLinkTargets: Schema.optionalKey(Schema.Boolean),
});
export type KnowledgeSubscribeInput = typeof KnowledgeSubscribeInput.Type;
export const KnowledgeLookupInput = Schema.Struct({
  projectId: ProjectId,
  query: Schema.String.check(Schema.isMaxLength(32_000)),
  mode: Schema.optionalKey(Schema.Literal("picker")),
  selection: Schema.optionalKey(KnowledgeSelection),
  roleId: Schema.optionalKey(roleId),
});
export type KnowledgeLookupInput = typeof KnowledgeLookupInput.Type;
export const KnowledgeReadInput = Schema.Struct({ projectId: ProjectId, noteId: KnowledgeNoteId });
export type KnowledgeReadInput = typeof KnowledgeReadInput.Type;
export const KnowledgeReceiptInput = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  id: receiptId,
});
export type KnowledgeReceiptInput = typeof KnowledgeReceiptInput.Type;
export const KnowledgeWriteInput = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  content: Schema.String.check(Schema.isMaxLength(256_000)),
  captureScopeKey: Schema.optionalKey(captureScopeKey),
  noteId: Schema.optionalKey(KnowledgeNoteId),
  revision: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
}).check(
  Schema.makeFilter(
    (input) => (input.noteId === undefined) === (input.captureScopeKey !== undefined),
  ),
);
export type KnowledgeWriteInput = typeof KnowledgeWriteInput.Type;
export const KnowledgeDecisionInput = Schema.Struct({
  ...KnowledgeReceiptInput.fields,
  action: Schema.Literals(["approve", "dismiss", "undo"]),
});
export type KnowledgeDecisionInput = typeof KnowledgeDecisionInput.Type;

export const KnowledgeBrowseInput = Schema.Struct({ rootId: KnowledgeRootId });
export type KnowledgeBrowseInput = typeof KnowledgeBrowseInput.Type;
export const KnowledgeBrowseResult = Schema.Struct({
  folders: Schema.Array(Schema.String),
  notes: Schema.Array(Schema.String),
  truncated: Schema.Boolean,
});
export type KnowledgeBrowseResult = typeof KnowledgeBrowseResult.Type;
export const KnowledgeImportInput = Schema.Struct({
  projectId: ProjectId,
  source: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
});
export type KnowledgeImportInput = typeof KnowledgeImportInput.Type;
export const KnowledgeImportResult = Schema.Struct({
  imported: NonNegativeInt,
  skipped: NonNegativeInt,
  truncated: Schema.Boolean,
});
export type KnowledgeImportResult = typeof KnowledgeImportResult.Type;
