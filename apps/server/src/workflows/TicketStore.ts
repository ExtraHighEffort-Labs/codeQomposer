import {
  isSwarmOpen,
  type ProjectId,
  type ThreadId,
  TicketError,
  TicketMessage,
  type TicketRecord,
  type TicketReviewer,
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

type Start = Pick<TicketState, "threadId" | "projectId" | "runId" | "autoDispatch"> & {
  /** A shared board nobody can continue, so this Swarm takes its place. */
  readonly replaces?: ThreadId | undefined;
  readonly reviewers?: TeamReviewers | undefined;
};

/** Who in the project's team can review a Swarm. Absent when the team could not be read. */
export interface TeamReviewers {
  readonly roleIds: readonly string[];
  /** The one a Swarm gets by itself. Absent when nobody fits or its agent can't review now. */
  readonly standing?: TicketReviewer;
}

/**
 * A person's choice stays for the chat's next Swarm. If its role left the team, another reviewer
 * takes over or the board waits for a person, so a required review never lapses on its own.
 */
function nextReviewer(
  state: Pick<TicketState, "reviewer" | "reviewerChosen"> | null,
  team: TeamReviewers | undefined,
): Pick<TicketState, "reviewer" | "reviewerChosen"> {
  const { reviewer, reviewerChosen } = state ?? {};
  if (reviewerChosen) {
    if (!reviewer) return { reviewerChosen };
    const left = reviewer.roleId && team && !team.roleIds.includes(reviewer.roleId);
    return { reviewer: (left && team.standing) || reviewer, reviewerChosen };
  }
  // Boards from before the default never recorded a choice, but only a person could set one there.
  if (reviewer && (!reviewer.roleId || !team)) return { reviewer };
  return team?.standing ? { reviewer: team.standing } : {};
}

/** A worker of an earlier Swarm in the chat has no `ticket`, because its task left the board. */
type Location = { readonly state: TicketState; readonly ticket?: TicketState["tickets"][number] };
type StoreResult<A> = Effect.Effect<A, TicketError>;
export interface ProjectBoards {
  /** The Lead whose board a person or a new Swarm chose, even if that board cannot be read. */
  readonly chosen: ThreadId | null;
  /** Readable boards, newest first. */
  readonly boards: readonly TicketState[];
}

/** The board a project shows as shared. Without a readable choice, an older board stands in. */
export function pickShared(
  { boards, chosen }: ProjectBoards,
  leads?: ReadonlyMap<ThreadId, "live" | "closed" | "gone">,
): TicketState | null {
  const state = (board: TicketState) => leads?.get(board.threadId) ?? (leads ? "gone" : "live");
  const written = boards.filter((board) => board.spec && state(board) === "live");
  return (
    boards.find((board) => board.threadId === chosen && state(board) !== "gone") ??
    written.find(isSwarmOpen) ??
    written[0] ??
    null
  );
}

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
    /** This Swarm's archived and board messages, oldest first. */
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
    /** The board a project shows, which may be one from before sharing that nobody chose. */
    readonly shared: (projectId: ProjectId) => StoreResult<TicketState | null>;
    /** The chosen board, or null if none is chosen or it cannot be read. Only this one, while open, blocks a new Swarm. */
    readonly activeShared: (projectId: ProjectId) => StoreResult<TicketState | null>;
    /** The shared board, when a person let this chat edit its spec. */
    readonly editable: (
      projectId: ProjectId,
      threadId: ThreadId,
    ) => StoreResult<TicketState | null>;
    readonly listBoards: (projectId: ProjectId) => StoreResult<ProjectBoards>;
    /** Lists a project's boards. Emits again when one starts, ends or moves. */
    readonly boards: (projectId: ProjectId) => Stream.Stream<ProjectBoards, TicketError>;
    readonly share: (
      projectId: ProjectId,
      threadId: ThreadId,
      expectedChosen: ThreadId | null,
    ) => StoreResult<TicketState>;
    /** Lets a chat edit the chosen board's spec, or ends that. */
    readonly specAccess: (
      threadId: ThreadId,
      writer: ThreadId,
      allowed: boolean,
    ) => StoreResult<TicketState>;
    /** Moves a chat's first board, before it has workers, to a chat never part of a Swarm. */
    readonly transfer: (
      threadId: ThreadId,
      to: ThreadId,
      expectedRevision: number,
    ) => StoreResult<TicketState>;
    /**
     * Shares the board with its project. Refused while another shared Swarm is open. A new run
     * replaces the chat's finished board, and a run that already started or joined one never does.
     */
    readonly start: (input: Start) => StoreResult<TicketState>;
    /** Undoes `start` for a run that never began. A board with work, or one closed, stays. */
    readonly abandon: (input: Pick<Start, "threadId" | "runId">) => StoreResult<void>;
    readonly apply: (
      threadId: ThreadId,
      action: TicketMutation,
      expectedRevision?: number,
    ) => StoreResult<TicketState>;
  }
>()("t3/workflows/TicketStore") {}

const Board = Schema.fromJsonString(TicketState);
const decode = Schema.decodeUnknownEffect(Board);
const decodeOption = Schema.decodeUnknownOption(Board);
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
const unshared = () =>
  new TicketError({ message: "Could not update the project's Swarm. Reload and retry." });
const swarmInProgress = () =>
  new TicketError({
    message:
      "This project already has a Swarm in progress in another chat. Open Swarm here to follow it or let this chat edit its spec. To start another, finish its tasks or archive that chat.",
  });
const changed = () => new TicketError({ message: "The ticket board changed. Reload and retry." });
const unsaved = () =>
  new TicketError({ message: "Could not save the walkthrough. Retry the request." });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.unbounded<ThreadId>();
  const projectChanges = yield* PubSub.unbounded<ProjectId>();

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
    // Boards from before sharing have no row here, so `findShared` picks one until a person does.
    yield* sql`
      CREATE TABLE IF NOT EXISTS cq_ticket_projects (
        project_id TEXT PRIMARY KEY NOT NULL,
        lead_id TEXT NOT NULL
      )
    `;
    // One row per run that asked for a Swarm, with the finished board it replaced.
    yield* sql`
      CREATE TABLE IF NOT EXISTS cq_ticket_runs (
        lead_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        replaced_json TEXT,
        PRIMARY KEY (lead_id, run_id)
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
    if (!ticket && state.previousSpecVersion !== undefined) return { state };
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

  const projectBoards = Effect.fn("TicketStore.projectBoards")(function* (projectId: ProjectId) {
    // CASE keeps one damaged board from failing the whole project.
    const rows = yield* sql<{ board_json: string }>`
      SELECT board_json FROM cq_ticket_threads
      WHERE CASE WHEN json_valid(board_json)
        THEN json_extract(board_json, '$.projectId') END = ${projectId}
      ORDER BY json_extract(board_json, '$.createdAt') DESC, rowid DESC
    `;
    return rows.flatMap((row) => Option.toArray(decodeOption(row.board_json)));
  });

  const chosenLead = Effect.fn("TicketStore.chosenLead")(function* (projectId: ProjectId) {
    const [row] = yield* sql<{ lead_id: ThreadId }>`
      SELECT lead_id FROM cq_ticket_projects WHERE project_id = ${projectId}
    `;
    return row?.lead_id;
  });

  const chooseLead = (projectId: ProjectId, leadId: ThreadId) => sql`
    INSERT INTO cq_ticket_projects (project_id, lead_id) VALUES (${projectId}, ${leadId})
    ON CONFLICT (project_id) DO UPDATE SET lead_id = excluded.lead_id
  `;

  const listBoards = Effect.fn("TicketStore.listBoards")(
    function* (projectId: ProjectId): Effect.fn.Return<ProjectBoards, TicketError | SqlError> {
      yield* initialize();
      const boards = yield* projectBoards(projectId);
      return { boards, chosen: (yield* chosenLead(projectId)) ?? null };
    },
    Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
  );

  const shared = (projectId: ProjectId) =>
    listBoards(projectId).pipe(Effect.map((listed) => pickShared(listed)));

  // Every chat reads this, so one damaged board must not stop the whole project.
  const activeShared = Effect.fn("TicketStore.activeShared")(
    function* (projectId: ProjectId): Effect.fn.Return<TicketState | null, TicketError | SqlError> {
      yield* initialize();
      const [row] = yield* sql<{ lead_id: ThreadId; board_json: string | null }>`
        SELECT chosen.lead_id, lead.board_json
        FROM cq_ticket_projects chosen
        JOIN cq_ticket_threads lead ON lead.thread_id = chosen.lead_id
        WHERE chosen.project_id = ${projectId}
      `;
      const board = Option.getOrNull(decodeOption(row?.board_json));
      return board?.threadId === row?.lead_id && board?.projectId === projectId ? board : null;
    },
    Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
  );

  /** Makes this chat's board the shared one, unless another shared Swarm is open. */
  const claimProject = Effect.fn("TicketStore.claimProject")(
    function* (projectId: ProjectId, threadId: ThreadId, replaces?: ThreadId) {
      // A board from before sharing was never chosen, so it stays selectable but blocks nothing.
      const current = yield* activeShared(projectId);
      if (
        current &&
        current.threadId !== threadId &&
        current.threadId !== replaces &&
        isSwarmOpen(current)
      ) {
        return yield* swarmInProgress();
      }
      yield* chooseLead(projectId, threadId);
    },
    Effect.catchTags({ SqlError: () => Effect.fail(unshared()) }),
  );

  // Only an explicit choice counts, so no fallback can turn an old grant back on.
  const editable = (projectId: ProjectId, threadId: ThreadId) =>
    activeShared(projectId).pipe(
      Effect.map((board) =>
        board?.closedAt === undefined && board?.specWriters?.includes(threadId) ? board : null,
      ),
    );

  const spec = Effect.fn("TicketStore.spec")(
    function* (threadId: ThreadId, version: number) {
      const board = yield* read(threadId);
      if (!board) return null;
      if (version === board.spec?.version) return board.spec.content;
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
        ORDER BY sequence DESC
        LIMIT (
          SELECT COALESCE(json_extract(board_json, '$.archivedMessages'), 0)
          FROM cq_ticket_threads WHERE thread_id = ${threadId}
        )
      `;
      const archived = yield* decodeMessages(rows.map((row) => row.body).reverse()).pipe(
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
          if (found && found.state.threadId !== threadId) {
            return yield* new TicketError({
              message: "Use the lead thread to update its ticket board.",
            });
          }
          const previous = found?.state ?? null;
          const state = yield* change(previous, DateTime.formatIso(yield* DateTime.now));
          if (previous === state) return { state, changed: false, listed: false };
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
            // A new Swarm counts from zero, and its chat's earlier messages stay archived.
            const dropped = Math.max(
              0,
              (state.archivedMessages ?? 0) - (previous.archivedMessages ?? 0),
            );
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
          const listed =
            !previous ||
            previous.spec?.version !== state.spec?.version ||
            isSwarmOpen(previous) !== isSwarmOpen(state);
          return { state, changed: true, listed };
        }),
      );
      if (result.changed) yield* PubSub.publish(changes, threadId);
      if (result.listed) yield* PubSub.publish(projectChanges, result.state.projectId);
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

  const share = Effect.fn("TicketStore.share")(
    function* (projectId: ProjectId, threadId: ThreadId, expectedChosen: ThreadId | null) {
      yield* initialize();
      const board = yield* sql.withTransaction(
        Effect.gen(function* () {
          const boards = yield* projectBoards(projectId);
          const next = boards.find((item) => item.threadId === threadId);
          if (!next) {
            return yield* new TicketError({ message: "This Swarm is not in the project." });
          }
          const chosen = (yield* chosenLead(projectId)) ?? null;
          if (chosen !== threadId && chosen !== expectedChosen) return yield* changed();
          yield* chooseLead(projectId, threadId);
          return next;
        }),
      );
      yield* PubSub.publish(projectChanges, projectId);
      return board;
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unshared()) }),
  );

  const specAccess = Effect.fn("TicketStore.specAccess")(
    (threadId: ThreadId, writer: ThreadId, allowed: boolean) =>
      write(threadId, (state, now) =>
        Effect.gen(function* () {
          if (!state) return yield* unshared();
          const { specWriters = [], ...board } = state;
          if (specWriters.includes(writer) === allowed) return state;
          if (allowed) {
            if ((yield* chosenLead(state.projectId)) !== threadId || writer === threadId) {
              return yield* new TicketError({
                message: "Share this Swarm with the project before another chat edits its spec.",
              });
            }
          }
          const writers = allowed
            ? [...specWriters, writer]
            : specWriters.filter((id) => id !== writer);
          return {
            ...board,
            ...(writers.length ? { specWriters: writers } : {}),
            revision: state.revision + 1,
            updatedAt: now,
          };
        }).pipe(Effect.catchTags({ SqlError: () => Effect.fail(unshared()) })),
      ),
  );

  const transfer = Effect.fn("TicketStore.transfer")(
    function* (threadId: ThreadId, to: ThreadId, expectedRevision: number) {
      yield* initialize();
      const moved = yield* sql.withTransaction(
        Effect.gen(function* () {
          const state = yield* read(threadId);
          if (state?.revision !== expectedRevision) return yield* changed();
          if (state.previousSpecVersion !== undefined) {
            return yield* new TicketError({
              message: "This chat led an earlier Swarm, so it keeps its later ones.",
            });
          }
          if (state.tickets.some((ticket) => ticket.childThreadId)) {
            return yield* new TicketError({
              message: "Workers have started, so this Swarm keeps its Lead.",
            });
          }
          const taken = yield* sql`SELECT 1 FROM cq_ticket_threads WHERE thread_id = ${to}`;
          if (taken.length) {
            return yield* new TicketError({
              message:
                "That chat already has a Swarm of its own. Share that one with the project, then let this chat edit its spec.",
            });
          }
          const { specWriters, ...board } = state;
          const writers = specWriters?.filter((id) => id !== to) ?? [];
          const next: TicketState = {
            ...board,
            threadId: to,
            // The published copy belongs to the previous chat. The new Lead publishes its own.
            spec: state.spec && { version: state.spec.version, content: state.spec.content },
            ...(writers.length ? { specWriters: writers } : {}),
            revision: state.revision + 1,
            updatedAt: DateTime.formatIso(yield* DateTime.now),
          };
          const encoded = encode(next);
          if (encoded._tag === "None") return yield* unshared();
          yield* sql`
            UPDATE cq_ticket_threads SET thread_id = ${to}, lead_id = ${to}, board_json = ${encoded.value}
            WHERE thread_id = ${threadId}
          `;
          yield* sql`UPDATE cq_ticket_history SET lead_id = ${to} WHERE lead_id = ${threadId}`;
          yield* sql`UPDATE cq_ticket_walkthroughs SET lead_id = ${to} WHERE lead_id = ${threadId}`;
          yield* sql`UPDATE cq_ticket_projects SET lead_id = ${to} WHERE lead_id = ${threadId}`;
          return next;
        }),
      );
      yield* PubSub.publishAll(changes, [threadId, to]);
      yield* PubSub.publish(projectChanges, moved.projectId);
      return moved;
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unshared()) }),
  );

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
    shared,
    activeShared,
    editable,
    listBoards,
    share,
    specAccess,
    transfer,
    boards: (projectId) =>
      Stream.unwrap(
        Effect.map(PubSub.subscribe(projectChanges), (subscription) =>
          Stream.concat(
            Stream.make(projectId),
            Stream.fromSubscription(subscription).pipe(Stream.filter((id) => id === projectId)),
          ).pipe(Stream.mapEffect(listBoards)),
        ),
      ),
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
        const { threadId, projectId, runId, autoDispatch, replaces } = input;
        return Effect.gen(function* () {
          const [asked] = yield* sql`
            SELECT 1 FROM cq_ticket_runs WHERE lead_id = ${threadId} AND run_id = ${runId}
          `;
          const open = state !== null && isSwarmOpen(state);
          if (state && !open && (asked || state.runId === runId)) return state;
          if (!state && asked) {
            return yield* new TicketError({
              message: "This Swarm moved to another chat. Send a new message to start another.",
            });
          }
          const claim = (run: string, replaced: string | null) => sql`
            INSERT INTO cq_ticket_runs (lead_id, run_id, replaced_json)
            VALUES (${threadId}, ${run}, ${replaced}) ON CONFLICT DO NOTHING
          `;
          // Another chat can take the project over while this board still has no spec.
          if (!open || !state.spec) yield* claimProject(projectId, threadId, replaces);
          if (open) {
            yield* claim(runId, null);
            return state;
          }
          const replaced = state && encode(state);
          if (replaced?._tag === "None") return yield* damaged();
          // A board from before this table never recorded the run that started it.
          if (state) yield* claim(state.runId, null);
          yield* claim(runId, replaced?.value ?? null);
          // Built from stored records, so a person can ask for a walkthrough of new work again.
          yield* sql`DELETE FROM cq_ticket_walkthroughs WHERE lead_id = ${threadId}`;
          // A Swarm closed before its first spec passes on the version it started from.
          const previousSpecVersion = state?.spec?.version ?? state?.previousSpecVersion;
          const previousTicketNumber =
            (state?.previousTicketNumber ?? 0) + (state?.tickets.length ?? 0);
          return {
            threadId,
            projectId,
            runId,
            ...(previousSpecVersion !== undefined && { previousSpecVersion }),
            ...(previousTicketNumber > 0 && { previousTicketNumber }),
            // The reviewer is a standing check. Another chat's spec access was for that Swarm only.
            ...nextReviewer(state, input.reviewers),
            autoDispatch,
            paused: !autoDispatch,
            spec: null,
            tickets: [],
            messages: [],
            revision: (state?.revision ?? 0) + 1,
            createdAt: now,
            updatedAt: now,
          };
        }).pipe(Effect.catchTags({ SqlError: () => Effect.fail(unshared()) }));
      }).pipe(
        // Sharing can move to another board even when the one that lost it stays as it was.
        Effect.tap(() => PubSub.publish(projectChanges, input.projectId)),
      ),
    ),
    abandon: Effect.fn("TicketStore.abandon")(
      function* ({ threadId, runId }) {
        yield* initialize();
        const projectId = yield* sql.withTransaction(
          Effect.gen(function* () {
            const state = (yield* lookup(threadId))?.state;
            if (
              state?.threadId !== threadId ||
              state.runId !== runId ||
              !isSwarmOpen(state) ||
              state.spec ||
              state.tickets.length > 0 ||
              state.messages.length > 0
            )
              return null;
            const [started] = yield* sql<{ replaced_json: string | null }>`
              DELETE FROM cq_ticket_runs WHERE lead_id = ${threadId} AND run_id = ${runId}
              RETURNING replaced_json
            `;
            if (started?.replaced_json) {
              const earlier = yield* decode(started.replaced_json).pipe(Effect.mapError(damaged));
              const restored = encode({ ...earlier, revision: state.revision + 1 });
              if (restored._tag === "None") return yield* damaged();
              yield* sql`
                UPDATE cq_ticket_threads SET board_json = ${restored.value}
                WHERE thread_id = ${threadId}
              `;
            } else {
              yield* sql`DELETE FROM cq_ticket_threads WHERE thread_id = ${threadId}`;
              yield* sql`DELETE FROM cq_ticket_projects WHERE lead_id = ${threadId}`;
            }
            return state.projectId;
          }),
        );
        if (projectId === null) return;
        yield* PubSub.publish(changes, threadId);
        yield* PubSub.publish(projectChanges, projectId);
      },
      Effect.uninterruptible,
      Effect.catchTags({ SqlError: () => Effect.fail(unshared()) }),
    ),
    apply: Effect.fn("TicketStore.apply")(
      (threadId: ThreadId, action: TicketMutation, expectedRevision?: number) =>
        write(threadId, (state, now) => {
          if (!state)
            return Effect.fail(new TicketError({ message: "Start Tickets in this thread first." }));
          if (expectedRevision !== undefined && expectedRevision !== state.revision) {
            return Effect.fail(changed());
          }
          return reduceTicketState(state, action, now).pipe(
            Effect.map((next) => outdateWalkthroughs(state, next)),
            // Work begins with the first spec, so an idle Lead can't start it beside another Swarm.
            Effect.tap((next) =>
              !state.spec && next.spec ? claimProject(state.projectId, threadId) : Effect.void,
            ),
          );
        }),
    ),
  });
});

export const layer = Layer.effect(TicketStore, make);
