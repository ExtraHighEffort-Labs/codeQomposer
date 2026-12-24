import {
  ProviderRequestKind,
  RunId,
  type ScheduledTaskActivityResult,
  ScheduledTaskError,
  ScheduledTaskId,
  type ScheduledTaskRunSummary,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

const MAX_RUNS_PER_TASK = 50;
const MAX_ACTIVITY_RUNS = 500;
const APPROVAL_REQUEST_KINDS = [...ProviderRequestKind.literals];

interface TaskLookupRow {
  readonly project_id: string;
  readonly thread_id: string | null;
  readonly thread_mode: string;
}

interface ActivityRow {
  readonly task_id: string;
  readonly thread_id: string;
  readonly run_id: string;
  readonly status: string;
  readonly started_at: string;
  readonly completed_at: string | null;
  readonly approval_count: number | bigint;
  readonly number: number | bigint;
}

// Literal statuses keep SQLite on orchestration_v2_projection_runs_recovery_idx.
const ACTIVE_RUN_STATUS_SQL = "('queued', 'preparing', 'starting', 'running', 'waiting')";

// The scheduler names every prompt `scheduled-task-message:<task id>:...`. No copy can share a
// message id, so one is that task's own run wherever the task points now.
const SENT_BY_SCHEDULER = "'scheduled-task-message:*'";

/**
 * The message that started `run`, whose scheduled task owns it until it ends. A steering restart
 * replaces userMessageId, and a later message can join the run, so neither names the owner.
 */
const startMessageId = (sql: SqlClient.SqlClient) => sql`
  COALESCE(
    (
      SELECT json_extract(prompt.payload_json, '$.messageId')
      FROM orchestration_v2_projection_turn_items AS prompt
        INDEXED BY orchestration_v2_projection_turn_items_run_ordinal_idx
      WHERE prompt.run_id = run.run_id
        AND prompt.thread_id = run.thread_id
        AND prompt.type = 'user_message'
        AND json_extract(prompt.payload_json, '$.inputIntent') IN ('turn_start', 'queued_turn')
      ORDER BY prompt.ordinal
      LIMIT 1
    ),
    -- A queued run has no prompt item yet. A steer as userMessageId means a notification started it.
    CASE WHEN json_valid(run.payload_json) THEN
      CASE WHEN NOT EXISTS (
        SELECT 1
        FROM orchestration_v2_projection_turn_items AS steer
          INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
        WHERE steer.thread_id = run.thread_id
          AND steer.type IN ('user_message', 'assistant_message')
          AND json_valid(steer.payload_json)
          AND json_extract(steer.payload_json, '$.messageId')
            = json_extract(run.payload_json, '$.userMessageId')
          AND steer.type = 'user_message'
          AND json_extract(steer.payload_json, '$.inputIntent')
            IN ('steer', 'promoted_queued_to_steer')
      ) THEN json_extract(run.payload_json, '$.userMessageId') END
    END
  )
`;

export const scheduledTaskActivityStatement = (sql: SqlClient.SqlClient) =>
  sql<ActivityRow>`
      WITH RECURSIVE candidate_thread_ids AS (
        -- CROSS JOIN keeps project/bound thread filtering outermost instead of scanning all messages.
        SELECT thread.thread_id
        FROM (
          SELECT DISTINCT project_id
          FROM scheduled_tasks
          WHERE thread_id IS NULL OR thread_mode = 'new_thread'
        ) AS projects
        CROSS JOIN orchestration_v2_projection_threads AS thread
          ON thread.project_id = projects.project_id
          AND thread.deleted_at IS NULL
        UNION
        SELECT thread.thread_id
        FROM (
          SELECT DISTINCT thread_id, project_id
          FROM scheduled_tasks
          WHERE thread_id IS NOT NULL AND thread_mode != 'new_thread'
        ) AS bound
        CROSS JOIN orchestration_v2_projection_threads AS thread
          ON thread.thread_id = bound.thread_id
          AND thread.project_id = bound.project_id
          AND thread.deleted_at IS NULL
      ),
      task_messages AS (
        -- instr skips JSON parsing for regular user messages that lack the key.
        SELECT
          CASE
            WHEN instr(message.payload_json, '"scheduledTaskId"') > 0
              AND json_valid(message.payload_json)
              AND typeof(json_extract(message.payload_json, '$.scheduledTaskId')) = 'text'
              THEN json_extract(message.payload_json, '$.scheduledTaskId')
          END AS task_id,
          thread.thread_id,
          thread.project_id,
          thread.payload_json AS thread_payload_json,
          message.message_id,
          message.run_id,
          message.created_at
        FROM candidate_thread_ids AS candidate
        CROSS JOIN orchestration_v2_projection_threads AS thread
          ON thread.thread_id = candidate.thread_id
        CROSS JOIN orchestration_v2_projection_messages AS message
          ON message.thread_id = thread.thread_id
          AND message.role = 'user'
          AND message.run_id IS NOT NULL
        WHERE instr(message.payload_json, '"scheduledTaskId"') > 0
          AND message.message_id NOT GLOB ${sql.literal(SENT_BY_SCHEDULER)}
        UNION ALL
        -- A primary-key range per task, so prompts outside its destination need no history scan.
        SELECT
          CASE
            WHEN json_valid(message.payload_json)
              AND typeof(json_extract(message.payload_json, '$.scheduledTaskId')) = 'text'
              THEN json_extract(message.payload_json, '$.scheduledTaskId')
          END AS task_id,
          thread.thread_id,
          thread.project_id,
          NULL AS thread_payload_json,
          message.message_id,
          message.run_id,
          message.created_at
        FROM scheduled_tasks AS task
        CROSS JOIN orchestration_v2_projection_messages AS message
          INDEXED BY sqlite_autoindex_orchestration_v2_projection_messages_1
          ON message.message_id >= 'scheduled-task-message:' || task.task_id || ':'
          AND message.message_id < 'scheduled-task-message:' || task.task_id || ';'
        CROSS JOIN orchestration_v2_projection_threads AS thread
          ON thread.thread_id = message.thread_id
          AND thread.deleted_at IS NULL
        WHERE message.role = 'user'
          AND message.run_id IS NOT NULL
      ),
      owned_runs(task_id, thread_id, run_id) AS (
        SELECT task.task_id, run.thread_id, run.run_id
        FROM task_messages AS sent
        CROSS JOIN scheduled_tasks AS task
          ON task.task_id = sent.task_id
          AND task.project_id = sent.project_id
          -- A task deleted and created again under the same id did not send the earlier prompts.
          AND sent.created_at >= task.created_at
          AND (
            sent.message_id GLOB ${sql.literal(SENT_BY_SCHEDULER)}
            OR (
              (
                task.thread_id IS NULL
                OR task.thread_mode = 'new_thread'
                OR sent.thread_id = task.thread_id
              )
              AND (
                (
                  CASE
                    WHEN json_valid(sent.thread_payload_json)
                      THEN json_extract(sent.thread_payload_json, '$.forkedFrom')
                  END
                ) IS NULL
                OR sent.thread_id = task.thread_id
              )
            )
          )
        CROSS JOIN orchestration_v2_projection_runs AS run
          ON run.run_id = sent.run_id
          AND run.thread_id = sent.thread_id
          AND ${startMessageId(sql)} = sent.message_id
        WHERE sent.task_id IS NOT NULL
        UNION
        -- A server restart continues a run as a new one, which stays with the same task.
        SELECT owned.task_id, run.thread_id, run.run_id
        FROM owned_runs AS owned
        CROSS JOIN orchestration_v2_projection_runs AS run
          ON run.thread_id = owned.thread_id
          AND json_valid(run.payload_json)
          AND json_extract(run.payload_json, '$.restartContinuationOfRunId') IS NOT NULL
          AND json_extract(run.payload_json, '$.restartContinuationOfRunId') = owned.run_id
      ),
      matched_runs AS (
        SELECT
          owned.task_id,
          run.thread_id,
          run.run_id,
          run.status,
          run.ordinal,
          run.requested_at,
          CASE WHEN json_valid(run.payload_json)
            THEN json_extract(run.payload_json, '$.activeAttemptId')
          END AS active_attempt_id,
          COALESCE(
            CASE
              WHEN json_valid(run.payload_json)
                AND typeof(json_extract(run.payload_json, '$.startedAt')) = 'text'
                THEN NULLIF(json_extract(run.payload_json, '$.startedAt'), '')
            END,
            run.requested_at
          ) AS started_at,
          run.completed_at
        FROM owned_runs AS owned
        CROSS JOIN orchestration_v2_projection_runs AS run
          ON run.run_id = owned.run_id
          AND run.thread_id = owned.thread_id
      ),
      numbered_runs AS (
        SELECT
          task_id,
          thread_id,
          run_id,
          active_attempt_id,
          status,
          started_at,
          requested_at,
          completed_at,
          ROW_NUMBER() OVER (
            PARTITION BY task_id
            ORDER BY requested_at ASC, ordinal ASC, thread_id ASC, run_id ASC
          ) AS number,
          ROW_NUMBER() OVER (
            PARTITION BY task_id
            ORDER BY started_at DESC, requested_at DESC, ordinal DESC, thread_id DESC, run_id DESC
          ) AS recent_rank
        FROM matched_runs
      )
      SELECT
        numbered.task_id,
        numbered.thread_id,
        numbered.run_id,
        numbered.status,
        numbered.started_at,
        numbered.completed_at,
        numbered.number,
        (
          SELECT COUNT(*)
          FROM orchestration_v2_projection_runtime_requests AS request
          INNER JOIN orchestration_v2_projection_nodes AS node
            ON node.node_id = request.node_id
            AND node.thread_id = request.thread_id
          WHERE request.thread_id = numbered.thread_id
            AND request.status = 'pending'
            AND request.kind IN ${sql.in(APPROVAL_REQUEST_KINDS)}
            AND node.run_id = numbered.run_id
            AND (numbered.active_attempt_id IS NULL OR EXISTS (
              SELECT 1 FROM orchestration_v2_projection_run_attempts AS attempt
              WHERE attempt.attempt_id = numbered.active_attempt_id
                AND attempt.thread_id = numbered.thread_id
                AND attempt.run_id = numbered.run_id
                AND attempt.root_node_id = node.root_node_id
            ))
        ) AS approval_count
      FROM numbered_runs AS numbered
      WHERE numbered.recent_rank <= ${MAX_RUNS_PER_TASK}
      ORDER BY numbered.started_at DESC, numbered.requested_at DESC, numbered.run_id DESC
      LIMIT ${MAX_ACTIVITY_RUNS}
    `;

export const listScheduledTaskActivity = Effect.fn(
  "ScheduledTaskActivity.listScheduledTaskActivity",
)(
  function* (sql: SqlClient.SqlClient) {
    const hasTasks = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM scheduled_tasks LIMIT 1
    `;
    if (hasTasks.length === 0) {
      const empty: ScheduledTaskActivityResult = { runs: [] };
      return empty;
    }

    const rows = yield* scheduledTaskActivityStatement(sql);

    const runs: Array<ScheduledTaskRunSummary> = rows.map((row) => ({
      taskId: ScheduledTaskId.make(row.task_id),
      threadId: ThreadId.make(row.thread_id),
      runId: RunId.make(row.run_id),
      status: row.status,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      approvalCount: Number(row.approval_count),
      number: Number(row.number),
    }));

    const result: ScheduledTaskActivityResult = { runs };
    return result;
  },
  Effect.mapError(
    (cause) =>
      new ScheduledTaskError({
        message: "Could not load scheduled task activity.",
        cause,
      }),
  ),
);

/**
 * Whether one of the seeded runs, or the run a server restart continued it from, is the task's.
 * `in_destination` admits a prompt the scheduler did not name.
 */
const ownedRunStatement = (
  sql: SqlClient.SqlClient,
  id: ScheduledTaskId,
  seed: Statement.Fragment,
) => sql<{ readonly present: number }>`
  WITH RECURSIVE lineage(thread_id, run_id, payload_json, in_destination) AS (
    ${seed}
    UNION
    SELECT source.thread_id, source.run_id, source.payload_json, lineage.in_destination
    FROM lineage
    CROSS JOIN orchestration_v2_projection_runs AS source
      ON source.run_id = CASE
        WHEN json_valid(lineage.payload_json)
          THEN json_extract(lineage.payload_json, '$.restartContinuationOfRunId')
      END
      AND source.thread_id = lineage.thread_id
  )
  SELECT 1 AS present
  FROM lineage AS run
  CROSS JOIN orchestration_v2_projection_messages AS message
    ON message.message_id = ${startMessageId(sql)}
    AND message.thread_id = run.thread_id
    AND message.run_id = run.run_id
    AND message.role = 'user'
    AND message.created_at >= (SELECT created_at FROM scheduled_tasks WHERE task_id = ${id})
    AND instr(message.payload_json, '"scheduledTaskId"') > 0
    AND (message.message_id GLOB ${sql.literal(SENT_BY_SCHEDULER)} OR run.in_destination)
    AND (
      CASE
        WHEN json_valid(message.payload_json)
          AND typeof(json_extract(message.payload_json, '$.scheduledTaskId')) = 'text'
          THEN json_extract(message.payload_json, '$.scheduledTaskId')
      END
    ) = ${id}
  LIMIT 1
`;

export const activeScheduledTaskRunStatement = (
  sql: SqlClient.SqlClient,
  id: ScheduledTaskId,
  task: TaskLookupRow,
) =>
  ownedRunStatement(
    sql,
    id,
    sql`
      SELECT
        run.thread_id,
        run.run_id,
        run.payload_json,
        ${
          task.thread_id !== null && task.thread_mode !== "new_thread"
            ? sql`run.thread_id = ${task.thread_id}`
            : sql`(
                CASE
                  WHEN json_valid(thread.payload_json)
                    THEN json_extract(thread.payload_json, '$.forkedFrom')
                END
              ) IS NULL`
        }
      FROM orchestration_v2_projection_runs AS run
      -- CROSS JOIN keeps active runs outermost so long threads never scan message history.
      CROSS JOIN orchestration_v2_projection_threads AS thread
        ON thread.thread_id = run.thread_id
        AND thread.deleted_at IS NULL
        AND thread.project_id = ${task.project_id}
      WHERE run.status IN ${sql.literal(ACTIVE_RUN_STATUS_SQL)}
    `,
  );

export const hasActiveScheduledTaskRun = Effect.fn(
  "ScheduledTaskActivity.hasActiveScheduledTaskRun",
)(
  function* (sql: SqlClient.SqlClient, id: ScheduledTaskId) {
    const tasks = yield* sql<TaskLookupRow>`
      SELECT project_id, thread_id, thread_mode
      FROM scheduled_tasks
      WHERE task_id = ${id}
      LIMIT 1
    `;
    const task = tasks[0];
    if (task === undefined) {
      return false;
    }

    const active = yield* activeScheduledTaskRunStatement(sql, id, task);
    return active.length > 0;
  },
  (effect, _sql, id) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new ScheduledTaskError({
            message: "Could not check active runs for scheduled task.",
            taskId: id,
            cause,
          }),
      ),
    ),
);

/** Whether the task owns any of these runs, whatever their status. */
export const ownsScheduledTaskRun = (
  sql: SqlClient.SqlClient,
  id: ScheduledTaskId,
  threadId: ThreadId,
  runIds: ReadonlyArray<RunId>,
) =>
  ownedRunStatement(
    sql,
    id,
    sql`
      SELECT thread_id, run_id, payload_json, 1
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId} AND run_id IN ${sql.in(runIds)}
    `,
  ).pipe(Effect.map((rows) => rows.length > 0));
