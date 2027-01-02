import {
  type DesignSnapshotId,
  isKnowledgeDesignNoteId,
  isNamedReviewer,
  isSwarmOpen,
  type KnowledgeNoteId,
  type OrchestrationV2Run,
  type PreviewVersion,
  type ProjectId,
  type ProjectRole,
  type ProposeRoleHandoffInput,
  type RoleHandoff,
  type RunId,
  type StudioPost,
  type ThreadId,
  type TicketState,
  type VcsStatusResult,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-i18n";

import { HANDOFF_SUMMARY_LIMIT } from "./roleHandoffs.ts";
import type { ThreadCheckpointSummary } from "./threadCheckpoints.ts";

export interface CompletedFile {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

export interface CompletedDesign {
  readonly id: DesignSnapshotId;
  readonly number: number;
  readonly title?: string | undefined;
}

export interface CompletedPage extends Pick<PreviewVersion, "root" | "route" | "port"> {
  /** Null for a page on screen that was never saved. */
  readonly version: number | null;
}

/**
 * Whether the chat's Swarm is why this work is not finished: it has no tasks yet, some are still
 * open, or a person ended it early after asking for the work.
 */
export function isSwarmUnfinished(
  board: Pick<TicketState, "spec" | "tickets" | "reconciliation" | "closedAt"> | null,
  since: string,
) {
  if (board === null) return false;
  if (board.closedAt !== undefined) return Date.parse(since) < Date.parse(board.closedAt);
  // A Swarm that pauses after its spec has nothing open yet, and nothing built either.
  return board.tickets.length === 0 || isSwarmOpen(board);
}

/** What a finished piece of work left behind. */
export interface CompletedWork {
  readonly files: readonly CompletedFile[];
  /** The saved design it was built from. */
  readonly design: CompletedDesign | null;
  readonly page: CompletedPage | null;
}

type Role = Pick<
  ProjectRole,
  "id" | "slug" | "name" | "archived" | "permissionMode" | "workspaceMode"
>;

const readOnly = ({ permissionMode }: Role) => permissionMode === "read-only";

/** A shared checkout can show a reviewer's or designer's turn the files someone else changed. */
export function didFinishWork(role: Role | null, { files, design, page }: CompletedWork) {
  if (files.length === 0 && page === null) return false;
  if (role === null) return true;
  if (readOnly(role)) return false;
  return design !== null || (role.workspaceMode !== "design" && !isNamedReviewer(role));
}

/**
 * Who can check this role's work: reviewers first, then other read-only roles. A role that writes
 * in Swarm mode is left out, since any message to it can start a Swarm.
 */
export function reviewTeammates<R extends Role>(source: Role | null, roles: readonly R[]): R[] {
  if (!source || source.archived) return [];
  const others = roles.filter(
    (role) =>
      role.id !== source.id &&
      !role.archived &&
      role.workspaceMode !== "design" &&
      (readOnly(role) || role.workspaceMode === "code"),
  );
  const rank = (role: Role) => (isNamedReviewer(role) ? 0 : readOnly(role) ? 1 : 2);
  return others.sort((left, right) => rank(left) - rank(right));
}

// The agent reads this text, so it stays in English.
const REVIEW_REQUEST =
  "Review this finished work. Report concrete defects, or say plainly that it is ready. Do not edit files, commit or push.";

const quoted = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 120);

function pageLine({ version, root, route, port }: CompletedPage) {
  const place =
    port === null ? `${root}${route}`.replace(/^\//, "") : `http://localhost:${port}${route}`;
  return version === null
    ? mSource(msg`Preview: ${{ place }}`)
    : mSource(msg`Preview: Version ${{ version }}, ${{ place }}`);
}

function changesLine(
  { files }: CompletedWork,
  git: Pick<VcsStatusResult, "refName" | "hasWorkingTreeChanges"> | null,
  commitSha: string | undefined,
) {
  const branch = git?.refName ? ` on ${git.refName}` : "";
  const state = commitSha
    ? `commit ${commitSha.slice(0, 10)}${branch}`
    : git?.hasWorkingTreeChanges
      ? `not committed yet${branch}, so read the working tree`
      : `see the working tree${branch}`;
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  const size =
    files.length === 0
      ? ""
      : `. ${files.length} ${files.length === 1 ? "file" : "files"}, +${added} −${removed}`;
  return mSource(msg`Changes: ${{ changes: state + size }}`);
}

function fileLines(files: readonly CompletedFile[], room: number) {
  const lines: string[] = [];
  let left = room;
  for (const [index, { path, added, removed }] of files.entries()) {
    const line = `- ${path} (+${added} −${removed})`;
    const rest = `- and ${files.length - index} more`;
    if (line.length + 1 + (index === files.length - 1 ? 0 : rest.length + 1) > left) {
      if (rest.length + 1 <= left) lines.push(rest);
      break;
    }
    lines.push(line);
    left -= line.length + 1;
  }
  return lines;
}

/**
 * The message that asks a teammate to check finished work, with what it needs to find that work.
 *
 * It never sets `designSnapshotId`: that field makes the other role build the design, and the host
 * refuses it for a read-only one. The design goes along as its Knowledge note instead.
 */
export function reviewRequest({
  projectId,
  threadId,
  targetRoleId,
  work,
  git,
  worktreePath,
  noteIds,
}: {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly targetRoleId: string;
  readonly work: CompletedWork;
  readonly git: Pick<VcsStatusResult, "refName" | "headSha" | "hasWorkingTreeChanges"> | null;
  /** Set when the work is outside the project's own folder. */
  readonly worktreePath: string | null;
  /** The notes this project's Knowledge lists. */
  readonly noteIds: readonly KnowledgeNoteId[];
}): ProposeRoleHandoffInput {
  const { design, page, files } = work;
  // With changes still uncommitted, the last commit is the work before this.
  const commitSha =
    git && !git.hasWorkingTreeChanges && /^[a-f0-9]{40}$/i.test(git.headSha ?? "")
      ? git.headSha
      : undefined;
  const note =
    design &&
    noteIds.find((id) => isKnowledgeDesignNoteId(id) && id.endsWith(`/design-${design.id}.md`));
  const title = design?.title && quoted(design.title);
  const head = [
    REVIEW_REQUEST,
    "",
    ...(design
      ? [`Design: D${design.number}${title && title !== `D${design.number}` ? ` “${title}”` : ""}`]
      : []),
    ...(page ? [pageLine(page)] : []),
    ...(worktreePath ? [`Folder: ${worktreePath}`] : []),
    changesLine(work, git, commitSha),
  ]
    .join("\n")
    .slice(0, HANDOFF_SUMMARY_LIMIT);
  return {
    projectId,
    threadId,
    targetRoleId,
    summary: [head, ...fileLines(files, HANDOFF_SUMMARY_LIMIT - head.length)].join("\n"),
    ...(commitSha && { commitSha }),
    ...(note && { noteIds: [note] }),
  };
}

/**
 * Reviews of this work that were sent or still wait for the person, newest first. `since` is when
 * the work was asked for, so a review of an earlier version doesn't count.
 */
export function completionReviews(
  handoffs: readonly RoleHandoff[],
  threadId: ThreadId,
  since: string,
  reviewers: readonly Pick<ProjectRole, "id">[],
) {
  const requestTime = (handoff: RoleHandoff) => Date.parse(handoff.updatedAt ?? handoff.createdAt);
  return handoffs
    .filter(
      (handoff) =>
        handoff.threadId === threadId &&
        handoff.status !== "dismissed" &&
        handoff.designSnapshotId === undefined &&
        requestTime(handoff) >= Date.parse(since) &&
        reviewers.some((role) => role.id === handoff.targetRoleId) &&
        (handoff.origin === "agent" || handoff.summary.startsWith(REVIEW_REQUEST)),
    )
    .sort((a, b) => requestTime(b) - requestTime(a));
}

const ENDED: ReadonlySet<OrchestrationV2Run["status"] | StudioPost["status"]> = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
]);

/** Whether a turn or a Team Chat post ended without changes, so the work before it still stands. */
export const leavesWorkCurrent = (
  status: OrchestrationV2Run["status"] | StudioPost["status"],
  files: readonly unknown[],
  page: PreviewVersion | null,
) => ENDED.has(status) && files.length === 0 && page === null;

export interface FinishedWork extends CompletedWork {
  readonly page: PreviewVersion | null;
  readonly runId: RunId;
  /** When the work was asked for. */
  readonly since: string;
}

/**
 * The chat's newest work, or null while it is unfinished or stopped early. A later turn that only
 * answered a question leaves it current, because the branch still holds it.
 *
 * Only the turn that starts a build names its design. The Lead's later turns, such as one a worker's
 * report starts, belong to the same build until another build, design or Swarm begins.
 */
export function finishedWork({
  runs,
  checkpoints,
  pages,
  designs,
  swarmRunId,
}: {
  readonly runs: readonly Pick<
    OrchestrationV2Run,
    "id" | "ordinal" | "status" | "requestedAt" | "design"
  >[];
  readonly checkpoints: readonly Pick<ThreadCheckpointSummary, "runId" | "status" | "files">[];
  /** The page each turn saved. */
  readonly pages: ReadonlyMap<string, PreviewVersion> | null;
  readonly designs: readonly {
    readonly id: DesignSnapshotId;
    readonly number: number;
    readonly name?: string | undefined;
  }[];
  /** The turn that started the chat's Swarm. */
  readonly swarmRunId?: RunId | undefined;
}): FinishedWork | null {
  const newest = runs
    .filter(({ status }) => status !== "rolled_back" && status !== "queued")
    .sort((a, b) => b.ordinal - a.ordinal);
  for (const [index, run] of newest.entries()) {
    const saved = pages?.get(run.id);
    const page = saved && saved.source === undefined ? saved : null;
    const files =
      checkpoints.find(({ runId, status }) => runId === run.id && status === "ready")?.files ?? [];
    const origin = newest
      .slice(index)
      .find((earlier) => earlier.design !== undefined || earlier.id === swarmRunId)?.design;
    const reference = origin?.mode === "code" ? origin.referenceSnapshotId : null;
    const design = designs.find(({ id }) => id === reference);
    if (leavesWorkCurrent(run.status, files, page)) continue;
    if (run.status !== "completed") return null;
    return {
      runId: run.id,
      since: DateTime.formatIso(run.requestedAt),
      files: files.map(({ path, additions, deletions }) => ({
        path,
        added: additions,
        removed: deletions,
      })),
      design: design ? { id: design.id, number: design.number, title: design.name } : null,
      page,
    };
  }
  return null;
}
