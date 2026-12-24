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

const seedPlainT3 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* sql`ALTER TABLE projection_projects DROP COLUMN illustration_json`;
  yield* insertProject;
});

describe("codeQomposer schema", () => {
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
  ])("adds the illustration column to $name database", ({ seed, projects }) =>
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
