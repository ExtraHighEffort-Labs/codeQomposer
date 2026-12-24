import * as Schema from "effect/Schema";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode, ProviderInteractionMode } from "./providerPolicy.ts";
import { ChatAttachment } from "./chatAttachment.ts";
import { taskSubject } from "./taskTitles.ts";
import {
  CheckpointId,
  RunId,
  RunAttemptId,
  MessageId,
  ProjectId,
  PositiveInt,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

const Text = TrimmedNonEmptyString.check(Schema.isMaxLength(32_000));
export const CompletionCheck = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  kind: Schema.Literals(["command", "manual"]),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
  timeoutSeconds: PositiveInt.check(Schema.isLessThanOrEqualTo(120)),
});
export type CompletionCheck = typeof CompletionCheck.Type;
export const CompletionCheckOutputSummary = Schema.Struct({
  /** The test runner whose totals were recognized in the output, when one was. */
  runner: Schema.optionalKey(Schema.String),
  totals: Schema.optionalKey(
    Schema.Struct({ pass: NonNegativeInt, fail: NonNegativeInt, skip: NonNegativeInt }),
  ),
  /** Meaningful output lines whose beginning is not in the concise text. */
  omittedLines: NonNegativeInt,
  /** `lines_clipped`: at least one line in the concise text is cut short. */
  notices: Schema.Array(Schema.Literals(["truncated", "full_output_unavailable", "lines_clipped"])),
});
export type CompletionCheckOutputSummary = typeof CompletionCheckOutputSummary.Type;
/** What a person found when they did a manual check; `blocked` means they could not verify it. */
export const ManualCheckResult = Schema.Literals(["passed", "failed", "blocked"]);
export type ManualCheckResult = typeof ManualCheckResult.Type;
const MANUAL_CHECK_NOTE_MAX_CHARS = 4000;
/** What the workspace was when a result was recorded. A snapshot is kept outside the workspace. */
export const WorkspaceIdentity = Schema.Struct({
  kind: Schema.Literals(["git", "snapshot"]),
  id: Schema.String,
  /** The ignore rules a snapshot used: the workspace's own `.gitignore`, or the documented default set. */
  rules: Schema.optionalKey(
    Schema.Struct({ source: Schema.Literals(["gitignore", "default"]), digest: Schema.String }),
  ),
  files: Schema.optionalKey(NonNegativeInt),
});
export type WorkspaceIdentity = typeof WorkspaceIdentity.Type;
/** Why a check has no result that counts. Stable codes: clients map them to words and actions. */
export const CompletionCheckReasonCode = Schema.Literals([
  "no_identity",
  "identity_unavailable",
  "directory_differs",
  "workspace_changed",
  "permission_missing",
  "command_not_found",
  "dependencies_missing",
  "interrupted_restart",
  "timed_out",
  "verified_other_workspace",
]);
export type CompletionCheckReasonCode = typeof CompletionCheckReasonCode.Type;
/** The one step recommended next. `retry_check` is only offered when something changed since the last identical failure. */
export const CompletionCheckAction = Schema.Literals([
  "run_check",
  "retry_check",
  "verify_current_workspace",
  "install_dependencies",
  "fix_permissions",
  "reapprove",
  "none",
]);
export type CompletionCheckAction = typeof CompletionCheckAction.Type;
export const CompletionCheckNext = Schema.Struct({
  action: CompletionCheckAction,
  /** For `install_dependencies`: the exact command and directory that run only on a click. */
  command: Schema.optionalKey(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
});
/** A command the conversation ran with the same text. It is shown, never counted. */
export const RelatedCommand = Schema.Struct({
  itemId: Schema.String,
  input: Schema.String,
  exitCode: Schema.NullOr(Schema.Number),
  why: Schema.String,
});
export const CompletionEvidence = Schema.Struct({
  sequence: PositiveInt,
  index: NonNegativeInt,
  runId: RunId,
  attemptId: RunAttemptId,
  checkpointId: Schema.NullOr(CheckpointId),
  check: CompletionCheck,
  cwd: Schema.String,
  actor: Schema.String,
  status: Schema.Literals([
    "running",
    "passed",
    "failed",
    "interrupted",
    "workspace_changed",
    "not_run",
  ]),
  /**
   * The result a person recorded for a manual check, as they gave it. `status` is what it counts
   * for: a passed or failed result counts only on the recorded checkpoint, and a blocked one is
   * `not_run`. The note is also kept as `output`, where an older host shows it.
   */
  manual: Schema.optionalKey(Schema.Struct({ result: ManualCheckResult, note: Schema.String })),
  shell: Schema.optionalKey(Schema.String),
  durationMs: Schema.optionalKey(NonNegativeInt),
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
  exitCode: Schema.NullOr(Schema.Number),
  /** Concise text for people and reviewers; the full bounded output is kept separately when retained. */
  output: Schema.String,
  truncated: Schema.Boolean,
  /** Bytes the command wrote before any retention limit, absent from older evidence. */
  outputBytes: Schema.optionalKey(NonNegativeInt),
  /** True when the bounded original output was written for this exact execution. */
  outputRetained: Schema.optionalKey(Schema.Boolean),
  summary: Schema.optionalKey(CompletionCheckOutputSummary),
  tree: Schema.NullOr(Schema.String),
  before: Schema.String,
  after: Schema.String,
  /** The workspace this result applies to. */
  identity: Schema.optionalKey(WorkspaceIdentity),
  /**
   * `attempt`: the workspace the attempt left behind. `current`: a person asked to verify the
   * workspace as it is now; `attemptIdentity` is what the attempt left, when it is known.
   */
  baseline: Schema.optionalKey(Schema.Literals(["attempt", "current"])),
  attemptIdentity: Schema.optionalKey(Schema.NullOr(WorkspaceIdentity)),
  reason: Schema.optionalKey(
    Schema.Struct({ code: CompletionCheckReasonCode, detail: Schema.optionalKey(Schema.String) }),
  ),
  next: Schema.optionalKey(CompletionCheckNext),
  related: Schema.optionalKey(Schema.Array(RelatedCommand)),
});
/** A step a person ran so a check could run, such as installing dependencies. It is not a check result. */
export const CompletionPrerequisite = Schema.Struct({
  sequence: PositiveInt,
  index: NonNegativeInt,
  runId: RunId,
  attemptId: RunAttemptId,
  actor: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  status: Schema.Literals(["running", "passed", "failed", "interrupted"]),
  exitCode: Schema.NullOr(Schema.Number),
  output: Schema.String,
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
});
export type CompletionPrerequisite = typeof CompletionPrerequisite.Type;
export const CompletionCheckOutputQuery = Schema.Struct({
  threadId: ThreadId,
  approvalId: TrimmedNonEmptyString,
  runId: RunId,
  attemptId: RunAttemptId,
  index: NonNegativeInt,
  sequence: PositiveInt,
});
export type CompletionCheckOutputQuery = typeof CompletionCheckOutputQuery.Type;
export const CompletionCheckOutput = Schema.Struct({
  text: Schema.String,
  truncated: Schema.Boolean,
  totalBytes: NonNegativeInt,
  retainedBytes: NonNegativeInt,
  retainedLimitBytes: PositiveInt,
});
export type CompletionCheckOutput = typeof CompletionCheckOutput.Type;
export type CompletionEvidence = typeof CompletionEvidence.Type;
const confirmedCheckDirectory = Schema.optionalKey(Schema.String);
/** Items of one review, by index. `id` is its `reviewId`, or its `createdAt` without one. */
export const ReviewItemSelection = Schema.Struct({
  id: TrimmedNonEmptyString,
  findings: Schema.Array(NonNegativeInt).check(Schema.isMaxLength(24)),
  unverified: Schema.Array(NonNegativeInt).check(Schema.isMaxLength(24)),
});
export type ReviewItemSelection = typeof ReviewItemSelection.Type;
/** Items of one review a person said need no follow-up, in one step, and who did it when. */
export const FindingDismissal = Schema.Struct({
  selection: ReviewItemSelection,
  dismissedAt: Schema.String,
  dismissedBy: Schema.optionalKey(Schema.String),
});
export type FindingDismissal = typeof FindingDismissal.Type;

/**
 * A focused task that follows up one finished result instead of repeating its task: `fix` addresses
 * confirmed defects, `verification` gathers evidence that is missing. It names the exact attempt it
 * follows and, when a review prompted it, which of that review's findings it takes on.
 */
export const TaskFollowUp = Schema.Struct({
  kind: Schema.Literals(["verification", "fix"]),
  of: Schema.Struct({
    taskId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    revision: PositiveInt,
    approvalId: TrimmedNonEmptyString,
    runId: RunId,
    attemptId: RunAttemptId,
  }),
  review: Schema.optionalKey(ReviewItemSelection),
  /** The origin's checks, by index, the follow-up carries along unchanged. */
  checks: Schema.optionalKey(Schema.Array(NonNegativeInt).check(Schema.isMaxLength(12))),
});
export type TaskFollowUp = typeof TaskFollowUp.Type;
const Task = Schema.Struct({
  /** A preferred implementer for individual approval. A batch has its own reviewed settings. */
  standaloneModel: Schema.optionalKey(ModelSelection),
  checks: Schema.optionalKey(Schema.Array(CompletionCheck).check(Schema.isMaxLength(12))),
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  instructions: Text,
  revises: Schema.optionalKey(
    Schema.Struct({
      revision: PositiveInt,
      approvalId: TrimmedNonEmptyString,
      runId: RunId,
      attemptId: RunAttemptId,
    }),
  ),
  followUp: Schema.optionalKey(TaskFollowUp),
});
const FollowUpTask = Schema.Struct({ ...Task.fields, followUp: TaskFollowUp });
/** Proposal messages are conversation turns. They never carry execution authority. */
export const PLAN_PROPOSAL_MESSAGE_PREFIX = "harness-proposal:";
export const PLAN_PROPOSAL_COMMAND = "/draft-plan";
export const isPlanProposalMessage = (id: string | undefined) =>
  id?.startsWith(PLAN_PROPOSAL_MESSAGE_PREFIX) === true;
/** The message that hands one approved task to the agent; its text is the exact instruction sent. */
export const PLANNED_TASK_MESSAGE_PREFIX = "harness-task:";
export const isPlannedTaskMessage = (id: string | undefined) =>
  id?.startsWith(PLANNED_TASK_MESSAGE_PREFIX) === true;
export const PLANNED_TASK_PROMPT_LEAD =
  "Implement the approved task now in the local repository. Planning and refinement are complete. Use your implementation tools to make the changes for the single task named below. Use the plan as context and report what changed or prevented completion.";
export const plannedTaskPrompt = (input: {
  readonly revision: number;
  readonly plan: string;
  readonly taskId: string;
  readonly instructions: string;
}) =>
  `${PLANNED_TASK_PROMPT_LEAD}\n\nPlan revision ${input.revision}\n${input.plan}\n\nTask ${input.taskId}\n${input.instructions}`;

/**
 * How a task carries its plan. `everyTask` repeats the whole plan in every task, as before.
 * `oncePerContext` sends it in full once per native conversation context, and later tasks in
 * that same context name the revision instead. The server falls back to the full plan whenever
 * it cannot show the context still holds it.
 */
export const PlanDeliveryMode = Schema.Literals(["everyTask", "oncePerContext"]);
export type PlanDeliveryMode = typeof PlanDeliveryMode.Type;

/** A later task in the same native context: the plan revision it already holds, then this task. */
export const plannedTaskReferencePrompt = (input: {
  readonly revision: number;
  readonly taskId: string;
  readonly instructions: string;
  readonly deliveredWithTaskId: string;
}) =>
  `${PLANNED_TASK_PROMPT_LEAD}\n\nPlan revision ${input.revision} is unchanged. Its full text was sent earlier in this conversation with task ${input.deliveredWithTaskId}.\n\nTask ${input.taskId}\n${input.instructions}`;

/**
 * Sent into a running task that was given the short form when the provider compacts its
 * conversation during the task: the plan it referred to may be gone, so the full approved text
 * follows. The approved text is the same prompt the task would have received in full.
 */
export const plannedTaskRestorePrompt = (input: {
  readonly revision: number;
  readonly taskId: string;
  readonly fullPrompt: string;
}) =>
  `The conversation was compacted while task ${input.taskId} was running, so plan revision ${input.revision} may no longer be in your context. The approved task follows in full. Continue the same task from where you are; do not repeat work that is already done.\n\n${input.fullPrompt}`;

const Tasks = Schema.Array(Task).check(Schema.isMinLength(1), Schema.isMaxLength(100));

const reviewFields = {
  runId: RunId,
  attemptId: RunAttemptId,
  checkpointId: Schema.NullOr(CheckpointId),
  evidence: Schema.Literals(["diff", "unavailable"]),
  decision: Schema.Literals(["accepted", "needs_work"]),
};
/** A finding is about evidence nobody has (a gap) or about something shown to be wrong (a defect). */
export const FindingCategory = Schema.Literals(["verification_gap", "defect"]);
export type FindingCategory = typeof FindingCategory.Type;
function assessmentWithReferences<R extends Schema.Top, C extends Schema.Top>(
  reference: R,
  maxFindings: number,
  category: C,
) {
  return Schema.Struct({
    findings: Schema.Array(
      Schema.Struct({
        observation: Text,
        references: Schema.Array(reference).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
        category,
      }),
    ).check(Schema.isMaxLength(maxFindings)),
    unverified: Schema.Array(Text).check(Schema.isMaxLength(24)),
  });
}
// A saved finding without a category is a defect: nothing recorded earlier is downgraded.
export const TaskReviewAssessment = assessmentWithReferences(
  TrimmedNonEmptyString,
  24,
  Schema.optionalKey(FindingCategory),
);
// A reviewer may also answer `verified`: a success, saved apart and never as a finding.
const ReplyCategory = Schema.Literals(["verification_gap", "defect", "verified"]);
export const TaskReviewReply = assessmentWithReferences(
  TrimmedNonEmptyString,
  24,
  Schema.optionalKey(ReplyCategory),
);
export type TaskReviewReply = typeof TaskReviewReply.Type;
export const taskReviewOutputSchema = (ids: readonly string[]) =>
  ids.length
    ? assessmentWithReferences(Schema.Literals(ids), 24, ReplyCategory)
    : assessmentWithReferences(TrimmedNonEmptyString, 0, ReplyCategory);
export const findingCategory = (finding: { readonly category?: FindingCategory | undefined }) =>
  finding.category ?? "defect";
export type TaskReviewAssessment = typeof TaskReviewAssessment.Type;
const ReviewedCheck = Schema.Struct({
  id: Schema.String,
  index: NonNegativeInt,
  sequence: NonNegativeInt,
  status: CompletionEvidence.fields.status,
});
/** What a review showed working. Never a finding: nothing selects, corrects or dismisses it. */
const VerifiedObservation = Schema.Struct({
  observation: Text,
  references: Schema.Array(Schema.String).check(Schema.isMaxLength(8)),
});
/**
 * A correction chain that keeps raising the same findings. `round` counts the chain's reviews,
 * this one included; `repeated` are this review's findings, by index, an earlier round already
 * raised; `advice` is what to do instead of another corrective task.
 */
const ReviewConvergence = Schema.Struct({
  round: PositiveInt,
  repeated: Schema.Array(NonNegativeInt).check(Schema.isMaxLength(24)),
  advice: Schema.Literals(["second_opinion", "escalate"]),
});
export const TaskReviewAdvice = Schema.Struct({
  reviewId: Schema.optionalKey(TrimmedNonEmptyString),
  ...TaskReviewAssessment.fields,
  // Optional keys: builds before them ignore what they do not know.
  verified: Schema.optionalKey(Schema.Array(VerifiedObservation).check(Schema.isMaxLength(24))),
  convergence: Schema.optionalKey(ReviewConvergence),
  checkEvidence: Schema.optionalKey(Schema.Array(ReviewedCheck)),
  runId: RunId,
  attemptId: RunAttemptId,
  checkpointId: Schema.NullOr(CheckpointId),
  changeEvidence: Schema.Literals(["available", "empty", "unavailable"]),
  limited: Schema.Boolean,
  diffInvalidUtf8: Schema.optionalKey(Schema.Boolean),
  sources: Schema.Array(
    Schema.Struct({ id: Schema.String, label: Schema.String, text: Schema.String }),
  ),
  modelSelection: ModelSelection,
  createdAt: Schema.String,
});

/** What a review request used, as its provider reported it. A counter it left out stays absent. */
export const TaskReviewUsage = Schema.Struct({
  status: Schema.Literals(["complete", "partial", "unavailable"]),
  model: Schema.optionalKey(Schema.String),
  inputTokens: Schema.optionalKey(NonNegativeInt),
  cachedInputTokens: Schema.optionalKey(NonNegativeInt),
  cacheWriteTokens: Schema.optionalKey(NonNegativeInt),
  outputTokens: Schema.optionalKey(NonNegativeInt),
  reasoningTokens: Schema.optionalKey(NonNegativeInt),
});
export type TaskReviewUsage = typeof TaskReviewUsage.Type;
/**
 * What a read-only agent reported after trying a check's expected outcome. It is evidence beside the
 * check, never its result: it counts for nothing and records the workspace it looked at. `stale`
 * means that workspace is not the one the attempt left behind.
 */
export const AgentVerificationReport = Schema.Struct({
  id: Schema.String,
  sequence: PositiveInt,
  checkIndex: NonNegativeInt,
  runId: RunId,
  attemptId: RunAttemptId,
  identity: Schema.NullOr(WorkspaceIdentity),
  text: Schema.String.check(Schema.isMaxLength(16_000)),
  verdict: Schema.optionalKey(Schema.Literals(["looks_ok", "issues", "inconclusive"])),
  usage: Schema.optionalKey(TaskReviewUsage),
  startedAt: Schema.String,
  finishedAt: Schema.String,
  steps: Schema.optionalKey(
    Schema.Array(Schema.Struct({ text: Schema.String, outcome: Schema.String })).check(
      Schema.isMaxLength(50),
    ),
  ),
  stale: Schema.optionalKey(Schema.Boolean),
});
export type AgentVerificationReport = typeof AgentVerificationReport.Type;
/**
 * One request for AI advice about one exact attempt, kept whether or not it produced any. Its id is
 * the `reviewId` of the advice it saved.
 */
export const TaskReviewRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** The attempt's first review, a review of changed check evidence, or a second opinion. */
  kind: Schema.Literals(["first", "refresh", "opinion"]),
  reviewer: ModelSelection,
  runId: RunId,
  attemptId: RunAttemptId,
  checkpointId: Schema.NullOr(CheckpointId),
  /**
   * `preparing` collects the evidence; `asking` means it was handed to the reviewer. A `refused`
   * request never reached a provider, a `rejected` reply could not be used, and `interrupted` means
   * the server went away before the outcome was known.
   */
  state: Schema.Literals([
    "preparing",
    "asking",
    "saved",
    "rejected",
    "refused",
    "failed",
    "stopped",
    "interrupted",
  ]),
  startedAt: Schema.String,
  askedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  detail: Schema.optionalKey(Schema.String),
  /** How many things the reviewer has reported doing. */
  activity: NonNegativeInt,
  usage: Schema.optionalKey(TaskReviewUsage),
});
export type TaskReviewRecord = typeof TaskReviewRecord.Type;
/** Something a reviewer's provider reported while it worked. Nothing here is inferred. */
export const TaskReviewActivity = Schema.Struct({
  id: Schema.String,
  /** `answer` is the assessment arriving; it is shown as advice once it is saved. */
  kind: Schema.Literals(["session", "reasoning", "message", "tool", "answer", "notice"]),
  status: Schema.Literals(["running", "completed", "failed"]),
  title: Schema.optionalKey(Schema.String),
  text: Schema.String,
  truncated: Schema.optionalKey(Schema.Literal(true)),
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
});
export type TaskReviewActivity = typeof TaskReviewActivity.Type;
export const TaskReviewActivityQuery = Schema.Struct({
  threadId: ThreadId,
  approvalId: TrimmedNonEmptyString,
  reviewId: TrimmedNonEmptyString,
});
export type TaskReviewActivityQuery = typeof TaskReviewActivityQuery.Type;
export const TaskReviewActivityLog = Schema.Struct({
  review: TaskReviewRecord,
  /** `live`: text arrives as it is written. `steps`: a step is reported once it is done. */
  reports: Schema.NullOr(Schema.Literals(["live", "steps"])),
  items: Schema.Array(TaskReviewActivity),
  /** Earlier items dropped to keep the record bounded. */
  omitted: NonNegativeInt,
});
export type TaskReviewActivityLog = typeof TaskReviewActivityLog.Type;

export const PlannedTaskReview = Schema.Struct({
  ...reviewFields,
  /** The checks shown when the person decided. Older decisions have no such record. */
  checkEvidence: Schema.optionalKey(Schema.Array(ReviewedCheck)),
  note: Schema.String,
  reviewedBy: Schema.String,
  reviewedAt: Schema.String,
});
const isFinishedTaskRun = (status: string | null) =>
  status === "completed" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "interrupted" ||
  status === "rolled_back";

const reviewTarget = {
  checkpointId: Schema.NullOr(CheckpointId),
  threadId: ThreadId,
  approvalId: TrimmedNonEmptyString,
  runId: RunId,
  attemptId: RunAttemptId,
};

const runtimeFields = {
  allowExternalConnectors: Schema.optionalKey(Schema.Boolean),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  cwd: Schema.NullOr(Schema.String),
};
export const PlannedTaskSettings = Schema.Struct({
  ...runtimeFields,
  projectId: ProjectId,
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  modelSelection: ModelSelection,
});
const QuotaPercent = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
/** Requests codeQomposer starts for one batch, and an opt-in provider usage guard. */
export const BatchAllowance = Schema.Struct({
  requestLimit: Schema.NullOr(PositiveInt),
  quotaPercent: Schema.NullOr(QuotaPercent),
});
export type BatchAllowance = typeof BatchAllowance.Type;
export const PlannedBatch = Schema.Struct({
  allowance: Schema.optionalKey(
    Schema.Struct({
      requestLimit: Schema.NullOr(PositiveInt),
      quotaPercent: Schema.NullOr(QuotaPercent),
      used: NonNegativeInt,
      quota: Schema.optionalKey(
        Schema.Struct({
          status: Schema.Literals(["ok", "near_limit", "unknown", "stale"]),
          checkedAt: Schema.NullOr(Schema.String),
          highestUsedPercent: Schema.NullOr(Schema.Number),
        }),
      ),
    }),
  ),
  workflow: Schema.optionalKey(
    Schema.Struct({
      reviewer: ModelSelection,
      reviewClaim: NonNegativeInt,
      rejection: Schema.optionalKey(
        Schema.Struct({
          token: TrimmedNonEmptyString,
          diagnostic: Schema.String,
        }),
      ),
      inFlight: Schema.Boolean,
    }),
  ),
  /** Manual checks of the tasks started so far that still wait for a person; they never pause a batch. */
  manualChecksWaiting: Schema.optionalKey(PositiveInt),
  /**
   * The current task's result is finished, checked and reviewed, and the running batch waits for its
   * owner to accept it before anything else starts. Absent from servers before the acceptance gate.
   */
  awaitingAcceptance: Schema.optionalKey(Schema.Boolean),
  /**
   * The running batch's corrective task was accepted, but the original task it answers still has
   * review findings neither corrected nor dismissed. Nothing else starts until it is resolved.
   */
  awaitingResolution: Schema.optionalKey(Schema.String),
  /**
   * Why an open batch is not starting its next task, and the one task to act on: its result waits
   * for acceptance, its review findings are neither corrected nor dismissed, or nothing is in
   * flight although the batch is running (`stalled`, which Resume execution recovers). `outstanding`
   * counts that task's unresolved review items. Absent while the batch can advance.
   */
  blocked: Schema.optionalKey(
    Schema.Struct({
      reason: Schema.Literals(["awaiting_acceptance", "unresolved_findings", "stalled"]),
      taskId: Task.fields.id,
      outstanding: Schema.optionalKey(NonNegativeInt),
    }),
  ),
  /**
   * The host drives this batch: it goes on while no window is open, and each result still waits
   * for the person's decision. Absent for window-driven batches and from older servers.
   */
  background: Schema.optionalKey(Schema.Literal(true)),
  id: TrimmedNonEmptyString,
  revision: PositiveInt,
  state: Schema.Literals(["running", "paused", "completed"]),
  reason: Schema.NullOr(Schema.String),
  claimed: NonNegativeInt,
  settings: PlannedTaskSettings,
  items: Schema.Array(Schema.Struct({ taskId: Task.fields.id, approvalId: TrimmedNonEmptyString })),
});
export type PlannedBatch = typeof PlannedBatch.Type;
const batchTarget = {
  threadId: ThreadId,
  batchId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
};
/** The controller of a batch the host drives. Reserved: a request that names it is refused. */
export const HOST_BATCH_CONTROLLER = "host";
/**
 * Why a batch that was running when its server stopped is paused. Clients recognise a restarted
 * batch by this text, so its wording does not change.
 */
export const RESTARTED_BATCH_REASON =
  "Server restarted. Review the remaining tasks before resuming.";
const controller = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.makeFilter((value: string) => value !== HOST_BATCH_CONTROLLER, {
    expected: "a controller other than the host's",
  }),
);
const ReviewBatchItem = Schema.Struct({
  taskId: Task.fields.id,
  approvalId: reviewTarget.approvalId,
  runId: RunId,
  attemptId: RunAttemptId,
  checkpointId: reviewTarget.checkpointId,
});
export const ReviewBatchItems = Schema.Array(ReviewBatchItem).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
);
export const ReviewBatch = Schema.Struct({
  rejections: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        approvalId: reviewTarget.approvalId,
        token: TrimmedNonEmptyString,
        diagnostic: Schema.String,
      }),
    ),
  ),
  id: batchTarget.batchId,
  reviewer: ModelSelection,
  items: ReviewBatchItems,
  claimed: NonNegativeInt,
  inFlight: Schema.Boolean,
  paused: Schema.Boolean,
});
export type ReviewBatch = typeof ReviewBatch.Type;
const reviewBatchTarget = {
  threadId: ThreadId,
  revision: PositiveInt,
  reviewBatchId: batchTarget.batchId,
};
const expectedCheckEvidence = Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1000)));
// A distinct operation makes older servers reject an explicit reviewer instead of ignoring it.
export const PlannedTaskRequest = Schema.Union([
  Schema.Struct({
    operation: Schema.Literals([
      "runCompletionCheck",
      "confirmManualCheck",
      "cancelCompletionCheck",
    ]),
    ...reviewTarget,
    index: NonNegativeInt,
    expectedSequence: NonNegativeInt,
  }),
  // A distinct operation: an older host rejects it rather than record a failure as verified.
  // Distinct operations: an older host rejects them instead of running the check in their place.
  Schema.Struct({
    operation: Schema.Literals(["verifyCurrentWorkspace", "installCheckDependencies"]),
    ...reviewTarget,
    index: NonNegativeInt,
    expectedSequence: NonNegativeInt,
  }),
  // Agent-assisted verification: the report is stored beside the check and never counts as its result.
  Schema.Struct({
    operation: Schema.Literal("recordAgentVerification"),
    ...reviewTarget,
    checkIndex: NonNegativeInt,
    expectedReports: NonNegativeInt,
    report: Schema.Struct({
      text: Schema.String.check(Schema.isMaxLength(16_000)),
      verdict: Schema.optionalKey(Schema.Literals(["looks_ok", "issues", "inconclusive"])),
      usage: Schema.optionalKey(TaskReviewUsage),
      startedAt: Schema.String,
      finishedAt: Schema.String,
      steps: Schema.optionalKey(
        Schema.Array(Schema.Struct({ text: Schema.String, outcome: Schema.String })).check(
          Schema.isMaxLength(50),
        ),
      ),
    }),
  }),
  Schema.Struct({
    operation: Schema.Literal("recordManualCheck"),
    ...reviewTarget,
    index: NonNegativeInt,
    expectedSequence: NonNegativeInt,
    result: ManualCheckResult,
    note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(MANUAL_CHECK_NOTE_MAX_CHARS))),
  }),
  // A read-only helper looks at the running app for this manual check and reports; it is never a result.
  // `previewUrl` only hints where the app is when the client already knows.
  Schema.Struct({
    operation: Schema.Literal("verifyCheckWithAgent"),
    ...reviewTarget,
    index: NonNegativeInt,
    expectedSequence: NonNegativeInt,
    previewUrl: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
  }),
  Schema.Struct({
    operation: Schema.Literal("cancelAgentVerification"),
    ...reviewTarget,
    index: NonNegativeInt,
    expectedSequence: NonNegativeInt,
  }),
  Schema.Struct({
    operation: Schema.Literal("saveWithChecks"),
    threadId: ThreadId,
    previousRevision: NonNegativeInt,
    plan: Text,
    tasks: Tasks,
  }),
  Schema.Struct({
    operation: Schema.Literal("replaceRejectedBatchAdvice"),
    ...reviewBatchTarget,
    approvalId: reviewTarget.approvalId,
    rejectionToken: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    operation: Schema.Literal("startReviewBatch"),
    ...reviewBatchTarget,
    controller,
    reviewer: ModelSelection,
    items: ReviewBatchItems,
  }),
  Schema.Struct({
    operation: Schema.Literal("resumeReviewBatch"),
    ...reviewBatchTarget,
    controller,
    claimed: NonNegativeInt,
  }),
  Schema.Struct({
    operation: Schema.Literals(["pauseReviewBatch", "endReviewBatch"]),
    ...reviewBatchTarget,
  }),
  Schema.Struct({
    operation: Schema.Literal("previewBatch"),
    threadId: ThreadId,
    revision: PositiveInt,
  }),
  Schema.Struct({
    operation: Schema.Literal("startWorkflow"),
    confirmedCheckDirectory,
    ...batchTarget,
    reviewer: ModelSelection,
    controller,
    revision: PositiveInt,
    settings: PlannedTaskSettings,
    taskIds: Schema.Array(Task.fields.id).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    allowance: Schema.optionalKey(BatchAllowance),
    /** The host drives the batch, as `PlannedBatch.background` echoes; an older server ignores it. */
    background: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    operation: Schema.Literal("startBatch"),
    confirmedCheckDirectory,
    ...batchTarget,
    controller,
    revision: PositiveInt,
    settings: PlannedTaskSettings,
    taskIds: Schema.Array(Task.fields.id).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    allowance: Schema.optionalKey(BatchAllowance),
    /** The host drives the batch, as `PlannedBatch.background` echoes; an older server ignores it. */
    background: Schema.optionalKey(Schema.Boolean),
  }),
  /**
   * A planner's proposal accepted as shown: saved as the next revision and its tasks started as one
   * batch, in one step. `settings` are the complete execution settings the person saw; when any of
   * them changed, nothing is saved or started.
   */
  Schema.Struct({
    operation: Schema.Literal("acceptPlan"),
    confirmedCheckDirectory,
    ...batchTarget,
    controller,
    previousRevision: NonNegativeInt,
    plan: Text,
    tasks: Tasks,
    taskIds: Schema.Array(Task.fields.id).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    settings: PlannedTaskSettings,
    reviewer: Schema.optionalKey(ModelSelection),
    allowance: Schema.optionalKey(BatchAllowance),
  }),
  Schema.Struct({
    operation: Schema.Literal("resumeBatch"),
    confirmedCheckDirectory,
    ...batchTarget,
    controller,
    settings: PlannedTaskSettings,
    claimed: NonNegativeInt,
    /** Resume execution of a stalled batch: refused unless it is, and renews no approval. */
    onlyIfStalled: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    operation: Schema.Literal("setBatchAllowance"),
    ...batchTarget,
    allowance: BatchAllowance,
  }),
  Schema.Struct({
    operation: Schema.Literal("advanceBatch"),
    ...batchTarget,
    controller,
    claimed: NonNegativeInt,
  }),
  Schema.Struct({
    operation: Schema.Literal("replaceRejectedReview"),
    ...batchTarget,
    rejectionToken: TrimmedNonEmptyString,
    claimed: NonNegativeInt,
  }),
  Schema.Struct({ operation: Schema.Literals(["pauseBatch", "endBatch"]), ...batchTarget }),
  // Distinct operations: an older host rejects them instead of ending a batch or saving a task unseen.
  // `endRunning` is the person's explicit choice to leave a running batch; its task keeps running.
  Schema.Struct({
    operation: Schema.Literal("transitionRevision"),
    threadId: ThreadId,
    batchId: Schema.NullOr(batchTarget.batchId),
    revision: PositiveInt,
    endRunning: Schema.optionalKey(Schema.Boolean),
  }),
  // A person's own choice: these items need no follow-up. It names the exact result and items shown.
  Schema.Struct({
    operation: Schema.Literal("dismissFindings"),
    threadId: ThreadId,
    approvalId: TrimmedNonEmptyString,
    runId: RunId,
    attemptId: RunAttemptId,
    reviews: Schema.Array(ReviewItemSelection).check(Schema.isMinLength(1), Schema.isMaxLength(24)),
    /**
     * The result's `openFindings` the person confirmed against. Nothing new is recorded unless they
     * are still exactly the open items; repeating a recorded dismissal changes nothing. A host that
     * sends no `openFindings` ignores it.
     */
    expectedOpenFindings: Schema.optionalKey(
      Schema.Array(ReviewItemSelection).check(Schema.isMaxLength(100)),
    ),
  }),
  Schema.Struct({
    operation: Schema.Literal("addFollowUp"),
    threadId: ThreadId,
    previousRevision: PositiveInt,
    task: FollowUpTask,
    endRunning: Schema.optionalKey(Schema.Boolean),
  }),
  // One explicit action: the corrective task is added beneath the Needs work result it answers,
  // approved with the complete settings shown, and sent to the implementer; refused if any changed.
  // When the open batch stopped at that result, the batch takes the task next.
  Schema.Struct({
    operation: Schema.Literal("dispatchFollowUp"),
    confirmedCheckDirectory,
    settings: PlannedTaskSettings,
    threadId: ThreadId,
    previousRevision: PositiveInt,
    task: FollowUpTask,
    /** The window that continues a batch the task joins. */
    controller,
    /**
     * The person's Needs work decision on the result, recorded in the same step when it has none.
     * The result's own Accept stays the only way to accept it.
     */
    needsWork: Schema.optionalKey(
      Schema.Struct({
        checkpointId: reviewFields.checkpointId,
        evidence: reviewFields.evidence,
        expectedCheckEvidence,
        note: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
      }),
    ),
    /** Who reviews the corrective task once it is done and checked, when no batch reviews it. */
    reviewer: Schema.optionalKey(ModelSelection),
  }),
  Schema.Struct({
    operation: Schema.Literal("save"),
    threadId: ThreadId,
    previousRevision: NonNegativeInt,
    plan: Text,
    tasks: Tasks,
  }),
  Schema.Struct({
    operation: Schema.Literal("approve"),
    confirmedCheckDirectory,
    allowExternalConnectors: Schema.optionalKey(Schema.Boolean),
    modelSelection: Schema.optionalKey(ModelSelection),
    /**
     * The complete execution settings shown, as `previewBatch` returns them; when any changed,
     * nothing is approved. Only a server with `supportsExpectedSettings` checks them.
     */
    expectedSettings: Schema.optionalKey(PlannedTaskSettings),
    threadId: ThreadId,
    revision: PositiveInt,
    taskId: Task.fields.id,
  }),
  Schema.Struct({
    operation: Schema.Literal("start"),
    threadId: ThreadId,
    approvalId: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    operation: Schema.Literal("refreshTaskAdvice"),
    ...reviewTarget,
    expectedEvidence: Schema.String.check(Schema.isMaxLength(1000)),
    previousAdviceId: Schema.String,
    expectedClaim: NonNegativeInt,
  }),
  Schema.Struct({
    operation: Schema.Literal("askAI"),
    ...reviewTarget,
  }),
  Schema.Struct({
    operation: Schema.Literal("askSelectedReviewer"),
    ...reviewTarget,
    reviewer: ModelSelection,
  }),
  // A further review of a reviewed attempt, kept beside the first. `expectedReviews` is how many
  // opinions were on screen, so asking twice by accident sends one.
  Schema.Struct({
    operation: Schema.Literal("askSecondOpinion"),
    ...reviewTarget,
    reviewer: ModelSelection,
    expectedReviews: NonNegativeInt,
  }),
  Schema.Struct({
    operation: Schema.Literal("stopReview"),
    threadId: ThreadId,
    approvalId: TrimmedNonEmptyString,
    reviewId: TrimmedNonEmptyString,
  }),
  // Older hosts must reject a batch item rather than dispatch it as a standalone review.
  Schema.Struct({
    operation: Schema.Literal("reviewBatchItem"),
    batchClaim: Schema.Struct({
      reviewBatchId: batchTarget.batchId,
      revision: PositiveInt,
      controller,
      claimed: NonNegativeInt,
    }),
    ...reviewTarget,
    reviewer: ModelSelection,
  }),
  Schema.Struct({
    operation: Schema.Literal("review"),
    threadId: ThreadId,
    approvalId: TrimmedNonEmptyString,
    ...reviewFields,
    expectedCheckEvidence,
    note: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
  }),
  Schema.Struct({
    operation: Schema.Literal("inspect"),
    threadId: ThreadId,
    revision: Schema.optional(PositiveInt),
  }),
]);
export type PlannedTaskRequest = typeof PlannedTaskRequest.Type;

export const PlannedTaskSubmission = Schema.Struct({
  inlineContextLength: NonNegativeInt,
  text: Schema.String,
  attachments: Schema.Array(ChatAttachment),
  modelSelection: ModelSelection,
  runtimePolicy: Schema.Struct({ ...runtimeFields, maxRuntimeMode: Schema.optional(RuntimeMode) }),
  runId: RunId,
  attemptId: RunAttemptId,
  messageId: MessageId,
});

/**
 * One submitted attempt made under an earlier revision, whether or not this one still has its task.
 * It is a record to read: it carries no authority here, where a task needs its own approval.
 */
export const EarlierTaskAttempt = Schema.Struct({
  taskId: Schema.String,
  revision: PositiveInt,
  approvalId: Schema.String,
  runId: Schema.String,
  attemptId: Schema.String,
  runStatus: Schema.NullOr(Schema.String),
  /** The decision recorded for exactly this attempt, if any. */
  decision: Schema.NullOr(Schema.Literals(["accepted", "needs_work"])),
});
export type EarlierTaskAttempt = typeof EarlierTaskAttempt.Type;

type TaskShape = {
  readonly id: string;
  readonly instructions: string;
  readonly checks?: ReadonlyArray<CompletionCheck> | undefined;
  readonly followUp?: TaskFollowUp | undefined;
};
/** Two tasks are the same work when their instructions and each check's identity and terms match. */
export const sameTaskContent = (a: TaskShape, b: TaskShape) =>
  a.instructions === b.instructions &&
  (a.checks ?? []).length === (b.checks ?? []).length &&
  (a.checks ?? []).every((check, index) => {
    const other = b.checks![index]!;
    return (
      check.id === other.id &&
      check.kind === other.kind &&
      check.text === other.text &&
      check.timeoutSeconds === other.timeoutSeconds
    );
  });

const settledStatuses = new Set(["failed", "interrupted", "cancelled", "rolled_back"]);
/**
 * What the latest revision keeps and what it still asks for, for tasks without an attempt of its
 * own. A task is carried only when its content is unchanged since the attempt that produced a result
 * that was not a failure or a request for more work; its result stays on that attempt's revision.
 */
export function revisionTransition(input: {
  readonly revision: number;
  readonly tasks: ReadonlyArray<TaskShape>;
  /** Tasks that already have an attempt in `revision`; they stand on their own there. */
  readonly attempted: ReadonlySet<string>;
  readonly earlier: ReadonlyArray<EarlierTaskAttempt>;
  readonly tasksOf: (revision: number) => ReadonlyArray<TaskShape> | undefined;
  readonly batch?: PlannedBatch | null | undefined;
}): RevisionTransition | undefined {
  const carried: RevisionTransition["carried"][number][] = [];
  const remaining: RevisionTransition["remaining"][number][] = [];
  for (const task of input.tasks) {
    if (input.attempted.has(task.id)) continue;
    const prior = input.earlier.findLast((attempt) => attempt.taskId === task.id);
    const then =
      prior && input.tasksOf(prior.revision)?.find((candidate) => candidate.id === task.id);
    if (!prior || !then) {
      remaining.push({ taskId: task.id, why: task.followUp ? "follow_up" : "new" });
    } else if (!sameTaskContent(then, task)) {
      remaining.push({ taskId: task.id, why: "changed" });
    } else if (prior.decision === "needs_work") {
      remaining.push({ taskId: task.id, why: "needs_work" });
    } else if (prior.runStatus === "completed") {
      carried.push({
        taskId: task.id,
        revision: prior.revision,
        approvalId: prior.approvalId,
        runId: prior.runId,
        attemptId: prior.attemptId,
        state: prior.decision === "accepted" ? "accepted" : "needs_review",
      });
    } else if (prior.runStatus !== null && !settledStatuses.has(prior.runStatus)) {
      carried.push({
        taskId: task.id,
        revision: prior.revision,
        approvalId: prior.approvalId,
        runId: prior.runId,
        attemptId: prior.attemptId,
        state: "running",
      });
    } else remaining.push({ taskId: task.id, why: "not_finished" });
  }
  const open =
    input.batch &&
    input.batch.revision < input.revision &&
    (input.batch.state === "running" || input.batch.state === "paused")
      ? input.batch
      : null;
  if (!open && input.earlier.length === 0) return undefined;
  return {
    fromRevision: open?.revision ?? input.earlier.at(-1)?.revision ?? input.revision - 1,
    toRevision: input.revision,
    batch: open
      ? {
          id: open.id,
          revision: open.revision,
          state: open.state === "running" ? "running" : "paused",
          reason: open.reason,
          claimed: open.claimed,
          total: open.items.length,
        }
      : null,
    carried,
    remaining,
  };
}

/** One finding or unverified entry of an AI review of the result a task's decision is about. */
export interface OutstandingReviewItem {
  readonly reviewId: string;
  readonly kind: "finding" | "unverified";
  readonly index: number;
  /** A person said it needs no follow-up. */
  readonly dismissed: boolean;
}

const citesReviewItem = (
  followUp: TaskFollowUp | undefined,
  item: Pick<OutstandingReviewItem, "reviewId" | "kind" | "index">,
) =>
  followUp?.review?.id === item.reviewId &&
  (item.kind === "finding" ? followUp.review.findings : followUp.review.unverified).includes(
    item.index,
  );

/**
 * The original task a follow-up answers, through follow-ups of follow-ups. A task that follows
 * nothing in the list, or a loop of follow-ups, is its own original.
 */
function followUpRoot(tasks: ReadonlyArray<TaskShape>, taskId: string): string {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const seen = new Set([taskId]);
  let id = taskId;
  for (;;) {
    const origin = byId.get(id)?.followUp?.of.taskId;
    if (!origin || !byId.has(origin)) return id;
    if (seen.has(origin)) return taskId;
    seen.add(origin);
    id = origin;
  }
}

const letter = (index: number): string =>
  index < 26
    ? String.fromCharCode(97 + index)
    : letter(Math.floor(index / 26) - 1) + letter(index % 26);

/**
 * How a person counts the tasks: originals 1, 2, 3 in order, and every follow-up under its
 * original as 1.a, 1.b in the order they were added, so adding one never renumbers another.
 */
export function taskNumbers(tasks: ReadonlyArray<TaskShape>): ReadonlyMap<string, string> {
  const numbers = new Map<string, string>();
  const roots = tasks.map((task) => followUpRoot(tasks, task.id));
  let count = 0;
  tasks.forEach((task, index) => {
    if (roots[index] === task.id) numbers.set(task.id, String(++count));
  });
  const letters = new Map<string, number>();
  tasks.forEach((task, index) => {
    const root = roots[index]!;
    if (root === task.id) return;
    const next = letters.get(root) ?? 0;
    letters.set(root, next + 1);
    numbers.set(task.id, `${numbers.get(root)}.${letter(next)}`);
  });
  return numbers;
}

/**
 * Tasks whose Needs work decision is answered by follow-ups: there is at least one linked to it,
 * every one was accepted (or is itself answered in turn), and each AI review item on that result is
 * cited by one of them or dismissed by a person. The decision itself is never changed. `outcome` is
 * each task's standing.
 */
export function resolvedByFollowUp(
  tasks: ReadonlyArray<TaskShape>,
  outcome: (taskId: string) => "accepted" | "needs_work" | "other",
  items: (taskId: string) => ReadonlyArray<OutstandingReviewItem> = () => [],
): string[] {
  const resolved = new Set<string>();
  const standing = (id: string) => (resolved.has(id) ? "accepted" : outcome(id));
  for (let changed = true; changed;) {
    changed = false;
    for (const task of tasks) {
      if (resolved.has(task.id) || standing(task.id) !== "needs_work") continue;
      const linked = tasks.filter((other) => other.followUp?.of.taskId === task.id);
      const answered =
        linked.length > 0 &&
        linked.every((other) => standing(other.id) === "accepted") &&
        items(task.id).every(
          (item) => item.dismissed || linked.some((f) => citesReviewItem(f.followUp, item)),
        );
      if (answered) {
        resolved.add(task.id);
        changed = true;
      }
    }
  }
  return [...resolved];
}

/**
 * The one task to act on while `rootId` stays unresolved: going down its follow-ups, the first with
 * review items neither cited nor dismissed, or with nothing left unanswered below it. `outstanding`
 * counts those items. Takes the same standings and items as {@link resolvedByFollowUp}.
 */
export function followUpHolder(
  tasks: ReadonlyArray<TaskShape>,
  outcome: (taskId: string) => "accepted" | "needs_work" | "other",
  items: (taskId: string) => ReadonlyArray<OutstandingReviewItem>,
  rootId: string,
): { readonly taskId: string; readonly outstanding: number } {
  const resolved = new Set(resolvedByFollowUp(tasks, outcome, items));
  const seen = new Set<string>();
  let taskId = rootId;
  for (;;) {
    seen.add(taskId);
    const linked = tasks.filter((other) => other.followUp?.of.taskId === taskId);
    const outstanding =
      outcome(taskId) === "needs_work"
        ? items(taskId).filter(
            (item) => !item.dismissed && !linked.some((f) => citesReviewItem(f.followUp, item)),
          ).length
        : 0;
    const next = linked.find(
      (other) => !seen.has(other.id) && !resolved.has(other.id) && outcome(other.id) !== "accepted",
    );
    if (outstanding > 0 || !next) return { taskId, outstanding };
    taskId = next.id;
  }
}

/**
 * Where a plan stands when a newer revision exists. `carried` tasks keep their result on the
 * revision that produced it; `remaining` tasks are what still needs approval and a run.
 */
export const RevisionTransition = Schema.Struct({
  fromRevision: PositiveInt,
  toRevision: PositiveInt,
  /** The older revision's open batch, which a transition settles. Absent when none is open. */
  batch: Schema.NullOr(
    Schema.Struct({
      id: TrimmedNonEmptyString,
      revision: PositiveInt,
      state: Schema.Literals(["running", "paused"]),
      reason: Schema.NullOr(Schema.String),
      claimed: NonNegativeInt,
      total: NonNegativeInt,
    }),
  ),
  carried: Schema.Array(
    Schema.Struct({
      taskId: Schema.String,
      revision: PositiveInt,
      approvalId: Schema.String,
      runId: Schema.String,
      attemptId: Schema.String,
      state: Schema.Literals(["accepted", "needs_review", "running"]),
    }),
  ),
  remaining: Schema.Array(
    Schema.Struct({
      taskId: Schema.String,
      why: Schema.Literals(["new", "changed", "follow_up", "needs_work", "not_finished"]),
    }),
  ),
});
export type RevisionTransition = typeof RevisionTransition.Type;

/** Why agent-assisted verification is not offered, or did not end in a report. Clients write the words. */
export const AgentVerificationReason = Schema.Literals([
  "provider_unsupported",
  "no_manual_steps",
  "timed_out",
  "stopped",
  "helper_failed",
  "interrupted",
]);
export type AgentVerificationReason = typeof AgentVerificationReason.Type;
export const AgentVerificationStatus = Schema.Struct({
  state: Schema.Literals(["running", "unsupported", "failed"]),
  /** The manual check the helper is on, or last was on. */
  index: Schema.optionalKey(NonNegativeInt),
  reason: Schema.optionalKey(AgentVerificationReason),
});
export type AgentVerificationStatus = typeof AgentVerificationStatus.Type;

export const PlannedTaskSnapshot = Schema.Struct({
  /** Attempts under earlier revisions, oldest first. Absent from a first revision, and from servers before 0.0.002. */
  earlierAttempts: Schema.optionalKey(Schema.Array(EarlierTaskAttempt)),
  checkShell: Schema.optionalKey(Schema.String),
  checkDirectory: Schema.optionalKey(Schema.NullOr(Schema.String)),
  supportsWorkflow: Schema.optionalKey(Schema.Literal(true)),
  supportsRequestAllowance: Schema.optionalKey(Schema.Literal(true)),
  reviewBatch: Schema.optionalKey(Schema.NullOr(ReviewBatch)),
  batch: Schema.optionalKey(Schema.NullOr(PlannedBatch)),
  batchSettings: Schema.optionalKey(PlannedTaskSettings),
  supportsReviewerSelection: Schema.optionalKey(Schema.Literal(true)),
  supportsTaskFollowUps: Schema.optionalKey(Schema.Literal(true)),
  /** Follow-up tasks linked to the result they follow, created with `addFollowUp`. */
  supportsFocusedFollowUps: Schema.optionalKey(Schema.Literal(true)),
  /** A corrective follow-up is approved and sent in one step with `dispatchFollowUp`. */
  supportsCorrectiveDispatch: Schema.optionalKey(Schema.Literal(true)),
  /** A planner's proposal can be saved and started as shown in one step with `acceptPlan`. */
  supportsPlanAcceptance: Schema.optionalKey(Schema.Literal(true)),
  /** A newer revision can be moved to with `transitionRevision`; `transition` says how. */
  supportsRevisionTransition: Schema.optionalKey(Schema.Literal(true)),
  transition: Schema.optionalKey(RevisionTransition),
  /** Tasks whose Needs work result is answered by accepted follow-ups. Their own decision stays. */
  resolvedTaskIds: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Manual checks take a failed or blocked result and a note, not only a confirmation. */
  supportsManualCheckResults: Schema.optionalKey(Schema.Literal(true)),
  /** Human decisions can pin the check results shown, including when dispatching a correction. */
  supportsDecisionChecks: Schema.optionalKey(Schema.Literal(true)),
  /** Review requests are kept with what the reviewer reported, and an open one can be stopped. */
  supportsReviewActivity: Schema.optionalKey(Schema.Literal(true)),
  supportsSecondOpinions: Schema.optionalKey(Schema.Literal(true)),
  /** The host understands verifyCheckWithAgent; each approval says whether its agent can. */
  supportsAgentVerification: Schema.optionalKey(Schema.Literal(true)),
  /** `startBatch` and `startWorkflow` take `background`, and the host drives such a batch. */
  supportsBackgroundBatches: Schema.optionalKey(Schema.Literal(true)),
  /** `approve` refuses when its `expectedSettings` are not the execution settings now. */
  supportsExpectedSettings: Schema.optionalKey(Schema.Literal(true)),
  revision: Schema.Number,
  plan: Schema.String,
  tasks: Tasks,
  approvals: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      taskId: Schema.String,
      checks: Schema.optionalKey(Schema.Array(CompletionEvidence)),
      approvedBy: Schema.String,
      requested: PlannedTaskSettings,
      status: Schema.String,
      runId: Schema.NullOr(Schema.String),
      runStatus: Schema.NullOr(Schema.String),
      submitted: Schema.NullOr(PlannedTaskSubmission),
      checkpoint: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            id: CheckpointId,
            status: Schema.String,
            turnCount: Schema.NullOr(NonNegativeInt),
            /** `snapshot`: Git kept no checkpoint, but the folder's own snapshots show what changed. */
            changes: Schema.optionalKey(Schema.Literal("snapshot")),
          }),
        ),
      ),
      checkEvidenceKey: Schema.optionalKey(Schema.String),
      agentVerification: Schema.optionalKey(AgentVerificationStatus),
      adviceStale: Schema.optionalKey(Schema.Boolean),
      adviceHistory: Schema.optionalKey(Schema.Array(TaskReviewAdvice)),
      refreshClaim: Schema.optionalKey(
        Schema.Struct({
          sequence: PositiveInt,
          state: Schema.Literals(["pending", "rejected", "saved"]),
        }),
      ),
      reviewDiagnostic: Schema.optionalKey(Schema.String),
      advice: Schema.optionalKey(Schema.NullOr(TaskReviewAdvice)),
      /** Second opinions on this exact attempt, oldest first. Each keeps its own evidence. */
      opinions: Schema.optionalKey(
        Schema.Array(Schema.Struct({ advice: TaskReviewAdvice, stale: Schema.Boolean })),
      ),
      /** Every review asked of this exact attempt, oldest first. */
      reviewRequests: Schema.optionalKey(Schema.Array(TaskReviewRecord)),
      /** Dependency installs a person ran for this attempt's checks. Prerequisites, never check results. */
      prerequisites: Schema.optionalKey(Schema.Array(CompletionPrerequisite)),
      /** What read-only agents reported about this attempt's checks. Evidence, never a check result. */
      agentReports: Schema.optionalKey(Schema.Array(AgentVerificationReport)),
      review: Schema.optional(Schema.NullOr(PlannedTaskReview)),
      /** AI review items of this Needs work result that no follow-up cites and nobody dismissed. */
      uncoveredFindings: Schema.optionalKey(Schema.Array(ReviewItemSelection)),
      /**
       * The same items before any follow-up too. On every Needs work result of exactly its attempt,
       * empty when nothing is open, from hosts that check `expectedOpenFindings`.
       */
      openFindings: Schema.optionalKey(Schema.Array(ReviewItemSelection)),
      /** Dismissals recorded for exactly this attempt, oldest first. */
      findingDismissals: Schema.optionalKey(Schema.Array(FindingDismissal)),
    }),
  ),
});

/**
 * The parts of an attempt that decide where its task stands. Plans passes whole snapshot attempts;
 * the attention summary reads only these, so both classify alike.
 */
export interface AttemptProgress {
  readonly id: string;
  readonly taskId: string;
  readonly status: string;
  readonly runId: string | null;
  readonly runStatus: string | null;
  readonly submitted: { readonly runId: string; readonly attemptId: string } | null;
  readonly review?:
    | {
        readonly runId: string;
        readonly attemptId: string;
        readonly decision: "accepted" | "needs_work";
        readonly reviewedAt?: string | undefined;
      }
    | null
    | undefined;
}

/** The decision recorded for this exact submitted attempt, if any. */
function recordedTaskReview<A extends AttemptProgress>(
  attempt: A,
): NonNullable<A["review"]> | null {
  const review = attempt.review;
  return review &&
    review.runId === attempt.runId &&
    review.runId === attempt.submitted?.runId &&
    review.attemptId === attempt.submitted?.attemptId
    ? (review as NonNullable<A["review"]>)
    : null;
}

function canReviewTaskResult<A extends AttemptProgress>(
  attempt: A,
): attempt is A & { submitted: NonNullable<A["submitted"]> } {
  return (
    attempt.review !== undefined &&
    !!attempt.submitted &&
    attempt.submitted.runId === attempt.runId &&
    (recordedTaskReview(attempt) !== null || isFinishedTaskRun(attempt.runStatus))
  );
}

/** One attempt's status as Plans shows it: its own hold or approval, otherwise its run's. */
function plannedAttemptStatus(attempt: AttemptProgress) {
  if (["held", "needs_reconciliation", "approved"].includes(attempt.status)) return attempt.status;
  return attempt.runStatus ?? attempt.status;
}

/**
 * An attempt the agent was never sent: it needs reconciliation and its approval never passed the
 * submit gate, which records the submission before the provider is called. Strictly `null`: an
 * attempt with a submission, run or not, may have run.
 */
export function plannedAttemptNeverStarted(attempt: AttemptProgress): boolean {
  return attempt.submitted === null && plannedAttemptStatus(attempt) === "needs_reconciliation";
}

/**
 * The same reading of a Needs you item. Strictly `null`: older servers send no `attemptId`, which
 * says nothing about whether the task ran.
 */
export function attentionNeverStarted(
  item: Pick<PlannedTaskAttentionItem, "kind" | "status" | "attemptId">,
): boolean {
  return (
    item.kind === "blocked" && item.status === "needs_reconciliation" && item.attemptId === null
  );
}

export type PlannedTaskProgress =
  | "notStarted"
  | "inProgress"
  | "needsReview"
  | "accepted"
  | "needsAttention";

/** Where a task stands, from its latest attempt. Plans and the attention list both use this. */
function plannedTaskProgress(latest: AttemptProgress | undefined): PlannedTaskProgress {
  if (!latest) return "notStarted";
  switch (plannedAttemptStatus(latest)) {
    case "approved":
      return "notStarted";
    case "queued":
    case "admitting":
    case "submitting":
    case "submitted":
    case "preparing":
    case "starting":
    case "running":
    case "waiting":
      return "inProgress";
    case "completed": {
      const review = recordedTaskReview(latest);
      if (review) return review.decision === "accepted" ? "accepted" : "needsAttention";
      return "needsReview";
    }
    default:
      return "needsAttention";
  }
}

/** Something in a thread's latest plan that waits for its owner. */
export const PlannedTaskAttentionItem = Schema.Struct({
  threadId: ThreadId,
  revision: Schema.Number,
  /** Tasks never approved, a finished result to review, or an attempt that stopped or is held. */
  kind: Schema.Literals(["approve", "review", "blocked"]),
  /** The result already has a decision, but some findings still need attention. */
  reviewFindings: Schema.optionalKey(Schema.Literal(true)),
  /** The task, or the first of several still to approve. */
  taskId: Schema.String,
  /** That task's number and subject (`taskName`); absent from older servers. */
  taskNumber: Schema.optional(Schema.String),
  taskTitle: Schema.optional(Schema.String),
  /** How many tasks are still to approve. */
  count: Schema.Number,
  /** The attempt to open, when there is one. */
  approvalId: Schema.NullOr(Schema.String),
  /** The attempt's status as Plans shows it. */
  status: Schema.NullOr(Schema.String),
  /** The conversation run the attempt started; absent from servers before the project overview. */
  runId: Schema.optional(Schema.NullOr(Schema.String)),
  /** The attempt Plans names in its result, once submitted; absent from servers before Preview.29. */
  attemptId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type PlannedTaskAttentionItem = typeof PlannedTaskAttentionItem.Type;

/**
 * Where one task of a thread's latest plan stands when it is not waiting for its owner, or a
 * decision recorded in the last week on a revision the plan has since moved past.
 */
export const PlannedTaskWorkItem = Schema.Struct({
  threadId: ThreadId,
  revision: Schema.Number,
  taskId: Schema.String,
  /** As on an attention item; absent for results listed from an earlier revision. */
  taskNumber: Schema.optional(Schema.String),
  taskTitle: Schema.optional(Schema.String),
  /** The latest attempt, which the overview opens. */
  approvalId: Schema.String,
  /**
   * Running now, approved and waiting its turn or a start, or a result its owner has decided.
   */
  state: Schema.Literals(["running", "queued", "accepted", "needs_work"]),
  /** The attempt's status as Plans shows it. */
  status: Schema.String,
  /**
   * On an approved task: true when only its owner's Start runs it, false when an open batch starts
   * it in its turn. Absent from servers that do not say.
   */
  awaitsStart: Schema.optionalKey(Schema.Boolean),
  /** The conversation run it started, once it has one. */
  runId: Schema.NullOr(Schema.String),
  /** When its run finished, for results. */
  completedAt: Schema.NullOr(Schema.String),
  /** When its owner recorded the decision, for decided results. */
  decidedAt: Schema.NullOr(Schema.String),
  /** The attempt Plans names in its result, once submitted; absent from servers before Preview.29. */
  attemptId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type PlannedTaskWorkItem = typeof PlannedTaskWorkItem.Type;

/**
 * A decided result of a thread's latest revision that still asks something of its owner, as
 * {@link plannedDecidedAction} reads it. Kept apart from `items`, whose kinds older clients decode
 * strictly.
 */
export const PlannedTaskActionItem = Schema.Struct({
  ...PlannedTaskWorkItem.fields,
  action: Schema.Literals(["check", "revise"]),
});
export type PlannedTaskActionItem = typeof PlannedTaskActionItem.Type;

/** A batch that stopped and waits for its owner to resume or end it. */
export const PlannedBatchAttentionItem = Schema.Struct({
  threadId: ThreadId,
  batchId: Schema.String,
  /** The revision the batch was approved on, and the latest saved one. */
  revision: Schema.Number,
  latestRevision: Schema.Number,
  /** How many of its tasks have been started, out of how many. */
  claimed: Schema.Number,
  total: Schema.Number,
  reason: Schema.NullOr(Schema.String),
  /**
   * Set on a running batch whose current result is accepted and that has not gone on: it waits to
   * be resumed. The number and title name that task. Absent on paused batches and older servers.
   */
  acceptedTaskId: Schema.optional(Schema.String),
  taskNumber: Schema.optional(Schema.String),
  taskTitle: Schema.optional(Schema.String),
  /** The host drives this batch, as `PlannedBatch.background` says. Absent from older servers. */
  background: Schema.optionalKey(Schema.Literal(true)),
});
export type PlannedBatchAttentionItem = typeof PlannedBatchAttentionItem.Type;

export const PlannedTaskAttention = Schema.Struct({
  items: Schema.Array(PlannedTaskAttentionItem),
  /** Paused batches. Absent from servers before 0.0.002. */
  batches: Schema.optional(Schema.Array(PlannedBatchAttentionItem)),
  /** Absent from servers before the project overview. */
  work: Schema.optional(Schema.Array(PlannedTaskWorkItem)),
  /** What decided results still ask; `work` is history. Absent from older servers. */
  actions: Schema.optional(Schema.Array(PlannedTaskActionItem)),
});

/** How a summary item names its task; nothing when the plan's task text is not at hand. */
function headlines(
  tasks: ReadonlyArray<{
    readonly id: string;
    readonly instructions?: string | undefined;
    readonly followUp?: { readonly of: { readonly taskId: string } } | undefined;
  }>,
) {
  const numbers = taskNumbers(tasks as ReadonlyArray<TaskShape>);
  return (taskId: string) => {
    const task = tasks.find((candidate) => candidate.id === taskId);
    return task?.instructions === undefined
      ? {}
      : {
          taskNumber: numbers.get(taskId)!,
          taskTitle: taskSubject({ instructions: task.instructions, followUp: task.followUp }),
        };
  };
}

/**
 * What a saved plan asks of its owner. A Needs work decision and an approved task waiting to start
 * are not repeated here; its `work` entry says who starts it. A task its corrective tasks answer, or
 * an earlier Needs work result still holds, is never offered for approval; once its corrective tasks
 * are all accepted, its own result waits for the rest to be corrected or dismissed.
 */
export function plannedTaskAttention(
  threadId: ThreadId,
  plan: {
    readonly revision: number;
    readonly tasks: ReadonlyArray<{
      readonly id: string;
      readonly instructions?: string | undefined;
      /** The result a corrective task answers (`TaskFollowUp["of"]`). */
      readonly followUp?:
        | {
            readonly of: {
              readonly taskId: string;
              readonly revision: number;
              readonly approvalId: string;
              readonly runId: string;
              readonly attemptId: string;
            };
          }
        | undefined;
    }>;
    readonly approvals: ReadonlyArray<AttemptProgress>;
    /** What a newer revision keeps of earlier results, and the tasks follow-ups have answered. */
    readonly transition?:
      | (Pick<RevisionTransition, "carried"> & Partial<Pick<RevisionTransition, "remaining">>)
      | undefined;
    readonly resolvedTaskIds?: ReadonlyArray<string> | undefined;
  },
): PlannedTaskAttentionItem[] {
  const items: PlannedTaskAttentionItem[] = [];
  const unapproved: string[] = [];
  const named = headlines(plan.tasks);
  const latestOf = (taskId: string) =>
    plan.approvals.filter((attempt) => attempt.taskId === taskId).at(-1);
  const accepted = (taskId: string) =>
    plannedTaskProgress(latestOf(taskId)) === "accepted" ||
    plan.transition?.carried.some(
      (entry) => entry.taskId === taskId && entry.state === "accepted",
    ) === true ||
    plan.resolvedTaskIds?.includes(taskId) === true;
  // An earlier revision's Needs work still standing waits for a correction, not for approval.
  const standsOnNeedsWork = (taskId: string) =>
    plan.transition?.remaining?.some(
      (entry) => entry.taskId === taskId && entry.why === "needs_work",
    ) === true;
  for (const task of plan.tasks) {
    const latest = latestOf(task.id);
    const progress = plannedTaskProgress(latest);
    const at = { threadId, revision: plan.revision, taskId: task.id, count: 1, ...named(task.id) };
    const kept = plan.transition?.carried.find((entry) => entry.taskId === task.id);
    const corrections = plan.tasks.filter((other) => other.followUp?.of.taskId === task.id);
    if (!latest && !kept && !plan.resolvedTaskIds?.includes(task.id) && corrections.length > 0) {
      const of = corrections.at(-1)!.followUp!.of;
      if (corrections.every((correction) => accepted(correction.id)))
        items.push({
          ...at,
          revision: of.revision,
          kind: "review",
          reviewFindings: true,
          approvalId: of.approvalId,
          status: "completed",
          runId: of.runId,
          attemptId: of.attemptId,
        });
    } else if (!latest && (kept || plan.resolvedTaskIds?.includes(task.id))) {
      // Its result stays on its own revision. Only one nobody has decided still waits for its owner.
      if (kept?.state === "needs_review")
        items.push({
          ...at,
          revision: kept.revision,
          kind: "review",
          approvalId: kept.approvalId,
          status: "completed",
          runId: kept.runId,
          attemptId: kept.attemptId,
        });
    } else if (!latest) {
      if (!standsOnNeedsWork(task.id)) unapproved.push(task.id);
    } else if (progress === "needsReview" && canReviewTaskResult(latest))
      items.push({
        ...at,
        kind: "review",
        approvalId: latest.id,
        status: "completed",
        runId: latest.runId,
        attemptId: latest.submitted?.attemptId ?? null,
      });
    else if (progress === "needsAttention" && recordedTaskReview(latest) === null)
      items.push({
        ...at,
        kind: "blocked",
        approvalId: latest.id,
        status: plannedAttemptStatus(latest),
        runId: latest.runId,
        attemptId: latest.submitted?.attemptId ?? null,
      });
  }
  if (unapproved.length > 0) {
    items.unshift({
      threadId,
      revision: plan.revision,
      kind: "approve",
      taskId: unapproved[0]!,
      ...named(unapproved[0]!),
      count: unapproved.length,
      approvalId: null,
      status: null,
    });
  }
  return items;
}

/**
 * The rest of a saved plan, by the same rule: tasks at work or waiting their turn, and results
 * whose owner has decided. Together with {@link plannedTaskAttention} it covers every approved task.
 */
export function plannedTaskWork(
  threadId: ThreadId,
  plan: {
    readonly revision: number;
    readonly tasks: ReadonlyArray<{
      readonly id: string;
      readonly instructions?: string | undefined;
      readonly followUp?: { readonly of: { readonly taskId: string } } | undefined;
    }>;
    readonly approvals: ReadonlyArray<AttemptProgress & { readonly completedAt?: string | null }>;
    /** Tasks whose Needs work decision accepted follow-ups have answered. */
    readonly resolvedTaskIds?: ReadonlyArray<string> | undefined;
    /** Approvals an open batch holds and has not started. Without it, who starts one is not said. */
    readonly batchHeld?: ReadonlySet<string> | undefined;
  },
): PlannedTaskWorkItem[] {
  const work: PlannedTaskWorkItem[] = [];
  const named = headlines(plan.tasks);
  for (const task of plan.tasks) {
    if (plan.resolvedTaskIds?.includes(task.id)) continue;
    const latest = plan.approvals.filter((attempt) => attempt.taskId === task.id).at(-1);
    if (!latest) continue;
    const status = plannedAttemptStatus(latest);
    const progress = plannedTaskProgress(latest);
    const review = recordedTaskReview(latest);
    const state =
      progress === "inProgress"
        ? status === "queued"
          ? "queued"
          : "running"
        : status === "approved"
          ? "queued"
          : review
            ? review.decision
            : null;
    if (state === null) continue;
    work.push({
      threadId,
      revision: plan.revision,
      taskId: task.id,
      ...named(task.id),
      approvalId: latest.id,
      state,
      status,
      ...(status === "approved" && plan.batchHeld
        ? { awaitsStart: !plan.batchHeld.has(latest.id) }
        : {}),
      runId: latest.runId,
      completedAt: latest.completedAt ?? null,
      decidedAt: review?.reviewedAt ?? null,
      attemptId: latest.submitted?.attemptId ?? null,
    });
  }
  return work;
}

/**
 * What a decided result of the LATEST saved revision still asks; earlier revisions ask nothing.
 * "check": decided on an attempt that did not complete. "revise": Needs work, no follow-up, and no
 * batch open (running or paused, from any server run). The Plans card and Needs you both read it.
 * A task standing on an earlier revision's Needs work has no attempt here, so it asks nothing.
 */
export function plannedDecidedAction(
  plan: {
    readonly tasks: ReadonlyArray<{
      readonly id: string;
      readonly followUp?: { readonly of: { readonly taskId: string } } | undefined;
    }>;
    readonly approvals: ReadonlyArray<AttemptProgress>;
    readonly resolvedTaskIds?: ReadonlyArray<string> | undefined;
  },
  taskId: string,
  batchOpen: boolean,
): PlannedTaskActionItem["action"] | null {
  if (plan.resolvedTaskIds?.includes(taskId)) return null;
  const latest = plan.approvals.filter((attempt) => attempt.taskId === taskId).at(-1);
  const review = latest && recordedTaskReview(latest);
  if (!latest || !review) return null;
  if (plannedAttemptStatus(latest) !== "completed") return "check";
  if (review.decision !== "needs_work" || batchOpen) return null;
  return plan.tasks.some((task) => task.followUp?.of.taskId === taskId) ? null : "revise";
}

/** {@link plannedDecidedAction} for every task of the latest revision, as its work entry. */
export function plannedTaskActions(
  threadId: ThreadId,
  plan: Parameters<typeof plannedTaskWork>[1],
  batchOpen: boolean,
): PlannedTaskActionItem[] {
  return plannedTaskWork(threadId, plan).flatMap((entry) => {
    const action = plannedDecidedAction(plan, entry.taskId, batchOpen);
    return action ? [{ ...entry, action }] : [];
  });
}

export class PlanConflict extends Schema.TaggedError<PlanConflict>()(
  "PlanConflict",
  {
    message: Schema.String,
  },
  { httpApiStatus: 409 },
) {}
