import type { RoleRef } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { hash } from "../knowledge/KnowledgeScope.ts";
import { itemKeys } from "./RoleMemoryMerge.ts";

const MAX_ERASED_ITEMS = 128;

/** What a pass last saw in a note, and what people have removed from it since. */
const SeenNote = Schema.Struct({
  items: Schema.Array(Schema.String),
  erased: Schema.Array(Schema.String),
  blank: Schema.Boolean,
  /** Someone cleared the whole note, and no refresh has rebuilt it yet. */
  emptied: Schema.Boolean,
});
type SeenNote = typeof SeenNote.Type;
const SeenJson = Schema.fromJsonString(SeenNote);
const decodeSeen = Schema.decodeUnknownEffect(SeenJson);
const encodeSeen = Schema.encodeEffect(SeenJson);

/**
 * Keeps an erased item gone, even when a restart reads its message again. A failed read or write
 * never stops a pass: new notes still get saved, and at worst an erased item returns once.
 */
export const makeSeenNotes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  return Effect.fn("RoleMemorySeen.open")(function* ({ projectId, roleId }: RoleRef) {
    // People also erase private text, so only hashes are stored.
    const fingerprint = (key: string) =>
      hash(JSON.stringify([projectId, roleId, key])).slice(0, 32);
    const warn = (action: "read" | "saved") =>
      Effect.logWarning(`The record of erased role memory could not be ${action}`, {
        projectId,
        roleId,
      });

    let readable = true;
    let last = yield* sql<{ seen_json: string }>`
      SELECT seen_json FROM cq_role_memory_seen
      WHERE project_id = ${projectId} AND role_id = ${roleId}
    `.pipe(
      Effect.catch(() => {
        // Saving over a record that was not read would forget what it holds.
        readable = false;
        return warn("read").pipe(Effect.as([]));
      }),
      Effect.flatMap(([row]) =>
        row ? decodeSeen(row.seen_json) : Effect.succeed<SeenNote | undefined>(undefined),
      ),
      Effect.catch(() => warn("read").pipe(Effect.as<SeenNote | undefined>(undefined))),
    );

    const save = Effect.fnUntraced(function* (next: SeenNote) {
      const before = last;
      last = next;
      if (!readable || Equal.equals(before, next)) return;
      yield* encodeSeen(next).pipe(
        Effect.flatMap(
          (json) => sql`
            INSERT INTO cq_role_memory_seen (project_id, role_id, seen_json)
            SELECT project_id, role_id, ${json} FROM cq_roles
            WHERE project_id = ${projectId} AND role_id = ${roleId}
            ON CONFLICT (project_id, role_id) DO UPDATE SET seen_json = excluded.seen_json
          `,
        ),
        Effect.catch(() => warn("saved")),
      );
    });

    return {
      /** Notices what people removed since the last pass. */
      inspect: Effect.fnUntraced(function* (content: string) {
        const items = itemKeys(content).map(fingerprint);
        const present = new Set(items);
        const gone = new Set([...(last?.erased ?? []), ...(last?.items ?? [])]);
        const erased = [...gone].filter((item) => !present.has(item)).slice(-MAX_ERASED_ITEMS);
        const blank = !content.trim();
        const emptied = blank && last !== undefined && (last.emptied || !last.blank);
        yield* save({ items, erased, blank, emptied });
        const erasedNow = new Set(erased);
        return { emptied, isErased: (key: string) => erasedNow.has(fingerprint(key)) };
      }),
      /** A rebuild starts over, so nothing counts as erased. */
      forget: () => {
        last = undefined;
      },
      /** Records a pass's own write. What it removed was not erased by anyone. */
      wrote: (content: string) =>
        save({
          items: itemKeys(content).map(fingerprint),
          erased: last?.erased ?? [],
          blank: false,
          emptied: false,
        }),
    };
  });
});
