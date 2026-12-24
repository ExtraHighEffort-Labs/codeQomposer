import * as Schema from "effect/Schema";
import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/**
 * Usage built only from what providers reported and the timestamps the server already records.
 * `total` is null when no request in the group reported that counter, so an unknown value is never
 * shown as zero; `missing` says how many requests did not report it.
 */
export const UsageCount = Schema.Struct({
  total: Schema.NullOr(NonNegativeInt),
  reported: NonNegativeInt,
  missing: NonNegativeInt,
});
export type UsageCount = typeof UsageCount.Type;

export const UsageRequestKind = Schema.Literals([
  "planning",
  "implementation",
  "review",
  "helper",
  "conversation",
]);
export type UsageRequestKind = typeof UsageRequestKind.Type;

/**
 * Who started a request. `application`: codeQomposer sent it (a message, a task, a review, a
 * helper). `providerNative`: the provider continued on its own inside an attempt codeQomposer
 * started. `localControl`: a maintenance command such as /compact.
 */
export const UsageRequestOrigin = Schema.Literals([
  "application",
  "providerNative",
  "localControl",
]);
export type UsageRequestOrigin = typeof UsageRequestOrigin.Type;

/** How a request ended, from the server's records: one word for every kind of request. */
export const UsageRequestResult = Schema.Literals([
  "succeeded",
  "failed",
  "interrupted",
  "pending",
]);
export type UsageRequestResult = typeof UsageRequestResult.Type;

/** `pending` is a request that has not settled, so its counters are not final. */
export const UsageReportStatus = Schema.Literals(["complete", "partial", "unavailable", "pending"]);
export type UsageReportStatus = typeof UsageReportStatus.Type;

/**
 * A full plan the server sent into a running short-form task after a compaction. `queued`: handed
 * to the provider, not yet confirmed. `acknowledged`: the provider read it. `rejected`: refused or
 * dropped unread. `uncertain`: no answer either way, so it is not counted as delivered.
 */
export const PlanRestoreState = Schema.Literals([
  "queued",
  "acknowledged",
  "rejected",
  "uncertain",
]);
export type PlanRestoreState = typeof PlanRestoreState.Type;

export const PlanDeliveryRecord = Schema.Struct({
  mode: Schema.Literals(["everyTask", "oncePerContext"]),
  form: Schema.Literals(["full", "reference"]),
  /** Characters of the exact task text the server sent; a size of what was sent, not a token count. */
  chars: NonNegativeInt,
  /** Why the task took this form, as the server recorded it (for example `at_start_restarted`). */
  reason: Schema.String,
  restore: Schema.NullOr(PlanRestoreState),
  /** Characters of that restore, counted apart from `chars`. */
  restoreChars: Schema.NullOr(NonNegativeInt),
});
export type PlanDeliveryRecord = typeof PlanDeliveryRecord.Type;

/** One request: a native agent turn, a review or a helper request. */
export const UsageRequestRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: UsageRequestKind,
  origin: UsageRequestOrigin,
  /** `native_turn` for agent turns; the text-generation operation for reviews and helpers. */
  operation: TrimmedNonEmptyString,
  /** The conversation and project it served; null when the server cannot tell. */
  threadId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
  taskId: Schema.NullOr(Schema.String),
  revision: Schema.NullOr(NonNegativeInt),
  approvalId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  attemptId: Schema.NullOr(Schema.String),
  /** Provider instance id and the model requested or, where the provider said so, the one it ran. */
  provider: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  /** The record's own status word: a provider turn's or attempt's status, or a helper's outcome. */
  outcome: Schema.String,
  result: UsageRequestResult,
  usageStatus: UsageReportStatus,
  /** When the work was asked for (a run's request; the start for helpers), started and ended. */
  requestedAt: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  /** Waiting before the provider started, and the provider's own time; null when not recorded. */
  queueMs: Schema.NullOr(NonNegativeInt),
  executionMs: Schema.NullOr(NonNegativeInt),
  /** Input includes cache reads and writes; reasoning is part of output. Null means not reported. */
  inputTokens: Schema.NullOr(NonNegativeInt),
  cachedInputTokens: Schema.NullOr(NonNegativeInt),
  cacheWriteTokens: Schema.NullOr(NonNegativeInt),
  outputTokens: Schema.NullOr(NonNegativeInt),
  reasoningTokens: Schema.NullOr(NonNegativeInt),
  internalTurns: Schema.NullOr(NonNegativeInt),
  /** Work the provider reported beyond the main agent, such as native subagents and compaction. */
  otherInputTokens: Schema.NullOr(NonNegativeInt),
  otherOutputTokens: Schema.NullOr(NonNegativeInt),
  delivery: Schema.NullOr(PlanDeliveryRecord),
  /** Messages codeQomposer itself sent into this running turn (a plan restore); part of its usage. */
  serverSteers: NonNegativeInt,
  /**
   * A native turn's latest request's cache, derived by the server: the lifetime from the 5m or 1h
   * bucket it wrote, the expiry as its start plus that. Null is not recorded and never assumed.
   */
  cacheTtlMs: Schema.optionalKey(Schema.NullOr(PositiveInt)),
  cacheExpiresAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** When a person recorded their decision on a native turn's attempt; null when none is. */
  decidedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type UsageRequestRecord = typeof UsageRequestRecord.Type;

export const UsageTotals = Schema.Struct({
  /** Requests codeQomposer sent: messages, tasks, reviews and helpers. Not the provider's own turns. */
  requests: NonNegativeInt,
  /** Turns the provider ran on its own inside an attempt codeQomposer started. */
  providerNativeTurns: NonNegativeInt,
  /** Maintenance commands such as /compact. */
  localControlCommands: NonNegativeInt,
  /** Messages codeQomposer sent into running turns; see `UsageRequestRecord.serverSteers`. */
  serverSteers: NonNegativeInt,
  results: Schema.Struct({
    succeeded: NonNegativeInt,
    failed: NonNegativeInt,
    interrupted: NonNegativeInt,
    pending: NonNegativeInt,
  }),
  internalTurns: UsageCount,
  inputTokens: UsageCount,
  cachedInputTokens: UsageCount,
  cacheWriteTokens: UsageCount,
  outputTokens: UsageCount,
  reasoningTokens: UsageCount,
  otherInputTokens: UsageCount,
  otherOutputTokens: UsageCount,
  /** Sums of each settled record's own times; overlapping work counts separately. */
  queueMs: UsageCount,
  executionMs: UsageCount,
  status: Schema.Struct({
    complete: NonNegativeInt,
    partial: NonNegativeInt,
    unavailable: NonNegativeInt,
    pending: NonNegativeInt,
  }),
  models: Schema.Array(
    Schema.Struct({ provider: Schema.NullOr(Schema.String), model: Schema.NullOr(Schema.String) }),
  ),
});
export type UsageTotals = typeof UsageTotals.Type;

export const TaskUsage = Schema.Struct({
  taskId: Schema.String,
  revision: NonNegativeInt,
  /** Every approval of this task in the thread, in order; each is one attempt. */
  approvalIds: Schema.Array(Schema.String),
  delivery: Schema.Array(PlanDeliveryRecord),
  implementation: UsageTotals,
  review: UsageTotals,
  total: UsageTotals,
});
export type TaskUsage = typeof TaskUsage.Type;

/** What a usage report covers: one conversation, a project, or work no conversation owns. */
export const UsageScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("thread"), threadId: ThreadId }),
  Schema.Struct({ kind: Schema.Literal("project"), projectId: ProjectId }),
  Schema.Struct({ kind: Schema.Literal("unattributed") }),
]);
export type UsageScope = typeof UsageScope.Type;

export const WorkflowUsage = Schema.Struct({
  version: Schema.Literal(3),
  scope: UsageScope,
  /** The server that answered; a report never mixes environments. */
  environmentId: Schema.NullOr(Schema.String),
  generatedAt: Schema.String,
  /** First request to last settled request; null until one has both. */
  wallClockMs: Schema.NullOr(NonNegativeInt),
  workflow: UsageTotals,
  byKind: Schema.Struct({
    planning: UsageTotals,
    implementation: UsageTotals,
    review: UsageTotals,
    helper: UsageTotals,
    conversation: UsageTotals,
  }),
  tasks: Schema.Array(TaskUsage),
  /** Conversations the report covers, so a reader can tell what is in it. */
  threads: Schema.Array(
    Schema.Struct({ threadId: Schema.String, title: Schema.NullOr(Schema.String) }),
  ),
  /** Helper requests no conversation or project could be tied to; listed, never folded in elsewhere. */
  unattributedHelpers: NonNegativeInt,
  requests: Schema.Array(UsageRequestRecord),
});
export type WorkflowUsage = typeof WorkflowUsage.Type;

export const WorkflowUsageQuery = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  projectId: Schema.optional(ProjectId),
  /** Helper requests tied to no conversation or project. */
  unattributed: Schema.optional(Schema.Literals(["true"])),
});
export type WorkflowUsageQuery = typeof WorkflowUsageQuery.Type;

const COUNTERS = [
  "internalTurns",
  "inputTokens",
  "cachedInputTokens",
  "cacheWriteTokens",
  "outputTokens",
  "reasoningTokens",
  "otherInputTokens",
  "otherOutputTokens",
] as const;

const count = (values: ReadonlyArray<number | null>): UsageCount => {
  const reported = values.filter((value): value is number => value !== null);
  return {
    total: reported.length === 0 ? null : reported.reduce((sum, value) => sum + value, 0),
    reported: reported.length,
    missing: values.length - reported.length,
  };
};

/** Totals for a group of records. Pending records count as requests but never as reported usage. */
export function summarizeUsage(records: ReadonlyArray<UsageRequestRecord>): UsageTotals {
  const settled = (record: UsageRequestRecord, value: number | null) =>
    record.usageStatus === "pending" ? null : value;
  const counters = Object.fromEntries(
    COUNTERS.map((key) => [key, count(records.map((record) => settled(record, record[key])))]),
  ) as Record<(typeof COUNTERS)[number], UsageCount>;
  const models = new Map<string, { provider: string | null; model: string | null }>();
  for (const record of records)
    models.set(`${record.provider ?? ""}\u0000${record.model ?? ""}`, {
      provider: record.provider,
      model: record.model,
    });
  const status = { complete: 0, partial: 0, unavailable: 0, pending: 0 };
  for (const record of records) status[record.usageStatus] += 1;
  const results = { succeeded: 0, failed: 0, interrupted: 0, pending: 0 };
  for (const record of records) results[record.result] += 1;
  const origin = (value: UsageRequestOrigin) =>
    records.filter((record) => record.origin === value).length;
  return {
    requests: origin("application"),
    providerNativeTurns: origin("providerNative"),
    localControlCommands: origin("localControl"),
    serverSteers: records.reduce((sum, record) => sum + record.serverSteers, 0),
    results,
    ...counters,
    queueMs: count(records.map((record) => record.queueMs)),
    executionMs: count(records.map((record) => settled(record, record.executionMs))),
    status,
    models: [...models.values()],
  };
}

/** Builds the per-task and overall totals from the records of one report. */
export function buildWorkflowUsage(input: {
  readonly scope: UsageScope;
  readonly environmentId: string | null;
  readonly generatedAt: string;
  readonly records: ReadonlyArray<UsageRequestRecord>;
  readonly threads: ReadonlyArray<{ readonly threadId: string; readonly title: string | null }>;
  readonly tasks: ReadonlyArray<{
    readonly taskId: string;
    readonly revision: number;
    readonly approvalIds: ReadonlyArray<string>;
  }>;
}): WorkflowUsage {
  const kinds = ["planning", "implementation", "review", "helper", "conversation"] as const;
  const byKind = Object.fromEntries(
    kinds.map((kind) => [
      kind,
      summarizeUsage(input.records.filter((record) => record.kind === kind)),
    ]),
  ) as WorkflowUsage["byKind"];
  const starts = input.records.flatMap((r) => {
    const at = r.requestedAt ?? r.startedAt;
    return at ? [Date.parse(at)] : [];
  });
  const ends = input.records.flatMap((r) => (r.completedAt ? [Date.parse(r.completedAt)] : []));
  const wallClockMs =
    starts.length === 0 || ends.length === 0
      ? null
      : Math.max(0, Math.max(...ends) - Math.min(...starts));
  return {
    version: 3,
    scope: input.scope,
    environmentId: input.environmentId,
    generatedAt: input.generatedAt,
    wallClockMs: Number.isFinite(wallClockMs) ? wallClockMs : null,
    workflow: summarizeUsage(input.records),
    byKind,
    tasks: input.tasks.map((task) => {
      const ids = new Set(task.approvalIds);
      const own = input.records.filter(
        (record) => record.approvalId !== null && ids.has(record.approvalId),
      );
      const implementation = own.filter((record) => record.kind === "implementation");
      return {
        taskId: task.taskId,
        revision: task.revision,
        approvalIds: [...task.approvalIds],
        delivery: implementation.flatMap((record) => (record.delivery ? [record.delivery] : [])),
        implementation: summarizeUsage(implementation),
        review: summarizeUsage(own.filter((record) => record.kind === "review")),
        total: summarizeUsage(own),
      };
    }),
    threads: [...input.threads],
    unattributedHelpers: input.records.filter(
      (record) => record.kind === "helper" && record.threadId === null && record.projectId === null,
    ).length,
    requests: [...input.records],
  };
}
