import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ScheduledTask,
  ScheduledTaskError,
  ScheduledTaskWebhookDeliveryId,
  type ScheduledTaskId,
  type ScheduledTaskWebhookDeliverySummary,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import type * as SqlClient from "effect/sql/SqlClient";

import { describeFailedWebhookFilter, findFailedWebhookFilter } from "./webhookFilter.ts";
import { redactHeaders, renderWebhookPrompt, type WebhookRequest } from "./webhookTemplate.ts";
import { verifyWebhookSignature } from "./webhookVerification.ts";

// Match ScheduledTaskService delivery retention and log truncation bounds.
const WEBHOOK_DELIVERY_RETENTION = 50;
const WEBHOOK_DEDUPE_DELIVERY_RETENTION = 20;
const WEBHOOK_DELIVERY_LOG_BODY_LIMIT = 64 * 1024;
const WEBHOOK_DELIVERY_LOG_PROMPT_LIMIT = 64 * 1024;
const WEBHOOK_ROUTE_PREFIX = "/api/hooks";
const PROMPT_TOO_LONG = "The filled-in prompt is too long.";
const REDACTED = "[redacted]";

const decodeScheduleJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ScheduledTask.fields.schedule),
);
const encodeTestBody = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      event: Schema.String,
      test: Schema.Boolean,
      taskId: Schema.String,
      deliveryId: Schema.String,
      sentAt: Schema.String,
      action: Schema.optional(Schema.String),
      number: Schema.optional(Schema.Number),
      pull_request: Schema.optional(
        Schema.Struct({
          draft: Schema.Boolean,
          base: Schema.Struct({ ref: Schema.String }),
        }),
      ),
    }),
  ),
);
const encodeHeadersJson = Schema.encodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);
const encodeMissingFieldsJson = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const isScheduledTaskError = Schema.is(ScheduledTaskError);

const cryptoLayer = Layer.merge(NodeCrypto.layerSecureRandom, NodeCrypto.layerMac);
const utf8 = (value: string) => new TextEncoder().encode(value);

interface WebhookTaskRow {
  readonly task_id: string;
  readonly prompt: string;
  readonly enabled: number;
  readonly schedule_json: string;
  readonly webhook_token: string | null;
  readonly webhook_secret: string | null;
}

type SignatureCheckResult = "not_configured" | "verified" | "missing_secret" | "failed";
type FilterCheckResult = "none" | "matched" | "unmatched";

function taskError(message: string, input: { taskId: ScheduledTaskId; cause?: unknown }) {
  return new ScheduledTaskError({
    message,
    taskId: input.taskId,
    ...(input.cause === undefined ? {} : { cause: input.cause }),
  });
}

function deliveryBody(body: Uint8Array, bodyText: string) {
  const truncated = body.byteLength > WEBHOOK_DELIVERY_LOG_BODY_LIMIT;
  return {
    truncated,
    body: truncated
      ? new TextDecoder().decode(body.subarray(0, WEBHOOK_DELIVERY_LOG_BODY_LIMIT), {
          stream: true,
        })
      : bodyText,
  };
}

export const testScheduledWebhook: (
  sql: SqlClient.SqlClient,
  id: ScheduledTaskId,
) => Effect.Effect<ScheduledTaskWebhookDeliverySummary, ScheduledTaskError> = Effect.fn(
  "ScheduledTaskService.testWebhook",
)(function* (sql: SqlClient.SqlClient, id: ScheduledTaskId) {
  yield* Effect.annotateCurrentSpan({ "scheduled_task.id": id });
  const rows = yield* sql<WebhookTaskRow>`
      SELECT task_id, prompt, enabled, schedule_json, webhook_token, webhook_secret
      FROM scheduled_tasks
      WHERE task_id = ${id}
    `.pipe(
    NodeSqliteClient.readOnly,
    Effect.mapError((cause) => taskError("Could not load schedule task.", { taskId: id, cause })),
  );
  const row = rows[0];
  if (row === undefined) {
    return yield* taskError("Schedule task not found.", { taskId: id });
  }
  const schedule = yield* decodeScheduleJson(row.schedule_json).pipe(
    Effect.mapError((cause) =>
      taskError("Could not decode schedule task row.", { taskId: id, cause }),
    ),
  );
  if (schedule.type !== "webhook") {
    return yield* taskError("Only webhook tasks can be tested.", { taskId: id });
  }
  if (row.webhook_token === null || row.webhook_token.length === 0) {
    return yield* taskError("Webhook task is missing its endpoint token.", { taskId: id });
  }

  const random = yield* SecureRandom.SecureRandom;
  const mac = yield* Mac.Mac;
  const receivedAt = DateTime.formatIso(DateTime.toUtc(yield* DateTime.now));
  const deliveryUuid = yield* random
    .uuidV4()
    .pipe(
      Effect.mapError((cause) =>
        taskError("Could not generate delivery id.", { taskId: id, cause }),
      ),
    );
  const deliveryId = ScheduledTaskWebhookDeliveryId.make(`delivery:test:${deliveryUuid}`);
  const pullRequest = schedule.filters?.some(
    (filter) =>
      filter.path === "headers.x-github-event" &&
      filter.op === "equals" &&
      filter.value === "pull_request",
  );
  const bodyText = encodeTestBody({
    event: "ping",
    test: true,
    taskId: id,
    deliveryId,
    sentAt: receivedAt,
    ...(pullRequest
      ? { action: "opened", number: 1, pull_request: { draft: false, base: { ref: "main" } } }
      : {}),
  });
  const body = utf8(bodyText);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-t3-webhook-test": "true",
    ...(pullRequest ? { "x-github-event": "pull_request", "x-github-delivery": deliveryUuid } : {}),
  };

  const issues: string[] = [];
  let signatureCheck: SignatureCheckResult = "not_configured";
  let signatureVerified = false;
  const signature = schedule.signature;
  const signatureHeader = signature === null ? null : signature.header.toLowerCase();
  if (signature !== null && signatureHeader !== null) {
    const secret = row.webhook_secret;
    if (secret === null || secret.length === 0) {
      signatureCheck = "missing_secret";
      issues.push("Signature verification could not run: no signing secret is stored.");
    } else {
      const signedTag = yield* Effect.result(
        Mac.key(Mac.hmacSha256, utf8(secret)).pipe(Effect.flatMap((key) => mac.sign(key, body))),
      );
      if (Result.isFailure(signedTag)) {
        signatureCheck = "failed";
        issues.push("Signature verification failed for the configured signature settings.");
      } else {
        const encoded =
          signature.encoding === "hex"
            ? Hex.encode(signedTag.success)
            : Base64.encode(signedTag.success);
        headers[signatureHeader] = `${signature.prefix}${encoded}`;
        const verified = yield* verifyWebhookSignature({
          signature,
          secret,
          headers,
          body,
        });
        signatureVerified = verified;
        signatureCheck = verified ? "verified" : "failed";
        if (!verified) {
          issues.push("Signature verification failed for the configured signature settings.");
        }
      }
    }
  }

  const loggedHeaders = redactHeaders(headers);
  if (signatureHeader !== null && Object.hasOwn(loggedHeaders, signatureHeader)) {
    loggedHeaders[signatureHeader] = REDACTED;
  }

  const path = `${WEBHOOK_ROUTE_PREFIX}/${encodeURIComponent(id)}`;
  const request: WebhookRequest = {
    method: "POST",
    path,
    query: "",
    headers,
    bodyText,
  };
  const sanitizedRequest: WebhookRequest = {
    method: "POST",
    path,
    query: "",
    headers: loggedHeaders,
    bodyText,
  };

  const filters = schedule.filters ?? [];
  let filterCheck: FilterCheckResult = "none";
  if (filters.length > 0) {
    const failedFilter = findFailedWebhookFilter(filters, request);
    if (failedFilter === null) {
      filterCheck = "matched";
    } else {
      filterCheck = "unmatched";
      issues.push(`${describeFailedWebhookFilter(failedFilter)} (Local ping payload.)`);
    }
  }

  const frameId = Hex.encode(
    yield* random
      .randomBytes(6)
      .pipe(
        Effect.mapError((cause) =>
          taskError("Could not generate frame id.", { taskId: id, cause }),
        ),
      ),
  );
  const rendered = renderWebhookPrompt(row.prompt, sanitizedRequest, frameId);
  const promptTooLong = rendered.prompt.trim().length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS;
  if (promptTooLong) {
    issues.push(PROMPT_TOO_LONG);
  }

  const enabled = row.enabled === 1;
  if (!enabled) {
    issues.push("Task is paused; live webhook deliveries are currently rejected.");
  }

  const storedHeaders: Record<string, string> = { ...loggedHeaders };
  if (!Object.hasOwn(storedHeaders, "x-t3-webhook-test-checks")) {
    storedHeaders["x-t3-webhook-test-checks"] = [
      "token=present",
      `enabled=${enabled}`,
      `signature=${signatureCheck}`,
      `filters=${filterCheck}`,
      `prompt=${promptTooLong ? "too_long" : "ok"}`,
      "dispatch=none",
      "network=none",
    ].join("; ");
  }

  const error = issues.length === 0 ? null : issues.join(" ");
  const { truncated, body: loggedBody } = deliveryBody(body, bodyText);
  const loggedPrompt = rendered.prompt.slice(0, WEBHOOK_DELIVERY_LOG_PROMPT_LIMIT);

  yield* Effect.annotateCurrentSpan({
    "scheduled_task.webhook.outcome": "test",
    "scheduled_task.webhook.source": "local_test",
    "scheduled_task.webhook.signature": signatureCheck,
    "scheduled_task.webhook.filters": filterCheck,
  });

  const bucket = error === PROMPT_TOO_LONG ? "dedupe" : "main";
  const retention =
    bucket === "dedupe" ? WEBHOOK_DEDUPE_DELIVERY_RETENTION : WEBHOOK_DELIVERY_RETENTION;
  const rowBucket = sql.literal(`CASE WHEN outcome = 'filtered' THEN 'filtered'
      WHEN outcome IN ('duplicate', 'coalesced', 'rate_limited') OR error = 'The filled-in prompt is too long.' THEN 'dedupe'
      ELSE 'main' END`);

  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const inserted = yield* sql<{ delivery_id: string }>`
            INSERT INTO scheduled_task_webhook_deliveries (
              delivery_id, task_id, received_at, method, query, headers_json, body,
              body_bytes, body_truncated, outcome, signature_verified,
              missing_fields_json, rendered_prompt, error
            )
            SELECT
              ${deliveryId}, ${id}, ${receivedAt}, 'POST', '',
              ${encodeHeadersJson(storedHeaders)}, ${loggedBody},
              ${body.byteLength}, ${truncated ? 1 : 0}, 'test',
              ${signatureVerified ? 1 : 0}, ${encodeMissingFieldsJson(rendered.missing)},
              ${loggedPrompt}, ${error}
            WHERE EXISTS (SELECT 1 FROM scheduled_tasks WHERE task_id = ${id})
            RETURNING delivery_id
          `;
        if (inserted.length === 0) {
          return yield* taskError("Schedule task not found.", { taskId: id });
        }
        yield* sql`
            DELETE FROM scheduled_task_webhook_deliveries
            WHERE task_id = ${id} AND ${rowBucket} = ${bucket}
              AND delivery_id NOT IN (
                SELECT delivery_id FROM scheduled_task_webhook_deliveries
                WHERE task_id = ${id} AND ${rowBucket} = ${bucket}
                ORDER BY received_at DESC, rowid DESC
                LIMIT ${retention}
              )
          `;
      }),
    )
    .pipe(
      Effect.mapError((cause) =>
        isScheduledTaskError(cause)
          ? cause
          : taskError("Could not record webhook test delivery.", { taskId: id, cause }),
      ),
    );

  return {
    id: deliveryId,
    taskId: id,
    receivedAt,
    method: "POST",
    contentType: storedHeaders["content-type"] ?? null,
    bodyBytes: body.byteLength,
    outcome: "test",
    signatureVerified,
    pendingWindow: false,
    missingFields: rendered.missing,
    error,
  };
}, Effect.provide(cryptoLayer));
