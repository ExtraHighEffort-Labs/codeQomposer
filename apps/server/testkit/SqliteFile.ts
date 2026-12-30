import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

// Match the server's WAL settings on every connection, including simulated restarts.
export const layerTestSqliteFile = (filename: string) =>
  NodeSqliteClient.layer({ filename }).pipe(
    Layer.tap((context) => {
      const sql = Context.get(context, SqlClient.SqlClient);
      return Effect.gen(function* () {
        yield* sql`PRAGMA busy_timeout = 5000`;
        yield* sql`PRAGMA journal_mode = WAL`;
        yield* sql`PRAGMA synchronous = NORMAL`;
      });
    }),
  );
