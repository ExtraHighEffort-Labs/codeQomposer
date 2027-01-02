import {
  type DecideRoleHandoffInput,
  type FeatureSettings,
  isNamedReviewer,
  KNOWLEDGE_INTERNAL_ROOT_ID,
  type KnowledgeNote,
  type KnowledgeNoteId,
  type ProjectId,
  type ProjectRole,
  type ProposeRoleHandoffInput,
  type RoleHandoff,
  type RoleTeam,
  type ThreadId,
} from "@t3tools/contracts";
import { mSource, msg } from "gt-i18n";

import { isShareableNote } from "./roleCards.ts";

export const HANDOFF_SUMMARY_LIMIT = 1_600;
export const HANDOFF_NOTE_LIMIT = 12;

export interface HandoffDraft {
  readonly targetRoleId: string | null;
  readonly summary: string;
  readonly commitSha: string;
  readonly receiptId: string;
  readonly noteIds: readonly KnowledgeNoteId[];
  /** The chat whose Swarm holds `receiptId`. Two boards can both have a T-1. */
  readonly receiptLeadId?: ThreadId | undefined;
  readonly designSnapshotId?: ProposeRoleHandoffInput["designSnapshotId"];
  /** Set once it is sent, so an edited version replaces the one that failed. */
  readonly draftId?: string | undefined;
}

export const EMPTY_HANDOFF_DRAFT: HandoffDraft = {
  targetRoleId: null,
  summary: "",
  commitSha: "",
  receiptId: "",
  noteIds: [],
};

/** A person's unsent changes to a pending handoff. */
export interface HandoffEdit {
  readonly summary?: string;
  /** The revision `summary` was written over. */
  readonly revision?: number;
  readonly targetRoleId?: string;
}

const revisionOf = ({ revision = 1 }: Pick<RoleHandoff, "revision">) => revision;

/** Whether the role changed this message after it first asked for an answer. */
export function isRevisedHandoff(handoff: Pick<RoleHandoff, "status" | "revision">) {
  return handoff.status === "pending" && revisionOf(handoff) > 1;
}

/**
 * The copy of a handoff to show. The room, the team and a decision's answer arrive separately, so an
 * older copy never hides a later revision, and a decision is final. Later arguments win a tie.
 */
export function latestHandoff(
  posted: RoleHandoff,
  ...others: readonly (RoleHandoff | null | undefined)[]
) {
  const version = (handoff: RoleHandoff) =>
    handoff.status === "pending" ? revisionOf(handoff) : Number.POSITIVE_INFINITY;
  return others.reduce<RoleHandoff>(
    (latest, other) => (other && version(other) >= version(latest) ? other : latest),
    posted,
  );
}

/** Whether the role revised the message under this edit. Sending it would drop that unseen. */
export function isOutdatedEdit(
  edit: HandoffEdit | undefined,
  handoff: Pick<RoleHandoff, "revision">,
) {
  return edit?.summary !== undefined && edit.revision !== revisionOf(handoff);
}

/** Starts an edit of the message shown, or keeps the edited text over a revision now seen. */
export function editHandoffMessage(
  edit: HandoffEdit | undefined,
  handoff: Pick<RoleHandoff, "summary" | "revision">,
): HandoffEdit {
  return { ...edit, summary: edit?.summary ?? handoff.summary, revision: revisionOf(handoff) };
}

/** Goes back to the role's own text. A changed recipient stays. */
export function discardHandoffMessage({ targetRoleId }: HandoffEdit = {}): HandoffEdit {
  return targetRoleId === undefined ? {} : { targetRoleId };
}

/** Answers the handoff a person was shown. The host refuses it once the role has revised that one. */
export function handoffDecision(
  shown: RoleHandoff,
  decision: DecideRoleHandoffInput["decision"],
  { summary, targetRoleId }: Pick<HandoffEdit, "summary" | "targetRoleId"> = {},
): DecideRoleHandoffInput {
  return {
    projectId: shown.projectId,
    threadId: shown.threadId,
    handoffId: shown.id,
    decision,
    ...(shown.revision !== undefined && { expectedRevision: shown.revision }),
    ...(decision === "approve" && {
      expectedSummary: shown.summary,
      expectedTargetRoleId: shown.targetRoleId,
      ...(summary !== undefined && { summary }),
      ...(targetRoleId !== undefined && targetRoleId !== shown.targetRoleId && { targetRoleId }),
    }),
  };
}

function isIncomingHandoff(handoff: RoleHandoff, threadId: ThreadId) {
  return handoff.status === "sent" && handoff.targetThreadId === threadId;
}

export function unreadHandoffs(handoffs: readonly RoleHandoff[], threadId: ThreadId) {
  return handoffs.filter((handoff) => isIncomingHandoff(handoff, threadId) && !handoff.read);
}

const newestFirst = (left: RoleHandoff, right: RoleHandoff) =>
  Date.parse(right.createdAt) - Date.parse(left.createdAt);

/**
 * Handoffs that wait for an answer, each in the place it first took. The host lists a revised one
 * first, which would move another card's buttons under the pointer.
 */
export function waitingHandoffs(handoffs: readonly RoleHandoff[]) {
  return handoffs.filter(({ status }) => status === "pending").sort(newestFirst);
}

/**
 * What a chat shows above its composer: what needs an answer, and what this view just sent. A
 * message that arrived is in the timeline instead.
 */
export function visibleHandoffs(
  handoffs: readonly RoleHandoff[],
  threadId: ThreadId,
  kept: ReadonlyMap<string, RoleHandoff>,
) {
  const current = new Map(handoffs.map((handoff) => [handoff.id, handoff]));
  return [
    ...waitingHandoffs(handoffs.filter((handoff) => handoff.threadId === threadId)),
    // An older sent message can fall off the server page while its receipt is still on screen.
    ...[...kept.values()]
      .map((handoff) => current.get(handoff.id) ?? handoff)
      .filter((handoff) => handoff.status === "sent")
      .sort(newestFirst),
  ];
}

export function pastHandoffs(handoffs: readonly RoleHandoff[], threadId: ThreadId, limit = 5) {
  return handoffs
    .filter((handoff) => handoff.threadId === threadId && handoff.status !== "pending")
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    .slice(0, limit);
}

/**
 * Who a draft goes to. Only a draft that never had a recipient takes the sole teammate. `arriving`
 * is a role just saved from the form, which the team may not list yet.
 */
export function handoffRecipient<Role extends Pick<ProjectRole, "id" | "archived">>(
  { targetRoleId }: HandoffDraft,
  roles: readonly Role[],
  sourceRoleId: string,
  arriving: string | null = null,
) {
  const targets = roles.filter((role) => role.id !== sourceRoleId && !role.archived);
  const target =
    targetRoleId === null
      ? targets.length === 1
        ? targets[0]
        : undefined
      : targets.find((role) => role.id === targetRoleId);
  const awaited = targetRoleId === arriving && !roles.some((role) => role.id === arriving);
  return { targets, target, missing: targetRoleId !== null && !target && !awaited };
}

/** The role that has to be restored before this handoff can be sent. */
export function inactiveHandoffRole(
  { sourceRoleId, targetRoleId }: Pick<RoleHandoff, "sourceRoleId" | "targetRoleId">,
  roles: ReadonlyArray<Pick<ProjectRole, "id" | "archived">>,
) {
  const active = (id: string) => roles.some((role) => role.id === id && !role.archived);
  return [sourceRoleId, targetRoleId].find((id) => !active(id)) ?? null;
}

export function handoffDraftProblems(draft: HandoffDraft) {
  const commit = draft.commitSha.trim();
  return {
    target: draft.targetRoleId === null,
    summary: draft.summary.trim() === "",
    commit: commit !== "" && !/^[a-f0-9]{7,40}$/i.test(commit),
  };
}

export function handoffProposal(
  draft: HandoffDraft,
  source: { readonly projectId: ProjectId; readonly threadId: ThreadId },
): ProposeRoleHandoffInput | null {
  if (draft.targetRoleId === null || Object.values(handoffDraftProblems(draft)).some(Boolean)) {
    return null;
  }
  const commitSha = draft.commitSha.trim();
  const receiptId = draft.receiptId.trim();
  return {
    projectId: source.projectId,
    threadId: source.threadId,
    targetRoleId: draft.targetRoleId,
    summary: draft.summary.trim(),
    ...(commitSha && { commitSha }),
    ...(receiptId && {
      receiptId,
      ...(draft.receiptLeadId && { receiptLeadId: draft.receiptLeadId }),
    }),
    ...(draft.noteIds.length > 0 && { noteIds: draft.noteIds }),
    ...(draft.designSnapshotId && { designSnapshotId: draft.designSnapshotId }),
  };
}

/**
 * Who can build this chat's design, best first: whoever last sent work here, then the Lead Dev,
 * then the rest in team order. A reviewer that can write comes last, even when it sent the work.
 * Empty unless the chat belongs to a Design role.
 */
export function designBuilders<
  Role extends Pick<
    ProjectRole,
    "id" | "slug" | "name" | "archived" | "permissionMode" | "workspaceMode"
  >,
>(
  source: Role | null,
  {
    roles,
    handoffs,
  }: { readonly roles: readonly Role[]; readonly handoffs: readonly RoleHandoff[] },
  threadId: ThreadId,
): readonly Role[] {
  if (source?.workspaceMode !== "design" || source.archived) return [];
  const able = roles.filter(
    (role) =>
      role.id !== source.id &&
      !role.archived &&
      role.permissionMode !== "read-only" &&
      role.workspaceMode !== "design",
  );
  const real = able.filter((role) => !isNamedReviewer(role));
  const builders = [...real, ...able.filter(isNamedReviewer)];
  const senders = handoffs
    .filter((handoff) => handoff.status === "sent" && handoff.targetThreadId === threadId)
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    .map(({ sourceRoleId }) => sourceRoleId);
  const first =
    senders.flatMap((id) => real.find((role) => role.id === id) ?? [])[0] ??
    real.find(({ id }) => id === "lead-dev");
  return first ? [first, ...builders.filter((role) => role !== first)] : builders;
}

/** Whether this role can build a design with a Swarm, on a host that honors the choice. */
export function canBuildWithSwarm(
  role: Pick<ProjectRole, "archived" | "permissionMode" | "workspaceMode">,
  team: Pick<RoleTeam, "designSwarm">,
  features: Pick<FeatureSettings, "swarm">,
) {
  return (
    team.designSwarm === true &&
    features.swarm &&
    role.workspaceMode === "swarm" &&
    role.permissionMode !== "read-only" &&
    !role.archived
  );
}

function handoffNoteLabel(noteId: string) {
  return (noteId.split("/").at(-1) ?? noteId).replace(/\.md$/i, "");
}

const artifactFolders = ["swarm", "designs"].map(
  (folder) => `${KNOWLEDGE_INTERNAL_ROOT_ID}/${folder}/`,
);

/** Specs and designs that the server saved to Knowledge. */
export function isArtifactNote({ id }: Pick<KnowledgeNote, "id">) {
  return artifactFolders.some((folder) => id.startsWith(folder));
}

type NoteTitle = Pick<KnowledgeNote, "id" | "title">;

function shortNoteLabel({ id, title }: NoteTitle, detail = "") {
  const name = isArtifactNote({ id }) ? `${title.split(" · ")[0] ?? title}${detail}` : title;
  // A bracket inside the name would end the reference early.
  const label = name.replace(/[[\]\r\n]+/g, " ").trim();
  if (label) return label;
  const file = handoffNoteLabel(id);
  if (!isArtifactNote({ id })) return file;
  // A design's file is named after its ID.
  return file.startsWith("design-")
    ? mSource(msg("Design"))
    : file.charAt(0).toUpperCase() + file.slice(1).replaceAll("-", " ");
}

/**
 * "Spec v1 · Shop · Inbox" is cited as "Spec v1", or "Spec v1 · Inbox" when another of `notes` has
 * the same short name. Other notes keep their whole title.
 */
export function noteReferenceLabel(note: NoteTitle, notes: readonly NoteTitle[] = []) {
  const label = shortNoteLabel(note);
  const parts = note.title.split(" · ");
  const shared = notes.some((other) => other.id !== note.id && shortNoteLabel(other) === label);
  return shared && parts.length > 1 ? shortNoteLabel(note, ` · ${parts.at(-1)}`) : label;
}

/** Keeps the `[[` references in a message in step with its linked notes. */
export function changeReferences(
  text: string,
  before: readonly NoteTitle[],
  after: readonly NoteTitle[],
) {
  const kept = new Map(after.map((note) => [note.id, noteReferenceLabel(note, after)]));
  const labels = new Set(kept.values());
  const changes = new Map<string, string | undefined>();
  for (const note of before) {
    const label = noteReferenceLabel(note, before);
    if (!labels.has(label)) changes.set(label, kept.get(note.id));
  }
  const next = text.replace(
    /([ \t]?)\[\[([^[\]\n]+)\]\]([ \t]?)/g,
    (reference, lead: string, label: string, trail: string) => {
      if (!changes.has(label)) return reference;
      const renamed = changes.get(label);
      if (renamed !== undefined) return `${lead}[[${renamed}]]${trail}`;
      return lead && trail;
    },
  );
  return next.length > HANDOFF_SUMMARY_LIMIT ? text : next;
}

/** The notes worth sending to a teammate: specs and designs first, and no role files. */
export function referenceNotes<Note extends KnowledgeNote>(notes: readonly Note[]) {
  const offered = notes.filter(
    (note) => isShareableNote(note) && !note.id.startsWith(`${KNOWLEDGE_INTERNAL_ROOT_ID}/roles/`),
  );
  const artifacts = offered
    .filter(isArtifactNote)
    .sort((left, right) => right.modifiedAt - left.modifiedAt);
  return [...artifacts, ...offered.filter((note) => !isArtifactNote(note))];
}

/** The unfinished `[[` reference the caret is in. */
export function openReference(text: string, caret: number) {
  const query = /\[\[([^[\]\n]*)$/.exec(text.slice(0, caret))?.[1];
  return query === undefined ? null : { start: caret - query.length - 2, end: caret, query };
}

/** Finishes a `[[` reference. One that would pass the limit is dropped, and its chip remains. */
export function completeReference(
  text: string,
  { start, end }: { readonly start: number; readonly end: number },
  label: string,
) {
  const [before, after] = [text.slice(0, start), text.slice(end)];
  const reference = `[[${label}]]${/^\s/.test(after) ? "" : " "}`;
  return before.length + reference.length + after.length > HANDOFF_SUMMARY_LIMIT
    ? { text: before + after, caret: start }
    : { text: before + reference + after, caret: start + reference.length };
}

/** Finishes the open reference with `note`, and tells apart notes that now share a short name. */
export function linkReference(
  text: string,
  open: { readonly start: number; readonly end: number },
  note: NoteTitle,
  notes: readonly NoteTitle[],
) {
  const linked = [...notes, note];
  const label = noteReferenceLabel(note, linked);
  const before = changeReferences(text.slice(0, open.start), notes, linked);
  const after = changeReferences(text.slice(open.end), notes, linked);
  const caret = before.length;
  const next = completeReference(before + after, { start: caret, end: caret }, label);
  return next.text.length > HANDOFF_SUMMARY_LIMIT ? completeReference(text, open, label) : next;
}

/** Adds the agent's latest reply below what is already written, cut at a line or word to fit. */
export function draftFromReply(written: string, reply: string) {
  const start = written.trimEnd();
  const lead = start ? `${start}\n\n` : "";
  const room = HANDOFF_SUMMARY_LIMIT - lead.length;
  const text = reply.trim();
  if (text.length <= room) return lead + text;
  if (room < 2) return written;
  const cut = text.slice(0, room - 1);
  const line = cut.lastIndexOf("\n");
  const word = cut.lastIndexOf(" ");
  const end = line > room / 2 ? line : word > 0 ? word : cut.length;
  return `${lead}${cut.slice(0, end).trimEnd()}…`;
}

/** A message whose handoff was saved but not confirmed as sent. */
export interface HeldRoleMessage {
  readonly input: ProposeRoleHandoffInput;
  readonly handoff: RoleHandoff;
  /** The form draft it was written in, which can replace it with an edited version. */
  readonly draftId?: string | undefined;
}

export function sameRoleMessage(left: ProposeRoleHandoffInput, right: ProposeRoleHandoffInput) {
  const key = (input: ProposeRoleHandoffInput) =>
    JSON.stringify(
      Object.entries(input)
        .filter(([, value]) => value !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    );
  return key(left) === key(right);
}

/**
 * Sends a person's message to a teammate: saves the handoff and approves it. A lost answer leaves
 * the handoff held, so sending the same message again settles that one and never adds a second.
 * Only a new version of the same draft replaces an unsent message.
 */
export async function sendRoleMessage({
  input,
  draftId,
  held,
  handoffs,
  hold,
  propose,
  decide,
}: {
  readonly input: ProposeRoleHandoffInput;
  readonly draftId?: string | undefined;
  readonly held: readonly HeldRoleMessage[];
  /** The handoffs the host lists now. */
  readonly handoffs: readonly RoleHandoff[];
  readonly hold: (held: readonly HeldRoleMessage[]) => void;
  readonly propose: (input: ProposeRoleHandoffInput) => Promise<RoleHandoff | null>;
  readonly decide: (input: DecideRoleHandoffInput) => Promise<RoleHandoff | null>;
}): Promise<RoleHandoff | null> {
  const earlier =
    held.find((message) => sameRoleMessage(message.input, input)) ??
    (draftId === undefined ? undefined : held.find((message) => message.draftId === draftId));
  const others = held.filter((message) => message !== earlier);
  let handoff: RoleHandoff | null = null;
  if (earlier) {
    const saved = handoffs.find(({ id }) => id === earlier.handoff.id) ?? earlier.handoff;
    // Its card can change the recipient or the text after this message was held.
    const unchanged =
      sameRoleMessage(earlier.input, input) &&
      saved.targetRoleId === input.targetRoleId &&
      saved.summary === input.summary;
    if (unchanged && saved.status === "sent") {
      hold(others);
      return saved;
    }
    if (saved.status === "pending") {
      if (unchanged) handoff = saved;
      else if (draftId !== undefined && earlier.draftId === draftId) {
        if (!(await decide(handoffDecision(saved, "dismiss")))) return null;
      }
    }
    if (!handoff) hold(others);
  }
  handoff ??= await propose(input);
  if (!handoff) return null;
  hold([...others, { input, handoff, draftId }]);
  const sent = await decide(handoffDecision(handoff, "approve"));
  if (sent) hold(others);
  return sent;
}
