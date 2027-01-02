import {
  type ArchiveRoleInput,
  type DecideRoleHandoffInput,
  knowledgeRoleMemoryNoteId,
  knowledgeRoleNoteId,
  type ProjectId,
  type ProjectRole,
  ProposeRoleHandoffInput,
  type ReadRoleHandoffsInput,
  ROLE_HANDOFF_PAGE_SIZE,
  type RoleBinding,
  RoleCardDraft,
  RoleError,
  RoleHandoff,
  type RoleRef,
  type RoleTeam,
  type RoleTeamInput,
  type RoleThreadRef,
  type RunId,
  type SaveRoleInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { roleNoteText } from "../knowledge/KnowledgeScope.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import { repeatedHandoff } from "./CollaborationLoop.ts";
import * as RoleFiles from "./RoleFiles.ts";

type StoreResult<A> = Effect.Effect<A, RoleError>;

const StoredProposal = Schema.Struct({
  ...ProposeRoleHandoffInput.fields,
  receiptSpecVersion: RoleHandoff.fields.receiptSpecVersion,
  receiptLeadTitle: RoleHandoff.fields.receiptLeadTitle,
});
type StoredProposal = typeof StoredProposal.Type;

/** The agent's turn that proposes a handoff. */
interface ProposingRun {
  readonly runId: RunId;
  /** Whether it may go out without a person's approval. */
  readonly automatic: boolean;
  /** When a person last wrote in this turn, in epoch milliseconds. */
  readonly askedAt: number | null;
  /** When this turn last got a person's message or saved work, in epoch milliseconds. */
  readonly progressAt: number | null;
}

export class RoleStore extends Context.Service<
  RoleStore,
  {
    /** Picks up role notes edited outside codeQomposer. An edited note raises its role's revision. */
    readonly team: (input: RoleTeamInput) => StoreResult<RoleTeam>;
    readonly changes: (input: RoleTeamInput) => Stream.Stream<RoleTeam, RoleError>;
    /** Reads only the database, so every chat turn can call it. Archived roles are returned too. */
    readonly forThread: (
      input: RoleThreadRef,
      options?: { readonly inheritLimits: boolean },
    ) => StoreResult<ProjectRole | null>;
    /** The saved role, archived or not. Leaves note edits for `save` and `team` to pick up. */
    readonly find: (input: RoleRef) => StoreResult<ProjectRole | null>;
    readonly save: (input: SaveRoleInput) => StoreResult<ProjectRole>;
    /** Archives or restores. The role's note and threads stay as they are. */
    readonly archive: (input: ArchiveRoleInput) => StoreResult<ProjectRole>;
    /**
     * Makes this thread the role's one chat, which its team shares from then on. Its earlier chats
     * stay bound to it.
     */
    readonly bind: (input: RoleThreadRef & { readonly roleId: string }) => StoreResult<void>;
    /**
     * Repeating a proposal that is still pending returns the pending one. An agent's new text for a
     * role replaces what its chat already has waiting there, unless a person wrote or edited that.
     */
    readonly propose: (
      input: StoredProposal,
      origin: RoleHandoff["origin"],
    ) => StoreResult<RoleHandoff>;
    /**
     * `claimed` is saved before an automatic send, so a retry after a crash can finish it. A
     * repeated proposal returns the one this turn already sent or a person already decided, unless
     * the turn went on since. One whose message was removed from the queue waits for a person, and
     * so does any that already waited.
     */
    readonly proposeFromRun: (
      input: StoredProposal,
      run: ProposingRun,
    ) => StoreResult<{ readonly handoff: RoleHandoff; readonly claimed: boolean }>;
    /** Leaves a claimed handoff for a person. Does nothing to any other. */
    readonly releaseAutomatic: (handoff: RoleHandoff) => StoreResult<RoleHandoff>;
    /** Turns requested by `at` can no longer hand off automatically. Covers the team without a chat. */
    readonly recordStop: (input: RoleTeamInput & { readonly at: number }) => StoreResult<void>;
    readonly stoppedSince: (
      input: RoleThreadRef & { readonly time: number },
    ) => StoreResult<boolean>;
    readonly handoffForDecision: (input: DecideRoleHandoffInput) => StoreResult<RoleHandoff>;
    /** Saves a person's edits before the send. Fails when the handoff changed since it was read. */
    readonly saveApproval: (
      handoff: RoleHandoff,
      edits: Pick<RoleHandoff, "summary" | "targetRoleId">,
    ) => StoreResult<RoleHandoff>;
    readonly recoverDelivery: (
      handoff: RoleHandoff,
      targetThreadId: ThreadId,
    ) => StoreResult<RoleHandoff>;
    /** Fails when the handoff was already decided, so only one caller can act on an approval. */
    readonly decide: (
      input: DecideRoleHandoffInput,
      targetThreadId: ThreadId | null,
    ) => StoreResult<RoleHandoff>;
    readonly markRead: (input: ReadRoleHandoffsInput) => StoreResult<void>;
  }
>()("t3/roles/RoleStore") {}

interface RoleRow {
  readonly saved_primary_thread_id: ThreadId | null;
  readonly project_id: ProjectId;
  readonly role_id: string;
  readonly card_json: string;
  readonly revision: number;
  readonly primary_thread_id: ThreadId | null;
  readonly archived: number;
  readonly unread: number;
}

interface BindingRow extends Required<Omit<RoleBinding, "archived" | "studio" | "sharedFrom">> {
  readonly sharedFrom: string | null;
  readonly archived: number;
  readonly studio: number;
  readonly departed: number;
}

interface HandoffRow {
  readonly id: string;
  readonly source_role_id: string;
  readonly request_json: string;
  readonly origin: RoleHandoff["origin"];
  readonly status: RoleHandoff["status"];
  readonly target_thread_id: ThreadId | null;
  readonly read: number;
  /** Set where a page reads it. The queued message was removed, so nothing is left to read. */
  readonly withdrawn?: number;
  readonly created_at: string;
  /** `auto` was claimed for an automatic send, `paused` was held by the loop guard. */
  readonly auto_state: "auto" | "paused" | null;
  readonly progress: number | null;
  /** Null until its role revises it. */
  readonly revision: number | null;
  readonly updated_at: string | null;
}

/** How far back the loop guard looks. It limits what is read, never how often roles hand off. */
const LOOP_WINDOW = 100;

const Card = Schema.fromJsonString(RoleCardDraft);
const decodeCard = Schema.decodeUnknownEffect(Card);
const encodeAnyCard = Schema.encodeEffect(Card);
/** Every role keeps one chat here, whatever cadence an older client or card asks for. */
const encodeCard = (card: RoleCardDraft) =>
  encodeAnyCard({ ...card, sessionCadence: "continuous" });
const Request = Schema.fromJsonString(StoredProposal);
const decodeRequest = Schema.decodeUnknownEffect(Request);
const encodeRequest = Schema.encodeEffect(Request);

const refuse = (message: string) => new RoleError({ message });
const damaged = () => refuse("The saved team is inconsistent. Restore it before retrying.");
const unreadable = () => refuse("Could not read the team. Retry the request.");
const unsaved = () => refuse("Could not save the team. Reload it and retry.");
const missingRole = () => refuse("This role is not in this project.");
const staleRole = () => refuse("This role changed. Reload it and retry.");
const archivedRole = () => refuse("This role is archived. Restore it first.");

export const REVISED_HANDOFF = "This handoff changed. Review its current version, then decide.";

const validInstructions = Schema.is(RoleCardDraft.fields.instructions);
type GuidanceIssue = NonNullable<ProjectRole["guidanceStatus"]>;

const toRole = Effect.fnUntraced(function* (row: RoleRow) {
  const card = yield* decodeCard(row.card_json).pipe(Effect.mapError(damaged));
  return {
    ...card,
    sessionCadence: "continuous",
    projectId: row.project_id,
    id: row.role_id,
    rolePath: knowledgeRoleNoteId(row.role_id),
    memoryPath: knowledgeRoleMemoryNoteId(row.role_id),
    revision: row.revision,
    primaryThreadId: row.primary_thread_id,
    archived: row.archived === 1,
    unread: row.unread,
  } satisfies ProjectRole;
});

/** Matches in any letter case, whether or not the role or its file exists yet. */
export function isRoleMemoryNote(noteId: string) {
  const [slug = ""] = noteId.slice(noteId.lastIndexOf("/") + 1).split(".");
  return noteId.toLowerCase() === knowledgeRoleMemoryNoteId(slug).toLowerCase();
}

/** The role ID in a path where instructions live. Without such a role, it is an ordinary note. */
const instructionsSlug = (noteId: string) =>
  /^cq-internal\/roles\/([a-z0-9-]+)\.md$/i.exec(noteId)?.[1]?.toLowerCase();

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const files = yield* RoleFiles.RoleFiles;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.unbounded<ProjectId | { threadId: ThreadId } | null>();
  const events = yield* OrchestrationEventStore.OrchestrationEventStore;
  // Keep warnings across handoff updates without rereading the vault on each notification.
  const guidanceIssues = new Map<ProjectId, Map<string, GuidanceIssue>>();
  let missedEvents = false;
  // Watch once per store. The move event names the new project, so notify the old binding by id.
  yield* Stream.unwrap(
    events.latestApplicationSequence.pipe(
      // Events from before this read are not streamed, so every open team reads again after it.
      Effect.tap(() => (missedEvents ? PubSub.publish(changes, null) : Effect.void)),
      Effect.map((afterSequence) =>
        events.streamProjectedApplicationEvents({
          afterSequence,
          filter: (stored) =>
            "event" in stored
              ? stored.event.type === "thread.metadata-updated" ||
                stored.event.type === "thread.deleted" ||
                stored.event.type === "thread.archived" ||
                stored.event.type === "thread.unarchived" ||
                // Removing a queued message can take a handoff out of the unread count.
                (stored.event.type === "run.updated" &&
                  stored.event.payload.status === "cancelled" &&
                  stored.event.payload.startedAt === null)
              : stored.type === "project.deleted",
          project: (stored) => ({
            sequence: stored.sequence,
            change:
              "event" in stored ? { threadId: stored.event.threadId } : stored.payload.projectId,
          }),
        }),
      ),
    ),
  ).pipe(
    Stream.tapCause(() =>
      Effect.sync(() => {
        missedEvents = true;
      }),
    ),
    Stream.retry(Schedule.spaced("1 second")),
    Stream.runForEach(({ change }) => {
      if (typeof change === "string") guidanceIssues.delete(change);
      return PubSub.publish(changes, change);
    }),
    Effect.forkScoped,
  );
  // A note and its row cannot commit together, so one writer per project handles both.
  const locks = yield* KeyedLock.make<ProjectId>();

  const guidanceIssue = (role: ProjectRole) => guidanceIssues.get(role.projectId)?.get(role.id);
  const setGuidanceIssue = (role: ProjectRole, status: ProjectRole["guidanceStatus"]) => {
    const issues = guidanceIssues.get(role.projectId) ?? new Map<string, GuidanceIssue>();
    if (status) guidanceIssues.set(role.projectId, issues.set(role.id, status));
    else issues.delete(role.id);
  };
  const withGuidanceStatus = (role: ProjectRole): ProjectRole => {
    const guidanceStatus = guidanceIssue(role);
    return guidanceStatus ? { ...role, guidanceStatus } : role;
  };

  const readGuidance = Effect.fn("RoleStore.readGuidance")(function* (
    role: ProjectRole,
  ): Effect.fn.Return<Pick<ProjectRole, "instructions" | "guidanceStatus">> {
    const content = yield* files
      .read({ projectId: role.projectId, slug: role.id })
      .pipe(Effect.option);
    const fallback = (guidanceStatus: GuidanceIssue) => ({
      instructions: role.instructions,
      guidanceStatus,
    });
    if (Option.isNone(content)) return fallback("unreadable");
    if (content.value === null) return fallback("missing");
    const instructions = roleNoteText(content.value);
    return validInstructions(instructions) ? { instructions } : fallback("invalid");
  });

  // A restart can come between an automatic send and its record. The accepted command proves it.
  const deliveredTo = sql`(
    SELECT receipt.aggregate_id FROM orchestration_command_receipts receipt
    WHERE receipt.command_id >= 'role-handoff:' || cq_role_handoffs.id || ':'
      AND receipt.command_id < 'role-handoff:' || cq_role_handoffs.id || ';'
      AND receipt.status = 'accepted' AND receipt.aggregate_kind = 'thread'
    LIMIT 1
  )`;
  yield* sql`
    UPDATE cq_role_handoffs SET status = 'sent', target_thread_id = ${deliveredTo}
    WHERE status = 'pending' AND auto_state = 'auto' AND ${deliveredTo} IS NOT NULL
  `.pipe(Effect.ignore({ log: true }));

  const revisionIs = (revision: number) => sql`COALESCE(revision, 1) = ${revision}`;
  /** When a handoff's current text was proposed. */
  const proposedAt = sql`COALESCE(cq_role_handoffs.updated_at, cq_role_handoffs.created_at)`;

  const boundThreads = sql`
    cq_role_threads binding JOIN orchestration_v2_projection_threads thread
      ON thread.thread_id = binding.thread_id AND thread.project_id = binding.project_id
      AND thread.deleted_at IS NULL
  `;

  // Matches what the chat hides: a queued message whose run was cancelled before it started.
  // A steered message moves to the run it joined, so it stays visible and unread.
  const withdrawn = (handoff: Statement.Fragment) => sql`EXISTS (
    SELECT 1 FROM orchestration_v2_projection_messages message
    JOIN orchestration_v2_projection_runs run ON run.run_id = message.run_id
    WHERE message.message_id >= 'message:role-handoff:' || ${handoff}.id || ':'
      AND message.message_id < 'message:role-handoff:' || ${handoff}.id || ';'
      AND message.thread_id = ${handoff}.target_thread_id
      AND run.status = 'cancelled' AND json_extract(run.payload_json, '$.startedAt') IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items item
          INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
        WHERE item.thread_id = message.thread_id
          AND item.type IN ('user_message', 'assistant_message') AND json_valid(item.payload_json)
          AND json_extract(item.payload_json, '$.messageId') = message.message_id
          AND json_extract(item.payload_json, '$.inputIntent') IS NOT 'queued_turn'
      )
  )`;

  const unreadIn = (threadId: Statement.Fragment) => sql`(
    SELECT COUNT(*) FROM cq_role_handoffs handoff
    WHERE handoff.target_thread_id = ${threadId} AND handoff.status = 'sent' AND handoff.read = 0
      AND NOT ${withdrawn(sql`handoff`)}
  )`;
  // A chat that moved to another machine only reads here, so it counts as gone.
  const roleChats = sql`
    ${boundThreads}
    WHERE binding.project_id = role.project_id AND binding.role_id = role.role_id
      AND json_extract(thread.payload_json, '$.handoff.state') IS NOT 'departed'
  `;

  // An archived chat leaves the role without one. Only a missing chat falls back to another.
  const selectRows = (where: Statement.Fragment) => sql<RoleRow>`
      SELECT role.*, ${unreadIn(sql`role.primary_thread_id`)} AS unread
      FROM (
        SELECT role.rowid AS position, role.project_id, role.role_id, role.card_json,
          role.revision, role.archived, role.primary_thread_id AS saved_primary_thread_id,
          CASE (
            SELECT thread.archived_at IS NOT NULL FROM ${roleChats}
              AND binding.thread_id = role.primary_thread_id
          )
            WHEN 0 THEN role.primary_thread_id
            WHEN 1 THEN NULL
            ELSE (
              SELECT binding.thread_id FROM ${roleChats} AND thread.archived_at IS NULL
              ORDER BY ${unreadIn(sql`binding.thread_id`)} > 0 DESC,
                thread.updated_at DESC, binding.rowid DESC
              LIMIT 1
            )
          END AS primary_thread_id
        FROM cq_roles role
        WHERE ${where}
      ) role
      ORDER BY role.position
    `;

  const selectRoles = Effect.fn("RoleStore.selectRoles")(function* (where: Statement.Fragment) {
    return yield* Effect.forEach(yield* selectRows(where), toRole);
  });

  const standsIn = (row: RoleRow) =>
    row.primary_thread_id !== null && row.primary_thread_id !== row.saved_primary_thread_id;

  /**
   * Saves the chat standing in for a missing one the first time a team shows it. Reading a handoff
   * or writing elsewhere changes which chat the query prefers, so an unsaved choice would move.
   */
  const settlePrimaries = Effect.fn("RoleStore.settlePrimaries")(function* (projectId: ProjectId) {
    const inProject = sql`role.project_id = ${projectId}`;
    const rows = yield* selectRows(inProject);
    if (!rows.some(standsIn)) return yield* Effect.forEach(rows, toRole);
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const current = yield* selectRows(inProject);
        for (const row of current.filter(standsIn)) {
          yield* sql`
            UPDATE cq_roles SET primary_thread_id = ${row.primary_thread_id}
            WHERE project_id = ${projectId} AND role_id = ${row.role_id}
          `;
        }
        return yield* Effect.forEach(current, toRole);
      }),
    );
  });

  const find = Effect.fn("RoleStore.find")(function* (projectId: ProjectId, roleId: string) {
    const [role] = yield* selectRoles(
      sql`role.project_id = ${projectId} AND role.role_id = ${roleId}`,
    );
    return role ?? null;
  });

  const lookupThread = Effect.fn("RoleStore.lookupThread")(function* ({
    projectId,
    threadId,
  }: RoleThreadRef) {
    const [role] = yield* selectRoles(sql`
      role.project_id = ${projectId} AND role.role_id = (
        SELECT binding.role_id FROM ${boundThreads}
        WHERE binding.thread_id = ${threadId} AND binding.project_id = ${projectId}
      )
    `);
    return role ?? null;
  });

  // Delegation inherits limits, never the role's identity, instructions or handoff rights.
  const inherited = Effect.fn("RoleStore.inherited")(function* ({
    projectId,
    threadId,
  }: RoleThreadRef) {
    const [role] = yield* selectRoles(sql`
      role.project_id = ${projectId} AND role.role_id = (
        WITH RECURSIVE family(id) AS (
          SELECT ${threadId}
          UNION
          SELECT json_extract(t.payload_json, '$.lineage.parentThreadId')
          FROM orchestration_v2_projection_threads t JOIN family ON t.thread_id = family.id
          WHERE t.project_id = ${projectId} AND t.deleted_at IS NULL
            AND json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        )
        SELECT binding.role_id FROM ${boundThreads} JOIN family ON binding.thread_id = family.id
        WHERE binding.project_id = ${projectId} LIMIT 1
      )
    `);
    return role ?? null;
  });

  const toHandoff = Effect.fnUntraced(function* (row: HandoffRow) {
    const { noteIds, ...request } = yield* decodeRequest(row.request_json).pipe(
      Effect.mapError(damaged),
    );
    // Older proposals can cite a role's own notes. No reader, message or pass may see those.
    const slugs = noteIds?.flatMap((noteId) => instructionsSlug(noteId) ?? []) ?? [];
    const owners = slugs.length
      ? yield* sql<{ role_id: string }>`
          SELECT role_id FROM cq_roles
          WHERE project_id = ${request.projectId} AND ${sql.in("role_id", slugs)}
        `
      : [];
    const owned = new Set(owners.map(({ role_id }) => role_id));
    const shared = noteIds?.filter(
      (noteId) => !isRoleMemoryNote(noteId) && !owned.has(instructionsSlug(noteId) ?? ""),
    );
    return {
      ...request,
      ...(shared?.length ? { noteIds: shared } : {}),
      id: row.id,
      sourceRoleId: row.source_role_id,
      origin: row.origin,
      status: row.status,
      targetThreadId: row.target_thread_id,
      createdAt: row.created_at,
      ...(row.updated_at === null ? {} : { updatedAt: row.updated_at }),
      revision: row.revision ?? 1,
      read: row.read === 1 || row.withdrawn === 1,
      ...(row.auto_state === "auto" && row.status === "sent"
        ? { autoApproved: true as const }
        : {}),
      ...(row.auto_state === "paused" && row.status === "pending"
        ? { autoPaused: true as const }
        : {}),
    } satisfies RoleHandoff;
  });

  const loadWithThreads = Effect.fn("RoleStore.load")(
    function* ({ projectId, threadId }: RoleTeamInput) {
      const roles = yield* settlePrimaries(projectId);
      const bindings = yield* sql<BindingRow>`
        SELECT binding.role_id AS "roleId", binding.thread_id AS "threadId", thread.title,
          thread.archived_at IS NOT NULL AS archived, thread.updated_at AS "updatedAt",
          binding.studio, binding.shared_from AS "sharedFrom",
          ${unreadIn(sql`binding.thread_id`)} AS unread,
          (
            SELECT COUNT(*) FROM cq_role_handoffs handoff
            WHERE handoff.thread_id = binding.thread_id AND handoff.project_id = binding.project_id
              AND handoff.source_role_id = binding.role_id AND handoff.status = 'pending'
          ) AS "pendingHandoffs",
          json_extract(thread.payload_json, '$.handoff.state') IS 'departed' AS departed
        FROM ${boundThreads}
        WHERE binding.project_id = ${projectId}
        ORDER BY thread.updated_at DESC, binding.rowid DESC
      `;
      const threadIds = new Set(bindings.map((binding) => binding.threadId));
      // Reserve up to half the page for decisions. Unread work can still surface behind 50 drafts.
      const handoffs =
        threadId === undefined || !threadIds.has(threadId)
          ? []
          : yield* sql<HandoffRow>`
              SELECT * FROM (
                SELECT *, rowid AS position, ${proposedAt} AS proposed_at,
                  read = 0 AND ${withdrawn(sql`cq_role_handoffs`)} AS withdrawn
                FROM cq_role_handoffs
                WHERE project_id = ${projectId}
                  AND (thread_id = ${threadId} OR target_thread_id = ${threadId})
                ORDER BY CASE
                  WHEN rowid IN (
                    SELECT rowid FROM cq_role_handoffs
                    WHERE project_id = ${projectId} AND thread_id = ${threadId} AND status = 'pending'
                    ORDER BY ${proposedAt} DESC, rowid DESC LIMIT ${ROLE_HANDOFF_PAGE_SIZE / 2}
                  ) THEN 0
                  WHEN target_thread_id = ${threadId} AND read = 0 AND withdrawn = 0 THEN 1
                  WHEN status = 'pending' THEN 2
                  ELSE 3
                END, proposed_at DESC, rowid DESC
                LIMIT ${ROLE_HANDOFF_PAGE_SIZE}
              ) ORDER BY status = 'pending' DESC, proposed_at DESC, position DESC
            `;
      const team: RoleTeam = {
        projectId,
        roles: roles.map(withGuidanceStatus),
        bindings: bindings.flatMap(
          ({ archived, departed, pendingHandoffs, sharedFrom, studio, ...binding }) =>
            departed === 1
              ? []
              : [
                  {
                    ...binding,
                    ...(studio === 1 ? { studio: true as const } : {}),
                    ...(sharedFrom === null ? {} : { sharedFrom }),
                    archived: archived === 1,
                    ...(pendingHandoffs > 0 ? { pendingHandoffs } : {}),
                  },
                ],
        ),
        handoffs: yield* Effect.forEach(handoffs, toHandoff),
        handoffRedirect: true,
        designSwarm: true,
        studioTarget: true,
        studioAttachments: true,
        roleAvatars: true,
      };
      // A chat that moved to another machine is not offered, but its return still has to show.
      return { team, threadIds };
    },
    Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
  );

  const adoptNote = Effect.fn("RoleStore.adoptNote")(function* (role: ProjectRole, text: string) {
    const card = yield* encodeCard({ ...role, instructions: text }).pipe(Effect.mapError(damaged));
    const written = yield* sql`
      UPDATE cq_roles SET card_json = ${card}, revision = revision + 1
      WHERE project_id = ${role.projectId} AND role_id = ${role.id} AND revision = ${role.revision}
      RETURNING role_id
    `;
    if (!written.length) return yield* staleRole();
    setGuidanceIssue(role, undefined);
    yield* PubSub.publish(changes, role.projectId);
  }, Effect.uninterruptible);

  const syncNote = Effect.fn("RoleStore.syncNote")(function* (role: ProjectRole) {
    const guidance = yield* readGuidance(role);
    if (guidance.instructions !== role.instructions) {
      yield* adoptNote(role, guidance.instructions);
    } else if (guidanceIssue(role) !== guidance.guidanceStatus) {
      setGuidanceIssue(role, guidance.guidanceStatus);
      yield* PubSub.publish(changes, role.projectId);
    }
  });

  const syncObserved = Effect.fn("RoleStore.syncObserved")(
    function* (projectId: ProjectId, roleId: string, instructions: string | null) {
      const role = yield* find(projectId, roleId);
      if (!role || (role.instructions === instructions && !guidanceIssue(role))) return;
      // A save could have won the lock after Knowledge read the file. Recheck before adopting.
      yield* syncNote(role);
    },
    (effect, projectId) => locks.withLock(projectId, effect),
    Effect.catch(() => Effect.logWarning("Could not synchronize the role's instructions.")),
  );
  yield* files.onRoleGuidance(syncObserved);

  const syncNotes = Effect.fn("RoleStore.syncNotes")(
    function* ({ projectId, threadId }: RoleTeamInput) {
      const roles = yield* selectRoles(sql`
        role.project_id = ${projectId} AND (role.archived = 0 OR EXISTS (
          SELECT 1 FROM ${boundThreads}
          WHERE binding.thread_id = ${threadId ?? null} AND binding.project_id = role.project_id
            AND binding.role_id = role.role_id
        ))
      `);
      for (const role of roles) yield* syncNote(role);
    },
    (effect, input) => locks.withLock(input.projectId, effect),
    Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
  );

  const teamWithThreads = Effect.fn("RoleStore.team")(function* (input: RoleTeamInput) {
    yield* syncNotes(input);
    return yield* loadWithThreads(input);
  });

  const save = Effect.fn("RoleStore.save")(
    function* ({ projectId, role, expectedRevision, requestId }: SaveRoleInput) {
      const { slug } = role;
      const instructions = roleNoteText(role.instructions);
      const card = yield* encodeCard({ ...role, instructions }).pipe(
        Effect.mapError(() => refuse("Invalid role. Check the fields and retry.")),
      );
      const createId = requestId?.toLowerCase() ?? null;
      if (expectedRevision === null && createId !== null) {
        const [created] = yield* selectRoles(
          sql`role.project_id = ${projectId} AND role.create_request_id = ${createId}`,
        );
        if (created) {
          if (created.archived) return yield* archivedRole();
          if ((yield* encodeCard(created).pipe(Effect.mapError(damaged))) !== card) {
            return yield* refuse("This role was already created. Open it in Team to make changes.");
          }
          return withGuidanceStatus(created);
        }
      }
      const saved = yield* find(projectId, slug);
      if (expectedRevision === null) {
        if (saved) {
          return yield* refuse(
            saved.archived
              ? "An archived role already uses this name. Restore it or choose another name."
              : "A role with this name already exists.",
          );
        }
      } else {
        if (!saved) return yield* missingRole();
        if (saved.archived) return yield* archivedRole();
        if (saved.revision !== expectedRevision) return yield* staleRole();
      }

      const before = yield* files.read({ projectId, slug });
      const note = before === null ? null : roleNoteText(before);
      // A note that already matches the draft is a retry after its row failed to save.
      if (note !== null && note !== instructions && note !== saved?.instructions) {
        if (!saved) {
          return yield* refuse(
            `${knowledgeRoleNoteId(slug)} already has guidance. Use its text or choose another name.`,
          );
        }
        if (!validInstructions(note)) {
          setGuidanceIssue(saved, "invalid");
          yield* PubSub.publish(changes, projectId);
          return yield* refuse(
            `${saved.rolePath} needs nonempty instructions of at most 4,000 characters. Fix the file and retry.`,
          );
        }
        yield* adoptNote(saved, note);
        return yield* refuse(
          `${saved.rolePath} was edited elsewhere. Review the new instructions and save again.`,
        );
      }
      // An unreadable file is still someone's note. Its role would get text it never wrote.
      if (
        !saved &&
        !Option.contains(yield* files.readMemory({ projectId, slug }).pipe(Effect.option), null)
      ) {
        return yield* refuse(
          `${knowledgeRoleMemoryNoteId(slug)} already exists and would become this role's memory. Rename or move that note, or choose another name.`,
        );
      }
      const change =
        note === instructions
          ? null
          : yield* files.write({ projectId, slug, before, content: `${instructions}\n` });
      // The note must not keep text its row never got. An edit made since then stays.
      const undo = change ? change.rollback.pipe(Effect.ignore({ log: true })) : Effect.void;

      if (saved) {
        // A client from before avatars sends none. Its edit must not take the picture away.
        const updated =
          role.avatar === undefined && saved.avatar !== undefined
            ? yield* encodeCard({ ...role, instructions, avatar: saved.avatar }).pipe(
                Effect.mapError(damaged),
              )
            : card;
        const written = yield* sql`
          UPDATE cq_roles SET card_json = ${updated}, revision = revision + 1
          WHERE project_id = ${projectId} AND role_id = ${slug}
            AND revision = ${saved.revision} AND archived = 0
          RETURNING role_id
        `.pipe(Effect.option);
        if (Option.isNone(written) || !written.value.length) {
          yield* undo;
          return yield* Option.isNone(written) ? unsaved() : staleRole();
        }
        setGuidanceIssue(saved, undefined);
      } else {
        const inserted = yield* sql`
          INSERT INTO cq_roles (project_id, role_id, card_json, revision, create_request_id)
          VALUES (${projectId}, ${slug}, ${card}, 1, ${createId})
          ON CONFLICT DO NOTHING RETURNING role_id
        `.pipe(Effect.option);
        if (Option.isNone(inserted) || !inserted.value.length) {
          const existing = yield* find(projectId, slug).pipe(Effect.orElseSucceed(() => null));
          if (!existing) yield* undo;
          return yield* Option.isNone(inserted) ? unsaved() : staleRole();
        }
      }
      // Knowledge takes note ownership and memory titles from the row, which only now has them.
      yield* files.invalidate({ projectId });
      yield* PubSub.publish(changes, projectId);
      return (yield* find(projectId, slug)) ?? (yield* missingRole());
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  const archive = Effect.fn("RoleStore.archive")(
    function* ({ projectId, roleId, expectedRevision, archived }: ArchiveRoleInput) {
      const saved = yield* find(projectId, roleId);
      if (!saved) return yield* missingRole();
      if (saved.revision !== expectedRevision) return yield* staleRole();
      if (saved.archived === archived) return saved;
      const guidance = yield* readGuidance(saved);
      const next: ProjectRole = { ...saved, ...guidance, archived, revision: saved.revision + 1 };
      const card = yield* encodeCard(next).pipe(Effect.mapError(damaged));
      const written = yield* sql`
        UPDATE cq_roles SET archived = ${archived ? 1 : 0}, card_json = ${card}, revision = revision + 1
        WHERE project_id = ${projectId} AND role_id = ${roleId} AND revision = ${expectedRevision}
        RETURNING role_id
      `;
      if (!written.length) return yield* staleRole();
      setGuidanceIssue(saved, next.guidanceStatus);
      yield* PubSub.publish(changes, projectId);
      return next;
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  const bind: RoleStore["Service"]["bind"] = Effect.fn("RoleStore.bind")(
    function* ({ projectId, threadId, roleId }) {
      const changed = yield* sql.withTransaction(
        Effect.gen(function* () {
          const role = yield* find(projectId, roleId);
          if (!role) return yield* missingRole();
          if (role.archived) return yield* archivedRole();
          const [thread] = yield* sql<{ project_id: string; deleted_at: string | null }>`
            SELECT project_id, deleted_at FROM orchestration_v2_projection_threads
            WHERE thread_id = ${threadId}
          `;
          if (!thread || thread.project_id !== projectId || thread.deleted_at !== null) {
            return yield* refuse("This thread is not in this project.");
          }
          yield* sql`
            INSERT INTO cq_role_threads (thread_id, project_id, role_id)
            VALUES (${threadId}, ${projectId}, ${roleId})
            ON CONFLICT DO NOTHING
          `;
          const [binding] = yield* sql<{ role_id: string }>`
            SELECT role_id FROM cq_role_threads
            WHERE thread_id = ${threadId} AND project_id = ${projectId}
          `;
          if (binding?.role_id !== roleId) {
            return yield* refuse("This thread already belongs to another role.");
          }
          return yield* sql`
            UPDATE cq_roles SET primary_thread_id = ${threadId}
            WHERE project_id = ${projectId} AND role_id = ${roleId}
              AND primary_thread_id IS NOT ${threadId}
            RETURNING role_id
          `;
        }),
      );
      if (changed.length) yield* PubSub.publish(changes, projectId);
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  /** Runs in the proposal's transaction, once its row exists. */
  const claim = Effect.fn("RoleStore.claim")(function* (row: HandoffRow, run: ProposingRun) {
    const { projectId } = yield* toHandoff(row);
    const [previous] = yield* sql<{ proposed_at: string }>`
      SELECT ${proposedAt} AS proposed_at FROM cq_role_handoffs
      WHERE project_id = ${projectId} AND source_run_id = ${run.runId} AND id <> ${row.id}
      ORDER BY proposed_at DESC, rowid DESC LIMIT 1
    `;
    const progress =
      run.progressAt !== null &&
      (previous === undefined || run.progressAt > Date.parse(previous.proposed_at));
    const recent = yield* sql<HandoffRow>`
      SELECT * FROM cq_role_handoffs WHERE project_id = ${projectId} AND id <> ${row.id}
      ORDER BY ${proposedAt} DESC, rowid DESC LIMIT ${LOOP_WINDOW}
    `;
    const progressed = new Set(recent.flatMap(({ id, progress }) => (progress === 1 ? [id] : [])));
    if (progress) progressed.add(row.id);
    const repeated = repeatedHandoff(
      yield* toHandoff(row),
      yield* Effect.forEach(recent, toHandoff),
      ({ id }) => progressed.has(id),
    );
    const [claimed] = yield* sql<HandoffRow>`
      UPDATE cq_role_handoffs SET auto_state = ${repeated ? "paused" : "auto"},
        progress = ${progress ? 1 : 0}
      WHERE id = ${row.id} RETURNING *
    `;
    return claimed ?? (yield* unsaved());
  });

  const saveProposal = Effect.fn("RoleStore.propose")(
    function* (input: StoredProposal, origin: RoleHandoff["origin"], run?: ProposingRun) {
      const { projectId, threadId, targetRoleId } = input;
      const request = yield* encodeRequest(input).pipe(
        Effect.mapError(() => refuse("Invalid handoff. Check the fields and retry.")),
      );
      const id = yield* random.uuidV4().pipe(Effect.mapError(unsaved));
      const now = DateTime.formatIso(yield* DateTime.now);
      const { row, saved } = yield* sql.withTransaction(
        Effect.gen(function* () {
          const source = yield* lookupThread(input);
          if (!source) return yield* refuse("Only a role's thread can hand off work.");
          if (source.archived) return yield* archivedRole();
          if (source.id === targetRoleId) {
            return yield* refuse("A role cannot hand off work to itself.");
          }
          const target = yield* find(projectId, targetRoleId);
          if (!target) return yield* missingRole();
          if (target.archived) return yield* archivedRole();
          // A person may have edited the agent's text since, and their version stands.
          const [pending] = yield* sql<HandoffRow>`
            SELECT * FROM cq_role_handoffs
            WHERE thread_id = ${threadId} AND project_id = ${projectId} AND status = 'pending'
              AND (request_json = ${request}
                OR (${origin} = 'agent' AND source_request_json = ${request}))
            ORDER BY request_json = ${request} DESC, rowid LIMIT 1
          `;
          if (pending) return { row: pending, saved: false };
          let automatic = run?.automatic === true;
          if (run) {
            // A retry must not send again, even once a person edited, sent or dismissed the first.
            const [earlier] = yield* sql<HandoffRow & { readonly removed_at: string | null }>`
              SELECT *, ${withdrawn(sql`cq_role_handoffs`)} AS withdrawn, (
                SELECT MAX(json_extract(run.payload_json, '$.completedAt'))
                FROM orchestration_v2_projection_messages message
                JOIN orchestration_v2_projection_runs run ON run.run_id = message.run_id
                WHERE message.message_id >= 'message:role-handoff:' || cq_role_handoffs.id || ':'
                  AND message.message_id < 'message:role-handoff:' || cq_role_handoffs.id || ';'
                  AND message.thread_id = cq_role_handoffs.target_thread_id
              ) AS removed_at
              FROM cq_role_handoffs
              WHERE thread_id = ${threadId} AND project_id = ${projectId}
                AND source_run_id = ${run.runId} AND source_request_json = ${request}
                AND (${run.automatic ? 1 : 0} = 1 OR (status = 'sent' AND auto_state = 'auto'))
              ORDER BY ${proposedAt} DESC, rowid DESC LIMIT 1
            `;
            if (earlier) {
              const after = (time: number | null, since: string) =>
                time !== null && time > Date.parse(since);
              const sentAlone = earlier.status === "sent" && earlier.auto_state === "auto";
              if (sentAlone && earlier.withdrawn === 1) {
                // Someone took the message back. Only their next word can send it again unasked.
                automatic &&= earlier.removed_at !== null && after(run.askedAt, earlier.removed_at);
              } else if (
                !sentAlone ||
                !after(run.progressAt, earlier.updated_at ?? earlier.created_at)
              ) {
                return { row: earlier, saved: false };
              }
            }
          }
          // Skips one being sent, one already delivered whose record was lost, and a person's edit.
          const revised =
            origin === "agent"
              ? (yield* sql<HandoffRow>`
                  UPDATE cq_role_handoffs SET
                    request_json = ${request}, source_request_json = ${request},
                    source_run_id = ${run?.runId ?? null}, auto_state = NULL, progress = NULL,
                    revision = COALESCE(revision, 1) + 1, updated_at = ${now}
                  WHERE id = (
                    SELECT id FROM cq_role_handoffs
                    WHERE thread_id = ${threadId} AND project_id = ${projectId}
                      AND source_role_id = ${source.id} AND target_role_id = ${targetRoleId}
                      AND status = 'pending' AND origin = 'agent' AND auto_state IS NOT 'auto'
                      AND COALESCE(source_request_json, request_json) = request_json
                      AND ${deliveredTo} IS NULL
                    ORDER BY ${proposedAt} DESC, rowid DESC LIMIT 1
                  )
                  RETURNING *
                `)[0]
              : undefined;
          const created =
            revised ??
            (yield* sql<HandoffRow>`
              INSERT INTO cq_role_handoffs (
                id, project_id, thread_id, source_role_id, target_role_id,
                request_json, origin, status, created_at, source_run_id,
                source_request_json
              ) VALUES (
                ${id}, ${projectId}, ${threadId}, ${source.id}, ${targetRoleId},
                ${request}, ${origin}, 'pending', ${now}, ${run?.runId ?? null},
                ${origin === "agent" ? request : null}
              )
              RETURNING *
            `)[0];
          if (!created) return yield* unsaved();
          return { row: run && automatic ? yield* claim(created, run) : created, saved: true };
        }),
      );
      const claimed = row.auto_state === "auto" && row.status === "pending";
      // A claimed handoff is about to be sent, so nobody is asked to approve it meanwhile.
      if (saved && !claimed) yield* PubSub.publish(changes, projectId);
      return { handoff: yield* toHandoff(row), claimed };
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  const releaseAutomatic = Effect.fn("RoleStore.releaseAutomatic")(
    function* (handoff: RoleHandoff) {
      const [released] = yield* sql<HandoffRow>`
        UPDATE cq_role_handoffs SET auto_state = NULL
        WHERE id = ${handoff.id} AND project_id = ${handoff.projectId}
          AND status = 'pending' AND auto_state = 'auto'
        RETURNING *
      `;
      if (!released) return handoff;
      yield* PubSub.publish(changes, handoff.projectId);
      return yield* toHandoff(released);
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  const recordStop: RoleStore["Service"]["recordStop"] = Effect.fn("RoleStore.recordStop")(
    function* ({ projectId, threadId, at }) {
      yield* sql`
        UPDATE cq_role_threads SET stopped_at = MAX(COALESCE(stopped_at, ${at}), ${at})
        WHERE project_id = ${projectId}
          ${threadId === undefined ? sql`` : sql`AND thread_id = ${threadId}`}
      `;
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  const stoppedSince: RoleStore["Service"]["stoppedSince"] = Effect.fn("RoleStore.stoppedSince")(
    function* ({ projectId, threadId, time }) {
      const stops = yield* sql`
        SELECT 1 FROM cq_role_threads
        WHERE thread_id = ${threadId} AND project_id = ${projectId} AND stopped_at >= ${time}
      `;
      return stops.length > 0;
    },
    Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
  );

  const handoffForDecision = Effect.fn("RoleStore.handoffForDecision")(
    function* ({ projectId, threadId, handoffId }: DecideRoleHandoffInput) {
      const [row] = yield* sql<HandoffRow>`
        SELECT h.* FROM cq_role_handoffs h
        WHERE h.id = ${handoffId} AND h.project_id = ${projectId} AND h.thread_id = ${threadId}
          AND EXISTS (
            SELECT 1 FROM ${boundThreads}
            WHERE binding.thread_id = h.thread_id AND binding.project_id = h.project_id
              AND binding.role_id = h.source_role_id
          )
      `;
      if (!row) return yield* refuse("This handoff is not in this thread.");
      return yield* toHandoff(row);
    },
    Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
  );

  const editedRequest = (
    handoff: RoleHandoff,
    edits: Partial<Pick<RoleHandoff, "summary" | "targetRoleId">>,
  ) =>
    encodeRequest({ ...handoff, ...edits }).pipe(
      Effect.mapError(() => refuse("Invalid summary. Edit it and retry.")),
    );

  const saveApproval: RoleStore["Service"]["saveApproval"] = Effect.fn("RoleStore.saveApproval")(
    function* (handoff, { summary, targetRoleId }) {
      const request = yield* editedRequest(handoff, { summary, targetRoleId });
      // Archiving or restoring a role is another writer, so one statement checks and saves.
      const [row] = yield* sql<HandoffRow>`
        UPDATE cq_role_handoffs SET request_json = ${request}, target_role_id = ${targetRoleId}
        WHERE id = ${handoff.id} AND project_id = ${handoff.projectId}
          AND thread_id = ${handoff.threadId} AND status = 'pending'
          AND ${revisionIs(handoff.revision ?? 1)}
          AND json_extract(request_json, '$.summary') = ${handoff.summary}
          AND target_role_id = ${handoff.targetRoleId}
          AND source_role_id <> ${targetRoleId}
          AND EXISTS (
            SELECT 1 FROM cq_roles role
            WHERE role.project_id = ${handoff.projectId} AND role.role_id = ${targetRoleId}
              AND role.archived = 0
          )
        RETURNING *
      `;
      if (!row) return yield* unsaved();
      yield* PubSub.publish(changes, handoff.projectId);
      return yield* toHandoff(row);
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  // The accepted command records where the message went, even if the chat has since moved.
  const recoverDelivery = Effect.fn("RoleStore.recoverDelivery")(
    function* (handoff: RoleHandoff, targetThreadId: ThreadId) {
      const [row] = yield* sql<HandoffRow>`
        UPDATE cq_role_handoffs SET status = 'sent', target_thread_id = ${targetThreadId}
        WHERE id = ${handoff.id} AND project_id = ${handoff.projectId}
          AND thread_id = ${handoff.threadId} AND status = 'pending'
        RETURNING *
      `;
      if (!row) return yield* unsaved();
      yield* PubSub.publish(changes, handoff.projectId);
      return yield* toHandoff(row);
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  const decide = Effect.fn("RoleStore.decide")(
    function* (input: DecideRoleHandoffInput, targetThreadId: ThreadId | null) {
      const { projectId, threadId, handoffId, decision, summary, expectedRevision } = input;
      const row = yield* sql.withTransaction(
        Effect.gen(function* () {
          const [saved] = yield* sql<HandoffRow>`
            SELECT * FROM cq_role_handoffs
            WHERE id = ${handoffId} AND project_id = ${projectId} AND thread_id = ${threadId}
          `;
          if (!saved) return yield* refuse("This handoff is not in this thread.");
          if (saved.status !== "pending") {
            return yield* refuse(`This handoff was already ${saved.status}.`);
          }
          const approved = decision === "approve";
          const handoff = yield* toHandoff(saved);
          if (expectedRevision !== undefined && expectedRevision !== handoff.revision) {
            return yield* refuse(REVISED_HANDOFF);
          }
          if (approved) {
            const target = yield* find(projectId, handoff.targetRoleId);
            if (!target) return yield* missingRole();
            if (target.archived) return yield* archivedRole();
            const receiver =
              targetThreadId && (yield* lookupThread({ projectId, threadId: targetThreadId }));
            if (receiver?.id !== target.id) {
              return yield* refuse("Open a thread for the receiving role first.");
            }
          }
          const request =
            approved && summary !== undefined
              ? yield* editedRequest(handoff, { summary })
              : saved.request_json;
          const [decided] = yield* sql<HandoffRow>`
            UPDATE cq_role_handoffs SET
              status = ${approved ? "sent" : "dismissed"},
              target_thread_id = ${approved ? targetThreadId : null},
              request_json = ${request}
            WHERE id = ${handoffId} AND status = 'pending' AND ${revisionIs(handoff.revision)}
            RETURNING *
          `;
          return decided ?? (yield* unsaved());
        }),
      );
      yield* PubSub.publish(changes, projectId);
      return yield* toHandoff(row);
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  const markRead = Effect.fn("RoleStore.markRead")(
    function* ({ projectId, threadId, handoffIds }: ReadRoleHandoffsInput) {
      if (handoffIds.length === 0) return;
      const marked = yield* sql`
        UPDATE cq_role_handoffs SET read = 1
        WHERE project_id = ${projectId} AND target_thread_id = ${threadId}
          AND status = 'sent' AND read = 0 AND ${sql.in("id", handoffIds)}
        RETURNING id
      `;
      if (marked.length) yield* PubSub.publish(changes, projectId);
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  return RoleStore.of({
    team: Effect.fnUntraced(function* (input: RoleTeamInput) {
      return (yield* teamWithThreads(input)).team;
    }),
    changes: (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          let snapshot = yield* teamWithThreads(input);
          return Stream.concat(
            Stream.succeed(snapshot.team),
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((change) => {
                if (change === null) return true;
                if (typeof change === "string") return change === input.projectId;
                return snapshot.threadIds.has(change.threadId);
              }),
              Stream.mapEffect(() => loadWithThreads(input)),
              Stream.map((next) => {
                snapshot = next;
                return next.team;
              }),
            ),
          );
        }),
      ),
    forThread: Effect.fn("RoleStore.forThread")(
      function* (input: RoleThreadRef, options?: { readonly inheritLimits: boolean }) {
        return yield* options?.inheritLimits ? inherited(input) : lookupThread(input);
      },
      Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
    ),
    find: Effect.fnUntraced(
      function* ({ projectId, roleId }: RoleRef) {
        return yield* find(projectId, roleId);
      },
      Effect.catchTags({ SqlError: () => Effect.fail(unreadable()) }),
    ),
    save,
    archive,
    bind,
    propose: Effect.fnUntraced(function* (input: StoredProposal, origin: RoleHandoff["origin"]) {
      return (yield* saveProposal(input, origin)).handoff;
    }),
    proposeFromRun: Effect.fnUntraced(function* (input: StoredProposal, run: ProposingRun) {
      return yield* saveProposal(input, "agent", run);
    }),
    releaseAutomatic,
    recordStop,
    stoppedSince,
    handoffForDecision,
    saveApproval,
    recoverDelivery,
    decide,
    markRead,
  });
});

export const layer = Layer.effect(RoleStore, make).pipe(
  Layer.provide(OrchestrationEventStore.layer),
);
