import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

type MigrationRow = { readonly id: number; readonly name: string };

// T3 Code owns the numbered ledger. codeQomposer's own columns and tables live here, so upstream ids never collide.
// Builds through 0.0.032 recorded the illustration column as id 103, which upstream then used.
const isForkRow = (row: MigrationRow) => row.id === 103 && row.name === "ProjectIllustration";

/** The history as startup's fork reconciliation leaves it, or null when startup rejects it. */
export function reconciledForkHistory(
  history: ReadonlyArray<MigrationRow>,
): ReadonlyArray<MigrationRow> | null {
  if (!history.some(isForkRow)) return history;
  // The build that wrote this row knew no later id.
  if (history.some((row) => row.id > 103)) return null;
  return history.filter((row) => !isForkRow(row));
}

export const reconcileForkMigration = Effect.fn("reconcileForkMigration")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const tables = yield* sql`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
      `;
      if (tables.length === 0) return;
      const history = yield* sql<MigrationRow>`
        SELECT migration_id AS id, name FROM effect_sql_migrations WHERE migration_id >= 103
      `;
      if (reconciledForkHistory(history) === null) {
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message:
            "Cannot upgrade codeQomposer migration 103_ProjectIllustration with unexpected later migrations.",
        });
      }
      yield* sql`
        DELETE FROM effect_sql_migrations WHERE migration_id = 103 AND name = 'ProjectIllustration'
      `;
    }),
  );
});

const REPLACED_HANDOFF_TRIGGERS = [
  "cq_role_handoffs_source_detached",
  "cq_role_handoffs_source_removed",
];

/** What an automatic handoff needs to survive a retry or restart, and what a revision records. */
const HANDOFF_COLUMNS = [
  "source_run_id",
  "source_request_json",
  "auto_state",
  "progress",
  "revision",
  "updated_at",
];

const missingForkSchema = Effect.fn("missingForkSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(projection_projects)`;
  if (columns.length === 0) return { illustration: false, roles: false, lifecycle: false };
  const lifecycle = [
    "cq_role_handoffs_source_detached_settled",
    "cq_role_handoffs_source_removed_settled",
    "cq_role_memory_seen",
    "cq_role_memory_seen_role_removed",
    "cq_roles_create_request_idx",
    "cq_roles_deleted_project_insert",
    "cq_roles_primary_on_timeline",
    "cq_roles_project_deleted",
    "cq_roles_project_removed",
    "cq_roles_thread_detached",
    "cq_roles_thread_removed",
  ];
  const objects = yield* sql<{ name: string }>`
    SELECT name FROM sqlite_master
    WHERE ${sql.in("name", [
      "cq_roles",
      "orchestration_v2_projection_threads",
      ...lifecycle,
      ...REPLACED_HANDOFF_TRIGGERS,
    ])}
  `;
  const names = new Set(objects.map(({ name }) => name));
  const bindings = yield* sql<{ name: string }>`PRAGMA table_info(cq_role_threads)`;
  const handoffs = yield* sql<{ name: string }>`PRAGMA table_info(cq_role_handoffs)`;
  return {
    illustration: !columns.some((column) => column.name === "illustration_json"),
    roles: !names.has("cq_roles"),
    lifecycle:
      names.has("orchestration_v2_projection_threads") &&
      (lifecycle.some((name) => !names.has(name)) ||
        REPLACED_HANDOFF_TRIGGERS.some((name) => names.has(name)) ||
        !bindings.some(({ name }) => name === "studio") ||
        !bindings.some(({ name }) => name === "stopped_at") ||
        HANDOFF_COLUMNS.some((column) => !handoffs.some(({ name }) => name === column))),
  };
});

export const forkSchemaPending = Effect.fn("forkSchemaPending")(function* () {
  const missing = yield* missingForkSchema();
  return missing.illustration || missing.roles || missing.lifecycle;
});

/**
 * 0.2.1 gave a role a second chat for Studio Room. The one it used becomes the role's only chat, so
 * a private chat is shared only where there is no other. The trigger's existence marks this as done.
 */
const giveRolesOneChat = Effect.fn("giveRolesOneChat")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const done = yield* sql`
    SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'cq_roles_primary_on_timeline'
  `;
  if (done.length > 0) return;
  // Teammates see what a chat holds once it is its role's chat. What it held before stays private.
  yield* sql`
    CREATE TRIGGER cq_roles_primary_on_timeline
    AFTER UPDATE OF primary_thread_id ON cq_roles WHEN NEW.primary_thread_id IS NOT NULL
    BEGIN
      UPDATE cq_role_threads SET studio = 1, shared_from = CASE
        WHEN EXISTS (
          SELECT 1 FROM orchestration_v2_projection_messages
          WHERE thread_id = NEW.primary_thread_id
        ) OR EXISTS (
          SELECT 1 FROM cq_role_handoffs WHERE thread_id = NEW.primary_thread_id
        ) THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      END
      WHERE thread_id = NEW.primary_thread_id AND studio = 0;
    END
  `;
  const openChat = sql`
    SELECT binding.thread_id FROM cq_role_threads binding
    JOIN orchestration_v2_projection_threads thread ON thread.thread_id = binding.thread_id
    WHERE binding.project_id = cq_roles.project_id AND binding.role_id = cq_roles.role_id
      AND thread.archived_at IS NULL
      AND json_extract(thread.payload_json, '$.handoff.state') IS NOT 'departed'
  `;
  const lastMessage = sql`(
    SELECT MAX(message.created_at) FROM orchestration_v2_projection_messages message
    WHERE message.thread_id = binding.thread_id
  )`;
  yield* sql`
    UPDATE cq_roles SET primary_thread_id = COALESCE(
      (${openChat} AND binding.studio = 1 AND ${lastMessage} IS NOT NULL
        ORDER BY ${lastMessage} DESC LIMIT 1),
      (${openChat} AND binding.thread_id = cq_roles.primary_thread_id),
      (${openChat} AND binding.studio = 1 ORDER BY thread.updated_at DESC LIMIT 1),
      primary_thread_id
    )
  `;
});

const createRoleTables = Effect.fn("createRoleTables")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`
        CREATE TABLE cq_roles (
          project_id TEXT NOT NULL,
          role_id TEXT NOT NULL,
          card_json TEXT NOT NULL,
          revision INTEGER NOT NULL,
          primary_thread_id TEXT,
          archived INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (project_id, role_id)
        )
      `;
      yield* sql`
        CREATE TABLE cq_role_threads (
          thread_id TEXT PRIMARY KEY NOT NULL,
          project_id TEXT NOT NULL,
          role_id TEXT NOT NULL
        )
      `;
      yield* sql`CREATE INDEX cq_role_threads_project_idx ON cq_role_threads(project_id)`;
      yield* sql`
        CREATE TABLE cq_role_handoffs (
          id TEXT PRIMARY KEY NOT NULL,
          project_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          source_role_id TEXT NOT NULL,
          target_role_id TEXT NOT NULL,
          request_json TEXT NOT NULL,
          origin TEXT NOT NULL CHECK (origin IN ('agent', 'human')),
          status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'dismissed')),
          target_thread_id TEXT,
          read INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          CHECK ((status = 'sent') = (target_thread_id IS NOT NULL))
        )
      `;
      yield* sql`CREATE INDEX cq_role_handoffs_source_idx ON cq_role_handoffs(thread_id)`;
      yield* sql`
        CREATE INDEX cq_role_handoffs_target_idx ON cq_role_handoffs(target_thread_id)
        WHERE target_thread_id IS NOT NULL
      `;
      yield* sql`
        CREATE INDEX cq_role_handoffs_unread_idx ON cq_role_handoffs(project_id, target_role_id)
        WHERE status = 'sent' AND read = 0
      `;
    }),
  );
});

const upgradeRoles = Effect.fn("upgradeRoles")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const columns = yield* sql<{ name: string }>`PRAGMA table_info(cq_roles)`;
      if (!columns.some(({ name }) => name === "create_request_id")) {
        yield* sql`ALTER TABLE cq_roles ADD COLUMN create_request_id TEXT`;
      }
      const bindings = yield* sql<{ name: string }>`PRAGMA table_info(cq_role_threads)`;
      if (!bindings.some(({ name }) => name === "studio")) {
        yield* sql`ALTER TABLE cq_role_threads ADD COLUMN studio INTEGER NOT NULL DEFAULT 0`;
      }
      if (!bindings.some(({ name }) => name === "shared_from")) {
        yield* sql`ALTER TABLE cq_role_threads ADD COLUMN shared_from TEXT`;
      }
      if (!bindings.some(({ name }) => name === "stopped_at")) {
        yield* sql`ALTER TABLE cq_role_threads ADD COLUMN stopped_at INTEGER`;
      }
      const handoffs = yield* sql<{ name: string }>`PRAGMA table_info(cq_role_handoffs)`;
      for (const column of HANDOFF_COLUMNS) {
        if (handoffs.some(({ name }) => name === column)) continue;
        yield* sql`ALTER TABLE cq_role_handoffs ADD COLUMN ${sql(column)}`;
      }
      yield* sql`
        CREATE UNIQUE INDEX IF NOT EXISTS cq_roles_create_request_idx
        ON cq_roles(project_id, create_request_id) WHERE create_request_id IS NOT NULL
      `;
      // Hashes of what a pass last saw in a role's memory, so an item someone erased stays gone.
      yield* sql`
        CREATE TABLE IF NOT EXISTS cq_role_memory_seen (
          project_id TEXT NOT NULL,
          role_id TEXT NOT NULL,
          seen_json TEXT NOT NULL,
          PRIMARY KEY (project_id, role_id)
        )
      `;
      // Follows the role, so every way a project removes its roles also removes these.
      yield* sql`
        CREATE TRIGGER IF NOT EXISTS cq_role_memory_seen_role_removed
        AFTER DELETE ON cq_roles
        BEGIN
          DELETE FROM cq_role_memory_seen
          WHERE project_id = OLD.project_id AND role_id = OLD.role_id;
        END
      `;
      for (const table of ["cq_role_handoffs", "cq_role_threads", "cq_roles"]) {
        yield* sql`
          DELETE FROM ${sql(table)} WHERE NOT EXISTS (
            SELECT 1 FROM projection_projects p
            WHERE p.project_id = ${sql(table)}.project_id AND p.deleted_at IS NULL
          )
        `;
      }
      yield* sql`
        DELETE FROM cq_role_threads WHERE NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads t
          WHERE t.thread_id = cq_role_threads.thread_id AND t.project_id = cq_role_threads.project_id
            AND t.deleted_at IS NULL
        )
      `;
      yield* sql`
        UPDATE cq_roles SET primary_thread_id = NULL
        WHERE primary_thread_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM cq_role_threads b WHERE b.thread_id = cq_roles.primary_thread_id
            AND b.project_id = cq_roles.project_id AND b.role_id = cq_roles.role_id
        )
      `;
      yield* giveRolesOneChat();
      // An accepted command proves the message went out, even if saving that decision failed.
      const deliveredTo = sql`(
        SELECT receipt.aggregate_id FROM orchestration_command_receipts receipt
        WHERE receipt.command_id >= 'role-handoff:' || cq_role_handoffs.id || ':'
          AND receipt.command_id < 'role-handoff:' || cq_role_handoffs.id || ';'
          AND receipt.status = 'accepted' AND receipt.aggregate_kind = 'thread'
        LIMIT 1
      )`;
      // Earlier builds dismissed delivered handoffs when their chat moved or was deleted.
      yield* sql`
        UPDATE cq_role_handoffs SET status = 'sent', target_thread_id = ${deliveredTo}
        WHERE ${deliveredTo} IS NOT NULL AND (
          status = 'dismissed' OR (status = 'pending' AND NOT EXISTS (
            SELECT 1 FROM cq_role_threads b WHERE b.thread_id = cq_role_handoffs.thread_id
              AND b.project_id = cq_role_handoffs.project_id
              AND b.role_id = cq_role_handoffs.source_role_id
          ))
        )
      `;
      // Earlier builds left these behind when their chat moved or was deleted. No screen reaches them.
      yield* sql`
        UPDATE cq_role_handoffs SET status = 'dismissed'
        WHERE status = 'pending' AND NOT EXISTS (
          SELECT 1 FROM cq_role_threads b WHERE b.thread_id = cq_role_handoffs.thread_id
            AND b.project_id = cq_role_handoffs.project_id
            AND b.role_id = cq_role_handoffs.source_role_id
        )
      `;

      // Projection updates and their role changes commit together, including deletes during replay.
      yield* sql`
        CREATE TRIGGER IF NOT EXISTS cq_roles_deleted_project_insert
        BEFORE INSERT ON cq_roles WHEN EXISTS (
          SELECT 1 FROM projection_projects WHERE project_id = NEW.project_id AND deleted_at IS NOT NULL
        )
        BEGIN
          SELECT RAISE(ABORT, 'Project deleted during role creation');
        END
      `;
      const removeProject = sql`
        BEGIN
          DELETE FROM cq_role_handoffs WHERE project_id = OLD.project_id;
          DELETE FROM cq_role_threads WHERE project_id = OLD.project_id;
          DELETE FROM cq_roles WHERE project_id = OLD.project_id;
        END
      `;
      yield* sql`
        CREATE TRIGGER IF NOT EXISTS cq_roles_project_deleted
        AFTER UPDATE OF deleted_at ON projection_projects WHEN NEW.deleted_at IS NOT NULL
        ${removeProject}
      `;
      yield* sql`
        CREATE TRIGGER IF NOT EXISTS cq_roles_project_removed
        AFTER DELETE ON projection_projects ${removeProject}
      `;
      const detach = sql`
        BEGIN
          DELETE FROM cq_role_threads WHERE thread_id = OLD.thread_id;
          UPDATE cq_roles SET primary_thread_id = NULL
          WHERE project_id = OLD.project_id AND primary_thread_id = OLD.thread_id;
        END
      `;
      yield* sql`
        CREATE TRIGGER IF NOT EXISTS cq_roles_thread_detached
        AFTER UPDATE OF project_id, deleted_at ON orchestration_v2_projection_threads
        WHEN NEW.project_id <> OLD.project_id OR NEW.deleted_at IS NOT NULL
        ${detach}
      `;
      yield* sql`
        CREATE TRIGGER IF NOT EXISTS cq_roles_thread_removed
        AFTER DELETE ON orchestration_v2_projection_threads ${detach}
      `;
      for (const name of REPLACED_HANDOFF_TRIGGERS) {
        yield* sql`DROP TRIGGER IF EXISTS ${sql(name)}`;
      }
      // Separate from the triggers above, whose saved bodies IF NOT EXISTS would keep on upgrade.
      const settleWaiting = sql`
        BEGIN
          UPDATE cq_role_handoffs SET status = 'sent', target_thread_id = ${deliveredTo}
          WHERE thread_id = OLD.thread_id AND project_id = OLD.project_id AND status = 'pending'
            AND ${deliveredTo} IS NOT NULL;
          UPDATE cq_role_handoffs SET status = 'dismissed'
          WHERE thread_id = OLD.thread_id AND project_id = OLD.project_id AND status = 'pending';
        END
      `;
      yield* sql`
        CREATE TRIGGER IF NOT EXISTS cq_role_handoffs_source_detached_settled
        AFTER UPDATE OF project_id, deleted_at ON orchestration_v2_projection_threads
        WHEN NEW.project_id <> OLD.project_id OR NEW.deleted_at IS NOT NULL
        ${settleWaiting}
      `;
      yield* sql`
        CREATE TRIGGER IF NOT EXISTS cq_role_handoffs_source_removed_settled
        AFTER DELETE ON orchestration_v2_projection_threads ${settleWaiting}
      `;
    }),
  );
});

/** Adds what this fork stores beside T3's schema, and names what it added. */
export const applyForkSchema = Effect.fn("applyForkSchema")(function* () {
  const missing = yield* missingForkSchema();
  const sql = yield* SqlClient.SqlClient;
  const added: Array<string> = [];
  if (missing.illustration) {
    yield* sql`ALTER TABLE projection_projects ADD COLUMN illustration_json TEXT`;
    added.push("codeQomposer_ProjectIllustration");
  }
  if (missing.roles) {
    yield* createRoleTables();
    added.push("codeQomposer_Roles");
  }
  if (missing.lifecycle) {
    yield* upgradeRoles();
    added.push("codeQomposer_RoleLifecycle");
  }
  return added;
});
