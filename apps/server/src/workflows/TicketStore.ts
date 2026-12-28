import {
  type ThreadId,
  TicketError,
  TicketMessage,
  type TicketRecord,
  TicketState,
  TicketWalkthrough,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import { outdateWalkthroughs, reduceTicketState, type TicketMutation } from "./ticketState.ts";

export type { TicketMutation } from "./ticketState.ts";

type Start = Pick<TicketState, "threadId" | "projectId" | "runId" | "autoDispatch">;
type Location = { readonly state: TicketState; readonly ticket?: TicketState["tickets"][number] };
type StoreResult<A> = Effect.Effect<A, TicketError>;

export class TicketStore extends Context.Service<
  TicketStore,
  {
    readonly withLeadLock: KeyedLock.KeyedLock<ThreadId>["withLock"];
    /** One build at a time for each task or board, across all connections. */
    readonly withWalkthroughLock: <A, E, R>(
      threadId: ThreadId,
      ticketId: string | undefined,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    readonly read: (threadId: ThreadId) => StoreResult<TicketState | null>;
    readonly changes: (threadId: ThreadId) => Stream.Stream<TicketState | null, TicketError>;
    readonly locate: (threadId: ThreadId) => StoreResult<Location | null>;
    /** The text of the current or an archived version, or null when it was never saved. */
    readonly spec: (threadId: ThreadId, version: number) => StoreResult<string | null>;
    /** Archived and board messages, oldest first. */
    readonly messages: (
      threadId: ThreadId,
      ticketId?: string,
    ) => StoreResult<readonly TicketMessage[]>;
    /** The saved walkthrough of one task or the whole board, or null when none can be read. */
    readonly walkthrough: (
      threadId: ThreadId,
      ticketId?: string,
    ) => StoreResult<TicketWalkthrough | null>;
    /** Pass every task on the original board so competing briefs can be checked at save time. */
    readonly saveWalkthrough: (
      walkthrough: TicketWalkthrough,
      tickets: readonly TicketRecord[],
    ) => StoreResult<TicketState>;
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
const ArchivedMessage = Schema.fromJsonString(TicketMessage);
const encodeMessage = Schema.encodeEffect(ArchivedMessage);
const decodeMessages = Schema.decodeUnknownEffect(Schema.Array(ArchivedMessage));
const WalkthroughBody = Schema.fromJsonString(TicketWalkthrough);
const encodeWalkthrough = Schema.encodeEffect(WalkthroughBody);
const decodeWalkthrough = Schema.decodeUnknownOption(WalkthroughBody);
const damaged = () =>
  new TicketError({
    message: "The saved ticket board is inconsistent. Restore it before retrying.",
  });
const unreadable = () => new TicketError({ message: "Could not read tickets. Retry the request." });
const unsaved = () =>
  new TicketError({ message: "Could not save the walkthrough. Retry the request." });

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
    // Text the board no longer carries. The sequence is a message's board revision or a spec version.
    yield* sql`
      CREATE TABLE IF NOT EXISTS cq_ticket_history (
        lead_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('message', 'spec')),
        sequence INTEGER NOT NULL,
        body TEXT NOT NULL,
        PRIMARY KEY (lead_id, kind, sequence)
      )
    `;
    // Patches would make every board read and client update larger. An empty ticket is the board.
    yield* sql`
      CREATE TABLE IF NOT EXISTS cq_ticket_walkthroughs (
        lead_id TEXT NOT NULL,
        ticket_id TEXT NOT NULL,
        body TEXT NOT NULL,
        PRIMARY KEY (lead_id, ticket_id)
      )
    `;
    ready = true;
  });

  const archive = Effect.fn("TicketStore.archive")(function* (
    leadId: ThreadId,
    kind: "message" | "spec",
    sequence: number,
    body: string,
  ) {
    yield* sql`
      INSERT INTO cq_ticket_history (lead_id, kind, sequence, body)
      VALUES (${leadId}, ${kind}, ${sequence}, ${body})
      ON CONFLICT DO NOTHING
    `;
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
    Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
  );

  const read = Effect.fn("TicketStore.read")(function* (threadId: ThreadId) {
    const found = yield* locate(threadId);
    return found?.state.threadId === threadId ? found.state : null;
  });

  const spec = Effect.fn("TicketStore.spec")(
    function* (threadId: ThreadId, version: number) {
      const board = yield* read(threadId);
      if (!board?.spec) return null;
      if (version === board.spec.version) return board.spec.content;
      const [row] = yield* sql<{ body: string }>`
        SELECT body FROM cq_ticket_history
        WHERE lead_id = ${threadId} AND kind = 'spec' AND sequence = ${version}
      `;
      return row?.body ?? null;
    },
    Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
  );

  const messages = Effect.fn("TicketStore.messages")(
    function* (threadId: ThreadId, ticketId?: string) {
      const board = yield* read(threadId);
      if (!board) return [];
      const rows = yield* sql<{ body: string }>`
        SELECT body FROM cq_ticket_history
        WHERE lead_id = ${threadId} AND kind = 'message'
        ORDER BY sequence
      `;
      const archived = yield* decodeMessages(rows.map((row) => row.body)).pipe(
        Effect.mapError(damaged),
      );
      // A message archived after the board was read appears in both.
      const recent = new Set(board.messages.map((message) => message.id));
      return [...archived.filter((message) => !recent.has(message.id)), ...board.messages].filter(
        (message) => ticketId === undefined || message.ticketId === ticketId,
      );
    },
    Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
  );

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
            const dropped = (state.archivedMessages ?? 0) - (previous.archivedMessages ?? 0);
            for (const message of previous.messages.slice(0, dropped)) {
              const body = yield* encodeMessage(message).pipe(Effect.mapError(damaged));
              const revision = Number(message.id.slice("message-".length));
              yield* archive(threadId, "message", revision, body);
            }
            if (previous.spec && previous.spec.version !== state.spec?.version) {
              yield* archive(threadId, "spec", previous.spec.version, previous.spec.content);
            }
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

  const walkthrough = Effect.fn("TicketStore.walkthrough")(
    function* (threadId: ThreadId, ticketId?: string) {
      const board = yield* read(threadId);
      const entry = board?.walkthroughs?.find((item) => item.ticketId === ticketId);
      if (!entry) return null;
      const [row] = yield* sql<{ body: string }>`
        SELECT body FROM cq_ticket_walkthroughs
        WHERE lead_id = ${threadId} AND ticket_id = ${ticketId ?? ""}
      `;
      const saved = Option.getOrNull(decodeWalkthrough(row?.body));
      return saved && { ...saved, stale: entry.stale };
    },
    Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
  );

  const saveWalkthrough = Effect.fn("TicketStore.saveWalkthrough")(function* (
    saved: TicketWalkthrough,
    tickets: readonly TicketRecord[],
  ) {
    const { threadId, ticketId, specVersion, generatedAt } = saved;
    const body = yield* encodeWalkthrough(saved).pipe(Effect.mapError(unsaved));
    const entry = { ...(ticketId && { ticketId }), specVersion, generatedAt };
    return yield* write(threadId, (state, now) =>
      Effect.gen(function* () {
        if (!state) return yield* unsaved();
        const next = yield* reduceTicketState(state, { type: "walkthrough", entry, tickets }, now);
        // Runs inside the board's transaction, so the entry and its text commit together.
        yield* Effect.gen(function* () {
          yield* sql`
          INSERT INTO cq_ticket_walkthroughs (lead_id, ticket_id, body)
          VALUES (${threadId}, ${ticketId ?? ""}, ${body})
          ON CONFLICT (lead_id, ticket_id) DO UPDATE SET body = excluded.body
        `;
          const kept = new Set(next.walkthroughs?.map((item) => item.ticketId));
          for (const { ticketId: id } of state.walkthroughs ?? []) {
            if (id === undefined || kept.has(id)) continue;
            yield* sql`DELETE FROM cq_ticket_walkthroughs WHERE lead_id = ${threadId} AND ticket_id = ${id}`;
          }
        }).pipe(Effect.mapError(unsaved));
        return next;
      }),
    );
  });

  const walkthroughLocks = yield* KeyedLock.make<string>();

  return TicketStore.of({
    withWalkthroughLock: Effect.fn("TicketStore.withWalkthroughLock")(
      (threadId, ticketId, effect) =>
        walkthroughLocks.withLock(`${threadId}\0${ticketId ?? ""}`, effect),
    ),
    withLeadLock: (yield* KeyedLock.make<ThreadId>()).withLock,
    read,
    locate,
    spec,
    messages,
    walkthrough,
    saveWalkthrough,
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
          return reduceTicketState(state, action, now).pipe(
            Effect.map((next) => outdateWalkthroughs(state, next)),
          );
        }),
    ),
  });
});

export const layer = Layer.effect(TicketStore, make);
