import {
  type ArchiveRoleInput,
  type DecideRoleHandoffInput,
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
  type RoleTeam,
  type RoleTeamInput,
  type RoleThreadRef,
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
import * as RoleFiles from "./RoleFiles.ts";

type StoreResult<A> = Effect.Effect<A, RoleError>;

const StoredProposal = Schema.Struct({
  ...ProposeRoleHandoffInput.fields,
  receiptSpecVersion: RoleHandoff.fields.receiptSpecVersion,
});
type StoredProposal = typeof StoredProposal.Type;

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
    readonly save: (input: SaveRoleInput) => StoreResult<ProjectRole>;
    /** Archives or restores. The role's note and threads stay as they are. */
    readonly archive: (input: ArchiveRoleInput) => StoreResult<ProjectRole>;
    readonly bind: (
      input: RoleThreadRef & { readonly roleId: string; readonly primary: boolean },
    ) => StoreResult<void>;
    /** Repeating a proposal that is still pending returns the pending one. */
    readonly propose: (
      input: StoredProposal,
      origin: RoleHandoff["origin"],
    ) => StoreResult<RoleHandoff>;
    readonly handoffForDecision: (input: DecideRoleHandoffInput) => StoreResult<RoleHandoff>;
    readonly saveSummary: (handoff: RoleHandoff, summary: string) => StoreResult<RoleHandoff>;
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
  readonly project_id: ProjectId;
  readonly role_id: string;
  readonly card_json: string;
  readonly revision: number;
  readonly primary_thread_id: ThreadId | null;
  readonly archived: number;
  readonly unread: number;
}

interface HandoffRow {
  readonly id: string;
  readonly source_role_id: string;
  readonly request_json: string;
  readonly origin: RoleHandoff["origin"];
  readonly status: RoleHandoff["status"];
  readonly target_thread_id: ThreadId | null;
  readonly read: number;
  readonly created_at: string;
}

const Card = Schema.fromJsonString(RoleCardDraft);
const decodeCard = Schema.decodeUnknownEffect(Card);
const encodeCard = Schema.encodeEffect(Card);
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

const validInstructions = Schema.is(RoleCardDraft.fields.instructions);
const guidanceKey = (role: ProjectRole) => JSON.stringify([role.projectId, role.id]);

const toRole = Effect.fnUntraced(function* (row: RoleRow) {
  const card = yield* decodeCard(row.card_json).pipe(Effect.mapError(damaged));
  return {
    ...card,
    projectId: row.project_id,
    id: row.role_id,
    rolePath: knowledgeRoleNoteId(row.role_id),
    revision: row.revision,
    primaryThreadId: row.primary_thread_id,
    archived: row.archived === 1,
    unread: row.unread,
  } satisfies ProjectRole;
});

const toHandoff = Effect.fnUntraced(function* (row: HandoffRow) {
  const request = yield* decodeRequest(row.request_json).pipe(Effect.mapError(damaged));
  return {
    ...request,
    id: row.id,
    sourceRoleId: row.source_role_id,
    origin: row.origin,
    status: row.status,
    targetThreadId: row.target_thread_id,
    createdAt: row.created_at,
    read: row.read === 1,
  } satisfies RoleHandoff;
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const files = yield* RoleFiles.RoleFiles;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.unbounded<ProjectId | { threadId: ThreadId } | null>();
  const events = yield* OrchestrationEventStore.OrchestrationEventStore;
  // Watch once per store. The move event names the new project, so notify the old binding by id.
  yield* Stream.unwrap(
    events.latestApplicationSequence.pipe(
      Effect.map((afterSequence) =>
        events.streamProjectedApplicationEvents({
          afterSequence,
          filter: (stored) =>
            "event" in stored
              ? stored.event.type === "thread.metadata-updated" ||
                stored.event.type === "thread.deleted" ||
                stored.event.type === "thread.archived" ||
                stored.event.type === "thread.unarchived"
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
    Stream.tapCause(() => PubSub.publish(changes, null)),
    Stream.retry(Schedule.spaced("1 second")),
    Stream.runForEach(({ change }) => PubSub.publish(changes, change)),
    Effect.forkScoped,
  );
  // A note and its row cannot commit together, so one writer per project handles both.
  const locks = yield* KeyedLock.make<ProjectId>();
  // Keep warnings across handoff updates without rereading the vault on each notification.
  const guidanceIssues = new Map<string, NonNullable<ProjectRole["guidanceStatus"]>>();

  const withGuidanceStatus = (role: ProjectRole): ProjectRole => {
    const guidanceStatus = guidanceIssues.get(guidanceKey(role));
    return guidanceStatus ? { ...role, guidanceStatus } : role;
  };

  const readGuidance = Effect.fn("RoleStore.readGuidance")(function* (
    role: ProjectRole,
  ): Effect.fn.Return<Pick<ProjectRole, "instructions" | "guidanceStatus">> {
    const content = yield* files
      .read({ projectId: role.projectId, slug: role.id })
      .pipe(Effect.option);
    const fallback = (guidanceStatus: NonNullable<ProjectRole["guidanceStatus"]>) => ({
      instructions: role.instructions,
      guidanceStatus,
    });
    if (Option.isNone(content)) return fallback("unreadable");
    if (content.value === null) return fallback("missing");
    const instructions = roleNoteText(content.value);
    return validInstructions(instructions) ? { instructions } : fallback("invalid");
  });

  const boundThreads = sql`
    cq_role_threads binding JOIN orchestration_v2_projection_threads thread
      ON thread.thread_id = binding.thread_id AND thread.project_id = binding.project_id
      AND thread.deleted_at IS NULL
  `;

  const selectRoles = Effect.fn("RoleStore.selectRoles")(function* (where: Statement.Fragment) {
    const rows = yield* sql<RoleRow>`
      SELECT role.project_id, role.role_id, role.card_json, role.revision, role.archived,
        (
          SELECT binding.thread_id FROM ${boundThreads}
          WHERE binding.thread_id = role.primary_thread_id AND binding.project_id = role.project_id
            AND binding.role_id = role.role_id AND thread.archived_at IS NULL
        ) AS primary_thread_id,
        (
          SELECT COUNT(*) FROM ${boundThreads}
          JOIN cq_role_handoffs handoff ON handoff.target_thread_id = binding.thread_id
            AND handoff.project_id = binding.project_id AND handoff.target_role_id = binding.role_id
          WHERE handoff.project_id = role.project_id AND handoff.target_role_id = role.role_id
            AND handoff.status = 'sent' AND handoff.read = 0 AND thread.archived_at IS NULL
        ) AS unread
      FROM cq_roles role
      WHERE ${where}
      ORDER BY role.rowid
    `;
    return yield* Effect.forEach(rows, toRole);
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

  const load = Effect.fn("RoleStore.load")(
    function* ({ projectId, threadId }: RoleTeamInput) {
      const roles = yield* selectRoles(sql`role.project_id = ${projectId}`);
      const bindings = yield* sql<RoleBinding>`
        SELECT binding.role_id AS "roleId", binding.thread_id AS "threadId",
          CASE WHEN thread.archived_at IS NOT NULL THEN 0 ELSE (
            SELECT COUNT(*) FROM cq_role_handoffs handoff
            WHERE handoff.target_thread_id = binding.thread_id AND handoff.project_id = binding.project_id
              AND handoff.target_role_id = binding.role_id AND handoff.status = 'sent' AND handoff.read = 0
          ) END AS unread
        FROM ${boundThreads}
        WHERE binding.project_id = ${projectId}
        ORDER BY thread.updated_at DESC, binding.rowid DESC
      `;
      // Reserve up to half the page for decisions. Unread work can still surface behind 50 drafts.
      const handoffs =
        threadId === undefined || !bindings.some((binding) => binding.threadId === threadId)
          ? []
          : yield* sql<HandoffRow>`
              SELECT * FROM (
                SELECT *, rowid AS position FROM cq_role_handoffs
                WHERE project_id = ${projectId}
                  AND (thread_id = ${threadId} OR target_thread_id = ${threadId})
                ORDER BY CASE
                  WHEN rowid IN (
                    SELECT rowid FROM cq_role_handoffs
                    WHERE project_id = ${projectId} AND thread_id = ${threadId} AND status = 'pending'
                    ORDER BY created_at DESC, rowid DESC LIMIT ${ROLE_HANDOFF_PAGE_SIZE / 2}
                  ) THEN 0
                  WHEN target_thread_id = ${threadId} AND read = 0 THEN 1
                  WHEN status = 'pending' THEN 2
                  ELSE 3
                END, created_at DESC, rowid DESC
                LIMIT ${ROLE_HANDOFF_PAGE_SIZE}
              ) ORDER BY status = 'pending' DESC, created_at DESC, position DESC
            `;
      return {
        projectId,
        roles: roles.map(withGuidanceStatus),
        bindings,
        handoffs: yield* Effect.forEach(handoffs, toHandoff),
      } satisfies RoleTeam;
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
    guidanceIssues.delete(guidanceKey(role));
    yield* PubSub.publish(changes, role.projectId);
  }, Effect.uninterruptible);

  const syncNote = Effect.fn("RoleStore.syncNote")(function* (role: ProjectRole) {
    const guidance = yield* readGuidance(role);
    const key = guidanceKey(role);
    if (guidance.instructions !== role.instructions) {
      yield* adoptNote(role, guidance.instructions);
    } else if (guidanceIssues.get(key) !== guidance.guidanceStatus) {
      if (guidance.guidanceStatus) guidanceIssues.set(key, guidance.guidanceStatus);
      else guidanceIssues.delete(key);
      yield* PubSub.publish(changes, role.projectId);
    }
  });

  const syncObserved = Effect.fn("RoleStore.syncObserved")(
    function* (projectId: ProjectId, roleId: string, instructions: string | null) {
      const role = yield* find(projectId, roleId);
      if (!role || (role.instructions === instructions && !guidanceIssues.has(guidanceKey(role)))) {
        return;
      }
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

  const team = Effect.fn("RoleStore.team")(function* (input: RoleTeamInput) {
    yield* syncNotes(input);
    return yield* load(input);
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
          guidanceIssues.set(guidanceKey(saved), "invalid");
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
      const createdNote =
        note === instructions
          ? null
          : yield* files.write({ projectId, slug, before, content: `${instructions}\n` });

      if (saved) {
        const written = yield* sql`
          UPDATE cq_roles SET card_json = ${card}, revision = revision + 1
          WHERE project_id = ${projectId} AND role_id = ${slug}
            AND revision = ${saved.revision} AND archived = 0
          RETURNING role_id
        `;
        if (!written.length) return yield* staleRole();
        guidanceIssues.delete(guidanceKey(saved));
      } else {
        const inserted = yield* sql`
          INSERT INTO cq_roles (project_id, role_id, card_json, revision, create_request_id)
          VALUES (${projectId}, ${slug}, ${card}, 1, ${createId})
          ON CONFLICT DO NOTHING RETURNING role_id
        `.pipe(Effect.option);
        if (Option.isNone(inserted) || !inserted.value.length) {
          if (createdNote && !(yield* find(projectId, slug))) yield* createdNote.rollback;
          return yield* Option.isNone(inserted) ? unsaved() : staleRole();
        }
        yield* files.invalidate({ projectId });
      }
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
      if (next.guidanceStatus) guidanceIssues.set(guidanceKey(saved), next.guidanceStatus);
      else guidanceIssues.delete(guidanceKey(saved));
      yield* PubSub.publish(changes, projectId);
      return next;
    },
    Effect.uninterruptible,
    (effect, input) => locks.withLock(input.projectId, effect),
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  const bind: RoleStore["Service"]["bind"] = Effect.fn("RoleStore.bind")(
    function* ({ projectId, threadId, roleId, primary }) {
      yield* sql.withTransaction(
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
          if ((yield* lookupThread({ projectId, threadId }))?.id !== roleId) {
            return yield* refuse("This thread already belongs to another role.");
          }
          if (primary) {
            yield* sql`
              UPDATE cq_roles SET primary_thread_id = ${threadId}
              WHERE project_id = ${projectId} AND role_id = ${roleId}
            `;
          }
        }),
      );
      yield* PubSub.publish(changes, projectId);
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
  );

  const propose = Effect.fn("RoleStore.propose")(
    function* (input: StoredProposal, origin: RoleHandoff["origin"]) {
      const { projectId, threadId, targetRoleId } = input;
      const request = yield* encodeRequest(input).pipe(
        Effect.mapError(() => refuse("Invalid handoff. Check the fields and retry.")),
      );
      const id = yield* random.uuidV4().pipe(Effect.mapError(unsaved));
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const row = yield* sql.withTransaction(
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
          const [pending] = yield* sql<HandoffRow>`
            SELECT * FROM cq_role_handoffs
            WHERE thread_id = ${threadId} AND project_id = ${projectId}
              AND status = 'pending' AND request_json = ${request}
          `;
          if (pending) return pending;
          const [created] = yield* sql<HandoffRow>`
            INSERT INTO cq_role_handoffs (
              id, project_id, thread_id, source_role_id, target_role_id,
              request_json, origin, status, created_at
            ) VALUES (
              ${id}, ${projectId}, ${threadId}, ${source.id}, ${targetRoleId},
              ${request}, ${origin}, 'pending', ${createdAt}
            )
            RETURNING *
          `;
          return created ?? (yield* unsaved());
        }),
      );
      if (row.id === id) yield* PubSub.publish(changes, projectId);
      return yield* toHandoff(row);
    },
    Effect.uninterruptible,
    Effect.catchTags({ SqlError: () => Effect.fail(unsaved()) }),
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

  const editedRequest = (handoff: RoleHandoff, summary: string) =>
    encodeRequest({ ...handoff, summary }).pipe(
      Effect.mapError(() => refuse("Invalid summary. Edit it and retry.")),
    );

  const saveSummary = Effect.fn("RoleStore.saveSummary")(
    function* (handoff: RoleHandoff, summary: string) {
      const request = yield* editedRequest(handoff, summary);
      const [row] = yield* sql<HandoffRow>`
        UPDATE cq_role_handoffs SET request_json = ${request}
        WHERE id = ${handoff.id} AND project_id = ${handoff.projectId}
          AND thread_id = ${handoff.threadId} AND status = 'pending'
          AND json_extract(request_json, '$.summary') = ${handoff.summary}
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
      const { projectId, threadId, handoffId, decision, summary } = input;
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
              ? yield* editedRequest(handoff, summary)
              : saved.request_json;
          const [decided] = yield* sql<HandoffRow>`
            UPDATE cq_role_handoffs SET
              status = ${approved ? "sent" : "dismissed"},
              target_thread_id = ${approved ? targetThreadId : null},
              request_json = ${request}
            WHERE id = ${handoffId} AND status = 'pending'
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
    team,
    changes: (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          let snapshot = yield* team(input);
          return Stream.concat(
            Stream.succeed(snapshot),
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((change) => {
                if (change === null) return true;
                if (typeof change === "string") return change === input.projectId;
                return snapshot.bindings.some((binding) => binding.threadId === change.threadId);
              }),
              Stream.mapEffect(() => load(input)),
              Stream.map((next) => {
                snapshot = next;
                return next;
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
    save,
    archive,
    bind,
    propose,
    handoffForDecision,
    saveSummary,
    recoverDelivery,
    decide,
    markRead,
  });
});

export const layer = Layer.effect(RoleStore, make).pipe(
  Layer.provide(OrchestrationEventStore.layer),
);
