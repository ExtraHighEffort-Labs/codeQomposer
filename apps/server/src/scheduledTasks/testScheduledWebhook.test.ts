// oxlint-disable-next-line effecttsgo/node-builtin-import -- Independent HMAC oracle checks the computed signature never leaks.
import * as NodeCrypto from "node:crypto";

import { assert, describe, it } from "@effect/vitest";
import {
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ScheduledTaskId,
  type ScheduledTaskSchedule,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { testScheduledWebhook } from "./testScheduledWebhook.ts";

interface DeliveryRow {
  readonly delivery_id: string;
  readonly task_id: string;
  readonly received_at: string;
  readonly method: string;
  readonly query: string;
  readonly headers_json: string;
  readonly body: string;
  readonly body_bytes: number;
  readonly body_truncated: number;
  readonly outcome: string;
  readonly signature_verified: number;
  readonly missing_fields_json: string;
  readonly rendered_prompt: string | null;
  readonly error: string | null;
}

const decodeHeaders = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

const insertTask = (
  sql: SqlClient.SqlClient,
  options: {
    readonly id: ScheduledTaskId;
    readonly prompt?: string;
    readonly enabled?: boolean;
    readonly schedule: ScheduledTaskSchedule;
    readonly webhookToken?: string | null;
    readonly webhookSecret?: string | null;
  },
) =>
  sql`
    INSERT INTO scheduled_tasks (
      task_id, title, prompt, enabled, schedule_json, project_id, thread_id, thread_mode,
      workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
      created_by, creation_source, created_at, updated_at, next_run_at, last_run_at,
      last_run_status, last_run_error, run_count, webhook_token, webhook_secret
    ) VALUES (
      ${options.id},
      'Test hook',
      ${options.prompt ?? "Event {{body.event}}"},
      ${(options.enabled ?? true) ? 1 : 0},
      ${JSON.stringify(options.schedule)},
      'project-1',
      NULL,
      'new_thread',
      ${JSON.stringify({ type: "root" })},
      ${JSON.stringify({ instanceId: "codex", model: "gpt-5.4" })},
      'full-access',
      'default',
      'user',
      'web',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
      NULL,
      NULL,
      'never',
      NULL,
      0,
      ${options.webhookToken === undefined ? "tok_super_secret_value" : options.webhookToken},
      ${options.webhookSecret ?? null}
    )
  `;

describe("testScheduledWebhook", () => {
  it.effect(
    "logs a harmless local ping without mutating run state, queuing work, or leaking the token",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const taskId = ScheduledTaskId.make("scheduled-task:unsigned");
        const token = "tok_never_leak_123456";
        yield* insertTask(sql, {
          id: taskId,
          prompt: "Got {{body.event}} missing {{body.missing}}",
          schedule: { type: "webhook", signature: null },
          webhookToken: token,
        });

        const summary = yield* testScheduledWebhook(sql, taskId);
        assert.equal(summary.taskId, taskId);
        assert.equal(summary.method, "POST");
        assert.equal(summary.contentType, "application/json");
        assert.equal(summary.outcome, "test");
        assert.isFalse(summary.signatureVerified);
        assert.isFalse(summary.pendingWindow);
        assert.deepEqual(summary.missingFields, ["body.missing"]);
        assert.isNull(summary.error);
        assert.isTrue(summary.id.startsWith("delivery:test:"));

        const [row] = yield* sql<DeliveryRow>`
          SELECT * FROM scheduled_task_webhook_deliveries WHERE delivery_id = ${summary.id}
        `;
        assert.isDefined(row);
        assert.equal(row!.outcome, "test");
        assert.equal(row!.query, "");
        assert.equal(row!.signature_verified, 0);
        assert.equal(row!.body_truncated, 0);
        assert.equal(row!.body_bytes, new TextEncoder().encode(row!.body).byteLength);
        assert.equal(summary.bodyBytes, row!.body_bytes);
        const payload = JSON.parse(row!.body) as { event: string; test: boolean; taskId: string };
        assert.equal(payload.event, "ping");
        assert.isTrue(payload.test);
        assert.equal(payload.taskId, taskId);
        assert.include(row!.rendered_prompt ?? "", "ping");
        assert.include(row!.rendered_prompt ?? "", "untrusted data");

        const headers = decodeHeaders(row!.headers_json);
        assert.equal(headers["x-t3-webhook-test"], "true");
        assert.equal(
          headers["x-t3-webhook-test-checks"],
          "token=present; enabled=true; signature=not_configured; filters=none; prompt=ok; dispatch=none; network=none",
        );

        assert.notInclude(JSON.stringify(row), token);
        assert.notInclude(JSON.stringify(summary), token);

        const [task] = yield* sql<{
          run_count: number;
          last_run_status: string;
          last_run_at: string | null;
          last_run_error: string | null;
          updated_at: string;
        }>`SELECT run_count, last_run_status, last_run_at, last_run_error, updated_at FROM scheduled_tasks WHERE task_id = ${taskId}`;
        assert.deepEqual(task, {
          run_count: 0,
          last_run_status: "never",
          last_run_at: null,
          last_run_error: null,
          updated_at: "2026-01-01T00:00:00.000Z",
        });
        assert.equal((yield* sql`SELECT * FROM scheduled_task_webhook_pending`).length, 0);
        assert.equal((yield* sql`SELECT * FROM scheduled_task_webhook_replay_keys`).length, 0);
        assert.equal((yield* sql`SELECT * FROM scheduled_task_webhook_relay_deliveries`).length, 0);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "exercises hex and base64 HMAC verification and redacts custom signature headers from logs and prompt",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const cases = [
          {
            id: ScheduledTaskId.make("scheduled-task:hex"),
            header: "X-Custom-Verify",
            encoding: "hex" as const,
            prefix: "sha256=",
            token: "tok_hex_secret_987",
            secret: "whsec_hex_super_private",
          },
          {
            id: ScheduledTaskId.make("scheduled-task:b64"),
            header: "x-t3-webhook-test-checks",
            encoding: "base64" as const,
            prefix: "",
            token: "tok_b64_secret_654",
            secret: "whsec_b64_super_private",
          },
        ];

        for (const entry of cases) {
          const lowerHeader = entry.header.toLowerCase();
          yield* insertTask(sql, {
            id: entry.id,
            prompt: `Header {{headers.${lowerHeader}}} body {{body.event}}`,
            schedule: {
              type: "webhook",
              signature: {
                header: entry.header,
                encoding: entry.encoding,
                prefix: entry.prefix,
              },
            },
            webhookToken: entry.token,
            webhookSecret: entry.secret,
          });

          const summary = yield* testScheduledWebhook(sql, entry.id);
          assert.equal(summary.outcome, "test");
          assert.isTrue(summary.signatureVerified);
          assert.isNull(summary.error);

          const [row] = yield* sql<DeliveryRow>`
            SELECT * FROM scheduled_task_webhook_deliveries WHERE delivery_id = ${summary.id}
          `;
          assert.isDefined(row);
          assert.equal(row!.signature_verified, 1);
          const expectedDigest = NodeCrypto.createHmac("sha256", entry.secret)
            .update(row!.body)
            .digest(entry.encoding);
          const headers = decodeHeaders(row!.headers_json);
          assert.equal(headers[lowerHeader], "[redacted]");
          assert.notInclude(row!.rendered_prompt ?? "", expectedDigest);
          assert.notInclude(JSON.stringify(row), entry.token);
          assert.notInclude(JSON.stringify(row), entry.secret);
          assert.notInclude(JSON.stringify(row), expectedDigest);
          assert.notInclude(JSON.stringify(summary), entry.token);
          assert.notInclude(JSON.stringify(summary), entry.secret);
          assert.notInclude(JSON.stringify(summary), expectedDigest);
        }
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "reports missing secrets, paused tasks, filter checks, and oversized prompts honestly",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const missingSecretId = ScheduledTaskId.make("scheduled-task:missing-secret");
        yield* insertTask(sql, {
          id: missingSecretId,
          enabled: false,
          schedule: {
            type: "webhook",
            signature: { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=" },
            filters: [{ path: "body.action", op: "equals", value: "opened" }],
          },
          webhookToken: "tok_paused_secret",
          webhookSecret: null,
        });

        const failedChecks = yield* testScheduledWebhook(sql, missingSecretId);
        assert.equal(failedChecks.outcome, "test");
        assert.isFalse(failedChecks.signatureVerified);
        assert.equal(
          failedChecks.error,
          "Signature verification could not run: no signing secret is stored. Filter 1 (body.action) did not match. (Local ping payload.) Task is paused; live webhook deliveries are currently rejected.",
        );
        const [failedRow] = yield* sql<DeliveryRow>`
          SELECT headers_json FROM scheduled_task_webhook_deliveries WHERE delivery_id = ${failedChecks.id}
        `;
        assert.equal(
          decodeHeaders(failedRow!.headers_json)["x-t3-webhook-test-checks"],
          "token=present; enabled=false; signature=missing_secret; filters=unmatched; prompt=ok; dispatch=none; network=none",
        );

        const matchedId = ScheduledTaskId.make("scheduled-task:matched-filter");
        yield* insertTask(sql, {
          id: matchedId,
          schedule: {
            type: "webhook",
            signature: null,
            filters: [
              { path: "body.event", op: "equals", value: "ping" },
              { path: "headers.x-t3-webhook-test", op: "equals", value: "true" },
              { path: "headers.x-github-event", op: "equals", value: "pull_request" },
              { path: "body.action", op: "in", value: ["opened", "reopened"] },
              { path: "body.pull_request.base.ref", op: "equals", value: "main" },
              { path: "body.pull_request.draft", op: "equals", value: "false" },
            ],
          },
        });
        const matched = yield* testScheduledWebhook(sql, matchedId);
        assert.isNull(matched.error);
        const [matchedRow] = yield* sql<DeliveryRow>`
          SELECT headers_json FROM scheduled_task_webhook_deliveries WHERE delivery_id = ${matched.id}
        `;
        assert.equal(
          decodeHeaders(matchedRow!.headers_json)["x-t3-webhook-test-checks"],
          "token=present; enabled=true; signature=not_configured; filters=matched; prompt=ok; dispatch=none; network=none",
        );

        const longPromptId = ScheduledTaskId.make("scheduled-task:long-prompt");
        yield* insertTask(sql, {
          id: longPromptId,
          prompt: "x".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1),
          schedule: { type: "webhook", signature: null },
        });
        const longPrompt = yield* testScheduledWebhook(sql, longPromptId);
        assert.equal(longPrompt.error, "The filled-in prompt is too long.");
        for (let i = 0; i < 24; i++) {
          yield* TestClock.adjust("1 second");
          yield* testScheduledWebhook(sql, longPromptId);
        }
        const [longCount] = yield* sql<{ count: number }>`
          SELECT COUNT(*) AS count FROM scheduled_task_webhook_deliveries WHERE task_id = ${longPromptId}
        `;
        assert.equal(longCount?.count, 20);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("rejects missing, non-webhook, and tokenless tasks without recording deliveries", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const intervalId = ScheduledTaskId.make("scheduled-task:interval");
      const tokenlessId = ScheduledTaskId.make("scheduled-task:no-token");
      yield* insertTask(sql, {
        id: intervalId,
        schedule: { type: "interval", everyMs: 60_000 },
        webhookToken: null,
      });
      yield* insertTask(sql, {
        id: tokenlessId,
        schedule: { type: "webhook", signature: null },
        webhookToken: null,
      });

      for (const id of [ScheduledTaskId.make("scheduled-task:missing"), intervalId, tokenlessId]) {
        const exit = yield* Effect.exit(testScheduledWebhook(sql, id));
        assert.isTrue(Exit.isFailure(exit));
      }
      assert.equal((yield* sql`SELECT * FROM scheduled_task_webhook_deliveries`).length, 0);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("enforces existing main retention without evicting filtered or dedupe rows", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const taskId = ScheduledTaskId.make("scheduled-task:retention");
      yield* insertTask(sql, {
        id: taskId,
        schedule: { type: "webhook", signature: null },
      });
      for (const outcome of ["filtered", "duplicate"]) {
        yield* sql`
          INSERT INTO scheduled_task_webhook_deliveries (
            delivery_id, task_id, received_at, method, query, headers_json, body,
            body_bytes, body_truncated, outcome, signature_verified,
            missing_fields_json, rendered_prompt, error
          ) VALUES (
            ${`seed:${outcome}`}, ${taskId}, '2026-01-01T00:00:00.000Z', 'POST', '', '{}', '{}',
            2, 0, ${outcome}, 0, '[]', NULL, NULL
          )
        `;
      }

      let newestId = "";
      for (let i = 0; i < 55; i++) {
        yield* TestClock.adjust("1 second");
        newestId = (yield* testScheduledWebhook(sql, taskId)).id;
      }

      const counts = yield* sql<{ outcome: string; count: number }>`
        SELECT outcome, COUNT(*) AS count
        FROM scheduled_task_webhook_deliveries
        WHERE task_id = ${taskId}
        GROUP BY outcome
        ORDER BY outcome
      `;
      assert.deepEqual(counts, [
        { outcome: "duplicate", count: 1 },
        { outcome: "filtered", count: 1 },
        { outcome: "test", count: 50 },
      ]);
      const newest = yield* sql<{ delivery_id: string }>`
        SELECT delivery_id FROM scheduled_task_webhook_deliveries
        WHERE task_id = ${taskId} AND outcome = 'test'
        ORDER BY received_at DESC, rowid DESC
        LIMIT 1
      `;
      assert.equal(newest[0]?.delivery_id, newestId);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
