import { expect, it } from "@effect/vitest";
import {
  ProjectId,
  type ProjectRole,
  RoleCardDraft,
  RoleError,
  type RoleHandoff,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { draft, noteKey, seedRoleThreads, setup, type Notes } from "../../testkit/RoleFixtures.ts";
import * as RoleStore from "./RoleStore.ts";
import { isSharedAt } from "./sharedChat.ts";

const projectId = ProjectId.make("project");
const otherProject = ProjectId.make("other-project");
const leadThread = ThreadId.make("lead-thread");
const reviewThread = ThreadId.make("review-thread");

const create = Effect.fn("test.create")(function* (slug: string, project = projectId) {
  const store = yield* RoleStore.RoleStore;
  return yield* store.save({ projectId: project, role: draft(slug), expectedRevision: null });
});

const openTeam = Effect.gen(function* () {
  const store = yield* RoleStore.RoleStore;
  yield* seedRoleThreads(projectId, [leadThread, reviewThread]);
  yield* create("lead");
  yield* create("reviewer");
  yield* store.bind({ projectId, threadId: leadThread, roleId: "lead" });
  yield* store.bind({ projectId, threadId: reviewThread, roleId: "reviewer" });
  return store;
});

const handoff = {
  projectId,
  threadId: leadThread,
  targetRoleId: "reviewer",
  summary: "Review the importer.",
  commitSha: "abc1234",
};

const decodeDraft = Schema.decodeUnknownEffect(RoleCardDraft);
const encodeDraft = Schema.encodeEffect(RoleCardDraft);

const message = <A, R>(effect: Effect.Effect<A, RoleError, R>) =>
  Effect.map(Effect.flip(effect), (error) => error.message);

it.effect("keeps roles, threads and handoffs inside their project", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* openTeam;
    yield* create("reviewer", otherProject);
    const foreign = ThreadId.make("foreign-thread");
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES (${foreign}, ${otherProject}, 'Foreign', 'codex', 'auto', 'default', '', '', '{}')
    `;

    const child = ThreadId.make("worker");
    const lineage = { parentThreadId: leadThread, relationshipToParent: "subagent" };
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES (${child}, ${projectId}, 'Worker', 'codex', 'auto', 'default', '', '', ${JSON.stringify({ lineage })})
    `;
    expect(yield* store.forThread({ projectId, threadId: child })).toBeNull();
    expect(
      yield* store.forThread({ projectId, threadId: child }, { inheritLimits: true }),
    ).toMatchObject({ id: "lead" });
    expect(
      yield* store.forThread({ projectId: otherProject, threadId: child }, { inheritLimits: true }),
    ).toBeNull();

    const bindReviewer = { roleId: "reviewer" };
    expect(yield* message(store.bind({ ...bindReviewer, projectId, threadId: foreign }))).toContain(
      "not in this project",
    );
    expect(
      yield* message(
        store.bind({ ...bindReviewer, projectId: otherProject, threadId: leadThread }),
      ),
    ).toContain("not in this project");
    expect(
      yield* message(store.bind({ ...bindReviewer, projectId, threadId: leadThread })),
    ).toContain("another role");
    expect(yield* store.forThread({ projectId: otherProject, threadId: leadThread })).toBeNull();
    expect(yield* store.forThread({ projectId, threadId: leadThread })).toMatchObject({
      id: "lead",
      rolePath: "cq-internal/roles/lead.md",
      primaryThreadId: leadThread,
    });

    yield* Effect.flip(store.propose({ ...handoff, projectId: otherProject }, "agent"));
    yield* Effect.flip(store.propose({ ...handoff, targetRoleId: "lead" }, "agent"));
    const pending = yield* store.propose(handoff, "agent");
    yield* Effect.flip(
      store.decide(
        {
          projectId: otherProject,
          threadId: leadThread,
          handoffId: pending.id,
          decision: "approve",
        },
        reviewThread,
      ),
    );
    expect(yield* store.team({ projectId: otherProject, threadId: leadThread })).toMatchObject({
      roles: [{ id: "reviewer", primaryThreadId: null }],
      bindings: [],
      handoffs: [],
    });
  }).pipe(Effect.provide(setup())),
);

it.effect("replays a lost create response only for the original request in its project", () => {
  const notes: Notes = new Map();
  return Effect.gen(function* () {
    const store = yield* RoleStore.RoleStore;
    const request = {
      projectId,
      role: draft("reviewer"),
      expectedRevision: null,
      requestId: "f98db190-b849-4c92-90d9-f95de6c1607a",
    };
    const saved = yield* store.save(request);
    expect((yield* store.team({ projectId })).roles).toEqual([saved]);
    expect(yield* store.save(request)).toEqual(saved);
    // A client hands a 0.1.1 host its cadence back. This host keeps one chat whatever it is sent.
    const sql = yield* SqlClient.SqlClient;
    const { sessionCadence: _, ...bare } = draft("reviewer");
    for (const [stored, cadence] of [
      [{ sessionCadence: "fresh-per-task" }, "fresh-per-task"],
      [{ sessionCadence: "continuous" }, "continuous"],
      [{ sessionCadence: "per-day" }, "continuous"],
      [{}, "continuous"],
    ] as const) {
      const wire = { ...bare, ...stored };
      const role = yield* decodeDraft(wire);
      expect(role.sessionCadence).toBe(cadence);
      expect(yield* encodeDraft(role)).toMatchObject({
        sessionCadence: cadence,
      });
      yield* sql`UPDATE cq_roles SET card_json = ${JSON.stringify(wire)}`;
      expect((yield* store.team({ projectId })).roles).toEqual([saved]);
      expect(yield* store.save({ ...request, role })).toEqual(saved);
    }
    // By now the role can have memory of its own, which is no reason to refuse the retry.
    const memory = noteKey(projectId, "reviewer.memory");
    notes.set(memory, "Mine.");
    expect(yield* store.save(request)).toEqual(saved);
    notes.delete(memory);
    yield* Effect.flip(store.save({ ...request, role: draft("reviewer-2") }));
    yield* Effect.flip(store.save({ ...request, role: draft("reviewer", "Different.") }));
    yield* Effect.flip(
      store.save({ ...request, requestId: "e271431a-7d65-4017-9588-a998c9577ff0" }),
    );
    expect((yield* store.team({ projectId })).roles).toEqual([saved]);
    expect(notes.size).toBe(1);
    const updated = {
      ...draft("reviewer", "Check the revised scope."),
      sessionCadence: "fresh-per-task",
    } as const;
    yield* store.save({
      projectId,
      role: { ...updated, avatar: "fox" },
      expectedRevision: saved.revision,
    });
    // A client from before avatars leaves the picture out, which must not remove it.
    const kept = yield* store.save({
      projectId,
      role: updated,
      expectedRevision: saved.revision + 1,
    });
    expect(kept.avatar).toBe("fox");
    expect(
      yield* sql`SELECT json_extract(card_json, '$.sessionCadence') AS cadence FROM cq_roles`,
    ).toEqual([{ cadence: "continuous" }]);
    yield* Effect.flip(store.save(request));
    expect(notes.get(noteKey(projectId, "reviewer"))).toBe("Check the revised scope.\n");
    const elsewhere = yield* store.save({ ...request, projectId: otherProject });
    expect(elsewhere.projectId).toBe(otherProject);
  }).pipe(Effect.provide(setup(notes)));
});

it.effect("undoes only a failed save's own guidance and accepts a corrected retry", () => {
  const notes: Notes = new Map();
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* RoleStore.RoleStore;
    const key = noteKey(projectId, "reviewer");
    yield* sql`
      CREATE TRIGGER reject_create BEFORE INSERT ON cq_roles
      BEGIN SELECT RAISE(ABORT, 'insert failed'); END
    `;
    yield* Effect.flip(create("reviewer"));
    expect(notes.has(key)).toBe(false);
    notes.set(key, "Act as reviewer.\r\n");
    yield* Effect.flip(create("reviewer"));
    expect(notes.get(key)).toBe("Act as reviewer.\r\n");
    notes.delete(key);
    yield* sql`DROP TRIGGER reject_create`;
    const role = draft("reviewer", "Check the diff.");
    yield* store.save({ projectId, role, expectedRevision: null });
    expect(notes.get(key)).toBe("Check the diff.\n");

    yield* sql`
      CREATE TRIGGER reject_edit BEFORE UPDATE OF card_json ON cq_roles
      BEGIN SELECT RAISE(ABORT, 'update failed'); END
    `;
    const edit = { projectId, role: draft("reviewer", "Check the tests."), expectedRevision: 1 };
    expect(yield* message(store.save(edit))).toContain("Could not save");
    yield* sql`DROP TRIGGER reject_edit`;
    expect(notes.get(key)).toBe("Check the diff.\n");
    // Someone reading the team in between must not turn the failed text into a saved edit.
    expect((yield* store.team({ projectId })).roles).toMatchObject([
      { instructions: "Check the diff.", revision: 1 },
    ]);
    expect(yield* store.save(edit)).toMatchObject({
      instructions: "Check the tests.",
      revision: 2,
    });
  }).pipe(Effect.provide(setup(notes)));
});

it.effect("undoes a new role's guidance when the database stops answering", () => {
  const notes: Notes = new Map();
  const afterWrite = Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`ALTER TABLE cq_role_threads RENAME TO away`,
  );
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TRIGGER reject_create BEFORE INSERT ON cq_roles
      BEGIN SELECT RAISE(ABORT, 'insert failed'); END
    `;
    expect(yield* message(create("reviewer"))).toContain("Could not save");
    expect(notes.size).toBe(0);
  }).pipe(Effect.provide(setup(notes, undefined, { afterWrite })));
});

it.effect("reads the team again once a broken event stream is back", () => {
  const rename = (from: string, to: string) =>
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql`ALTER TABLE ${sql(from)} RENAME TO ${sql(to)}`,
    );
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // The stream has already failed when this team opens, so nothing is left to announce that.
    yield* TestClock.adjust("1 second");
    const store = yield* openTeam;
    const next = yield* Stream.toPull(store.changes({ projectId }));
    expect((yield* next)[0].roles[0]?.primaryThreadId).toBe(leadThread);
    yield* sql`
      UPDATE orchestration_v2_projection_threads SET archived_at = '2026-01-03'
      WHERE thread_id = ${leadThread}
    `;
    yield* rename("away", "orchestration_events");
    yield* TestClock.adjust("1 second");
    expect((yield* next)[0].roles[0]?.primaryThreadId).toBeNull();
  }).pipe(
    Effect.scoped,
    Effect.provide(
      setup(undefined, undefined, { beforeStore: rename("orchestration_events", "away") }),
    ),
  );
});

it.effect("rejects stale edits and never replaces guidance written elsewhere", () => {
  const notes: Notes = new Map([[noteKey(projectId, "designer"), "Existing guidance."]]);
  const reviewerNote = noteKey(projectId, "reviewer");
  return Effect.gen(function* () {
    const store = yield* RoleStore.RoleStore;
    expect(yield* message(create("designer"))).toContain("already has guidance");
    expect(notes.get(noteKey(projectId, "designer"))).toBe("Existing guidance.");
    const unrelated = noteKey(projectId, "courier.memory");
    notes.set(unrelated, "Parcel prices.");
    expect(yield* message(create("courier"))).toContain("Rename or move that note");
    expect(notes.get(unrelated)).toBe("Parcel prices.");
    expect(notes.has(noteKey(projectId, "courier"))).toBe(false);
    expect((yield* store.team({ projectId })).roles).toEqual([]);

    const created = yield* create("reviewer");
    expect(created.revision).toBe(1);
    yield* Effect.flip(create("reviewer"));
    const edit = (instructions: string, expectedRevision: number) =>
      store.save({ projectId, role: draft("reviewer", instructions), expectedRevision });
    expect((yield* edit("Check tests.", 1)).revision).toBe(2);
    expect(yield* message(edit("Stale.", 1))).toContain("changed");
    expect(notes.get(reviewerNote)).toBe("Check tests.\n");

    // A line-ending change is not an edit.
    notes.set(reviewerNote, "Check tests.\r\n");
    expect((yield* store.team({ projectId })).roles[0]?.revision).toBe(2);

    notes.set(reviewerNote, "Check tests and docs.");
    expect(yield* message(edit("Mine.", 2))).toContain("edited elsewhere");
    expect(notes.get(reviewerNote)).toBe("Check tests and docs.");
    expect((yield* store.team({ projectId })).roles).toMatchObject([
      { instructions: "Check tests and docs.", revision: 3 },
    ]);
    expect((yield* edit("Mine.", 3)).revision).toBe(4);

    notes.set(reviewerNote, "x".repeat(4_001));
    expect((yield* store.team({ projectId })).roles[0]).toMatchObject({
      instructions: "Mine.",
      guidanceStatus: "invalid",
    });
    expect(yield* message(edit("Shorter.", 4))).toContain("4,000 characters");
    expect(notes.get(reviewerNote)).toHaveLength(4_001);
    notes.set(reviewerNote, "  \n");
    yield* Effect.flip(edit("Overwrite blank file.", 4));
    expect(notes.get(reviewerNote)).toBe("  \n");
    notes.delete(reviewerNote);
    expect((yield* store.team({ projectId })).roles[0]).toMatchObject({
      instructions: "Mine.",
      guidanceStatus: "missing",
      revision: 4,
    });
    yield* edit("Mine.", 4);
    expect(notes.get(reviewerNote)).toBe("Mine.\n");
    expect((yield* store.team({ projectId })).roles[0]?.guidanceStatus).toBeUndefined();

    const role = { projectId, roleId: "reviewer" };
    const archived = yield* store.archive({ ...role, expectedRevision: 5, archived: true });
    notes.set(reviewerNote, "x".repeat(4_001));
    const restored = yield* store.archive({
      ...role,
      expectedRevision: archived.revision,
      archived: false,
    });
    expect(restored).toMatchObject({ instructions: "Mine.", guidanceStatus: "invalid" });
    expect(notes.get(reviewerNote)).toHaveLength(4_001);
    notes.set(reviewerNote, "x".repeat(4_000) + "\r\n");
    const repaired = (yield* store.team({ projectId })).roles[0];
    expect(repaired?.instructions).toHaveLength(4_000);
    expect(repaired?.guidanceStatus).toBeUndefined();
  }).pipe(Effect.provide(setup(notes)));
});

it.effect(
  "settles on one chat for a role whose own is missing, but never past an archived one",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* openTeam;
      const older = ThreadId.make("older-thread");
      const newer = ThreadId.make("newer-thread");
      yield* seedRoleThreads(projectId, [older, newer]);
      yield* sql`UPDATE orchestration_v2_projection_threads SET updated_at = '2026-01-02' WHERE thread_id = ${newer}`;
      for (const threadId of [older, newer, reviewThread]) {
        yield* store.bind({ projectId, threadId, roleId: "reviewer" });
      }
      const reviewer = Effect.map(store.team({ projectId }), ({ roles, bindings }) => ({
        primaryThreadId: roles[1]?.primaryThreadId,
        unread: roles[1]?.unread,
        older: bindings.find(({ threadId }) => threadId === older),
      }));
      const pending = yield* store.propose(handoff, "human");
      yield* store.decide(
        { projectId, threadId: leadThread, handoffId: pending.id, decision: "approve" },
        older,
      );
      const inOlder = { unread: 1, archived: false, title: "Role" };
      expect(yield* reviewer).toMatchObject({
        primaryThreadId: reviewThread,
        unread: 0,
        older: inOlder,
      });

      const archive = (threadId: ThreadId) =>
        sql`UPDATE orchestration_v2_projection_threads SET archived_at = '2026-01-03' WHERE thread_id = ${threadId}`;
      yield* archive(reviewThread);
      expect(yield* reviewer).toMatchObject({ primaryThreadId: null, unread: 0, older: inOlder });

      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-01-03' WHERE thread_id = ${reviewThread}`;
      // Before any team is read, as when a 0.1.1 role had no chat saved, an unread one comes first.
      expect(yield* reviewer).toMatchObject({ primaryThreadId: older, unread: 1 });
      // Opening that chat by its link, reading its handoff or writing elsewhere must not move the role.
      yield* store.markRead({ projectId, threadId: older, handoffIds: [pending.id] });
      expect(yield* reviewer).toMatchObject({ primaryThreadId: older, unread: 0 });
      yield* sql`UPDATE orchestration_v2_projection_threads SET updated_at = '2026-01-04' WHERE thread_id = ${newer}`;
      expect(yield* reviewer).toMatchObject({ primaryThreadId: older });
      expect(yield* store.forThread({ projectId, threadId: newer })).toMatchObject({
        primaryThreadId: older,
      });

      // A chat that moved to another machine is gone from here.
      yield* store.bind({ projectId, threadId: newer, roleId: "reviewer" });
      const moved = yield* store.propose(
        { ...handoff, threadId: newer, targetRoleId: "lead" },
        "human",
      );
      yield* sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.handoff.state', 'departed')
      WHERE thread_id = ${newer}
    `;
      expect(yield* reviewer).toMatchObject({ primaryThreadId: older });
      const here = yield* store.team({ projectId, threadId: newer });
      expect(here.bindings.map(({ threadId }) => threadId).toSorted()).toEqual(
        [leadThread, older].toSorted(),
      );
      expect(here.handoffs).toEqual([moved]);
      yield* archive(older);
      expect(yield* reviewer).toMatchObject({ primaryThreadId: null, older: { archived: true } });
    }).pipe(Effect.provide(setup())),
);

it.effect("keeps every chat a role worked in on the team timeline, and no other", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* openTeam;
    const room = ThreadId.make("room-thread");
    const own = ThreadId.make("private-thread");
    yield* seedRoleThreads(projectId, [room, own]);
    // What an upgrade leaves of a role's second chat, from the room and from before it.
    yield* sql`
      INSERT INTO cq_role_threads (thread_id, project_id, role_id, studio)
      VALUES (${room}, ${projectId}, 'reviewer', 1), (${own}, ${projectId}, 'reviewer', 0)
    `;
    const asked = DateTime.makeUnsafe("2026-01-01");
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, role, streaming, created_at, updated_at, payload_json
      ) VALUES ('private', ${own}, 'user', 0, ${DateTime.formatIso(asked)}, '', '{}')
    `;
    const bindingOf = (threadId: ThreadId) =>
      Effect.map(store.team({ projectId }), ({ bindings }) =>
        bindings.find((binding) => binding.threadId === threadId)!,
      );
    expect(isSharedAt(yield* bindingOf(own), asked)).toBe(false);
    expect(isSharedAt(yield* bindingOf(room), asked)).toBe(true);
    const reviewer = Effect.map(store.team({ projectId }), ({ roles, bindings }) => ({
      primary: roles[1]?.primaryThreadId,
      timeline: bindings
        .filter((binding) => binding.roleId === "reviewer" && binding.studio)
        .map(({ threadId }) => threadId)
        .toSorted(),
    }));
    expect(yield* reviewer).toEqual({
      primary: reviewThread,
      timeline: [reviewThread, room].toSorted(),
    });
    expect(yield* store.forThread({ projectId, threadId: room })).toMatchObject({
      id: "reviewer",
      primaryThreadId: reviewThread,
    });

    const pending = yield* store.propose(handoff, "human");
    yield* store.decide(
      { projectId, threadId: leadThread, handoffId: pending.id, decision: "approve" },
      room,
    );
    expect((yield* store.team({ projectId })).bindings).toContainEqual(
      expect.objectContaining({ threadId: room, studio: true, unread: 1 }),
    );

    const next = yield* Stream.toPull(store.changes({ projectId }));
    yield* next;
    yield* store.bind({ projectId, threadId: own, roleId: "reviewer" });
    expect((yield* next)[0].roles[1]?.primaryThreadId).toBe(own);
    const all = [own, reviewThread, room].toSorted();
    expect(yield* reviewer).toEqual({ primary: own, timeline: all });
    // What the chat held while it was private stays so, whatever happens to it later.
    const { sharedFrom } = yield* bindingOf(own);
    expect(isSharedAt(yield* bindingOf(own), asked)).toBe(false);
    expect(isSharedAt(yield* bindingOf(own), DateTime.makeUnsafe(sharedFrom!))).toBe(true);
    yield* store.bind({ projectId, threadId: room, roleId: "reviewer" });
    expect(yield* reviewer).toEqual({ primary: room, timeline: all });
    expect((yield* bindingOf(room)).sharedFrom).toBeUndefined();
    expect((yield* bindingOf(own)).sharedFrom).toBe(sharedFrom);
    expect(yield* message(store.bind({ projectId, threadId: room, roleId: "lead" }))).toContain(
      "another role",
    );

    // The chat that stands in for a missing one joins the timeline too.
    yield* sql`UPDATE cq_role_threads SET studio = 0 WHERE thread_id = ${own}`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET updated_at = '2026-02-01' WHERE thread_id = ${own}`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-02-02' WHERE thread_id = ${room}`;
    expect(yield* reviewer).toEqual({ primary: own, timeline: [own, reviewThread].toSorted() });
  }).pipe(Effect.provide(setup())),
);

it.effect("sends an approved handoff once and clears its unread mark", () =>
  Effect.gen(function* () {
    const store = yield* openTeam;
    const next = yield* Stream.toPull(store.changes({ projectId, threadId: reviewThread }));
    expect((yield* next)[0]?.handoffs).toEqual([]);

    const pending = yield* store.propose(handoff, "agent");
    expect(pending).toMatchObject({
      ...handoff,
      sourceRoleId: "lead",
      origin: "agent",
      status: "pending",
      targetThreadId: null,
    });
    expect((yield* store.propose(handoff, "agent")).id).toBe(pending.id);
    // The receiving thread sees nothing until a person approves.
    expect((yield* next)[0]).toMatchObject({ handoffs: [], roles: [{}, { unread: 0 }] });

    const approve = {
      projectId,
      threadId: leadThread,
      handoffId: pending.id,
      decision: "approve",
      summary: "Review only the parser.",
    } as const;
    yield* Effect.flip(store.decide(approve, null));
    yield* Effect.flip(store.decide(approve, leadThread));
    const decisions = yield* Effect.forEach(
      [store.decide(approve, reviewThread), store.decide(approve, reviewThread)],
      Effect.exit,
      { concurrency: "unbounded" },
    );
    expect(decisions.filter((exit) => exit._tag === "Success")).toHaveLength(1);
    expect(yield* message(store.decide({ ...approve, decision: "dismiss" }, null))).toContain(
      "already sent",
    );

    expect((yield* next)[0]).toMatchObject({
      roles: [{ unread: 0 }, { unread: 1 }],
      handoffs: [
        { summary: approve.summary, commitSha: handoff.commitSha, status: "sent", read: false },
      ],
    });
    yield* store.markRead({ projectId, threadId: leadThread, handoffIds: [pending.id] });
    expect((yield* store.team({ projectId })).roles[1]?.unread).toBe(1);
    yield* store.markRead({ projectId, threadId: reviewThread, handoffIds: [pending.id] });
    expect((yield* next)[0]).toMatchObject({
      roles: [{}, { unread: 0 }],
      handoffs: [{ read: true }],
    });

    const dismissed = yield* store.propose(handoff, "human");
    expect(
      yield* store.decide(
        { projectId, threadId: leadThread, handoffId: dismissed.id, decision: "dismiss" },
        null,
      ),
    ).toMatchObject({ status: "dismissed", summary: handoff.summary, targetThreadId: null });
  }).pipe(Effect.scoped, Effect.provide(setup())),
);

it.effect("finishes an unsent automatic handoff, but never takes one that waits for a person", () =>
  Effect.gen(function* () {
    const store = yield* openTeam;
    const run = { runId: RunId.make("run:lead"), automatic: true, progressAt: null, askedAt: null };
    const ref = { projectId, threadId: leadThread };

    // The server can stop after saving this and before sending it. The retry picks it up.
    const first = yield* store.proposeFromRun(handoff, run);
    expect(first).toMatchObject({ claimed: true, handoff: { status: "pending" } });
    expect(yield* store.proposeFromRun(handoff, run)).toEqual(first);
    yield* store.decide({ ...ref, handoffId: first.handoff.id, decision: "approve" }, reviewThread);
    expect(yield* store.proposeFromRun(handoff, run)).toMatchObject({
      claimed: false,
      handoff: { id: first.handoff.id, status: "sent", autoApproved: true },
    });

    const asked = { ...handoff, summary: "Review the exporter." };
    const held = yield* store.proposeFromRun(asked, { ...run, automatic: false });
    expect(held.claimed).toBe(false);
    expect(yield* store.proposeFromRun(asked, run)).toEqual(held);

    const other = { ...handoff, summary: "Review the parser." };
    const refused = yield* store.proposeFromRun(other, run);
    expect(refused.claimed).toBe(true);
    const released = yield* store.releaseAutomatic(refused.handoff);
    expect(yield* store.proposeFromRun(other, run)).toEqual({ handoff: released, claimed: false });
    const approved = yield* store.decide(
      { ...ref, handoffId: released.id, decision: "approve" },
      reviewThread,
    );
    expect(approved.autoApproved).toBeUndefined();

    // A retry compares the turn's work with the text that went out, not with the draft it replaced.
    const docs = { ...handoff, summary: "Review the docs." };
    const draft = yield* store.proposeFromRun(docs, { ...run, automatic: false });
    yield* TestClock.adjust("1 minute");
    const progressAt = DateTime.toEpochMillis(yield* DateTime.now);
    yield* TestClock.adjust("1 minute");
    const revision = { ...handoff, summary: "Review the docs index." };
    const { id } = draft.handoff;
    expect(yield* store.proposeFromRun(revision, { ...run, progressAt })).toMatchObject({
      claimed: true,
      handoff: { id, createdAt: draft.handoff.createdAt, revision: 2 },
    });
    yield* store.decide({ ...ref, handoffId: id, decision: "approve" }, reviewThread);
    expect(yield* store.proposeFromRun(revision, { ...run, progressAt })).toMatchObject({
      claimed: false,
      handoff: { id, status: "sent", autoApproved: true },
    });
  }).pipe(Effect.scoped, Effect.provide(setup())),
);

it.effect("acknowledges only visible handoffs and brings older unread items into the page", () =>
  Effect.gen(function* () {
    const store = yield* openTeam;
    const destination = { projectId, threadId: reviewThread };
    const send = Effect.fn("test.send")(function* () {
      const pending = yield* store.propose(handoff, "human");
      return yield* store.decide(
        { projectId, threadId: leadThread, handoffId: pending.id, decision: "approve" },
        reviewThread,
      );
    });
    const oldest = yield* send();
    for (let index = 0; index < 50; index++) yield* send();
    const page = yield* store.team(destination);
    expect(page.handoffs).toHaveLength(50);
    expect(page.roles[1]?.unread).toBe(51);
    const arriving = yield* send();
    const seen = page.handoffs.slice(1).map(({ id }) => id);
    yield* store.markRead({ ...destination, handoffIds: seen });
    const current = yield* store.team(destination);
    expect(current.roles[1]?.unread).toBe(3);
    expect(current.handoffs.filter((h) => !h.read).map((h) => h.id)).toEqual([
      arriving.id,
      page.handoffs[0]!.id,
      oldest.id,
    ]);
    expect(current.bindings.find((b) => b.threadId === reviewThread)?.unread).toBe(3);
    for (let index = 0; index < 50; index++) {
      yield* store.propose(
        { ...destination, targetRoleId: "lead", summary: `Check item ${index}` },
        "human",
      );
    }
    const mixed = yield* store.team(destination);
    expect(mixed.handoffs).toHaveLength(50);
    expect(mixed.handoffs[0]).toMatchObject({ summary: "Check item 49", status: "pending" });
    expect(mixed.handoffs.some((item) => item.id === oldest.id)).toBe(true);
  }).pipe(Effect.provide(setup())),
);

it.effect("blocks an archived role until it is restored, keeping its note and threads", () => {
  const notes: Notes = new Map();
  return Effect.gen(function* () {
    const store = yield* openTeam;
    const pending = yield* store.propose(handoff, "agent");
    const approve = { ...handoff, handoffId: pending.id, decision: "approve" } as const;
    const archived = yield* store.archive({
      projectId,
      roleId: "reviewer",
      expectedRevision: 1,
      archived: true,
    });
    expect(archived).toMatchObject({ archived: true, revision: 2 });

    const blocked: Effect.Effect<
      ProjectRole | RoleHandoff | void,
      RoleError,
      RoleStore.RoleStore
    >[] = [
      store.save({ projectId, role: draft("reviewer"), expectedRevision: 2 }),
      create("reviewer"),
      store.bind({ projectId, threadId: reviewThread, roleId: "reviewer" }),
      store.propose({ ...handoff, summary: "Another" }, "human"),
      store.propose({ ...handoff, threadId: reviewThread, targetRoleId: "lead" }, "human"),
      store.decide(approve, reviewThread),
    ];
    for (const attempt of blocked) expect(yield* message(attempt)).toMatch(/archived/i);

    const restore = { projectId, roleId: "reviewer", archived: false };
    yield* Effect.flip(store.archive({ ...restore, expectedRevision: 1 }));
    const file = noteKey(projectId, "reviewer");
    notes.set(file, "Updated while archived.\r\n");
    const restored = yield* store.archive({ ...restore, expectedRevision: 2 });
    expect(restored).toMatchObject({
      archived: false,
      primaryThreadId: reviewThread,
      instructions: "Updated while archived.",
      revision: 3,
    });
    expect(yield* store.forThread({ projectId, threadId: reviewThread })).toEqual(restored);
    expect(notes.get(file)).toBe("Updated while archived.\r\n");
    expect(yield* store.decide(approve, reviewThread)).toMatchObject({ status: "sent" });
  }).pipe(Effect.provide(setup(notes)));
});
