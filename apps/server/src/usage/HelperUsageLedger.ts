import type { ModelSelection } from "@t3tools/contracts";
import {
  TextGenerationUsageSink,
  type TextGenerationUsageReport,
} from "@t3tools/provider-core/server/textGeneration";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import type * as SqlClient from "effect/sql/SqlClient";

/** What a helper or review request was made for. Absent fields are unknown, not empty. */
export interface HelperUsageScopeValue {
  readonly threadId?: string;
  readonly projectId?: string;
  readonly approvalId?: string;
  readonly runId?: string;
  readonly attemptId?: string;
  /** The review request this call answers. */
  readonly requestId?: string;
}

/** Callers that know which thread or task a request serves provide it around the request. */
export class HelperUsageScope extends Context.Service<HelperUsageScope, HelperUsageScopeValue>()(
  "t3/usage/HelperUsageLedger/HelperUsageScope",
) {}

/** Runs a request for an existing thread, keeping any owner the surrounding scope names. */
export const forThread =
  (threadId: string | null) =>
  <A, E, R>(request: Effect.Effect<A, E, R>) =>
    threadId === null
      ? request
      : Effect.serviceOption(HelperUsageScope).pipe(
          Effect.flatMap((ambient) =>
            request.pipe(
              Effect.provideService(HelperUsageScope, {
                threadId,
                ...Option.getOrUndefined(ambient),
              }),
            ),
          ),
        );

const COLUMNS = `id TEXT PRIMARY KEY, operation TEXT NOT NULL,
    thread_id TEXT, project_id TEXT, approval_id TEXT, run_id TEXT, attempt_id TEXT, request_id TEXT,
    provider TEXT NOT NULL, requested_model TEXT NOT NULL, model TEXT,
    outcome TEXT NOT NULL, usage_status TEXT NOT NULL,
    started_at TEXT NOT NULL, completed_at TEXT, boot TEXT,
    input_tokens INTEGER, cached_input_tokens INTEGER, cache_write_tokens INTEGER,
    output_tokens INTEGER, reasoning_tokens INTEGER, internal_turns INTEGER`;

// Runs inside one write transaction, so a concurrent upgrade from this process or another lands
// wholly before or after it, and these checks see its result.
const upgrade = Effect.fn("HelperUsageLedger.upgrade")(function* (sql: SqlClient.SqlClient) {
  const columns = yield* sql<{
    name: string;
    notnull: number;
  }>`SELECT name,"notnull" FROM pragma_table_info('harness_helper_usage')`;
  const completedAt = columns.find((column) => column.name === "completed_at");
  if (
    completedAt?.notnull === 1 ||
    (columns.length > 0 && !columns.some((c) => c.name === "boot"))
  ) {
    yield* sql.unsafe(`CREATE TABLE harness_helper_usage_next (${COLUMNS})`);
    yield* sql`INSERT INTO harness_helper_usage_next(id,operation,thread_id,approval_id,run_id,attempt_id,
        provider,requested_model,model,outcome,usage_status,started_at,completed_at,
        input_tokens,cached_input_tokens,cache_write_tokens,output_tokens,reasoning_tokens,internal_turns)
      SELECT id,operation,thread_id,approval_id,run_id,attempt_id,provider,requested_model,model,
        outcome,usage_status,started_at,completed_at,input_tokens,cached_input_tokens,
        cache_write_tokens,output_tokens,reasoning_tokens,internal_turns FROM harness_helper_usage`;
    yield* sql`DROP TABLE harness_helper_usage`;
    yield* sql`ALTER TABLE harness_helper_usage_next RENAME TO harness_helper_usage`;
  }
  yield* sql.unsafe(`CREATE TABLE IF NOT EXISTS harness_helper_usage (${COLUMNS})`);
  const current = yield* sql<{
    name: string;
  }>`SELECT name FROM pragma_table_info('harness_helper_usage')`;
  if (!current.some((column) => column.name === "project_id"))
    yield* sql`ALTER TABLE harness_helper_usage ADD COLUMN project_id TEXT`;
  if (!current.some((column) => column.name === "request_id"))
    yield* sql`ALTER TABLE harness_helper_usage ADD COLUMN request_id TEXT`;
  yield* sql`CREATE INDEX IF NOT EXISTS harness_helper_usage_thread ON harness_helper_usage(thread_id)`;
  yield* sql`CREATE INDEX IF NOT EXISTS harness_helper_usage_approval ON harness_helper_usage(approval_id)`;
});

// First uses of one database share its upgrade. A failed upgrade is not remembered: it runs again.
const upgrades = new WeakMap<
  SqlClient.SqlClient,
  { readonly lock: Semaphore.Semaphore; done: boolean }
>();

/**
 * Local record of each helper and review request: what ran, when, and what the provider reported.
 * A request is written when it starts (`pending`) and completed when it ends, so a request cut off
 * by a restart stays visible. The candidate table, which required `completed_at`, is rebuilt.
 * Call it outside transactions: one would hold the writer it waits for, or roll back its upgrade.
 */
export const initialize = Effect.fn("HelperUsageLedger.initialize")(function* (
  sql: SqlClient.SqlClient,
) {
  const state = upgrades.get(sql) ?? { lock: Semaphore.makeUnsafe(1), done: false };
  upgrades.set(sql, state);
  if (state.done) return;
  yield* state.lock.withPermit(
    Effect.gen(function* () {
      if (state.done) return;
      yield* sql`CREATE TEMP TABLE IF NOT EXISTS harness_helper_boot AS SELECT lower(hex(randomblob(16))) AS token`;
      yield* sql.withTransaction(upgrade(sql));
      state.done = true;
    }),
  );
});

const outcomeOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit) ? "succeeded" : Exit.hasInterrupts(exit) ? "cancelled" : "failed";

const warn = (operation: string) =>
  Effect.catchCause((cause) =>
    Effect.logWarning("Unable to record helper request usage", { operation, cause }),
  );

/**
 * Runs one helper request and records it. Recording never changes the request's result: a
 * missing database or a failed write is logged and ignored. `projectId` is the project the
 * caller names; the scope's own project, then its thread's, take precedence over it.
 */
export const measure = Effect.fn("HelperUsageLedger.measure")(function* <A, E, R>(
  sql: Option.Option<SqlClient.SqlClient>,
  operation: string,
  selection: ModelSelection,
  request: Effect.Effect<A, E, R>,
  projectId?: string | null,
) {
  const scope = Option.getOrUndefined(yield* Effect.serviceOption(HelperUsageScope));
  let reported: TextGenerationUsageReport | undefined;
  const sink = {
    report: (usage: TextGenerationUsageReport) =>
      Effect.sync(() => {
        reported = usage;
      }),
  };
  const begin = Effect.fn("HelperUsageLedger.begin")(function* (db: SqlClient.SqlClient) {
    yield* initialize(db);
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const [row] = yield* db<{
      id: string;
    }>`INSERT INTO harness_helper_usage(id,operation,thread_id,project_id,approval_id,
          run_id,attempt_id,request_id,provider,requested_model,outcome,usage_status,started_at,boot)
        VALUES(lower(hex(randomblob(16))),${operation},${scope?.threadId ?? null},
          coalesce(${scope?.projectId ?? null},(SELECT project_id FROM orchestration_v2_projection_threads
            WHERE thread_id=${scope?.threadId ?? null}),${projectId ?? null}),${scope?.approvalId ?? null},
          ${scope?.runId ?? null},${scope?.attemptId ?? null},${scope?.requestId ?? null},
          ${selection.instanceId},${selection.model},
          'pending','pending',${startedAt},(SELECT token FROM temp.harness_helper_boot))
        RETURNING id`;
    return row?.id;
  }, warn(operation));
  const finish = Effect.fn("HelperUsageLedger.finish")(function* (
    db: SqlClient.SqlClient,
    id: string,
    exit: Exit.Exit<unknown, unknown>,
  ) {
    const completedAt = DateTime.formatIso(yield* DateTime.now);
    const usage: TextGenerationUsageReport = reported ?? { usageStatus: "unavailable" };
    yield* db`UPDATE harness_helper_usage SET model=${usage.model ?? null},outcome=${outcomeOf(exit)},
          usage_status=${usage.usageStatus},completed_at=${completedAt},
          input_tokens=${usage.inputTokens ?? null},cached_input_tokens=${usage.cachedInputTokens ?? null},
          cache_write_tokens=${usage.cacheCreationTokens ?? null},output_tokens=${usage.outputTokens ?? null},
          reasoning_tokens=${usage.reasoningTokens ?? null},internal_turns=${usage.internalTurns ?? null}
        WHERE id=${id}`;
  }, warn(operation));
  const db = Option.getOrUndefined(sql);
  const id = db === undefined ? undefined : yield* begin(db);
  return yield* request.pipe(
    Effect.provideService(TextGenerationUsageSink, sink),
    Effect.onExit((exit) =>
      db === undefined || id === undefined ? Effect.void : finish(db, id, exit),
    ),
  );
});
