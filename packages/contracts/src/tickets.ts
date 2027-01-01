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
/** Tasks on one board, cancelled ones included, so one ticket_reconcile can always list them all. */
export const TICKET_LIMIT = 200;
/** Numbers continue across a chat's Swarms, so they can pass TICKET_LIMIT. */
export const TicketId = Schema.String.check(Schema.isPattern(/^T-[1-9][0-9]{0,8}$/));
export type TicketId = typeof TicketId.Type;
const shortText = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const message = TrimmedNonEmptyString.check(Schema.isMaxLength(8000));
const content = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64000));
const dependencies = Schema.Array(TicketId).check(Schema.isMaxLength(24));
const mode = Schema.Literals(["code", "design"]);
const isolation = Schema.Literals(["worktree", "shared"]);
const task = TrimmedNonEmptyString.check(Schema.isMaxLength(16000));
const checklist = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(1000))).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(32),
);
const scope = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(400)))
  .check(Schema.isMaxLength(24))
  .annotate({ description: "Repo-relative files or folders this task may edit." });
export const TicketPlan = Schema.Struct({
  title: shortText,
  task,
  checklist,
  dependsOn: Schema.optionalKey(dependencies),
  mode: Schema.optionalKey(mode),
  isolation: Schema.optionalKey(isolation),
  target: Schema.optionalKey(OrchestratorMcpTarget),
  scope: Schema.optionalKey(scope),
});
export type TicketPlan = typeof TicketPlan.Type;
/** Omitted fields stay as they are. A null target returns to the Lead's provider and model. */
export const TicketEdit = Schema.Struct({
  title: Schema.optionalKey(shortText),
  task: Schema.optionalKey(task),
  checklist: Schema.optionalKey(checklist),
  dependsOn: Schema.optionalKey(dependencies),
  mode: Schema.optionalKey(mode),
  isolation: Schema.optionalKey(isolation),
  target: Schema.optionalKey(Schema.NullOr(OrchestratorMcpTarget)).annotateKey({
    advertiseNull: true,
  }),
  scope: Schema.optionalKey(scope),
});
export type TicketEdit = typeof TicketEdit.Type;

export const TicketStatus = Schema.Literals([
  "queued",
  "working",
  "talking_to_lead",
  "reviewing",
  "verified",
  "blocked",
  "cancelled",
]);
export type TicketStatus = typeof TicketStatus.Type;

export const TicketReviewVerdict = Schema.Literals(["pass", "changes_requested", "inconclusive"]);
export type TicketReviewVerdict = typeof TicketReviewVerdict.Type;
/**
 * One read-only pass, which counts only for this submission, commit and spec version. No verdict
 * means it is still running.
 */
export const TicketReview = Schema.Struct({
  threadId: ThreadId,
  taskId: NodeId,
  submittedRunId: RunId,
  headSha: Schema.String,
  specVersion: PositiveInt,
  requestedAt: IsoDateTime,
  model: Schema.optionalKey(Schema.String),
  /** The Agent Team role that reviewed, named as it was then. */
  role: Schema.optionalKey(Schema.Struct({ id: Schema.String, name: Schema.String })),
  verdict: Schema.optionalKey(TicketReviewVerdict),
  summary: Schema.optionalKey(Schema.String),
  completedAt: Schema.optionalKey(IsoDateTime),
});
export type TicketReview = typeof TicketReview.Type;
const checkFields = {
  itemId: Schema.String,
  command: Schema.String,
  outputTail: Schema.String,
};

const TicketCheck = Schema.Union([
  Schema.Struct({ ...checkFields, exitCode: Schema.Int }),
  Schema.Struct({ ...checkFields, exitCode: Schema.Null, confirmedBy: Schema.Literal("claude") }),
]);

export function isPassingTicketCheck(check: typeof TicketCheck.Type) {
  return check.exitCode === 0 || (check.exitCode === null && check.confirmedBy === "claude");
}

/** What the server confirmed itself on the integrated commit. */
export const TicketVerification = Schema.Struct({
  headSha: Schema.String,
  submittedRunId: RunId,
  verifiedAt: IsoDateTime,
  checks: Schema.Array(TicketCheck),
  waiverReason: Schema.optionalKey(Schema.String),
  files: Schema.Array(Schema.String),
  review: Schema.optionalKey(TicketReview),
});
export type TicketVerification = typeof TicketVerification.Type;
/** A dry-run merge of the submitted commit into the Lead checkout. The check itself writes nothing. */
export const TicketIntegration = Schema.Struct({
  checkedAt: IsoDateTime,
  headSha: Schema.String,
  leadSha: Schema.String,
  conflicts: Schema.Array(Schema.String),
  outsideScope: Schema.Array(Schema.String),
  overlaps: Schema.Array(Schema.Struct({ ticketId: TicketId, files: Schema.Array(Schema.String) })),
  omitted: Schema.optionalKey(NonNegativeInt),
  /** The worker's tests, lint and type checks the server saw finish on `headSha`, failures first. */
  checks: Schema.optionalKey(
    Schema.Array(Schema.Struct({ command: Schema.String, passed: Schema.Boolean })),
  ),
  /** A Lead commit that holds `headSha`, once a person merged it or found it there. */
  mergedSha: Schema.optionalKey(Schema.String),
});
export type TicketIntegration = typeof TicketIntegration.Type;
/**
 * A change the bound child has to act on. `review` marks work that was already submitted or
 * verified. It stays unsent while dispatch is paused or a dependency is unsettled.
 */
export const TicketRework = Schema.Struct({
  specVersion: PositiveInt,
  reason: Schema.String,
  review: Schema.Boolean,
  sent: Schema.Boolean,
  /** The rejected review behind this change, so a repeated completion is not routed twice. */
  reviewTaskId: Schema.optionalKey(NodeId),
});
export type TicketRework = typeof TicketRework.Type;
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
  /** Lead HEAD before first delegation. Submission and merge checks can move independently. */
  reviewBaseSha: Schema.optionalKey(Schema.String),
  fixes: NonNegativeInt,
  taskId: Schema.optionalKey(NodeId),
  childThreadId: Schema.optionalKey(ThreadId),
  worktree: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  submittedRunId: Schema.optionalKey(RunId),
  submittedAt: Schema.optionalKey(IsoDateTime),
  evidence: Schema.optionalKey(Schema.String),
  issue: Schema.optionalKey(Schema.String),
  /** Counts edits to the plan fields. Absent means 1. */
  planVersion: Schema.optionalKey(PositiveInt),
  verification: Schema.optionalKey(TicketVerification),
  /** Absent on boards verified before receipts existed. `specVersion` holds it there. */
  verifiedSpecVersion: Schema.optionalKey(PositiveInt),
  unaffectedAtSpecVersion: Schema.optionalKey(PositiveInt),
  unaffectedReason: Schema.optionalKey(Schema.String),
  rework: Schema.optionalKey(TicketRework),
  review: Schema.optionalKey(TicketReview),
  reviewIssue: Schema.optionalKey(Schema.Literals(["commit", "unavailable"])),
  integration: Schema.optionalKey(TicketIntegration),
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
/**
 * The independent reviewer every submission needs. A role brings its saved model and instructions,
 * read again for each review. A target replaces that model. Without either it uses the Lead's model.
 */
export const TicketReviewer = Schema.Struct({
  roleId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(48))),
  target: Schema.optionalKey(OrchestratorMcpTarget),
});
export type TicketReviewer = typeof TicketReviewer.Type;
/**
 * What the board says about one saved walkthrough. Its text and patches stay out of the board,
 * which every client receives on each change. Without `ticketId` it covers the whole Swarm.
 */
export const TicketWalkthroughEntry = Schema.Struct({
  ticketId: Schema.optionalKey(TicketId),
  specVersion: PositiveInt,
  generatedAt: IsoDateTime,
  /** The spec or a covered result changed later. The saved walkthrough still describes the old one. */
  stale: Schema.Boolean,
});
export type TicketWalkthroughEntry = typeof TicketWalkthroughEntry.Type;
export const TicketState = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  /** The run that started this Swarm. A later Swarm in the same chat has another one. */
  runId: RunId,
  /** Keeps counting when a new Swarm replaces a finished one in the same chat. */
  revision: NonNegativeInt,
  /** The chat's last spec version before this Swarm. Its first spec is one higher. */
  previousSpecVersion: Schema.optionalKey(PositiveInt),
  /** The chat's last task number before this Swarm. Its first task is one higher. */
  previousTicketNumber: Schema.optionalKey(PositiveInt),
  autoDispatch: Schema.Boolean,
  paused: Schema.Boolean,
  spec: Schema.NullOr(TicketSpec),
  tickets: Schema.Array(TicketRecord),
  messages: Schema.Array(TicketMessage),
  /** Older messages the store keeps outside the board. `ticket_read` pages through all of them. */
  archivedMessages: Schema.optionalKey(NonNegativeInt),
  /** Set from a spec edit until every task is settled. Rapid edits keep the first `fromVersion`. */
  reconciliation: Schema.optionalKey(Schema.Struct({ fromVersion: PositiveInt })),
  reviewer: Schema.optionalKey(TicketReviewer),
  /** A person set the reviewer or turned it off, so the team's default no longer applies here. */
  reviewerChosen: Schema.optionalKey(Schema.Literal(true)),
  /** One for the whole Swarm and one per task for the tasks opened most recently. */
  walkthroughs: Schema.optionalKey(Schema.Array(TicketWalkthroughEntry)),
  /** Other chats a person let edit the spec while this is the project's shared board. */
  specWriters: Schema.optionalKey(Schema.Array(ThreadId)),
  /** Set once a person ended this Swarm early. Nothing on the board changes after that. */
  closedAt: Schema.optionalKey(IsoDateTime),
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
  action("ticket_verify", {
    ticketId,
    specVersion: PositiveInt,
    checkIds: Schema.optionalKey(
      Schema.Array(TrimmedNonEmptyString).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
    ),
    waiverReason: Schema.optionalKey(message),
    evidence: Schema.optionalKey(message),
  }),
  action("ticket_update", { ticketId, action: Schema.Literals(["fix", "block"]), message }),
  action("ticket_progress", {
    specVersion: PositiveInt,
    completed: Schema.Array(NonNegativeInt).check(Schema.isMaxLength(32)),
    message: Schema.optionalKey(message),
  }),
  action("ticket_message_lead", { message }),
  action("ticket_submit_for_review", { specVersion: PositiveInt, summary: message }),
  action("ticket_edit", {
    ticketId,
    planVersion: Schema.optionalKey(PositiveInt),
    ...TicketEdit.fields,
  }),
  action("ticket_cancel", { ticketId, reason: Schema.optionalKey(message) }),
  action("ticket_reconcile", {
    specVersion: PositiveInt,
    tickets: Schema.Array(
      Schema.Struct({
        ticketId,
        affected: Schema.Boolean,
        reason: shortText,
        edit: Schema.optionalKey(TicketEdit),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(TICKET_LIMIT)),
  }),
  action("ticket_review", {
    ticketId,
    specVersion: PositiveInt,
    target: Schema.optionalKey(OrchestratorMcpTarget),
  }),
]);
export type TicketAction = typeof TicketAction.Type;

/** Characters in one `ticket_read` page. */
export const TICKET_READ_LIMIT = 12_000;
export const TicketReadInput = Schema.Struct({
  view: Schema.Literals(["tasks", "spec", "diff", "messages", "checks", "changes"]),
  ticketId: Schema.optionalKey(ticketId),
  version: Schema.optionalKey(PositiveInt),
  offset: Schema.optionalKey(NonNegativeInt),
});
export type TicketReadInput = typeof TicketReadInput.Type;
/** One page of text. `next` is the offset of the following page. */
export const TicketReadResult = Schema.Struct({
  view: TicketReadInput.fields.view,
  specVersion: PositiveInt,
  text: Schema.String,
  offset: NonNegativeInt,
  total: NonNegativeInt,
  next: Schema.optionalKey(NonNegativeInt),
});
export type TicketReadResult = typeof TicketReadResult.Type;

const threadId = ThreadId;
export const TicketSubscribeInput = Schema.Struct({ threadId });
export type TicketSubscribeInput = typeof TicketSubscribeInput.Type;
export const TicketEditInput = Schema.Struct({ threadId, expectedVersion, content });
export type TicketEditInput = typeof TicketEditInput.Type;
export const TicketResumeInput = Schema.Struct({ threadId, expectedVersion });
export type TicketResumeInput = typeof TicketResumeInput.Type;
export const TicketSteerInput = Schema.Struct({ threadId, ticketId, message });
export type TicketSteerInput = typeof TicketSteerInput.Type;
export const TicketTaskEditInput = Schema.Struct({
  threadId,
  ticketId,
  planVersion: PositiveInt,
  edit: TicketEdit,
});
export type TicketTaskEditInput = typeof TicketTaskEditInput.Type;
export const TicketTaskCancelInput = Schema.Struct({
  threadId,
  ticketId,
  planVersion: PositiveInt,
});
export type TicketTaskCancelInput = typeof TicketTaskCancelInput.Type;
/** `runId` is the Swarm on screen, so a late request never closes the chat's next one. */
export const TicketCloseInput = Schema.Struct({ threadId, runId: RunId });
export type TicketCloseInput = typeof TicketCloseInput.Type;
/** Both commits are the ones on screen. A different one on disk stops the merge. */
export const TicketIntegrateInput = Schema.Struct({
  threadId,
  ticketId,
  expectedVersion,
  headSha: Schema.String,
  leadSha: Schema.String,
});
export type TicketIntegrateInput = typeof TicketIntegrateInput.Type;
export const TicketReviewerInput = Schema.Struct({
  threadId,
  reviewer: Schema.NullOr(TicketReviewer),
});
export type TicketReviewerInput = typeof TicketReviewerInput.Type;
export const TicketBoardsInput = Schema.Struct({ projectId: ProjectId });
export type TicketBoardsInput = typeof TicketBoardsInput.Type;
export const TicketBoardSummary = Schema.Struct({
  /** The Lead's chat, which identifies the board. */
  threadId: ThreadId,
  title: Schema.String,
  /** False while the Lead's chat is archived or gone. The board itself is kept. */
  available: Schema.Boolean,
  open: Schema.Boolean,
  specVersion: Schema.NullOr(PositiveInt),
  createdAt: IsoDateTime,
});
export type TicketBoardSummary = typeof TicketBoardSummary.Type;
/** Every Swarm in a project, newest first. `current` is the one its chats and roles share. */
export const TicketBoards = Schema.Struct({
  projectId: ProjectId,
  current: Schema.NullOr(ThreadId),
  boards: Schema.Array(TicketBoardSummary),
});
export type TicketBoards = typeof TicketBoards.Type;
/** `expectedCurrent` is the shared board on screen, so two people cannot replace it blindly. */
export const TicketShareInput = Schema.Struct({
  projectId: ProjectId,
  threadId,
  expectedCurrent: Schema.NullOr(ThreadId),
});
export type TicketShareInput = typeof TicketShareInput.Type;
export const TicketSpecAccessInput = Schema.Struct({
  threadId,
  writerThreadId: ThreadId,
  allowed: Schema.Boolean,
});
export type TicketSpecAccessInput = typeof TicketSpecAccessInput.Type;
/** Gives the board another Lead before any worker has started. */
export const TicketTransferInput = Schema.Struct({
  threadId,
  toThreadId: ThreadId,
  expectedRevision: NonNegativeInt,
});
export type TicketTransferInput = typeof TicketTransferInput.Type;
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

/** `expectedVersion` is the spec version on screen. `refresh` replaces a stale copy only. */
export const TicketWalkthroughInput = Schema.Struct({
  threadId,
  ticketId: Schema.optionalKey(ticketId),
  expectedVersion,
  refresh: Schema.optionalKey(Schema.Boolean),
});
export type TicketWalkthroughInput = typeof TicketWalkthroughInput.Type;

const TicketWalkthroughHunk = Schema.Struct({
  /** Unique within the walkthrough. */
  id: Schema.String,
  oldStart: NonNegativeInt,
  oldLines: NonNegativeInt,
  newStart: NonNegativeInt,
  newLines: NonNegativeInt,
  /** The `@@` line and its lines. Absent when the walkthrough had no room for them. */
  patch: Schema.optionalKey(Schema.String),
});

/** Records of `threadId`, which is a worker's thread or the Lead's. */
export const TicketWalkthroughSnapshot = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("design"),
    threadId: ThreadId,
    snapshotId: Schema.String,
    /** Both are absent when the snapshot has no saved pictures. D2 is 2. */
    number: Schema.optionalKey(PositiveInt),
    previewVersionId: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("preview"),
    threadId: ThreadId,
    previewVersionId: Schema.String,
    version: PositiveInt,
    route: Schema.String,
  }),
]);
export type TicketWalkthroughSnapshot = typeof TicketWalkthroughSnapshot.Type;

/** One verified task's evidence. Hunks compare `baseSha` with the verified commit `headSha`. */
export const TicketWalkthroughTask = Schema.Struct({
  ticketId: TicketId,
  title: Schema.String,
  /** Written by the worker and the Lead, not confirmed by the server. */
  summary: Schema.optionalKey(Schema.String),
  evidence: Schema.optionalKey(Schema.String),
  headSha: Schema.optionalKey(Schema.String),
  baseSha: Schema.optionalKey(Schema.String),
  checks: TicketVerification.fields.checks,
  waiverReason: Schema.optionalKey(Schema.String),
  /** The reviewer's thread, when an independent review passed on `headSha`. */
  reviewThreadId: Schema.optionalKey(ThreadId),
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      additions: NonNegativeInt,
      deletions: NonNegativeInt,
      hunks: Schema.Array(TicketWalkthroughHunk),
      /** Why hunks are missing. */
      note: Schema.optionalKey(Schema.String),
    }),
  ),
  snapshots: Schema.Array(TicketWalkthroughSnapshot),
  gaps: Schema.Array(Schema.String),
});
export type TicketWalkthroughTask = typeof TicketWalkthroughTask.Type;

export const TicketWalkthroughStep = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["requirement", "criterion"]),
  /** The requirement or criterion in its own words. */
  title: Schema.String,
  why: Schema.String,
  /** The spec heading and 1-based spec line of a requirement. */
  section: Schema.optionalKey(Schema.String),
  line: Schema.optionalKey(PositiveInt),
  /**
   * How the targets were found. `named`: the text names the file or code. `criterion`: a task has
   * the same words as a criterion. `similar`: key words match one task or its new
   * lines better than any other. `task`: only the whole task is known. `none`: no recorded link.
   */
  link: Schema.Literals(["named", "criterion", "similar", "task", "none"]),
  ticketIds: Schema.Array(TicketId),
  /** Places in the walkthrough's tasks. Without `hunkId` it is the whole file. */
  targets: Schema.Array(
    Schema.Struct({
      ticketId: TicketId,
      path: Schema.String,
      hunkId: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type TicketWalkthroughStep = typeof TicketWalkthroughStep.Type;

/** Built from stored records and Git without a model, only when someone asks for it. */
export const TicketWalkthrough = Schema.Struct({
  threadId,
  runId: RunId,
  ...TicketWalkthroughEntry.fields,
  steps: Schema.Array(TicketWalkthroughStep),
  tasks: Schema.Array(TicketWalkthroughTask),
  /** The design the Lead's own run implements. */
  snapshots: Schema.Array(TicketWalkthroughSnapshot),
  /** What was left out of the whole walkthrough. */
  omissions: Schema.Array(Schema.String),
});
export type TicketWalkthrough = typeof TicketWalkthrough.Type;

/** Whether a task's verified result still counts against this spec version. */
export function isTicketSettled(
  version: number,
  ticket: Pick<
    TicketRecord,
    "status" | "specVersion" | "verifiedSpecVersion" | "unaffectedAtSpecVersion"
  >,
): boolean {
  return (
    ticket.status === "verified" &&
    (ticket.unaffectedAtSpecVersion === version ||
      (ticket.verifiedSpecVersion ?? ticket.specVersion) === version)
  );
}

/** The tasks that still need work, which closing the Swarm cancels. */
export function unfinishedTickets({ spec, tickets }: Pick<TicketState, "spec" | "tickets">) {
  const version = spec?.version ?? 0;
  return tickets.filter(
    (ticket) => ticket.status !== "cancelled" && !isTicketSettled(version, ticket),
  );
}

/** Whether the Lead still has work on this board. */
export function isSwarmOpen(
  board: Pick<TicketState, "spec" | "tickets" | "reconciliation" | "closedAt">,
) {
  return (
    board.closedAt === undefined &&
    (!board.spec || board.reconciliation !== undefined || unfinishedTickets(board).length > 0)
  );
}

/** Whether the Lead still has to say how the current spec affects this task. */
export function needsReconciliation(
  version: number,
  ticket: Pick<TicketRecord, "status" | "specVersion" | "unaffectedAtSpecVersion">,
): boolean {
  return (
    ticket.status !== "cancelled" &&
    ticket.specVersion !== version &&
    ticket.unaffectedAtSpecVersion !== version
  );
}

/** A repository path with `/` separators and no trailing glob, or null when it is not one. */
export function ticketScopePath(value: string): string | null {
  const path = value.trim().replaceAll("\\", "/");
  if (path.startsWith("/") || /^[a-z]:/i.test(path)) return null;
  const parts = path.split("/").filter((part) => part && part !== ".");
  while (parts.at(-1) === "*" || parts.at(-1) === "**") parts.pop();
  if (parts.some((part) => part === ".." || part.includes("*"))) return null;
  return parts.join("/") || ".";
}

const covers = (folder: string, path: string) => {
  const parent = folder.toLowerCase();
  const child = path.toLowerCase();
  return parent === "." || child === parent || child.startsWith(`${parent}/`);
};

/** The changed files a declared scope does not cover. No scope means nothing was declared. */
export const filesOutsideTicketScope = (
  declared: readonly string[] | undefined,
  files: readonly string[],
): readonly string[] =>
  declared?.length ? files.filter((file) => !declared.some((path) => covers(path, file))) : [];

type ScopedTicket = Pick<
  TicketRecord,
  "id" | "status" | "isolation" | "scope" | "childThreadId" | "rework"
>;

/** Other unfinished tasks whose declared scope shares files with this one. */
export function ticketOverlaps<T extends ScopedTicket>(tickets: readonly T[], ticket: T) {
  if (ticket.status === "verified" || ticket.status === "cancelled") return [];
  return tickets.flatMap((other) => {
    if (other.id === ticket.id || other.status === "verified" || other.status === "cancelled")
      return [];
    const paths = (ticket.scope ?? []).flatMap((path) =>
      (other.scope ?? []).flatMap((against) =>
        covers(against, path) ? [path] : covers(path, against) ? [against] : [],
      ),
    );
    return paths.length ? [{ ticket: other, paths: Array.from(new Set(paths)) }] : [];
  });
}

const awaitsStart = (ticket: ScopedTicket) =>
  !ticket.childThreadId || (ticket.rework?.review === true && !ticket.rework.sent);

/** The running task a shared-checkout task has to wait for, because both change the same files. */
export function ticketHold<T extends ScopedTicket>(tickets: readonly T[], ticket: T) {
  if (ticket.isolation !== "shared" || !awaitsStart(ticket)) return undefined;
  return ticketOverlaps(tickets, ticket).find(
    ({ ticket: other }) => other.isolation === "shared" && !awaitsStart(other),
  );
}
