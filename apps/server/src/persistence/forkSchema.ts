import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

type MigrationRow = { readonly id: number; readonly name: string };

// T3 Code owns the numbered ledger. codeQomposer's own columns live here, so upstream ids never collide.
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

export const forkSchemaPending = Effect.fn("forkSchemaPending")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(projection_projects)`;
  return columns.length > 0 && !columns.some((column) => column.name === "illustration_json");
});

/** Adds what this fork stores beside T3's schema, and names what it added. */
export const applyForkSchema = Effect.fn("applyForkSchema")(function* () {
  if (!(yield* forkSchemaPending())) return [];
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE projection_projects ADD COLUMN illustration_json TEXT`;
  return ["codeQomposer_ProjectIllustration"];
});
