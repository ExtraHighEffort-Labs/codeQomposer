import {
  buildWorkflowUsage,
  isPlannedTaskMessage,
  isPlanProposalMessage,
  type PlanDeliveryRecord,
  type UsageReportStatus,
  type UsageRequestKind,
  type UsageRequestRecord,
  type UsageRequestResult,
  type UsageScope,
  type WorkflowUsage,
} from "@t3tools/contracts";
import { threadDisplayTitle } from "@t3tools/shared/localNaming";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import * as HelperUsageLedger from "../usage/HelperUsageLedger.ts";

function restoreState(reason: string | null, settled: boolean): PlanDeliveryRecord["restore"] {
  if (reason === null || reason === "acknowledged" || reason === "rejected") return reason;
  if (reason === "restore_not_delivered") return "rejected";
  return reason === "queued" && !settled ? "queued" : "uncertain";
}

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

const parseUsage = (json: string | null): Record<string, unknown> | null => {
  if (json === null) return null;
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const between = (from: string | null, to: string | null): number | null => {
  if (from === null || to === null) return null;
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (end >= start) return end - start;
  // Codex reports a turn's end in whole seconds; a turn shorter than that seconds-granular end
  // is measured at the same precision instead of being dropped.
  if (end % 1000 === 0 && start - end < 1000) return end - Math.floor(start / 1000) * 1000;
  return null;
};

const reportStatus = (value: unknown): Exclude<UsageReportStatus, "pending"> =>
  value === "complete" || value === "partial" ? value : "unavailable";

/** A provider turn's or run attempt's status as a request result. */
const turnResult = (status: string): UsageRequestResult =>
  status === "completed"
    ? "succeeded"
    : status === "failed"
      ? "failed"
      : status === "interrupted" || status === "cancelled"
        ? "interrupted"
        : "pending";

const SETTLED = new Set(["completed", "failed", "interrupted", "cancelled"]);

const recorded = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/** Said of every record that is not a provider turn with these recorded. */
const NO_TURN_FACTS = { cacheTtlMs: null, cacheExpiresAt: null, decidedAt: null } as const;

const attemptKey = (approvalId: string, runId: string | null, attemptId: string | null) =>
  `${approvalId}\u0000${runId ?? ""}\u0000${attemptId ?? ""}`;

const isMaintenance = (text: string | null) =>
  text !== null && ["/compact", "/logout"].includes(text.trim().toLowerCase());

const UNSET = {
  inputTokens: null,
  cachedInputTokens: null,
  cacheWriteTokens: null,
  outputTokens: null,
  reasoningTokens: null,
  internalTurns: null,
  otherInputTokens: null,
  otherOutputTokens: null,
} as const;

/**
 * Usage of a conversation, a project, or the helper work no conversation owns, from the server's
 * own records. Each root provider turn is one request; the first turn of an attempt is the
 * application's submission and later ones are the provider's own. An attempt that ended without a
 * provider turn is a request whose usage is unknown, never zero.
 */
export const read = Effect.fn("WorkflowUsage.read")(function* (
  sql: SqlClient.SqlClient,
  scope: UsageScope,
  environmentId: string | null = null,
) {
  yield* HelperUsageLedger.initialize(sql);
  const tables = new Set(
    (yield* sql<{
      name: string;
    }>`SELECT name FROM sqlite_master WHERE type='table' AND name IN
      ('harness_task_approvals','harness_task_deliveries','harness_task_reviews')`).map(
      (t) => t.name,
    ),
  );
  const threads =
    scope.kind === "thread"
      ? yield* sql<{
          threadId: string;
          projectId: string | null;
          title: string | null;
          titleRenamed: number | null;
        }>`SELECT ${scope.threadId} AS threadId,
            (SELECT project_id FROM orchestration_v2_projection_threads WHERE thread_id=${scope.threadId}) AS projectId,
            (SELECT title FROM orchestration_v2_projection_threads WHERE thread_id=${scope.threadId}) AS title,
            (SELECT json_extract(payload_json,'$.titleRenamed') FROM orchestration_v2_projection_threads
              WHERE thread_id=${scope.threadId}) AS titleRenamed`
      : scope.kind === "project"
        ? yield* sql<{
            threadId: string;
            projectId: string | null;
            title: string | null;
            titleRenamed: number | null;
          }>`SELECT thread_id AS threadId,project_id AS projectId,title,
              json_extract(payload_json,'$.titleRenamed') AS titleRenamed FROM orchestration_v2_projection_threads
            WHERE project_id=${scope.projectId} AND deleted_at IS NULL ORDER BY created_at`
        : [];
  const threadIds = threads.map((thread) => thread.threadId);
  const projectOf = new Map(threads.map((thread) => [thread.threadId, thread.projectId]));
  const inThreads = sql.in(threadIds.length === 0 ? [""] : threadIds);
  const runs = yield* sql<{
    runId: string;
    threadId: string;
    messageId: string | null;
    messageText: string | null;
    provider: string | null;
    requestedModel: string | null;
    requestedAt: string | null;
    status: string;
  }>`SELECT r.run_id AS runId,r.thread_id AS threadId,json_extract(r.payload_json,'$.userMessageId') AS messageId,
      (SELECT json_extract(m.payload_json,'$.text') FROM orchestration_v2_projection_messages m
        WHERE m.message_id=json_extract(r.payload_json,'$.userMessageId')) AS messageText,
      json_extract(r.payload_json,'$.modelSelection.instanceId') AS provider,
      json_extract(r.payload_json,'$.modelSelection.model') AS requestedModel,
      r.requested_at AS requestedAt,r.status
    FROM orchestration_v2_projection_runs r WHERE r.thread_id IN ${inThreads}`;
  const turns = yield* sql<{
    id: string;
    runId: string;
    attemptId: string | null;
    status: string;
    startedAt: string | null;
    completedAt: string | null;
    usage: string | null;
    model: string | null;
    cacheTtlMs: number | null;
    cacheExpiresAt: string | null;
    first: number;
  }>`SELECT t.provider_turn_id AS id,a.run_id AS runId,t.run_attempt_id AS attemptId,t.status,
      t.started_at AS startedAt,t.completed_at AS completedAt,
      json_extract(t.payload_json,'$.turnTokenUsage') AS usage,
      json_extract(t.payload_json,'$.model') AS model,
      json_extract(t.payload_json,'$.tokenUsage.promptCacheTtlMs') AS cacheTtlMs,
      json_extract(t.payload_json,'$.tokenUsage.promptCacheExpiresAt') AS cacheExpiresAt,
      t.ordinal=(SELECT min(o.ordinal) FROM orchestration_v2_projection_provider_turns o
        WHERE o.run_attempt_id=t.run_attempt_id AND o.node_id=t.node_id) AS first
    FROM orchestration_v2_projection_provider_turns t
    JOIN orchestration_v2_projection_run_attempts a
      ON a.attempt_id=t.run_attempt_id AND a.root_node_id=t.node_id
    WHERE t.thread_id IN ${inThreads}
    ORDER BY t.started_at,t.ordinal`;
  // Attempts that ran or ended without any provider turn: queued and superseded ones sent nothing.
  const bareAttempts = yield* sql<{
    attemptId: string;
    runId: string;
    status: string;
    startedAt: string | null;
    completedAt: string | null;
  }>`SELECT a.attempt_id AS attemptId,a.run_id AS runId,a.status,
      json_extract(a.payload_json,'$.startedAt') AS startedAt,
      json_extract(a.payload_json,'$.completedAt') AS completedAt
    FROM orchestration_v2_projection_run_attempts a
    WHERE a.thread_id IN ${inThreads} AND a.status NOT IN ('pending','superseded','completed')
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_turns t
        WHERE t.run_attempt_id=a.attempt_id AND t.node_id=a.root_node_id)
    ORDER BY a.rowid`;
  const approvals = tables.has("harness_task_approvals")
    ? yield* sql<{
        id: string;
        threadId: string;
        taskId: string;
        revision: number;
        runId: string | null;
      }>`SELECT id,thread_id AS threadId,task_id AS taskId,revision,run_id AS runId FROM harness_task_approvals
        WHERE thread_id IN ${inThreads} ORDER BY rowid`
    : [];
  // Some old databases predate the restore columns. Reading usage must leave those tables intact.
  const deliveryColumns = new Set(
    tables.has("harness_task_deliveries")
      ? (yield* sql<{
          name: string;
        }>`SELECT name FROM pragma_table_info('harness_task_deliveries')`).map(
          (column) => column.name,
        )
      : [],
  );
  const deliveries = tables.has("harness_task_deliveries")
    ? yield* sql<{
        approvalId: string;
        mode: string;
        form: string;
        reason: string;
        chars: number;
        restoreReason: string | null;
        restoreChars: number | null;
      }>`SELECT approval_id AS approvalId,mode,form,reason,length(text) AS chars,
        ${deliveryColumns.has("restore_reason") ? sql.literal("restore_reason") : null} AS restoreReason,
        ${deliveryColumns.has("restore_text") ? sql.literal("length(restore_text)") : null} AS restoreChars
        FROM harness_task_deliveries WHERE thread_id IN ${inThreads}`
    : [];
  const decisions =
    tables.has("harness_task_reviews") && tables.has("harness_task_approvals")
      ? yield* sql<{
          approvalId: string;
          runId: string | null;
          attemptId: string | null;
          decidedAt: string | null;
        }>`SELECT v.approval_id AS approvalId,json_extract(v.result,'$.runId') AS runId,
            json_extract(v.result,'$.attemptId') AS attemptId,
            json_extract(v.result,'$.reviewedAt') AS decidedAt
          FROM harness_task_reviews v JOIN harness_task_approvals a ON a.id=v.approval_id
          WHERE a.thread_id IN ${inThreads}`
      : [];
  const helpers = yield* sql<{
    id: string;
    operation: string;
    threadId: string | null;
    projectId: string | null;
    approvalId: string | null;
    runId: string | null;
    attemptId: string | null;
    provider: string;
    requestedModel: string;
    model: string | null;
    outcome: string;
    usageStatus: string;
    startedAt: string;
    completedAt: string | null;
    current: number;
    inputTokens: number | null;
    cachedInputTokens: number | null;
    cacheWriteTokens: number | null;
    outputTokens: number | null;
    reasoningTokens: number | null;
    internalTurns: number | null;
  }>`SELECT id,operation,thread_id AS threadId,project_id AS projectId,approval_id AS approvalId,
      run_id AS runId,attempt_id AS attemptId,provider,requested_model AS requestedModel,model,outcome,
      usage_status AS usageStatus,started_at AS startedAt,completed_at AS completedAt,
      coalesce(boot=(SELECT token FROM temp.harness_helper_boot),0) AS current,input_tokens AS inputTokens,
      cached_input_tokens AS cachedInputTokens,cache_write_tokens AS cacheWriteTokens,
      output_tokens AS outputTokens,reasoning_tokens AS reasoningTokens,internal_turns AS internalTurns
    FROM harness_helper_usage
    WHERE ${
      scope.kind === "thread"
        ? sql`thread_id=${scope.threadId}`
        : scope.kind === "project"
          ? sql`project_id=${scope.projectId} OR thread_id IN ${inThreads}`
          : sql`thread_id IS NULL AND project_id IS NULL`
    }
    ORDER BY started_at`;

  const runById = new Map(runs.map((run) => [run.runId, run]));
  const approvalById = new Map(approvals.map((approval) => [approval.id, approval]));
  const approvalByRun = new Map(
    approvals.flatMap((approval) => (approval.runId ? [[approval.runId, approval] as const] : [])),
  );
  const deliveryByApproval = new Map(deliveries.map((d) => [d.approvalId, d]));
  const decidedByAttempt = new Map(
    decisions.map((d) => [attemptKey(d.approvalId, d.runId, d.attemptId), recorded(d.decidedAt)]),
  );
  const deliveredRuns = new Set<string>();
  const queuedRuns = new Set<string>();
  const runContext = (runId: string) => {
    const run = runById.get(runId);
    const messageId = run?.messageId ?? undefined;
    const approval =
      approvalByRun.get(runId) ?? (messageId ? approvalById.get(messageId) : undefined);
    const kind: UsageRequestKind = isPlanProposalMessage(messageId)
      ? "planning"
      : isPlannedTaskMessage(messageId) || approval
        ? "implementation"
        : "conversation";
    const delivery = approval ? deliveryByApproval.get(approval.id) : undefined;
    // A run with several native turns or attempts carries its one delivery on its first request.
    const first = delivery !== undefined && !deliveredRuns.has(runId);
    if (first) deliveredRuns.add(runId);
    const record: PlanDeliveryRecord | null =
      first && delivery
        ? {
            mode: delivery.mode === "everyTask" ? "everyTask" : "oncePerContext",
            form: delivery.form === "reference" ? "reference" : "full",
            chars: delivery.chars,
            reason: delivery.reason,
            restore: restoreState(delivery.restoreReason, SETTLED.has(run?.status ?? "")),
            restoreChars: delivery.restoreChars,
          }
        : null;
    // The run's wait before its first provider turn is counted once.
    const queueFrom = queuedRuns.has(runId) ? null : (run?.requestedAt ?? null);
    queuedRuns.add(runId);
    return {
      run,
      approval,
      kind,
      control: isMaintenance(run?.messageText ?? null),
      threadId: run?.threadId ?? null,
      projectId: run ? (projectOf.get(run.threadId) ?? null) : null,
      delivery: record,
      // A rejected restore never reached the turn; any other one may have been read with it.
      serverSteers: record?.restore && record.restore !== "rejected" ? 1 : 0,
      queueFrom,
    };
  };

  const records: UsageRequestRecord[] = turns.map((turn) => {
    const context = runContext(turn.runId);
    const usage = parseUsage(turn.usage);
    const result = turnResult(turn.status);
    const other =
      usage && typeof usage.otherUsage === "object" && usage.otherUsage !== null
        ? (usage.otherUsage as Record<string, unknown>)
        : null;
    return {
      id: turn.id,
      kind: context.kind,
      origin: context.control ? "localControl" : turn.first ? "application" : "providerNative",
      operation: "native_turn",
      threadId: context.threadId,
      projectId: context.projectId,
      taskId: context.approval?.taskId ?? null,
      revision: context.approval?.revision ?? null,
      approvalId: context.approval?.id ?? null,
      runId: turn.runId,
      attemptId: turn.attemptId,
      provider: context.run?.provider ?? null,
      model: turn.model ?? context.run?.requestedModel ?? null,
      outcome: turn.status,
      result,
      usageStatus: result === "pending" ? "pending" : reportStatus(usage?.usageStatus),
      requestedAt: context.queueFrom ?? turn.startedAt,
      startedAt: turn.startedAt,
      completedAt: turn.completedAt,
      queueMs: between(context.queueFrom, turn.startedAt),
      executionMs: between(turn.startedAt, turn.completedAt),
      inputTokens: count(usage?.inputTokens),
      cachedInputTokens: count(usage?.cachedInputTokens),
      cacheWriteTokens: count(usage?.cacheCreationTokens),
      outputTokens: count(usage?.outputTokens),
      reasoningTokens: count(usage?.reasoningTokens),
      internalTurns: count(usage?.internalTurns),
      otherInputTokens: count(other?.inputTokens),
      otherOutputTokens: count(other?.outputTokens),
      delivery: context.delivery,
      serverSteers: context.serverSteers,
      cacheTtlMs: count(turn.cacheTtlMs) || null,
      cacheExpiresAt: recorded(turn.cacheExpiresAt),
      decidedAt: context.approval
        ? (decidedByAttempt.get(attemptKey(context.approval.id, turn.runId, turn.attemptId)) ??
          null)
        : null,
    };
  });
  for (const attempt of bareAttempts) {
    const context = runContext(attempt.runId);
    const result = turnResult(attempt.status);
    records.push({
      id: attempt.attemptId,
      kind: context.kind,
      origin: context.control ? "localControl" : "application",
      operation: "native_turn",
      threadId: context.threadId,
      projectId: context.projectId,
      taskId: context.approval?.taskId ?? null,
      revision: context.approval?.revision ?? null,
      approvalId: context.approval?.id ?? null,
      runId: attempt.runId,
      attemptId: attempt.attemptId,
      provider: context.run?.provider ?? null,
      model: context.run?.requestedModel ?? null,
      outcome: `${attempt.status}_without_provider_turn`,
      result,
      usageStatus: result === "pending" ? "pending" : "unavailable",
      requestedAt: context.queueFrom ?? attempt.startedAt,
      startedAt: attempt.startedAt,
      completedAt: attempt.completedAt,
      queueMs: between(context.queueFrom, attempt.startedAt),
      executionMs: between(attempt.startedAt, attempt.completedAt),
      ...UNSET,
      delivery: context.delivery,
      serverSteers: 0,
      ...NO_TURN_FACTS,
    });
  }
  for (const helper of helpers) {
    const approval = helper.approvalId ? approvalById.get(helper.approvalId) : undefined;
    // Open in this server session: still running. Open from an earlier one: cut off by the restart.
    const open = helper.completedAt === null;
    const result: UsageRequestResult = open
      ? helper.current
        ? "pending"
        : "interrupted"
      : helper.outcome === "succeeded"
        ? "succeeded"
        : helper.outcome === "failed"
          ? "failed"
          : "interrupted";
    records.push({
      id: helper.id,
      kind: helper.operation === "reviewTaskResult" ? "review" : "helper",
      origin: "application",
      operation: helper.operation,
      threadId: helper.threadId,
      projectId:
        helper.projectId ?? (helper.threadId ? (projectOf.get(helper.threadId) ?? null) : null),
      taskId: approval?.taskId ?? null,
      revision: approval?.revision ?? null,
      approvalId: helper.approvalId,
      runId: helper.runId,
      attemptId: helper.attemptId,
      provider: helper.provider,
      model: helper.model ?? helper.requestedModel,
      outcome: open && !helper.current ? "interrupted_by_restart" : helper.outcome,
      result,
      usageStatus: result === "pending" ? "pending" : reportStatus(helper.usageStatus),
      requestedAt: helper.startedAt,
      startedAt: helper.startedAt,
      completedAt: helper.completedAt,
      queueMs: null,
      executionMs: between(helper.startedAt, helper.completedAt),
      inputTokens: count(helper.inputTokens),
      cachedInputTokens: count(helper.cachedInputTokens),
      cacheWriteTokens: count(helper.cacheWriteTokens),
      outputTokens: count(helper.outputTokens),
      reasoningTokens: count(helper.reasoningTokens),
      internalTurns: count(helper.internalTurns),
      otherInputTokens: null,
      otherOutputTokens: null,
      delivery: null,
      serverSteers: 0,
      ...NO_TURN_FACTS,
    });
  }
  const at = (record: UsageRequestRecord) => record.requestedAt ?? record.startedAt ?? "";
  records.sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0));
  const tasks = new Map<string, { taskId: string; revision: number; approvalIds: string[] }>();
  for (const approval of approvals) {
    const key = `${approval.threadId}|${approval.revision}|${approval.taskId}`;
    const task = tasks.get(key) ?? {
      taskId: approval.taskId,
      revision: approval.revision,
      approvalIds: [],
    };
    task.approvalIds.push(approval.id);
    tasks.set(key, task);
  }
  return buildWorkflowUsage({
    scope,
    environmentId,
    generatedAt: DateTime.formatIso(yield* DateTime.now),
    records,
    threads: threads.map(({ threadId, title, titleRenamed }) => ({
      threadId,
      title:
        title === null ? null : threadDisplayTitle({ title, titleRenamed: titleRenamed === 1 }),
    })),
    tasks: scope.kind === "thread" ? [...tasks.values()] : [],
  }) satisfies WorkflowUsage;
});
