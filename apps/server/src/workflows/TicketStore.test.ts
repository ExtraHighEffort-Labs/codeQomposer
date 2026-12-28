import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  TICKET_LIMIT,
  type TicketEdit,
  type TicketPlan,
  type TicketWalkthrough,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as TicketStore from "./TicketStore.ts";

const threadId = ThreadId.make("lead");
const start = {
  threadId,
  projectId: ProjectId.make("project"),
  runId: RunId.make("first"),
  autoDispatch: true,
};
const plan: TicketPlan = {
  title: "Importer",
  task: "Import the file",
  checklist: ["Parse", "Check duplicates"],
};
const spec = { type: "spec", expectedVersion: 0, content: "Import", tickets: [plan] } as const;
const ticketId = "T-1";
const bind = {
  type: "bind",
  ticketId,
  specVersion: 1,
  taskId: NodeId.make("task"),
  childThreadId: ThreadId.make("child"),
  worktree: "/checkout",
} as const;
const progress = { type: "progress", ticketId, specVersion: 1, completed: [0, 1] } as const;
const submit = {
  type: "submit",
  ticketId,
  specVersion: 1,
  runId: RunId.make("import-run"),
  summary: "Imported both rows",
} as const;
const verification = {
  headSha: "abc1234def",
  submittedRunId: submit.runId,
  verifiedAt: "2026-12-27T00:00:00.000Z",
  checks: [{ itemId: "check", command: "vp test import", exitCode: 0, outputTail: "2 passed" }],
  files: ["src/import.ts"],
};
const verify = {
  type: "verify",
  ticketId,
  evidence: "Checked rows",
  specVersion: 1,
  verification,
} as const;

type Answers = Extract<TicketStore.TicketMutation, { type: "reconcile" }>["tickets"];

const database = (filename = ":memory:") =>
  TicketStore.layer.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename })));

const openBoard = Effect.fn("test.openBoard")(function* (tickets: readonly TicketPlan[]) {
  const store = yield* TicketStore.TicketStore;
  const apply = (action: TicketStore.TicketMutation) => store.apply(threadId, action);
  yield* store.start(start);
  yield* apply({ ...spec, tickets });
  const launch = (id: string) =>
    apply({
      ...bind,
      ticketId: id,
      taskId: NodeId.make(`task-${id}`),
      childThreadId: ThreadId.make(`child-${id}`),
      worktree: `/${id}`,
    });
  const complete = Effect.fn("test.complete")(function* (id: string) {
    const submittedRunId = RunId.make(`run-${id}`);
    yield* launch(id);
    yield* apply({ ...progress, ticketId: id });
    yield* apply({ ...submit, ticketId: id, runId: submittedRunId });
    yield* apply({
      ...verify,
      ticketId: id,
      verification: { ...verification, submittedRunId },
    });
  });
  return { apply, complete, launch, store };
});

it.effect("archives what the board drops and refuses to overwrite an unreadable board", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* TicketStore.TicketStore;
    yield* store.start(start);
    yield* store.apply(threadId, spec);
    yield* store.apply(threadId, bind);
    for (let i = 0; i < 201; i++) {
      yield* store.apply(threadId, { type: "message", ticketId, from: "lead", text: `Row ${i}` });
    }
    const state = yield* store.read(threadId);
    expect(state?.messages).toHaveLength(200);
    expect(state?.messages[0]?.text).toBe("Row 1");
    expect(state?.messages.at(-1)?.text).toBe("Row 200");
    expect(state?.archivedMessages).toBe(1);
    const history = yield* store.messages(threadId, ticketId);
    expect(history.map((message) => message.text)).toEqual(
      Array.from({ length: 201 }, (_, i) => `Row ${i}`),
    );
    expect(yield* store.messages(threadId, "T-2")).toEqual([]);
    yield* sql`UPDATE cq_ticket_threads SET board_json = 'invalid' WHERE thread_id = ${threadId}`;
    yield* Effect.flip(store.locate(bind.childThreadId));
    yield* Effect.flip(store.messages(threadId));
    yield* Effect.flip(store.start(start));
    yield* Effect.flip(store.apply(threadId, progress));
    expect(
      yield* sql`SELECT board_json FROM cq_ticket_threads WHERE thread_id = ${threadId}`,
    ).toEqual([{ board_json: "invalid" }]);
  }).pipe(Effect.provide(database())),
);

const walkthrough = (id?: string): TicketWalkthrough => ({
  threadId,
  runId: start.runId,
  ...(id && { ticketId: id }),
  specVersion: 1,
  generatedAt: "2026-12-27T00:00:00.000Z",
  stale: false,
  steps: [],
  tasks: [],
  snapshots: [],
  omissions: ["Saved text"],
});

it.effect("drops the oldest task walkthroughs with their text and keeps the board's", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const ids = Array.from({ length: 21 }, (_, index) => `T-${index + 1}`);
    const { complete, store } = yield* openBoard(ids.map(() => plan));
    for (const id of ids) yield* complete(id);
    const records = (yield* store.read(threadId))!.tickets;
    yield* store.saveWalkthrough(walkthrough(), records);
    for (const id of ids) {
      yield* store.saveWalkthrough(walkthrough(id), records);
    }
    const board = yield* store.read(threadId);
    expect(board?.walkthroughs?.map(({ ticketId: id }) => id)).toEqual([
      undefined,
      ...ids.slice(2),
    ]);
    expect(yield* sql`SELECT ticket_id FROM cq_ticket_walkthroughs`).toHaveLength(20);
    expect(yield* store.walkthrough(threadId)).not.toBeNull();
  }).pipe(Effect.provide(database())),
);

it.effect("keeps a saved walkthrough through later edits and refuses one built from old work", () =>
  Effect.gen(function* () {
    const { apply, complete, store } = yield* openBoard([plan, { ...plan, title: "Exporter" }]);
    const records = store.read(threadId).pipe(Effect.map((board) => board!.tickets));
    yield* complete(ticketId);
    const first = yield* records;
    yield* store.saveWalkthrough(walkthrough(ticketId), first);
    const waiting = yield* Effect.flip(store.saveWalkthrough(walkthrough(), yield* records));
    expect(waiting.message).toContain("T-2 is verified");
    expect(yield* store.walkthrough(threadId)).toBeNull();

    yield* apply({ type: "edit", ticketId: "T-2", edit: { isolation: "shared" } });
    expect((yield* store.walkthrough(threadId, ticketId))?.stale).toBe(false);
    yield* apply({ type: "edit", ticketId: "T-2", edit: { checklist: ["Parse CSV", "Encode"] } });
    expect((yield* store.walkthrough(threadId, ticketId))?.stale).toBe(true);
    yield* Effect.flip(store.saveWalkthrough(walkthrough(ticketId), first));

    yield* apply({ type: "edit", ticketId: "T-2", edit: { isolation: "worktree" } });
    yield* complete("T-2");
    yield* store.saveWalkthrough(walkthrough(ticketId), yield* records);
    yield* store.saveWalkthrough(walkthrough(), yield* records);
    const extended = yield* apply({ type: "create", ticket: plan });
    expect(extended.walkthroughs?.map(({ stale }) => stale)).toEqual([true, true]);

    const reopened = yield* apply({ type: "edit", ticketId, edit: { task: "Import both files" } });
    expect(reopened.walkthroughs?.map(({ stale }) => stale)).toEqual([true, true]);
    expect(yield* store.walkthrough(threadId, ticketId)).toEqual({
      ...walkthrough(ticketId),
      stale: true,
    });
    yield* Effect.flip(store.saveWalkthrough(walkthrough(ticketId), first));

    const second = yield* records;
    yield* store.saveWalkthrough(walkthrough("T-2"), second);
    const revised = yield* apply({ type: "spec", expectedVersion: 1, content: "Import twice" });
    expect(revised.walkthroughs?.every(({ stale }) => stale)).toBe(true);
    yield* Effect.flip(store.saveWalkthrough(walkthrough("T-2"), second));
    expect(yield* store.walkthrough(threadId, "T-2")).toMatchObject({
      stale: true,
      omissions: ["Saved text"],
    });
  }).pipe(Effect.provide(database())),
);

it.effect("restores the board and exclusive child ownership together after reopening SQLite", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "cq-tickets-" });
    const filename = path.join(home, "state.sqlite");
    const saved = yield* Effect.gen(function* () {
      const store = yield* TicketStore.TicketStore;
      yield* store.start(start);
      yield* store.apply(threadId, spec);
      yield* store.apply(threadId, bind);
      yield* store.apply(threadId, progress);
      yield* store.apply(threadId, submit);
      return yield* store.apply(threadId, verify);
    }).pipe(Effect.provide(database(filename)), Effect.scoped);

    const store = Context.get(yield* Layer.build(database(filename)), TicketStore.TicketStore);
    const restored = (yield* store.read(threadId))?.tickets[0];
    expect(restored?.submittedRunId).toBe(submit.runId);
    expect(restored?.submittedAt).toBeDefined();
    expect(restored).toMatchObject({ verifiedSpecVersion: 1, verification });
    expect(yield* store.locate(bind.childThreadId)).toEqual({
      state: saved,
      ticket: saved.tickets[0],
    });
    expect(yield* store.read(bind.childThreadId)).toBeNull();
    expect(yield* store.start({ ...start, runId: RunId.make("later") })).toEqual(saved);
    yield* Effect.flip(store.start({ ...start, threadId: bind.childThreadId }));
    const other = { ...start, projectId: ProjectId.make("other") };
    yield* Effect.flip(store.start(other));
    const second = ThreadId.make("second");
    yield* store.start({ ...other, threadId: second });
    const before = yield* store.apply(second, spec);
    yield* Effect.flip(store.apply(second, { ...bind, taskId: NodeId.make("different") }));
    yield* Effect.flip(store.apply(second, { ...bind, childThreadId: ThreadId.make("different") }));
    expect(yield* store.read(second)).toEqual(before);
    expect(yield* store.read(threadId)).toEqual(saved);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "streams committed revisions and serializes competing edits without losing artifact identity",
  () =>
    Effect.gen(function* () {
      const store = yield* TicketStore.TicketStore;
      const next = yield* Stream.toPull(store.changes(threadId));
      expect((yield* next)[0]).toBeNull();
      const first = yield* store.start(start);
      expect((yield* next)[0]).toEqual(first);
      yield* store.apply(threadId, spec);
      const publish = {
        type: "artifact",
        artifactId: "artifact",
        expectedVersion: 1,
        artifactVersion: 1,
      } as const;
      const published = yield* store.apply(threadId, publish);
      const edits = yield* Effect.forEach(
        ["One", "Two"],
        (content) =>
          Effect.option(
            store.apply(
              threadId,
              { type: "spec", expectedVersion: 1, content },
              published.revision,
            ),
          ),
        { concurrency: "unbounded" },
      );
      expect(edits.filter((edit) => edit._tag === "Some")).toHaveLength(1);
      yield* Effect.flip(store.apply(threadId, publish));
      yield* Effect.flip(
        store.apply(threadId, { type: "create", ticket: plan }, published.revision),
      );
      const edited = yield* store.apply(threadId, {
        type: "spec",
        expectedVersion: 2,
        content: "Three",
      });
      expect(edited.spec).toMatchObject({
        version: 3,
        publishedSpecVersion: 1,
        artifactVersion: 1,
      });
      expect(edited.reconciliation).toEqual({ fromVersion: 1 });
      expect(yield* store.spec(threadId, 1)).toBe(spec.content);
      expect(yield* store.spec(threadId, 3)).toBe("Three");
      expect(yield* store.spec(threadId, 4)).toBeNull();
      yield* Effect.flip(store.apply(threadId, { ...publish, expectedVersion: 3 }));
      const current = yield* store.apply(threadId, {
        ...publish,
        expectedVersion: 3,
        artifactVersion: 2,
      });
      expect(current.spec).toMatchObject({
        version: 3,
        publishedSpecVersion: 3,
        artifactVersion: 2,
      });
      expect((yield* next)[0]).toEqual(current);
      const cancelled = yield* store.apply(threadId, { type: "cancel", ticketId });
      expect(cancelled.reconciliation).toBeUndefined();
    }).pipe(Effect.provide(database())),
);

it.effect("gates dispatch and review on a valid graph, explicit resume and fresh evidence", () =>
  Effect.gen(function* () {
    const store = yield* TicketStore.TicketStore;
    const apply = (action: TicketStore.TicketMutation) => store.apply(threadId, action);
    yield* store.start({ ...start, autoDispatch: false });
    const dependent = { ...plan, dependsOn: [ticketId] };
    yield* Effect.flip(apply({ ...spec, tickets: [{ ...plan, dependsOn: ["T-2"] }, dependent] }));
    yield* Effect.flip(
      apply({ ...spec, tickets: [{ ...plan, target: { projectId: ProjectId.make("other") } }] }),
    );
    yield* Effect.flip(
      apply({
        ...spec,
        tickets: [{ ...plan, target: { environmentId: EnvironmentId.make("other") } }],
      }),
    );
    const tooMany = Array.from({ length: TICKET_LIMIT + 1 }, () => plan);
    const full = yield* Effect.flip(apply({ ...spec, tickets: tooMany }));
    expect(full.message).toContain(`up to ${TICKET_LIMIT} tasks`);
    yield* apply({ ...spec, tickets: [plan, dependent] });
    yield* Effect.flip(apply(bind));
    yield* apply({ type: "resume" });
    const second = {
      ...bind,
      ticketId: "T-2",
      taskId: NodeId.make("two"),
      childThreadId: ThreadId.make("two"),
    };
    yield* Effect.flip(apply(second));
    yield* apply({ type: "block", ticketId, issue: "Launch failed" });
    const bound = yield* apply(bind);
    expect(bound.tickets[0]?.issue).toBeUndefined();
    expect(yield* apply(bind)).toEqual(bound);
    yield* Effect.flip(apply({ ...progress, completed: [2] }));
    yield* apply({ ...progress, completed: [0] });
    yield* Effect.flip(apply(submit));
    yield* apply(progress);
    yield* Effect.flip(apply(verify));
    yield* apply(submit);
    yield* apply(verify);
    const running = yield* apply(second);
    const edited = yield* apply({ type: "spec", expectedVersion: 1, content: "Import CSV" });
    expect(edited.tickets).toEqual(running.tickets);
    expect(edited.messages.some((entry) => entry.text.includes(verify.evidence))).toBe(true);
    const child = { ...progress, ticketId: "T-2" };
    yield* Effect.flip(apply(child));
    yield* Effect.flip(apply({ ...child, specVersion: 2 }));
    const reconciled = yield* apply({
      type: "reconcile",
      specVersion: 2,
      tickets: [
        { ticketId, affected: true, reason: "Rows are CSV now" },
        { ticketId: "T-2", affected: false, reason: "Reads the same rows" },
      ],
    });
    expect(reconciled.tickets[0]).toMatchObject({
      status: "working",
      specVersion: 2,
      rework: { specVersion: 2, reason: "Rows are CSV now", review: true, sent: false },
    });
    expect(reconciled.tickets[0]?.submittedRunId).toBeUndefined();
    yield* Effect.flip(apply({ ...progress, specVersion: 2 }));
    const delivered = yield* apply({ type: "reworked", ticketId, specVersion: 2 });
    yield* Effect.flip(apply(submit));
    yield* Effect.flip(apply(progress));
    expect(yield* store.read(threadId)).toEqual(delivered);
    yield* apply({ ...progress, specVersion: 2 });
    yield* Effect.flip(apply(submit));
    yield* apply({ ...submit, specVersion: 2 });
    yield* Effect.flip(apply(verify));
    yield* Effect.flip(apply({ ...child, specVersion: 2 }));
    const verified = yield* apply({ ...verify, specVersion: 2 });
    expect(verified.tickets[0]?.rework).toBeUndefined();
    yield* apply(child);
  }).pipe(Effect.provide(database())),
);

it.effect("reconciles every task at once and reopens finished work below a changed one", () =>
  Effect.gen(function* () {
    const { apply, complete, launch, store } = yield* openBoard([
      plan,
      { ...plan, dependsOn: ["T-1"] },
      { ...plan, dependsOn: ["T-2"] },
      plan,
      plan,
      { ...plan, dependsOn: ["T-5"] },
      plan,
    ]);
    yield* complete("T-1");
    yield* complete("T-2");
    yield* complete("T-3");
    yield* launch("T-4");
    yield* apply({ type: "cancel", ticketId: "T-7" });
    yield* apply({ type: "spec", expectedVersion: 1, content: "Import CSV" });
    const before = yield* apply({ type: "spec", expectedVersion: 2, content: "Import TSV" });
    const answer = (id: string, affected: boolean): Answers[number] => ({
      ticketId: id,
      affected,
      reason: `Answer for ${id}`,
    });
    // T-5 and T-6 swap their dependency, which is a cycle until both edits are applied.
    const answers: Answers = [
      { ...answer("T-1", true), edit: { task: "Import TSV", checklist: ["Parse", "Check tabs"] } },
      answer("T-2", false),
      answer("T-3", false),
      answer("T-4", false),
      { ...answer("T-5", true), edit: { dependsOn: ["T-6"] } },
      { ...answer("T-6", true), edit: { dependsOn: [] } },
    ];
    const rest = answers.slice(1);
    const refused: readonly (readonly [number, Answers, string])[] = [
      [2, answers, "Spec v3 is current"],
      [3, rest, "Add T-1"],
      [3, [...answers, answer("T-4", true)], "List T-4 only once"],
      [3, [...answers, answer("T-7", false), answer("T-9", false)], "Leave out T-7, T-9"],
      [3, [{ ...answer("T-1", false), edit: { task: "Import" } }, ...rest], "Mark T-1 as affected"],
      [3, [{ ...answer("T-1", true), edit: { dependsOn: ["T-3"] } }, ...rest], "circular"],
      [3, [{ ...answer("T-1", true), edit: { scope: ["../other"] } }, ...rest], "../other"],
    ];
    for (const [specVersion, tickets, message] of refused) {
      const error = yield* Effect.flip(apply({ type: "reconcile", specVersion, tickets }));
      expect(error.message).toContain(message);
    }
    expect(yield* store.read(threadId)).toEqual(before);

    const reconcile = { type: "reconcile", specVersion: 3, tickets: answers } as const;
    const board = yield* apply(reconcile);
    expect(board.reconciliation).toBeUndefined();
    const [first, second, third, fourth, fifth, sixth, seventh] = board.tickets;
    expect(first).toMatchObject({
      status: "working",
      task: "Import TSV",
      checklist: [
        { text: "Parse", done: false },
        { text: "Check tabs", done: false },
      ],
      specVersion: 3,
      planVersion: 2,
      childThreadId: "child-T-1",
      rework: { specVersion: 3, reason: "Answer for T-1", review: true, sent: false },
    });
    for (const ticket of [second, third]) {
      expect(ticket).toMatchObject({ status: "working", specVersion: 3, rework: { review: true } });
      expect(ticket?.rework?.reason).toContain("T-1");
      expect(ticket?.verification).toBeUndefined();
      expect(ticket?.unaffectedReason).toBeUndefined();
    }
    expect(fourth).toMatchObject({
      status: "working",
      specVersion: 1,
      unaffectedAtSpecVersion: 3,
      unaffectedReason: "Answer for T-4",
    });
    expect(fifth).toMatchObject({ status: "queued", specVersion: 3, dependsOn: ["T-6"] });
    expect(sixth).toMatchObject({ status: "queued", specVersion: 3, dependsOn: [] });
    expect(fifth?.rework).toBeUndefined();
    expect(seventh).toEqual(before.tickets[6]);
    expect(board.messages.slice(-2)).toMatchObject([
      { ticketId: "T-5", from: "lead", text: "Answer for T-5" },
      { ticketId: "T-6", from: "lead", text: "Answer for T-6" },
    ]);
    const next = yield* apply({ type: "message", ticketId: "T-4", from: "human", text: "Go on" });
    expect(new Set(next.messages.map((message) => message.id)).size).toBe(next.messages.length);

    const runId = RunId.make("run-T-4");
    yield* apply({ ...progress, ticketId: "T-4" });
    yield* apply({ ...submit, ticketId: "T-4", runId });
    const settled = yield* apply({
      ...verify,
      ticketId: "T-4",
      specVersion: 3,
      verification: { ...verification, submittedRunId: runId },
    });
    expect(settled.tickets[3]).toMatchObject({ status: "verified", verifiedSpecVersion: 3 });
  }).pipe(Effect.provide(database())),
);

it.effect("edits and cancels tasks without losing a worker, a finished result or a retry", () =>
  Effect.gen(function* () {
    const { apply, complete, launch, store } = yield* openBoard([
      plan,
      { ...plan, dependsOn: ["T-1"] },
      plan,
      { ...plan, dependsOn: ["T-3"] },
    ]);
    yield* complete("T-1");
    yield* launch("T-2");
    yield* apply({ ...progress, ticketId: "T-2", completed: [0] });
    const depended = yield* Effect.flip(apply({ type: "cancel", ticketId: "T-3" }));
    expect(depended.message).toContain("T-4");
    yield* apply({ type: "cancel", ticketId: "T-4", planVersion: 1 });
    const renamed = yield* apply({ type: "edit", ticketId, edit: { title: "CSV importer" } });
    expect(renamed.tickets[0]).toMatchObject({
      status: "verified",
      title: "CSV importer",
      planVersion: 2,
    });

    const edit = (
      id: string,
      change: TicketEdit,
      planVersion?: number,
    ): TicketStore.TicketMutation => ({
      type: "edit",
      ticketId: id,
      edit: change,
      ...(planVersion !== undefined && { planVersion }),
    });
    const retries: readonly TicketStore.TicketMutation[] = [
      edit(ticketId, { title: "CSV importer", scope: [] }, 1),
      { type: "cancel", ticketId: "T-4", planVersion: 9 },
      {
        type: "reconcile",
        specVersion: 1,
        tickets: [{ ticketId, affected: true, reason: "Sent twice" }],
      },
    ];
    for (const action of retries) expect(yield* apply(action)).toEqual(renamed);
    const refused: readonly (readonly [TicketStore.TicketMutation, string])[] = [
      [edit(ticketId, { task: "Import CSV" }, 1), "Read it again"],
      [edit(ticketId, { mode: "design" }), "already started"],
      [edit(ticketId, { dependsOn: ["T-2"] }), "circular"],
      [edit("T-3", { dependsOn: ["T-3"] }), "itself"],
      [edit("T-3", { dependsOn: ["T-4"] }), "cancelled"],
      [edit("T-3", { dependsOn: ["T-9"] }), "not on this board"],
      [edit("T-4", { task: "Import CSV" }), "T-4 is cancelled"],
      [{ type: "create", ticket: { ...plan, dependsOn: ["T-4"] } }, "cancelled"],
      [{ type: "block", ticketId: "T-4", issue: "Stuck" }, "T-4 is cancelled"],
      [{ type: "cancel", ticketId: "T-2" }, "already started"],
    ];
    for (const [action, message] of refused) {
      expect((yield* Effect.flip(apply(action))).message).toContain(message);
    }
    expect(yield* store.read(threadId)).toEqual(renamed);

    const checklist = ["Check duplicates", "Parse"];
    const reordered = yield* apply(edit("T-2", { checklist }, 1));
    expect(reordered.tickets[1]).toMatchObject({
      status: "working",
      taskId: "task-T-2",
      childThreadId: "child-T-2",
      worktree: "/T-2",
      checklist: [
        { text: "Check duplicates", done: false },
        { text: "Parse", done: true },
      ],
      rework: { review: false, sent: false },
    });
    yield* apply({ type: "block", ticketId: "T-2", issue: "Needs a sample" });
    const blocked = yield* apply(edit("T-2", { task: "Import the sample" }));
    expect(blocked.tickets[1]).toMatchObject({ status: "blocked", issue: "Needs a sample" });
    const undelivered = yield* apply({ type: "reworked", ticketId: "T-2", specVersion: 1 });
    expect(undelivered.tickets[1]?.rework?.sent).toBe(false);

    const paths = ["./src\\import/**", "src/import", "docs"];
    const scoped = yield* apply(edit(ticketId, { scope: paths }));
    expect(scoped.tickets[0]).toMatchObject({
      status: "working",
      scope: ["src/import", "docs"],
      planVersion: 3,
      rework: { review: true, sent: false },
    });
    expect(scoped.tickets[0]?.verification).toBeUndefined();
    expect(yield* apply(edit(ticketId, { scope: ["docs", "src/import"] }))).toEqual(scoped);
  }).pipe(Effect.provide(database())),
);

it.effect("binds a child launched before a spec edit on the version it was given", () =>
  Effect.gen(function* () {
    const store = yield* TicketStore.TicketStore;
    const apply = (action: TicketStore.TicketMutation) => store.apply(threadId, action);
    const second = {
      ...bind,
      ticketId: "T-2",
      taskId: NodeId.make("two"),
      childThreadId: ThreadId.make("two"),
    };
    yield* store.start(start);
    yield* apply({ ...spec, tickets: [plan, plan] });
    const reviewBaseSha = "1".repeat(40);
    const prepare = { type: "prepare", ticketId, specVersion: 1, reviewBaseSha } as const;
    yield* apply(prepare);
    yield* apply({ ...prepare, reviewBaseSha: "2".repeat(40) });
    const edit = { title: "New title", reviewBaseSha: "3".repeat(40) };
    yield* apply({ type: "edit", ticketId, edit });
    yield* apply({ type: "prepare", ticketId: "T-2", specVersion: 1 });
    yield* apply({ type: "spec", expectedVersion: 1, content: "Import CSV" });
    yield* Effect.flip(apply({ type: "prepare", ticketId, specVersion: 2 }));
    yield* Effect.flip(apply({ ...bind, specVersion: 2 }));
    expect(yield* store.locate(bind.childThreadId)).toBeNull();
    yield* apply(bind);
    expect((yield* store.locate(bind.childThreadId))?.ticket).toMatchObject({
      dispatchedSpecVersion: 1,
      specVersion: 1,
    });
    yield* Effect.flip(apply(progress));
    yield* apply({
      type: "reconcile",
      specVersion: 2,
      tickets: [
        { ticketId, affected: true, reason: "Rows are CSV now" },
        { ticketId: "T-2", affected: true, reason: "Rows are CSV now" },
      ],
    });
    yield* apply({ type: "reworked", ticketId, specVersion: 2 });
    yield* Effect.flip(apply(progress));
    yield* apply({ ...progress, specVersion: 2 });
    expect((yield* store.locate(bind.childThreadId))?.ticket?.reviewBaseSha).toBe(reviewBaseSha);

    yield* Effect.flip(apply(second));
    expect(yield* store.locate(second.childThreadId)).toBeNull();
    yield* apply({ ...second, specVersion: 2 });
    const late = (yield* store.locate(second.childThreadId))?.ticket;
    expect(late).toMatchObject({ dispatchedSpecVersion: 1, specVersion: 2 });
    expect(late?.rework).toBeUndefined();
    yield* Effect.flip(apply({ ...progress, ticketId: "T-2" }));
    yield* apply({ ...progress, ticketId: "T-2", specVersion: 2 });
  }).pipe(Effect.provide(database())),
);

it.effect("reopens a submitted ticket when the human steers during review", () =>
  Effect.gen(function* () {
    const store = yield* TicketStore.TicketStore;
    const apply = (action: TicketStore.TicketMutation) => store.apply(threadId, action);
    yield* store.start(start);
    yield* apply(spec);
    yield* apply(bind);
    yield* apply(progress);
    yield* apply(submit);
    const steer = {
      type: "message",
      ticketId,
      from: "human",
      text: "Recheck with a larger file",
    } as const;
    const steered = yield* apply(steer);
    const ticket = steered.tickets[0];
    expect(ticket?.status).toBe("working");
    expect(ticket?.summary).toBeUndefined();
    expect(ticket?.submittedRunId).toBeUndefined();
    expect(ticket?.submittedAt).toBeUndefined();
    expect(ticket?.checklist.every((item) => !item.done)).toBe(true);
    yield* Effect.flip(apply(verify));
    yield* Effect.flip(apply(submit));
    yield* apply(progress);
    yield* Effect.flip(apply(verify));
    const runId = RunId.make("recheck");
    yield* apply({ ...submit, runId });
    yield* Effect.flip(apply(verify));
    const fresh = { ...verify, verification: { ...verification, submittedRunId: runId } };
    expect((yield* apply(fresh)).tickets[0]?.submittedRunId).toBe(runId);

    // Steering reaches the child, but not the changed brief, so that stays to be delivered.
    const edited = yield* apply({ type: "edit", ticketId, edit: { task: "Import large files" } });
    const rework = edited.tickets[0]?.rework;
    expect(rework).toMatchObject({ review: true, sent: false });
    yield* apply({ type: "recover", ticketId, issue: "The run stopped" });
    const resumed = yield* apply(steer);
    expect(resumed.tickets[0]).toMatchObject({ status: "working", rework });
  }).pipe(Effect.provide(database())),
);

it.effect("verifies a reviewed task only on a pass for this submission, commit and spec", () =>
  Effect.gen(function* () {
    const { apply, launch } = yield* openBoard([plan]);
    yield* launch(ticketId);
    yield* apply(progress);
    yield* apply(submit);
    const review = {
      threadId: ThreadId.make("reviewer"),
      taskId: NodeId.make("review"),
      submittedRunId: submit.runId,
      headSha: verification.headSha,
      specVersion: 1,
      requestedAt: verification.verifiedAt,
    };
    const older = RunId.make("older");
    const pass = { ...review, verdict: "pass" } as const;
    const withReview = (value: typeof review) =>
      apply({ ...verify, verification: { ...verification, review: value } });
    yield* apply({ type: "reviewer", reviewer: {} });
    yield* Effect.flip(apply(verify));
    yield* Effect.flip(withReview(pass));
    yield* Effect.flip(
      apply({ type: "review", ticketId, review: { ...review, submittedRunId: older } }),
    );
    yield* apply({ type: "review", ticketId, review });
    yield* Effect.flip(apply(verify));
    yield* Effect.flip(withReview(pass));
    // Off, the Lead can't repeat an unfinished review, so only requested changes still count.
    const off = { type: "reviewer", reviewer: null } as const;
    expect((yield* apply(off)).tickets[0]?.review).toBeUndefined();
    yield* apply({ type: "reviewer", reviewer: {} });
    const changes = { ...review, verdict: "changes_requested" } as const;
    yield* apply({ type: "review", ticketId, review: changes });
    expect((yield* apply(off)).tickets[0]?.review).toEqual(changes);
    yield* Effect.flip(apply(verify));
    yield* apply({ type: "review", ticketId, review: pass });
    yield* Effect.flip(
      apply({ ...verify, verification: { ...verification, headSha: "other", review: pass } }),
    );
    const refused = [
      review,
      changes,
      { ...pass, submittedRunId: older },
      { ...pass, headSha: "other" },
      { ...pass, threadId: ThreadId.make("unrelated") },
      { ...pass, specVersion: 2 },
    ];
    for (const value of refused) yield* Effect.flip(withReview(value));
    const verified = yield* withReview(pass);
    expect(verified.tickets[0]).toMatchObject({
      status: "verified",
      review: pass,
      verification: { review: pass },
    });
  }).pipe(Effect.provide(database())),
);

it.effect("requires human intervention after two failed fix rounds", () =>
  Effect.gen(function* () {
    const store = yield* TicketStore.TicketStore;
    const apply = (action: TicketStore.TicketMutation) => store.apply(threadId, action);
    yield* store.start(start);
    yield* apply(spec);
    yield* apply(bind);
    const question = yield* apply({
      type: "message",
      ticketId,
      from: "child",
      text: "Skip blank rows?",
    });
    expect(question.tickets[0]?.status).toBe("talking_to_lead");
    yield* apply({ type: "message", ticketId, from: "lead", text: "Yes" });
    const fix = { type: "fix", ticketId, message: "Check duplicate rows again" } as const;
    for (let round = 1; round <= 3; round++) {
      yield* apply(progress);
      yield* apply(submit);
      const result = yield* apply(fix);
      expect(result.tickets[0]).toMatchObject({
        fixes: Math.min(round, 2),
        status: round === 3 ? "blocked" : "working",
      });
    }
    yield* Effect.flip(apply(progress));
    yield* Effect.flip(apply(fix));
    const steered = yield* apply({
      type: "message",
      ticketId,
      from: "human",
      text: "Use the revised file",
    });
    expect(steered.tickets[0]?.status).toBe("working");
  }).pipe(Effect.provide(database())),
);
