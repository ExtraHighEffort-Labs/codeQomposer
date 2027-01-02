import { assert, describe, it } from "@effect/vitest";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as SqlClient from "effect/sql/SqlClient";

import { checkMigrations, migrationManifest, runMigrations } from "./Migrations.ts";

const DRAWING = '{"source":"generated","version":1}';

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const insertProject = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO projection_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES ('web', 'Web', '/web', '[]', '2026-12-17', '2026-12-17')
  `;
});

const illustrations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql`SELECT project_id, illustration_json FROM projection_projects`;
});

const assertSecondRunWritesNothing = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  assert.isFalse((yield* checkMigrations()).pending);
  yield* sql`PRAGMA query_only = ON`;
  assert.deepStrictEqual(yield* runMigrations(), []);
  yield* sql`PRAGMA query_only = OFF`;
});

const seedReleased = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 102 });
  yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (103, 'ProjectIllustration')`;
  yield* insertProject;
  yield* sql`UPDATE projection_projects SET illustration_json = ${DRAWING}`;
  yield* sql`INSERT INTO issue_tracker_bindings VALUES ('web', 'linear', 'ENG', '2026-12-17')`;
});

// What 0.1.1 and earlier 0.1.2 builds lack.
const dropHandoffLifecycle = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TRIGGER IF EXISTS cq_role_handoffs_source_detached_settled`;
  yield* sql`DROP TRIGGER IF EXISTS cq_role_handoffs_source_removed_settled`;
  yield* sql`DROP TRIGGER IF EXISTS cq_role_memory_seen_role_removed`;
  yield* sql`DROP TABLE IF EXISTS cq_role_memory_seen`;
});

// What 0.2.1 lacks, where a role could have a chat of its own and another for the Studio Room.
const dropOneChat = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TRIGGER IF EXISTS cq_roles_primary_on_timeline`;
  yield* sql`ALTER TABLE cq_role_threads DROP COLUMN shared_from`;
});

// What 0.2.2 lacks, where a role could not revise a waiting handoff.
const dropRevisions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const column of ["revision", "updated_at"]) {
    yield* sql`ALTER TABLE cq_role_handoffs DROP COLUMN ${sql(column)}`;
  }
});

// What 0.2.1 lacks, where every handoff waited for a person.
const dropCollaboration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* dropRevisions;
  yield* sql`ALTER TABLE cq_role_threads DROP COLUMN stopped_at`;
  for (const column of ["source_run_id", "source_request_json", "auto_state", "progress"]) {
    yield* sql`ALTER TABLE cq_role_handoffs DROP COLUMN ${sql(column)}`;
  }
});

const dropStudio = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* dropOneChat;
  yield* sql`ALTER TABLE cq_role_threads DROP COLUMN studio`;
});

const dropRoleLifecycle = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TRIGGER IF EXISTS cq_roles_project_deleted`;
  yield* sql`DROP TRIGGER IF EXISTS cq_roles_deleted_project_insert`;
  yield* sql`DROP TRIGGER IF EXISTS cq_roles_project_removed`;
  yield* sql`DROP TRIGGER IF EXISTS cq_roles_thread_detached`;
  yield* sql`DROP TRIGGER IF EXISTS cq_roles_thread_removed`;
  yield* dropHandoffLifecycle;
});

const seedWithoutRoles = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* dropRoleLifecycle;
  yield* sql`DROP TABLE cq_role_handoffs`;
  yield* sql`DROP TABLE cq_role_threads`;
  yield* sql`DROP TABLE cq_roles`;
  yield* insertProject;
  yield* sql`UPDATE projection_projects SET illustration_json = ${DRAWING}`;
});

const seedPlainT3 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* seedWithoutRoles;
  yield* sql`ALTER TABLE projection_projects DROP COLUMN illustration_json`;
});

const roleTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'cq_role%' ORDER BY name
  `;
  return rows.map((row) => row.name);
});

describe("codeQomposer schema", () => {
  it.effect("repairs stale role rows on upgrade and removes only the deleted project's team", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* dropRoleLifecycle;
      yield* sql`DROP INDEX IF EXISTS cq_roles_create_request_idx`;
      const columns = yield* sql<{ name: string }>`PRAGMA table_info(cq_roles)`;
      if (columns.some(({ name }) => name === "create_request_id")) {
        yield* sql`ALTER TABLE cq_roles DROP COLUMN create_request_id`;
      }
      yield* dropStudio;
      yield* insertProject;
      yield* sql`
        INSERT INTO projection_projects
          (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at)
        VALUES ('gone', 'Gone', '/gone', '[]', '', '', '2026-12-27'),
               ('other', 'Other', '/other', '[]', '', '', NULL)
      `;
      for (const id of ["web", "gone", "other"]) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, payload_json
          ) VALUES (${id}, ${id}, 'Role', 'codex', 'auto', 'default', '', '', '{}')
        `;
        yield* sql`
          INSERT INTO cq_roles (project_id, role_id, card_json, revision, primary_thread_id)
          VALUES (${id}, 'lead', '{}', 1, ${id})
        `;
        yield* sql`INSERT INTO cq_role_threads (thread_id, project_id, role_id) VALUES (${id}, ${id}, 'lead')`;
        yield* sql`
          INSERT INTO cq_role_handoffs (
            id, project_id, thread_id, source_role_id, target_role_id, request_json, origin, status, created_at
          ) VALUES (${id}, ${id}, ${id}, 'lead', 'reviewer', '{}', 'human', 'pending', '')
        `;
      }
      yield* sql`UPDATE orchestration_v2_projection_threads SET project_id = 'other' WHERE thread_id = 'web'`;
      assert.isTrue((yield* checkMigrations()).pending);
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`SELECT project_id, primary_thread_id, create_request_id FROM cq_roles ORDER BY project_id`,
        [
          { project_id: "other", primary_thread_id: "other", create_request_id: null },
          { project_id: "web", primary_thread_id: null, create_request_id: null },
        ],
      );
      assert.deepStrictEqual(yield* sql`SELECT thread_id, studio FROM cq_role_threads`, [
        { thread_id: "other", studio: 1 },
      ]);
      for (const id of ["web", "other"]) {
        yield* sql`INSERT INTO cq_role_memory_seen VALUES (${id}, 'lead', '{}')`;
      }
      yield* sql`UPDATE projection_projects SET deleted_at = '2026-12-28' WHERE project_id = 'other'`;
      // A new role may have started saving its file before the project deletion committed.
      yield* Effect.flip(sql`
        INSERT INTO cq_roles (project_id, role_id, card_json, revision)
        VALUES ('other', 'late', '{}', 1)
      `);
      for (const name of [
        "cq_roles",
        "cq_role_threads",
        "cq_role_handoffs",
        "cq_role_memory_seen",
      ]) {
        assert.deepStrictEqual(
          yield* sql`SELECT * FROM ${sql(name)} WHERE project_id <> 'web'`,
          [],
        );
      }
      yield* sql`DELETE FROM projection_projects WHERE project_id = 'web'`;
      assert.deepStrictEqual(yield* sql`SELECT * FROM cq_roles`, []);
      assert.deepStrictEqual(yield* sql`SELECT * FROM cq_role_memory_seen`, []);
      yield* assertSecondRunWritesNothing;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("gives each role one chat on upgrade and keeps the other with its messages", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* dropOneChat;
      yield* insertProject;
      // Each chat's latest message, "" for none, and whether the chat is archived.
      const roles = [
        { id: "room-used", own: "", room: "2026-12-29", keeps: "room" },
        { id: "room-newer", own: "2026-12-28", room: "2026-12-29", keeps: "room" },
        { id: "own-newer", own: "2026-12-30", room: "2026-12-29", keeps: "room" },
        { id: "own-used", own: "2026-12-30", room: "", keeps: "own" },
        { id: "own-only", own: "2026-12-30", room: null, keeps: "own" },
        { id: "untouched", own: "", room: "", keeps: "own" },
        { id: "own-archived", own: "2026-12-30", room: "", archived: "own", keeps: "room" },
        { id: "room-archived", own: "", room: "2026-12-30", archived: "room", keeps: "own" },
        { id: "room-only", own: null, room: "2026-12-29", keeps: "room" },
      ];
      for (const { id, archived, ...chats } of roles) {
        yield* sql`
          INSERT INTO cq_roles (project_id, role_id, card_json, revision, primary_thread_id)
          VALUES ('web', ${id}, '{}', 1, ${chats.own === null ? null : `${id}:own`})
        `;
        for (const kind of ["own", "room"] as const) {
          const latest = chats[kind];
          if (latest === null) continue;
          const threadId = `${id}:${kind}`;
          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, archived_at, payload_json
            ) VALUES (
              ${threadId}, 'web', 'Role', 'codex', 'auto', 'default', '', '',
              ${archived === kind ? "2026-12-30" : null}, '{}'
            )
          `;
          yield* sql`
            INSERT INTO cq_role_threads (thread_id, project_id, role_id, studio)
            VALUES (${threadId}, 'web', ${id}, ${kind === "room" ? 1 : 0})
          `;
          if (latest === "") continue;
          yield* sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, role, streaming, created_at, updated_at, payload_json
            ) VALUES (${threadId}, ${threadId}, 'user', 0, ${latest}, ${latest}, '{}')
          `;
        }
      }
      const threads = sql`SELECT * FROM orchestration_v2_projection_threads ORDER BY thread_id`;
      const messages = sql`SELECT * FROM orchestration_v2_projection_messages ORDER BY message_id`;
      const before = [yield* threads, yield* messages];

      assert.isTrue((yield* checkMigrations()).pending);
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`SELECT role_id AS id, primary_thread_id AS chat FROM cq_roles ORDER BY rowid`,
        roles.map(({ id, keeps }) => ({ id, chat: `${id}:${keeps}` })),
      );
      assert.deepStrictEqual([yield* threads, yield* messages], before);
      // Room posts stay on the team timeline. A private chat joins it only as the role's one chat.
      assert.deepStrictEqual(
        yield* sql`SELECT thread_id AS id FROM cq_role_threads WHERE studio = 0 ORDER BY rowid`,
        roles
          .filter(({ own, keeps }) => own !== null && keeps === "room")
          .map(({ id }) => ({ id: `${id}:own` })),
      );
      // What a chat held while it was private stays out of the team's sight.
      assert.deepStrictEqual(
        yield* sql`
          SELECT thread_id AS id, shared_from > '2026-12-30' AS later FROM cq_role_threads
          WHERE shared_from IS NOT NULL ORDER BY rowid
        `,
        ["own-used:own", "own-only:own"].map((id) => ({ id, later: 1 })),
      );
      assert.lengthOf(yield* sql`SELECT * FROM cq_role_threads`, roles.length * 2 - 2);

      yield* sql`UPDATE cq_roles SET primary_thread_id = 'room-used:own' WHERE role_id = 'room-used'`;
      yield* assertSecondRunWritesNothing;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("settles the waiting handoffs of a chat that is gone by whether they were sent", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* dropHandoffLifecycle;
      yield* insertProject;
      const threads = ["kept", "deleted", "removed", "stranded"];
      for (const id of threads) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, payload_json
          ) VALUES (${id}, 'web', 'Role', 'codex', 'auto', 'default', '', '', '{}')
        `;
        yield* sql`INSERT INTO cq_role_threads (thread_id, project_id, role_id) VALUES (${id}, 'web', ${id})`;
        for (const status of ["pending", "sent"]) {
          yield* sql`
            INSERT INTO cq_role_handoffs (
              id, project_id, thread_id, source_role_id, target_role_id, request_json, origin,
              status, target_thread_id, created_at
            ) VALUES (
              ${`${id}-${status}`}, 'web', ${id}, ${id}, 'reviewer', '{}', 'human',
              ${status}, ${status === "sent" ? "kept" : null}, ''
            )
          `;
        }
        yield* sql`
          INSERT INTO cq_role_handoffs (
            id, project_id, thread_id, source_role_id, target_role_id, request_json, origin,
            status, created_at
          ) VALUES (${`${id}-accepted`}, 'web', ${id}, ${id}, 'reviewer', '{}', 'human', 'pending', '')
        `;
        yield* sql`
          INSERT INTO orchestration_command_receipts (
            command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status
          ) VALUES
            (${`role-handoff:${id}-pending:1`}, 'thread', 'kept', '', 1, 'rejected'),
            (${`role-handoff:${id}-accepted:1`}, 'thread', 'kept', '', 1, 'rejected'),
            (${`role-handoff:${id}-accepted:2`}, 'thread', 'kept', '', 1, 'accepted')
        `;
      }
      // Releases with these triggers dismissed delivered handoffs too.
      yield* sql`
        CREATE TRIGGER cq_role_handoffs_source_removed
        AFTER DELETE ON orchestration_v2_projection_threads
        BEGIN
          UPDATE cq_role_handoffs SET status = 'dismissed'
          WHERE thread_id = OLD.thread_id AND status = 'pending';
        END
      `;
      const waiting = Effect.map(
        sql<{ id: string }>`SELECT id FROM cq_role_handoffs WHERE status = 'pending' ORDER BY id`,
        (rows) => rows.map(({ id }) => id),
      );
      yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = 'stranded'`;

      assert.isTrue((yield* checkMigrations()).pending);
      yield* runMigrations();
      assert.deepStrictEqual(yield* waiting, [
        "deleted-accepted",
        "deleted-pending",
        "kept-accepted",
        "kept-pending",
        "removed-accepted",
        "removed-pending",
      ]);

      yield* sql`
        UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-12-28'
        WHERE thread_id = 'deleted'
      `;
      yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = 'removed'`;
      assert.deepStrictEqual(yield* waiting, ["kept-accepted", "kept-pending"]);
      assert.deepStrictEqual(
        yield* sql`
          SELECT id, target_thread_id AS target FROM cq_role_handoffs
          WHERE status = 'sent' ORDER BY id
        `,
        [
          "deleted-accepted",
          "deleted-sent",
          "kept-sent",
          "removed-accepted",
          "removed-sent",
          "stranded-accepted",
          "stranded-sent",
        ].map((id) => ({ id, target: "kept" })),
      );
      yield* assertSecondRunWritesNothing;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([
    ["0.2.1", dropCollaboration],
    ["0.2.2", dropRevisions],
  ] as const)("keeps a %s handoff waiting for a person, and unrevised", ([, older]) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* older;
      yield* insertProject;
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES ('lead', 'web', 'Role', 'codex', 'auto', 'default', '', '', '{}')
      `;
      yield* sql`INSERT INTO cq_role_threads (thread_id, project_id, role_id) VALUES ('lead', 'web', 'lead')`;
      yield* sql`
        INSERT INTO cq_role_handoffs (
          id, project_id, thread_id, source_role_id, target_role_id, request_json, origin,
          status, created_at
        ) VALUES ('waiting', 'web', 'lead', 'lead', 'reviewer', '{}', 'agent', 'pending', '')
      `;

      assert.isTrue((yield* checkMigrations()).pending);
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`
          SELECT id, status, source_run_id, auto_state, progress, revision, updated_at
          FROM cq_role_handoffs
        `,
        [
          {
            id: "waiting",
            status: "pending",
            source_run_id: null,
            auto_state: null,
            progress: null,
            revision: null,
            updated_at: null,
          },
        ],
      );
      assert.deepStrictEqual(yield* sql`SELECT thread_id, stopped_at FROM cq_role_threads`, [
        { thread_id: "lead", stopped_at: null },
      ]);
      yield* assertSecondRunWritesNothing;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a released database and keeps its illustrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedReleased;

      assert.isTrue((yield* checkMigrations()).pending);
      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 103),
      );

      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* illustrations, [
        { project_id: "web", illustration_json: DRAWING },
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT scope, additional_scopes FROM issue_tracker_bindings`,
        [{ scope: "ENG", additional_scopes: "[]" }],
      );
      yield* assertSecondRunWritesNothing;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([
    { name: "a new", seed: Effect.void, projects: [] },
    {
      name: "a current T3 Code",
      seed: seedPlainT3,
      projects: [{ project_id: "web", illustration_json: null }],
    },
    {
      name: "a codeQomposer 0.1.0",
      seed: seedWithoutRoles,
      projects: [{ project_id: "web", illustration_json: DRAWING }],
    },
    {
      name: "a codeQomposer without Studio Room",
      seed: runMigrations().pipe(Effect.andThen(dropStudio)),
      projects: [],
    },
  ])("adds what is missing to $name database", ({ seed, projects }) =>
    Effect.gen(function* () {
      const messages: Array<unknown> = [];
      const capture = Logger.make(({ message }) => {
        messages.push(...(Array.isArray(message) ? message : [message]));
      });
      yield* seed;

      assert.isTrue((yield* checkMigrations()).pending);
      yield* runMigrations().pipe(Effect.provide(Logger.layer([capture])));

      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* illustrations, projects);
      assert.deepStrictEqual(yield* roleTables, [
        "cq_role_handoffs",
        "cq_role_memory_seen",
        "cq_role_threads",
        "cq_roles",
      ]);
      // The desktop waits for the finished line once it has seen the started one.
      assert.deepStrictEqual(messages, [
        DATABASE_MIGRATIONS_STARTED_MESSAGE,
        DATABASE_MIGRATIONS_FINISHED_MESSAGE,
      ]);
      yield* assertSecondRunWritesNothing;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([104, 111])(
    "refuses a released history that also records migration %s",
    (laterId) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedReleased;
        const name = migrationManifest.find(([id]) => id === laterId)![1];
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${laterId}, ${name})`;
        const before = yield* history;

        const error = yield* Effect.flip(runMigrations());

        assert.deepInclude(error, { _tag: "MigrationError", kind: "BadState" });
        assert.deepStrictEqual(yield* history, before);
        assert.deepStrictEqual(yield* illustrations, [
          { project_id: "web", illustration_json: DRAWING },
        ]);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
