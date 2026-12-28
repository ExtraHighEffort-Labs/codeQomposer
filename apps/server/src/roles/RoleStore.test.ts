import { expect, it } from "@effect/vitest";
import {
  ProjectId,
  type ProjectRole,
  RoleError,
  type RoleHandoff,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { draft, noteKey, seedRoleThreads, setup, type Notes } from "../../testkit/RoleFixtures.ts";
import * as RoleStore from "./RoleStore.ts";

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
  yield* store.bind({ projectId, threadId: leadThread, roleId: "lead", primary: true });
  yield* store.bind({ projectId, threadId: reviewThread, roleId: "reviewer", primary: true });
  return store;
});

const handoff = {
  projectId,
  threadId: leadThread,
  targetRoleId: "reviewer",
  summary: "Review the importer.",
  commitSha: "abc1234",
};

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

    const bindReviewer = { roleId: "reviewer", primary: true };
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
    yield* Effect.flip(store.save({ ...request, role: draft("reviewer-2") }));
    yield* Effect.flip(store.save({ ...request, role: draft("reviewer", "Different.") }));
    yield* Effect.flip(
      store.save({ ...request, requestId: "e271431a-7d65-4017-9588-a998c9577ff0" }),
    );
    expect((yield* store.team({ projectId })).roles).toEqual([saved]);
    expect(notes.size).toBe(1);
    const updated = draft("reviewer", "Check the revised scope.");
    yield* store.save({ projectId, role: updated, expectedRevision: saved.revision });
    yield* Effect.flip(store.save(request));
    expect(notes.get(noteKey(projectId, "reviewer"))).toBe("Check the revised scope.\n");
    const elsewhere = yield* store.save({ ...request, projectId: otherProject });
    expect(elsewhere.projectId).toBe(otherProject);
  }).pipe(Effect.provide(setup(notes)));
});

it.effect("undoes only a failed insert's own new guidance and accepts a corrected retry", () => {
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
  }).pipe(Effect.provide(setup(notes)));
});

it.effect("rejects stale edits and never replaces guidance written elsewhere", () => {
  const notes: Notes = new Map([[noteKey(projectId, "designer"), "Existing guidance."]]);
  const reviewerNote = noteKey(projectId, "reviewer");
  return Effect.gen(function* () {
    const store = yield* RoleStore.RoleStore;
    expect(yield* message(create("designer"))).toContain("already has guidance");
    expect(notes.get(noteKey(projectId, "designer"))).toBe("Existing guidance.");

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
      store.bind({ projectId, threadId: reviewThread, roleId: "reviewer", primary: true }),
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
