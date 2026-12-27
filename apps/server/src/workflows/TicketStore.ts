import { type ThreadId, TicketError, TicketState } from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import { reduceTicketState, type TicketMutation } from "./ticketState.ts";

export type { TicketMutation } from "./ticketState.ts";

type Start = Pick<TicketState, "threadId" | "projectId" | "runId" | "autoDispatch">;
type Location = { readonly state: TicketState; readonly ticket?: TicketState["tickets"][number] };
type StoreResult<A> = Effect.Effect<A, TicketError>;

export class TicketStore extends Context.Service<
  TicketStore,
  {
    readonly withLeadLock: KeyedLock.KeyedLock<ThreadId>["withLock"];
    readonly read: (threadId: ThreadId) => StoreResult<TicketState | null>;
    readonly changes: (threadId: ThreadId) => Stream.Stream<TicketState | null, TicketError>;
    readonly locate: (threadId: ThreadId) => StoreResult<Location | null>;
    readonly start: (input: Start) => StoreResult<TicketState>;
    readonly apply: (
      threadId: ThreadId,
      action: TicketMutation,
      expectedRevision?: number,
    ) => StoreResult<TicketState>;
  }
>()("t3/workflows/TicketStore") {}

const Board = Schema.fromJsonString(TicketState);
const decode = Schema.decodeUnknownEffect(Board);
const encode = Schema.encodeOption(Board);
const damaged = () =>
  new TicketError({
    message: "The saved ticket board is inconsistent. Restore it before retrying.",
  });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.unbounded<ThreadId>();

  // Lead and child IDs share one namespace. A binding and its board commit together.
  let ready = false;
  const initialize = Effect.fn("TicketStore.initialize")(function* () {
    if (ready) return;
    yield* sql`
      CREATE TABLE IF NOT EXISTS cq_ticket_threads (
        thread_id TEXT PRIMARY KEY NOT NULL,
        lead_id TEXT NOT NULL,
        task_id TEXT UNIQUE,
        board_json TEXT,
        CHECK (
          (thread_id = lead_id AND task_id IS NULL AND board_json IS NOT NULL) OR
          (thread_id != lead_id AND task_id IS NOT NULL AND board_json IS NULL)
        )
      )
    `;
    ready = true;
  });

  const lookup = Effect.fn("TicketStore.lookup")(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<Location | null, TicketError | SqlError> {
    const [row] = yield* sql<{
      lead_id: string;
      task_id: string | null;
      board_json: string | null;
    }>`
      SELECT member.lead_id, member.task_id, lead.board_json
      FROM cq_ticket_threads member
      LEFT JOIN cq_ticket_threads lead ON lead.thread_id = member.lead_id
      WHERE member.thread_id = ${threadId}
    `;
    if (!row) return null;
    const state = yield* decode(row.board_json).pipe(Effect.mapError(damaged));
    if (state.threadId !== row.lead_id) return yield* damaged();
    if (threadId === state.threadId) return { state };
    const ticket = state.tickets.find((item) => item.childThreadId === threadId);
    if (!ticket || ticket.taskId !== row.task_id) return yield* damaged();
    return { state, ticket };
  });

  const locate = Effect.fn("TicketStore.locate")(
    function* (threadId: ThreadId) {
      yield* initialize();
      return yield* lookup(threadId);
    },
    Effect.catchTags({
      SqlError: () =>
        Effect.fail(new TicketError({ message: "Could not read tickets. Retry the request." })),
    }),
  );

  const read = Effect.fn("TicketStore.read")(function* (threadId: ThreadId) {
    const found = yield* locate(threadId);
    return found?.state.threadId === threadId ? found.state : null;
  });

  const write = Effect.fn("TicketStore.write")(
    function* (
      threadId: ThreadId,
      change: (state: TicketState | null, now: string) => StoreResult<TicketState>,
    ) {
      yield* initialize();
      const result = yield* sql.withTransaction(
        Effect.gen(function* () {
          const found = yield* lookup(threadId);
          if (found?.ticket) {
            return yield* new TicketError({
              message: "Use the lead thread to update its ticket board.",
            });
          }
          const previous = found?.state ?? null;
          const state = yield* change(previous, DateTime.formatIso(yield* DateTime.now));
          if (previous === state) return { state, changed: false };
          const encoded = encode(state);
          if (encoded._tag === "None") {
            return yield* new TicketError({
              message: "Invalid ticket data. Check the fields and retry.",
            });
          }
          const json = encoded.value;
          if (!previous) {
            yield* sql`
              INSERT INTO cq_ticket_threads (thread_id, lead_id, board_json)
              VALUES (${threadId}, ${threadId}, ${json})
            `;
          } else {
            yield* sql`UPDATE cq_ticket_threads SET board_json = ${json} WHERE thread_id = ${threadId}`;
            for (const [index, ticket] of state.tickets.entries()) {
              if (!ticket.childThreadId || !ticket.taskId || previous.tickets[index]?.childThreadId)
                continue;
              const inserted = yield* sql`
                INSERT INTO cq_ticket_threads (thread_id, lead_id, task_id)
                VALUES (${ticket.childThreadId}, ${threadId}, ${ticket.taskId})
                ON CONFLICT DO NOTHING RETURNING thread_id
              `;
              if (!inserted.length) {
                return yield* new TicketError({
                  message: "This child thread or task already belongs to a ticket board.",
                });
              }
            }
          }
          return { state, changed: true };
        }),
      );
      if (result.changed) yield* PubSub.publish(changes, threadId);
      return result.state;
    },
    Effect.uninterruptible,
    Effect.catchTags({
      SqlError: () =>
        Effect.fail(
          new TicketError({ message: "Could not save tickets. Reload the board and retry." }),
        ),
    }),
  );

  return TicketStore.of({
    withLeadLock: (yield* KeyedLock.make<ThreadId>()).withLock,
    read,
    locate,
    changes: (threadId) =>
      Stream.unwrap(
        Effect.map(PubSub.subscribe(changes), (subscription) =>
          Stream.concat(
            Stream.make(threadId),
            Stream.fromSubscription(subscription).pipe(Stream.filter((id) => id === threadId)),
          ).pipe(
            Stream.mapEffect(read),
            Stream.changesWith((a, b) => a?.revision === b?.revision),
          ),
        ),
      ),
    start: Effect.fn("TicketStore.start")((input: Start) =>
      write(input.threadId, (state, now) => {
        if (state && state.projectId !== input.projectId) {
          return Effect.fail(
            new TicketError({ message: "This thread belongs to a different project." }),
          );
        }
        return Effect.succeed(
          state ?? {
            threadId: input.threadId,
            projectId: input.projectId,
            runId: input.runId,
            autoDispatch: input.autoDispatch,
            paused: !input.autoDispatch,
            spec: null,
            tickets: [],
            messages: [],
            revision: 1,
            createdAt: now,
            updatedAt: now,
          },
        );
      }),
    ),
    apply: Effect.fn("TicketStore.apply")(
      (threadId: ThreadId, action: TicketMutation, expectedRevision?: number) =>
        write(threadId, (state, now) => {
          if (!state)
            return Effect.fail(new TicketError({ message: "Start Tickets in this thread first." }));
          if (expectedRevision !== undefined && expectedRevision !== state.revision) {
            return Effect.fail(
              new TicketError({ message: "The ticket board changed. Reload and retry." }),
            );
          }
          return reduceTicketState(state, action, now);
        }),
    ),
  });
});

export const layer = Layer.effect(TicketStore, make);
