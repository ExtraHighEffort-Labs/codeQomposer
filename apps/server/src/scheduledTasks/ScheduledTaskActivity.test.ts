import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import * as Stream from "effect/Stream";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  activeScheduledTaskRunStatement,
  hasActiveScheduledTaskRun,
  listScheduledTaskActivity,
  scheduledTaskActivityStatement,
} from "./ScheduledTaskActivity.ts";

const NOW = "2026-12-18T12:00:00.000Z";

const insertTask = (
  sql: SqlClient.SqlClient,
  row: {
    id: string;
    projectId?: string;
    threadId?: string | null;
    threadMode?: "new_thread" | "continue" | "fresh_session";
    createdAt?: string;
  },
) =>
  sql`INSERT INTO scheduled_tasks ${sql.insert({
    task_id: row.id,
    title: row.id,
    prompt: "Run task",
    enabled: 1,
    schedule_json: '{"type":"interval","everyMs":60000}',
    project_id: row.projectId ?? "project:a",
    thread_id: row.threadId ?? null,
    thread_mode: row.threadMode ?? (row.threadId ? "continue" : "new_thread"),
    workspace_strategy_json: '{"type":"root"}',
    model_selection_json: '{"instanceId":"codex","model":"gpt-5"}',
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_by: "user",
    creation_source: "web",
    // Before every seeded prompt, on both the fixed and the test clock.
    created_at: row.createdAt ?? "1970-01-01T00:00:00.000Z",
    updated_at: NOW,
    next_run_at: NOW,
    last_run_at: null,
    last_run_status: "never",
    last_run_error: null,
    run_count: 0,
  })}`;

const insertThread = (
  sql: SqlClient.SqlClient,
  row: {
    id: string;
    projectId?: string;
    deletedAt?: string | null;
    payloadJson?: string;
  },
) =>
  sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
    thread_id: row.id,
    project_id: row.projectId ?? "project:a",
    title: row.id,
    default_provider: "codex",
    provider_instance_id: "codex",
    runtime_mode: "full-access",
    interaction_mode: "default",
    active_provider_thread_id: null,
    created_at: NOW,
    updated_at: NOW,
    archived_at: null,
    deleted_at: row.deletedAt ?? null,
    payload_json: row.payloadJson ?? '{"forkedFrom":null}',
  })}`;

const insertRun = (
  sql: SqlClient.SqlClient,
  row: {
    id: string;
    threadId: string;
    ordinal: number;
    status: string;
    userMessageId: string;
    requestedAt: string;
    startedAt?: string | null;
    completedAt?: string | null;
    payloadJson?: string;
  },
) =>
  sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
    run_id: row.id,
    thread_id: row.threadId,
    ordinal: row.ordinal,
    provider: "codex",
    provider_instance_id: "codex",
    provider_thread_id: null,
    status: row.status,
    requested_at: row.requestedAt,
    completed_at: row.completedAt ?? null,
    payload_json:
      row.payloadJson ??
      JSON.stringify({
        userMessageId: row.userMessageId,
        startedAt: row.startedAt ?? null,
      }),
  })}`;

const insertMessage = (
  sql: SqlClient.SqlClient,
  row: {
    id: string;
    threadId: string;
    runId: string | null;
    role?: "user" | "assistant" | "system";
    createdAt?: string;
    payloadJson: string;
  },
) =>
  sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
    message_id: row.id,
    thread_id: row.threadId,
    run_id: row.runId,
    node_id: null,
    role: row.role ?? "user",
    streaming: 0,
    created_at: row.createdAt ?? NOW,
    updated_at: row.createdAt ?? NOW,
    payload_json: row.payloadJson,
    search_text: "",
  })}`;

const insertNode = (
  sql: SqlClient.SqlClient,
  row: { id: string; threadId: string; runId: string | null; parentNodeId?: string | null },
) =>
  sql`INSERT INTO orchestration_v2_projection_nodes ${sql.insert({
    node_id: row.id,
    thread_id: row.threadId,
    run_id: row.runId,
    parent_node_id: row.parentNodeId ?? null,
    root_node_id: row.parentNodeId ?? row.id,
    kind: row.parentNodeId ? "tool" : "root_turn",
    status: "waiting",
    provider_thread_id: null,
    provider_turn_id: null,
    runtime_request_id: null,
    checkpoint_scope_id: null,
    started_at: NOW,
    completed_at: null,
    payload_json: "{}",
  })}`;

const insertRequest = (
  sql: SqlClient.SqlClient,
  row: { id: string; threadId: string; nodeId: string; kind: string; status: string },
) =>
  sql`INSERT INTO orchestration_v2_projection_runtime_requests ${sql.insert({
    runtime_request_id: row.id,
    thread_id: row.threadId,
    node_id: row.nodeId,
    provider_turn_id: null,
    kind: row.kind,
    status: row.status,
    created_at: NOW,
    resolved_at: row.status === "pending" ? null : NOW,
    payload_json: "{}",
  })}`;

const seedLinkedRun = (
  sql: SqlClient.SqlClient,
  row: {
    taskId: string;
    threadId: string;
    runId: string;
    messageId: string;
    ordinal: number;
    status: string;
    requestedAt: string;
    startedAt?: string | null;
    completedAt?: string | null;
  },
) =>
  Effect.gen(function* () {
    yield* insertMessage(sql, {
      id: row.messageId,
      threadId: row.threadId,
      runId: row.runId,
      createdAt: row.requestedAt,
      payloadJson: JSON.stringify({
        createdBy: "user",
        creationSource: "web",
        scheduledTaskId: row.taskId,
        text: "run",
      }),
    });
    yield* insertRun(sql, {
      id: row.runId,
      threadId: row.threadId,
      ordinal: row.ordinal,
      status: row.status,
      userMessageId: row.messageId,
      requestedAt: row.requestedAt,
      startedAt: row.startedAt ?? null,
      completedAt: row.completedAt ?? null,
    });
  });

it.effect("returns empty activity and false active status when no tasks exist", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    assert.deepEqual(yield* listScheduledTaskActivity(sql), { runs: [] });
    assert.equal(yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make("missing")), false);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "lists runs across new and bound threads with ordinals, start fallback, and per-run pending approvals",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { id: "task:new", threadMode: "new_thread" });
      yield* insertTask(sql, {
        id: "task:bound",
        threadId: "thread:bound",
        threadMode: "continue",
      });

      yield* insertThread(sql, { id: "thread:n1" });
      yield* insertThread(sql, { id: "thread:n2" });
      yield* insertThread(sql, { id: "thread:bound" });

      yield* seedLinkedRun(sql, {
        taskId: "task:new",
        threadId: "thread:n1",
        runId: "run:n1",
        messageId: "msg:n1",
        ordinal: 1,
        status: "completed",
        requestedAt: "2026-12-18T10:00:00.000Z",
        startedAt: "2026-12-18T10:00:05.000Z",
        completedAt: "2026-12-18T10:01:00.000Z",
      });
      yield* seedLinkedRun(sql, {
        taskId: "task:new",
        threadId: "thread:n2",
        runId: "run:n2",
        messageId: "msg:n2",
        ordinal: 1,
        status: "waiting",
        requestedAt: "2026-12-18T10:05:00.000Z",
        startedAt: "2026-12-18T10:05:02.000Z",
      });
      yield* seedLinkedRun(sql, {
        taskId: "task:bound",
        threadId: "thread:bound",
        runId: "run:b1",
        messageId: "msg:b1",
        ordinal: 1,
        status: "running",
        requestedAt: "2026-12-18T10:02:00.000Z",
        startedAt: "2026-12-18T10:02:01.000Z",
      });
      yield* seedLinkedRun(sql, {
        taskId: "task:bound",
        threadId: "thread:bound",
        runId: "run:b2",
        messageId: "msg:b2",
        ordinal: 2,
        status: "queued",
        requestedAt: "2026-12-18T10:06:00.000Z",
        startedAt: null,
      });

      yield* insertNode(sql, { id: "node:b1:root", threadId: "thread:bound", runId: "run:b1" });
      yield* insertNode(sql, {
        id: "node:b1:tool",
        threadId: "thread:bound",
        runId: "run:b1",
        parentNodeId: "node:b1:root",
      });
      yield* insertNode(sql, { id: "node:b2:root", threadId: "thread:bound", runId: "run:b2" });
      yield* insertNode(sql, { id: "node:n2:root", threadId: "thread:n2", runId: "run:n2" });

      // A steering restart can leave a pending request under the interrupted root.
      yield* sql`UPDATE orchestration_v2_projection_runs
        SET payload_json = json_set(payload_json, '$.activeAttemptId', 'attempt:current')
        WHERE run_id = 'run:b1'`;
      yield* sql`INSERT INTO orchestration_v2_projection_run_attempts
        (attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
         provider_thread_id, status, payload_json)
        VALUES
          ('attempt:old', 'thread:bound', 'run:b1', 1, 'node:b1:old', 'codex', 'pt', 'interrupted', '{}'),
          ('attempt:current', 'thread:bound', 'run:b1', 2, 'node:b1:root', 'codex', 'pt', 'running', '{}')`;
      yield* insertNode(sql, { id: "node:b1:old", threadId: "thread:bound", runId: "run:b1" });
      yield* insertRequest(sql, {
        id: "req:old",
        threadId: "thread:bound",
        nodeId: "node:b1:old",
        kind: "command",
        status: "pending",
      });

      // Counted on run:b1 (root + child approval kinds only).
      yield* insertRequest(sql, {
        id: "req:1",
        threadId: "thread:bound",
        nodeId: "node:b1:root",
        kind: "command",
        status: "pending",
      });
      yield* insertRequest(sql, {
        id: "req:2",
        threadId: "thread:bound",
        nodeId: "node:b1:tool",
        kind: "permission",
        status: "pending",
      });
      // Excluded: non-approval kinds and non-pending statuses on run:b1.
      yield* insertRequest(sql, {
        id: "req:3",
        threadId: "thread:bound",
        nodeId: "node:b1:root",
        kind: "user_input",
        status: "pending",
      });
      yield* insertRequest(sql, {
        id: "req:4",
        threadId: "thread:bound",
        nodeId: "node:b1:root",
        kind: "dynamic_tool_call",
        status: "pending",
      });
      yield* insertRequest(sql, {
        id: "req:5",
        threadId: "thread:bound",
        nodeId: "node:b1:root",
        kind: "auth_refresh",
        status: "pending",
      });
      yield* insertRequest(sql, {
        id: "req:6",
        threadId: "thread:bound",
        nodeId: "node:b1:root",
        kind: "file-change",
        status: "resolved",
      });
      // Separate approval on run:b2 and run:n2 must not leak onto run:b1.
      yield* insertRequest(sql, {
        id: "req:7",
        threadId: "thread:bound",
        nodeId: "node:b2:root",
        kind: "file-read",
        status: "pending",
      });
      yield* insertRequest(sql, {
        id: "req:8",
        threadId: "thread:n2",
        nodeId: "node:n2:root",
        kind: "mcp-elicitation",
        status: "pending",
      });

      const result = yield* listScheduledTaskActivity(sql);
      assert.deepEqual(result.runs, [
        {
          taskId: ScheduledTaskId.make("task:bound"),
          threadId: ThreadId.make("thread:bound"),
          runId: RunId.make("run:b2"),
          status: "queued",
          startedAt: "2026-12-18T10:06:00.000Z",
          completedAt: null,
          approvalCount: 1,
          number: 2,
        },
        {
          taskId: ScheduledTaskId.make("task:new"),
          threadId: ThreadId.make("thread:n2"),
          runId: RunId.make("run:n2"),
          status: "waiting",
          startedAt: "2026-12-18T10:05:02.000Z",
          completedAt: null,
          approvalCount: 1,
          number: 2,
        },
        {
          taskId: ScheduledTaskId.make("task:bound"),
          threadId: ThreadId.make("thread:bound"),
          runId: RunId.make("run:b1"),
          status: "running",
          startedAt: "2026-12-18T10:02:01.000Z",
          completedAt: null,
          approvalCount: 2,
          number: 1,
        },
        {
          taskId: ScheduledTaskId.make("task:new"),
          threadId: ThreadId.make("thread:n1"),
          runId: RunId.make("run:n1"),
          status: "completed",
          startedAt: "2026-12-18T10:00:05.000Z",
          completedAt: "2026-12-18T10:01:00.000Z",
          approvalCount: 0,
          number: 1,
        },
      ]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "excludes inherited, forked, copied, foreign-project, deleted, mismatched, and corrupt rows",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { id: "task:new", projectId: "project:a", threadMode: "new_thread" });
      yield* insertTask(sql, {
        id: "task:bound",
        projectId: "project:a",
        threadId: "thread:bound",
        threadMode: "continue",
      });
      yield* insertTask(sql, {
        id: "task:fork-bound",
        projectId: "project:a",
        threadId: "thread:fork-bound",
        threadMode: "continue",
      });

      yield* insertThread(sql, { id: "thread:valid", projectId: "project:a" });
      yield* insertThread(sql, { id: "thread:bound", projectId: "project:a" });
      yield* insertThread(sql, {
        id: "thread:deleted",
        projectId: "project:a",
        deletedAt: NOW,
      });
      yield* insertThread(sql, { id: "thread:foreign", projectId: "project:b" });
      yield* insertThread(sql, {
        id: "thread:fork",
        projectId: "project:a",
        payloadJson: JSON.stringify({
          forkedFrom: { type: "run", threadId: "thread:valid", runId: "run:valid" },
        }),
      });
      yield* insertThread(sql, {
        id: "thread:fork-bound",
        projectId: "project:a",
        payloadJson: JSON.stringify({
          forkedFrom: { type: "run", threadId: "thread:valid", runId: "run:valid" },
        }),
      });
      yield* insertThread(sql, {
        id: "thread:minimal-payload",
        projectId: "project:a",
        payloadJson: "{}",
      });
      yield* insertThread(sql, { id: "thread:other-in-proj", projectId: "project:a" });

      // Valid source run on thread:valid (must appear once, never under thread:fork).
      yield* seedLinkedRun(sql, {
        taskId: "task:new",
        threadId: "thread:valid",
        runId: "run:valid",
        messageId: "msg:valid",
        ordinal: 1,
        status: "completed",
        requestedAt: "2026-12-18T10:00:00.000Z",
        startedAt: "2026-12-18T10:00:01.000Z",
        completedAt: "2026-12-18T10:00:10.000Z",
      });
      // Explicit scheduled run on a thread intentionally bound to a fork stays visible.
      yield* seedLinkedRun(sql, {
        taskId: "task:fork-bound",
        threadId: "thread:fork-bound",
        runId: "run:fork-bound",
        messageId: "msg:fork-bound",
        ordinal: 1,
        status: "completed",
        requestedAt: "2026-12-18T10:01:00.000Z",
        startedAt: "2026-12-18T10:01:01.000Z",
        completedAt: "2026-12-18T10:01:10.000Z",
      });

      // Rejected: deleted thread, foreign project, copied message on fork, bound task on wrong thread.
      yield* seedLinkedRun(sql, {
        taskId: "task:new",
        threadId: "thread:deleted",
        runId: "run:deleted",
        messageId: "msg:deleted",
        ordinal: 1,
        status: "running",
        requestedAt: "2026-12-18T10:02:00.000Z",
      });
      yield* seedLinkedRun(sql, {
        taskId: "task:new",
        threadId: "thread:foreign",
        runId: "run:foreign",
        messageId: "msg:foreign",
        ordinal: 1,
        status: "running",
        requestedAt: "2026-12-18T10:03:00.000Z",
      });
      yield* seedLinkedRun(sql, {
        taskId: "task:new",
        threadId: "thread:fork",
        runId: "run:fork-copy",
        messageId: "msg:fork-copy",
        ordinal: 1,
        status: "running",
        requestedAt: "2026-12-18T10:04:00.000Z",
      });
      yield* seedLinkedRun(sql, {
        taskId: "task:bound",
        threadId: "thread:other-in-proj",
        runId: "run:wrong-thread",
        messageId: "msg:wrong-thread",
        ordinal: 1,
        status: "running",
        requestedAt: "2026-12-18T10:05:00.000Z",
      });

      // Rejected: assistant role, mismatched userMessageId, text mention only, corrupt JSON.
      yield* insertMessage(sql, {
        id: "msg:assistant",
        threadId: "thread:valid",
        runId: "run:assistant",
        role: "assistant",
        payloadJson: JSON.stringify({ scheduledTaskId: "task:new" }),
      });
      yield* insertRun(sql, {
        id: "run:assistant",
        threadId: "thread:valid",
        ordinal: 2,
        status: "running",
        userMessageId: "msg:assistant",
        requestedAt: "2026-12-18T10:06:00.000Z",
      });

      yield* insertMessage(sql, {
        id: "msg:real-user",
        threadId: "thread:valid",
        runId: "run:mismatch",
        payloadJson: JSON.stringify({ text: "hello" }),
      });
      yield* insertMessage(sql, {
        id: "msg:extra-copy",
        threadId: "thread:valid",
        runId: "run:mismatch",
        payloadJson: JSON.stringify({ scheduledTaskId: "task:new" }),
      });
      yield* insertRun(sql, {
        id: "run:mismatch",
        threadId: "thread:valid",
        ordinal: 3,
        status: "running",
        userMessageId: "msg:real-user",
        requestedAt: "2026-12-18T10:07:00.000Z",
      });

      yield* insertMessage(sql, {
        id: "msg:mention",
        threadId: "thread:valid",
        runId: "run:mention",
        payloadJson: JSON.stringify({ text: 'Ask about "scheduledTaskId": "task:new"' }),
      });
      yield* insertRun(sql, {
        id: "run:mention",
        threadId: "thread:valid",
        ordinal: 4,
        status: "running",
        userMessageId: "msg:mention",
        requestedAt: "2026-12-18T10:08:00.000Z",
      });

      yield* insertMessage(sql, {
        id: "msg:non-string-task-id",
        threadId: "thread:valid",
        runId: "run:non-string-task-id",
        payloadJson: JSON.stringify({ scheduledTaskId: 123 }),
      });
      yield* insertRun(sql, {
        id: "run:non-string-task-id",
        threadId: "thread:valid",
        ordinal: 5,
        status: "running",
        userMessageId: "msg:non-string-task-id",
        requestedAt: "2026-12-18T10:09:00.000Z",
      });

      yield* insertMessage(sql, {
        id: "msg:non-string-user-msg",
        threadId: "thread:valid",
        runId: "run:non-string-user-msg",
        payloadJson: JSON.stringify({ scheduledTaskId: "task:new" }),
      });
      yield* insertRun(sql, {
        id: "run:non-string-user-msg",
        threadId: "thread:valid",
        ordinal: 6,
        status: "running",
        userMessageId: "msg:non-string-user-msg",
        requestedAt: "2026-12-18T10:10:00.000Z",
        payloadJson: JSON.stringify({ userMessageId: 123, startedAt: null }),
      });

      // Thread payload omitting forkedFrom is treated as non-forked.
      yield* seedLinkedRun(sql, {
        taskId: "task:new",
        threadId: "thread:minimal-payload",
        runId: "run:minimal-payload",
        messageId: "msg:minimal-payload",
        ordinal: 1,
        status: "completed",
        requestedAt: "2026-12-18T09:59:00.000Z",
        startedAt: "2026-12-18T09:59:01.000Z",
        completedAt: "2026-12-18T09:59:05.000Z",
      });

      // task:moved ran on a fork and was bound elsewhere afterwards; the scheduler sent both prompts.
      yield* insertTask(sql, { id: "task:moved", threadId: "thread:bound" });
      yield* seedLinkedRun(sql, {
        taskId: "task:moved",
        threadId: "thread:fork",
        runId: "run:moved",
        messageId: "scheduled-task-message:task:moved:1:scheduled",
        ordinal: 7,
        status: "running",
        requestedAt: "2026-12-18T09:00:00.000Z",
      });
      yield* seedLinkedRun(sql, {
        taskId: "task:moved",
        threadId: "thread:foreign",
        runId: "run:moved-foreign",
        messageId: "scheduled-task-message:task:moved:2:scheduled",
        ordinal: 2,
        status: "running",
        requestedAt: "2026-12-18T09:01:00.000Z",
      });

      const result = yield* listScheduledTaskActivity(sql);
      assert.deepEqual(
        result.runs.map((run) => ({
          taskId: run.taskId,
          threadId: run.threadId,
          runId: run.runId,
        })),
        [
          {
            taskId: ScheduledTaskId.make("task:fork-bound"),
            threadId: ThreadId.make("thread:fork-bound"),
            runId: RunId.make("run:fork-bound"),
          },
          {
            taskId: ScheduledTaskId.make("task:new"),
            threadId: ThreadId.make("thread:valid"),
            runId: RunId.make("run:valid"),
          },
          {
            taskId: ScheduledTaskId.make("task:new"),
            threadId: ThreadId.make("thread:minimal-payload"),
            runId: RunId.make("run:minimal-payload"),
          },
          {
            taskId: ScheduledTaskId.make("task:moved"),
            threadId: ThreadId.make("thread:fork"),
            runId: RunId.make("run:moved"),
          },
        ],
      );
      assert.equal(yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make("task:moved")), true);
      assert.equal(yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make("task:new")), false);
      assert.equal(
        yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make("task:bound")),
        false,
      );
      assert.equal(
        yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make("task:fork-bound")),
        false,
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("detects all non-terminal statuses including queued and ignores terminal statuses", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const cases = [
      { status: "queued", expected: true },
      { status: "preparing", expected: true },
      { status: "starting", expected: true },
      { status: "running", expected: true },
      { status: "waiting", expected: true },
      { status: "completed", expected: false },
      { status: "interrupted", expected: false },
      { status: "failed", expected: false },
      { status: "cancelled", expected: false },
      { status: "rolled_back", expected: false },
    ] as const;

    for (const [index, entry] of cases.entries()) {
      const taskId = `task:${entry.status}`;
      const threadId = `thread:${entry.status}`;
      yield* insertTask(sql, { id: taskId, threadMode: "new_thread" });
      yield* insertThread(sql, { id: threadId });
      yield* seedLinkedRun(sql, {
        taskId,
        threadId,
        runId: `run:${index}`,
        messageId: `msg:${index}`,
        ordinal: 1,
        status: entry.status,
        requestedAt: "2026-12-18T10:00:00.000Z",
        completedAt: entry.expected ? null : "2026-12-18T10:01:00.000Z",
      });

      assert.equal(
        yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make(taskId)),
        entry.expected,
        `status ${entry.status}`,
      );
    }
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "bounds visible history per task while preserving ordinals and detecting older active runs",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { id: "task:many", threadMode: "new_thread" });

      for (let i = 0; i < 61; i += 1) {
        const threadId = `thread:many:${i}`;
        const ts = `2026-12-18T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
        yield* insertThread(sql, { id: threadId });
        yield* seedLinkedRun(sql, {
          taskId: "task:many",
          threadId,
          runId: `run:many:${i}`,
          messageId: `msg:many:${i}`,
          ordinal: 1,
          status: i === 0 ? "running" : "completed",
          requestedAt: ts,
          startedAt: ts,
          completedAt: i === 0 ? null : ts,
        });
      }

      const result = yield* listScheduledTaskActivity(sql);
      assert.equal(result.runs.length, 50);
      assert.equal(result.runs[0]?.runId, RunId.make("run:many:60"));
      assert.equal(result.runs[0]?.number, 61);
      assert.equal(result.runs.at(-1)?.runId, RunId.make("run:many:11"));
      assert.equal(result.runs.at(-1)?.number, 12);

      // The oldest run (run:many:0) fell past the 50-run history window, yet overlap is still detected.
      assert.equal(yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make("task:many")), true);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("uses indexed active-run and message primary-key lookups in overlap checks", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const plan = (statement: Statement.Fragment) =>
      sql<{ readonly detail: string }>`EXPLAIN QUERY PLAN ${statement}`.pipe(
        Effect.map((rows) => rows.map((row) => row.detail).join("\n")),
      );
    const task = { project_id: "project:a", thread_id: null, thread_mode: "new_thread" };

    const newThreadDetails = yield* plan(
      activeScheduledTaskRunStatement(sql, ScheduledTaskId.make("task:new"), task),
    );
    const boundDetails = yield* plan(
      activeScheduledTaskRunStatement(sql, ScheduledTaskId.make("task:bound"), {
        ...task,
        thread_id: "thread:bound",
        thread_mode: "continue",
      }),
    );
    for (const details of [newThreadDetails, boundDetails]) {
      assert.include(details, "orchestration_v2_projection_runs_recovery_idx");
      assert.include(details, "sqlite_autoindex_orchestration_v2_projection_messages_1");
      assert.include(details, "orchestration_v2_projection_turn_items_run_ordinal_idx");
    }
    assert.include(boundDetails, "sqlite_autoindex_orchestration_v2_projection_threads_1");

    const activityDetails = yield* plan(scheduledTaskActivityStatement(sql));
    assert.notInclude(activityDetails, "SCAN message");
    assert.notInclude(activityDetails, "SCAN run");
    assert.notInclude(activityDetails, "orchestration_v2_projection_messages_run_idx");
    assert.match(
      activityDetails,
      /SEARCH thread USING (COVERING )?INDEX orchestration_v2_projection_threads_project_\w+_idx \(project_id=\?/,
    );
    assert.include(activityDetails, "orchestration_v2_projection_messages_latest_user_idx");
    assert.match(
      activityDetails,
      /SEARCH message USING INDEX sqlite_autoindex_orchestration_v2_projection_messages_1 \(message_id>\? AND message_id<\?\)/,
    );
    assert.include(activityDetails, "orchestration_v2_projection_runs_restart_continuation_idx");
    assert.include(
      activityDetails,
      "orchestration_v2_projection_runtime_requests_thread_status_idx",
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: (input) =>
    Effect.gen(function* () {
      const openedAt = yield* DateTime.now;
      return {
        instanceId,
        driver,
        providerSessionId: input.providerSessionId,
        providerSession: {
          id: input.providerSessionId,
          driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: input.runtimePolicy.cwd,
          model: modelSelection.model,
          capabilities: CodexProviderCapabilities,
          createdAt: openedAt,
          updatedAt: openedAt,
          lastError: null,
        },
        events: Stream.never,
      } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime;
    }),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerOrchestrator = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "scheduled-task-ownership" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

/** A thread whose first run is sent by \`taskId\`, or by hand, and is running at the provider. */
const startRun = Effect.fn("startRun")(function* (scope: string, taskId: string | null) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const threadId = ThreadId.make(`thread:${scope}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${scope}`),
    threadId,
    projectId: ProjectId.make("project:a"),
    title: scope,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`start:${scope}`),
    threadId,
    messageId: MessageId.make(
      taskId === null ? `message:${scope}` : `scheduled-task-message:${taskId}:1:scheduled`,
    ),
    text: "Run the checks",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
    ...(taskId === null ? {} : { scheduledTaskId: ScheduledTaskId.make(taskId) }),
  });
  const now = yield* DateTime.now;
  const records = yield* projections.getThreadRecords(threadId, [
    "runs",
    "attempts",
    "providerThreads",
  ]);
  const run = records.runs[0]!;
  const attempt = records.attempts[0]!;
  const providerThread = records.providerThreads[0]!;
  yield* providerSessions.open({
    threadId,
    providerSessionId: providerThread.providerSessionId!,
    modelSelection,
    runtimePolicy: { cwd: process.cwd(), runtimeMode: "full-access", interactionMode: "default" },
  });
  yield* projections.apply({
    id: EventId.make(`${scope}:running`),
    type: "run.updated",
    threadId,
    occurredAt: now,
    payload: { ...run, status: "running", startedAt: now },
  });
  yield* projections.apply({
    id: EventId.make(`${scope}:turn`),
    type: "provider-turn.updated",
    threadId,
    occurredAt: now,
    payload: {
      id: ProviderTurnId.make(`provider-turn:${scope}`),
      providerThreadId: providerThread.id,
      nodeId: run.rootNodeId!,
      runAttemptId: attempt.id,
      nativeTurnRef: { driver, nativeId: `turn:${scope}`, strength: "strong" },
      ordinal: 1,
      status: "running",
      startedAt: now,
      completedAt: null,
    },
  });
  return { threadId, runId: run.id };
});

it.effect("keeps a run with the automation that started it across a steering restart", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const restart = (
      scope: string,
      target: { readonly threadId: ThreadId; readonly runId: RunId },
      taskId: string | null,
    ) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`restart:${scope}`),
        threadId: target.threadId,
        messageId: MessageId.make(`message:restart:${scope}`),
        text: "Start over",
        attachments: [],
        dispatchMode: { type: "restart_active", targetRunId: target.runId },
        createdBy: "user",
        creationSource: "web",
        ...(taskId === null ? {} : { scheduledTaskId: ScheduledTaskId.make(taskId) }),
      });
    yield* insertTask(sql, { id: "task:started", threadMode: "new_thread" });
    yield* insertTask(sql, { id: "task:joined", threadMode: "new_thread" });

    const automated = yield* startRun("automated", "task:started");
    yield* restart("automated", automated, null);
    const manual = yield* startRun("manual", null);
    yield* restart("manual", manual, "task:joined");

    assert.deepEqual(
      (yield* listScheduledTaskActivity(sql)).runs.map((run) => [run.taskId, run.runId]),
      [[ScheduledTaskId.make("task:started"), automated.runId]],
    );
    assert.isTrue(yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make("task:started")));
    assert.isFalse(yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make("task:joined")));

    // A server restart ends the run and continues it as a new one.
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { runs } = yield* projections.getThreadRecords(automated.threadId, ["runs"]);
    yield* projections.apply({
      id: EventId.make("automated:cancelled"),
      type: "run.updated",
      threadId: automated.threadId,
      occurredAt: yield* DateTime.now,
      payload: { ...runs[0]!, status: "cancelled" },
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("continue:automated"),
      threadId: automated.threadId,
      messageId: MessageId.make("message:continue:automated"),
      text: "Continue",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "system",
      creationSource: "provider",
      restartContinuationOfRunId: automated.runId,
    });
    const continued = (yield* listScheduledTaskActivity(sql)).runs;
    assert.deepEqual(
      continued.map((run) => [run.taskId, run.number]),
      [
        [ScheduledTaskId.make("task:started"), 2],
        [ScheduledTaskId.make("task:started"), 1],
      ],
    );
    assert.isTrue(yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make("task:started")));

    // Sending the automation to another thread afterwards leaves it the runs it started.
    yield* sql`UPDATE scheduled_tasks SET thread_id = ${manual.threadId}, thread_mode = 'continue'
      WHERE task_id = 'task:started'`;
    assert.deepEqual((yield* listScheduledTaskActivity(sql)).runs, continued);
    assert.isTrue(yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make("task:started")));

    // Deleted and created again under the same id, it is a new automation.
    yield* sql`DELETE FROM scheduled_tasks WHERE task_id = 'task:started'`;
    yield* insertTask(sql, {
      id: "task:started",
      threadId: manual.threadId,
      createdAt: "1970-01-01T00:00:00.001Z",
    });
    assert.deepEqual((yield* listScheduledTaskActivity(sql)).runs, []);
    assert.isFalse(yield* hasActiveScheduledTaskRun(sql, ScheduledTaskId.make("task:started")));
  }).pipe(Effect.provide(layerOrchestrator)),
);
