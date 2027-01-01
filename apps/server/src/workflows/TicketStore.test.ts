import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TICKET_LIMIT,
  type TicketEdit,
  type TicketPlan,
  type TicketReviewer,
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
    expect(yield* store.start(start)).toEqual(saved);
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

it.effect(
  "keeps one shared Swarm per project through concurrent starts, a restart and a move",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "cq-shared-" });
      const filename = path.join(home, "state.sqlite");
      const { projectId } = start;
      const lead = ThreadId.make("lead-dev");
      const product = ThreadId.make("product");
      yield* Effect.gen(function* () {
        const store = yield* TicketStore.TicketStore;
        const attempts = yield* Effect.forEach(
          [threadId, product],
          (id) => store.start({ ...start, threadId: id, autoDispatch: false }).pipe(Effect.result),
          { concurrency: 2 },
        );
        expect(attempts.filter(({ _tag }) => _tag === "Success")).toHaveLength(1);
        const first = (yield* store.shared(projectId))!.threadId;
        expect(yield* store.editable(projectId, lead)).toBeNull();
        // A grant needs the shared board, and another project never sees it.
        yield* store.specAccess(first, lead, true);
        yield* store.specAccess(first, ThreadId.make("reviewer"), true);
        expect((yield* store.editable(projectId, lead))?.threadId).toBe(first);
        expect(yield* store.editable(ProjectId.make("other"), lead)).toBeNull();
        const written = yield* store.apply(first, {
          ...spec,
          artifactId: "artifact",
          artifactVersion: 1,
        });
        yield* Effect.flip(store.transfer(first, lead, written.revision - 1));
        const moved = yield* store.transfer(first, lead, written.revision);
        expect(moved).toMatchObject({
          threadId: lead,
          paused: true,
          spec: { version: 1, content: "Import" },
          specWriters: ["reviewer"],
        });
        expect(moved.spec?.artifactId).toBeUndefined();
        expect(yield* store.read(first)).toBeNull();
        yield* store.apply(lead, { type: "resume" });
        const bound = yield* store.apply(lead, bind);
        yield* Effect.flip(store.transfer(lead, first, bound.revision));
        // A replay in the chat that gave its Swarm away starts nothing, even over a closed Lead.
        yield* Effect.flip(store.start({ ...start, threadId: first, replaces: lead }));
        expect(yield* store.read(first)).toBeNull();
      }).pipe(Effect.provide(database(filename)), Effect.scoped);

      const store = Context.get(yield* Layer.build(database(filename)), TicketStore.TicketStore);
      expect((yield* store.shared(projectId))?.threadId).toBe(lead);
      expect((yield* store.locate(bind.childThreadId))?.state.threadId).toBe(lead);
      const again = { ...start, threadId: product, runId: RunId.make("again") };
      yield* Effect.flip(store.start(again));
      // The Lead's chat closed, so a new Swarm takes over and the old one is kept with its access off.
      yield* store.start({ ...again, replaces: lead });
      const listed = yield* Stream.runHead(store.boards(projectId));
      expect(listed).toMatchObject({ value: { chosen: product, boards: [{}, {}] } });
      expect(yield* store.editable(projectId, ThreadId.make("reviewer"))).toBeNull();
      yield* Effect.flip(
        store
          .share(projectId, lead, lead)
          .pipe(Effect.andThen(store.share(projectId, product, product))),
      );
      yield* Effect.flip(store.share(ProjectId.make("other"), lead, null));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "shows boards from before sharing without letting one, or a damaged choice, block chats",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* TicketStore.TicketStore;
      yield* store.start(start);
      const legacy = yield* store.apply(threadId, spec);
      yield* sql`DELETE FROM cq_ticket_projects`;
      expect(yield* store.shared(start.projectId)).toEqual(legacy);
      expect(yield* store.activeShared(start.projectId)).toBeNull();
      const next = ThreadId.make("next");
      const lead = ThreadId.make("lead-dev");
      yield* store.start({ ...start, threadId: next });
      expect((yield* store.shared(start.projectId))?.threadId).toBe(next);
      expect(yield* store.read(threadId)).toEqual(legacy);
      yield* sql`UPDATE cq_ticket_threads SET board_json = 'invalid' WHERE thread_id = ${next}`;
      const listed = yield* store.listBoards(start.projectId);
      expect(listed).toEqual({ chosen: next, boards: [legacy] });
      expect(TicketStore.pickShared(listed)).toEqual(legacy);
      expect(TicketStore.pickShared(listed, new Map([[threadId, "closed"]]))).toBeNull();
      expect(yield* store.activeShared(start.projectId)).toBeNull();
      expect(yield* store.editable(start.projectId, lead)).toBeNull();
      yield* Effect.flip(store.read(next));
      yield* Effect.flip(store.start({ ...start, threadId: next }));
      yield* store.start({ ...start, threadId: lead });
      expect((yield* store.activeShared(start.projectId))?.threadId).toBe(lead);
      // A closed choice stays shown until its chat is gone.
      const boards = yield* store.listBoards(start.projectId);
      const shown = (state: "closed" | "gone") =>
        TicketStore.pickShared(
          boards,
          new Map([
            [lead, state],
            [threadId, "live"],
          ]),
        )?.threadId;
      expect([shown("closed"), shown("gone")]).toEqual([lead, threadId]);
    }).pipe(Effect.provide(database())),
);

it.effect("undoes a Swarm whose turn never started and keeps everything else", () =>
  Effect.gen(function* () {
    const { complete, store } = yield* openBoard([plan]);
    const { projectId } = start;
    const undo = (runId: RunId) => store.abandon({ threadId, runId });
    yield* undo(start.runId);
    expect((yield* store.read(threadId))?.spec).not.toBeNull();
    yield* complete(ticketId);
    const finished = (yield* store.read(threadId))!;

    const next = { ...start, runId: RunId.make("next") };
    const fresh = yield* store.start(next);
    yield* undo(RunId.make("another"));
    expect(yield* store.read(threadId)).toEqual(fresh);
    yield* undo(next.runId);
    // The revision still moves forward, so an open client takes the earlier board back.
    expect(yield* store.read(threadId)).toEqual({ ...finished, revision: fresh.revision + 1 });
    expect((yield* store.locate(ThreadId.make(`child-${ticketId}`)))?.ticket?.id).toBe(ticketId);
    expect((yield* store.start(next)).previousTicketNumber).toBe(1);

    const first = { ...start, threadId: ThreadId.make("first"), projectId: ProjectId.make("p2") };
    yield* store.start(first);
    yield* store.abandon(first);
    expect(yield* store.read(first.threadId)).toBeNull();
    expect((yield* store.listBoards(first.projectId)).chosen).toBeNull();
    expect((yield* store.listBoards(projectId)).chosen).toBe(threadId);
    expect((yield* store.start(first)).runId).toBe(first.runId);
  }).pipe(Effect.provide(database())),
);

it.effect("gives a new Swarm the team's reviewer unless a person chose otherwise", () =>
  Effect.gen(function* () {
    const store = yield* TicketStore.TicketStore;
    const reviewers = { roleIds: ["auditor", "critic"], standing: { roleId: "auditor" } };
    let count = 0;
    /** Finishes the chat's Swarm, then starts its next one. */
    const next = Effect.fn("test.next")(function* (team?: TicketStore.TeamReviewers) {
      count += 1;
      if (count > 1) {
        yield* store.apply(threadId, spec);
        yield* store.apply(threadId, { type: "cancel", ticketId: `T-${count - 1}` });
      }
      const runId = RunId.make(`swarm-${count}`);
      return yield* store.start({ ...start, runId, ...(team && { reviewers: team }) });
    });
    const choose = (reviewer: TicketReviewer | null) =>
      store.apply(threadId, { type: "reviewer", reviewer });

    expect((yield* next()).reviewer).toBeUndefined();
    const defaulted = yield* next(reviewers);
    expect(defaulted.reviewer).toEqual({ roleId: "auditor" });
    expect(defaulted.reviewerChosen).toBeUndefined();
    // An open board keeps what it has, so joining it never changes the reviewer.
    const joined = { ...start, runId: RunId.make("joined"), reviewers: { roleIds: [] } };
    expect((yield* store.start(joined)).reviewer).toEqual({ roleId: "auditor" });
    // Its agent can't review now. Nobody chose it, so the Swarm goes on without it.
    expect((yield* next({ roleIds: ["auditor"] })).reviewer).toBeUndefined();

    yield* next(reviewers);
    // Also before the spec, while the Lead is still planning.
    expect((yield* choose(null)).reviewer).toBeUndefined();
    expect((yield* next(reviewers)).reviewer).toBeUndefined();
    const target = { providerInstanceId: ProviderInstanceId.make("codex"), model: "other" };
    const choices: readonly TicketReviewer[] = [{ roleId: "critic", target }, { target }, {}];
    for (const reviewer of choices) {
      yield* choose(reviewer);
      expect((yield* next(reviewers)).reviewer).toEqual(reviewer);
    }
    yield* choose({ roleId: "critic" });
    expect((yield* next()).reviewer).toEqual({ roleId: "critic" });
    const left = yield* next({ ...reviewers, roleIds: ["auditor"] });
    expect(left.reviewer).toEqual({ roleId: "auditor" });
    // With Team off or nobody else to review, a chosen review stays required and blocks.
    const orphaned = yield* next({ roleIds: [] });
    expect(orphaned).toMatchObject({ reviewer: { roleId: "auditor" }, reviewerChosen: true });
  }).pipe(Effect.provide(database())),
);

it.effect("starts a fresh board for each new Swarm in a chat and keeps earlier work apart", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { apply, complete, store } = yield* openBoard([plan]);
    const second = { ...start, runId: RunId.make("second"), autoDispatch: false };
    // A Swarm message sent while the board is open continues it, even if its start is replayed later.
    const during = { ...start, runId: RunId.make("during") };
    expect((yield* store.start(during)).runId).toBe(start.runId);
    yield* apply({ type: "reviewer", reviewer: {} });
    yield* apply({ type: "reviewer", reviewer: null });
    yield* store.specAccess(threadId, ThreadId.make("writer"), true);
    yield* complete(ticketId);
    const records = (yield* store.read(threadId))!.tickets;
    yield* store.saveWalkthrough(walkthrough(ticketId), records);
    const first = yield* apply({ type: "reviewer", reviewer: {} });
    expect(yield* store.start(during)).toEqual(first);
    expect(yield* store.start(start)).toEqual(first);

    const fresh = yield* store.start(second);
    expect(fresh).toMatchObject({
      runId: second.runId,
      previousSpecVersion: 1,
      previousTicketNumber: 1,
      paused: true,
      spec: null,
      tickets: [],
      messages: [],
      reviewer: {},
      revision: first.revision + 1,
    });
    expect(fresh.walkthroughs).toBeUndefined();
    expect(yield* store.editable(start.projectId, ThreadId.make("writer"))).toBeNull();
    expect(yield* store.spec(threadId, 1)).toBe(spec.content);
    expect(yield* store.messages(threadId)).toEqual([]);
    expect(yield* store.start(second)).toEqual(fresh);
    expect(yield* store.start(start)).toEqual(fresh);
    const [kept] = yield* sql<{ replaced_json: string }>`
      SELECT replaced_json FROM cq_ticket_runs WHERE replaced_json IS NOT NULL
    `;
    expect(JSON.parse(kept!.replaced_json)).toEqual(first);

    yield* Effect.flip(store.apply(threadId, { ...spec, content: "Late" }, first.revision));
    yield* Effect.flip(apply({ type: "spec", expectedVersion: 1, content: "Late" }));
    const lost = { ...plan, dependsOn: [ticketId] };
    const refused = yield* Effect.flip(apply({ ...spec, content: "Export", tickets: [lost] }));
    expect(refused.message).toContain("start at T-2");
    const written = yield* apply({ ...spec, content: "Export" });
    expect(written).toMatchObject({
      spec: { version: 2 },
      tickets: [{ id: "T-2", specVersion: 2 }],
    });
    yield* apply({ type: "resume" });

    const next = { ticketId: "T-2" };
    yield* Effect.flip(apply({ type: "edit", ticketId, planVersion: 1, edit: { title: "Late" } }));
    yield* Effect.flip(apply({ type: "cancel", ticketId, planVersion: 1 }));
    yield* Effect.flip(apply({ type: "message", ticketId, from: "human", text: "Late" }));

    // The former worker keeps its thread but has no part in the new board.
    const former = ThreadId.make(`child-${ticketId}`);
    expect((yield* store.locate(former))?.ticket).toBeUndefined();
    expect(yield* store.read(former)).toBeNull();
    yield* Effect.flip(store.start({ ...second, threadId: former }));
    const old = { taskId: NodeId.make(`task-${ticketId}`), childThreadId: former };
    yield* Effect.flip(apply({ ...bind, ...next, ...old, specVersion: 2 }));
    const child = { taskId: NodeId.make("task-again"), childThreadId: ThreadId.make("again") };
    yield* Effect.flip(apply({ ...bind, ...next, ...child }));
    yield* apply({ ...bind, ...next, ...child, specVersion: 2 });
    yield* Effect.flip(apply({ ...progress, ...next }));
    yield* apply({ ...progress, ...next, specVersion: 2 });
    yield* Effect.flip(apply({ ...submit, ...next }));
    yield* apply({ ...submit, ...next, specVersion: 2, runId: RunId.make("export-run") });
    yield* Effect.flip(apply({ ...verify, ...next }));
    yield* Effect.flip(apply({ ...verify, ...next, specVersion: 2 }));
    yield* Effect.flip(store.saveWalkthrough(walkthrough(ticketId), records));
    const current = yield* store.read(threadId);
    expect(current?.tickets[0]).toMatchObject({ ...child, status: "reviewing" });
    expect(yield* store.messages(threadId)).toEqual(current?.messages);

    yield* apply({ type: "reviewer", reviewer: null });
    yield* apply({
      ...verify,
      ...next,
      specVersion: 2,
      verification: { ...verification, submittedRunId: RunId.make("export-run") },
    });
    const third = yield* store.start({ ...start, runId: RunId.make("third") });
    expect(third).toMatchObject({
      previousSpecVersion: 2,
      previousTicketNumber: 2,
      paused: false,
      tickets: [],
    });
    expect(yield* apply(spec)).toMatchObject({ spec: { version: 3 }, tickets: [{ id: "T-3" }] });
    const more = yield* apply({ type: "create", ticket: { ...plan, dependsOn: ["T-3"] } });
    expect(more.tickets.map(({ id }) => id)).toEqual(["T-3", "T-4"]);
    expect(yield* store.spec(threadId, 2)).toBe("Export");
    // Work this chat led before stays with it, so the board cannot move and reuse its versions.
    const latest = (yield* store.read(threadId))!;
    yield* Effect.flip(store.transfer(threadId, ThreadId.make("other"), latest.revision));
  }).pipe(Effect.provide(database())),
);

it.effect("pauses a board only before its spec, and only a person's resume lifts it", () =>
  Effect.gen(function* () {
    const store = yield* TicketStore.TicketStore;
    const hold = { type: "hold", runId: start.runId } as const;
    const open = yield* store.start(start);
    yield* Effect.flip(store.apply(threadId, { ...hold, runId: RunId.make("previous") }));
    expect(yield* store.read(threadId)).toEqual(open);
    const held = yield* store.apply(threadId, hold);
    expect(held).toMatchObject({
      runId: start.runId,
      autoDispatch: false,
      paused: true,
      spec: null,
    });
    expect(held.revision).toBe(open.revision + 1);
    expect(yield* store.apply(threadId, hold)).toEqual(held);
    expect(yield* store.start({ ...start, runId: RunId.make("again") })).toEqual(held);
    yield* store.apply(threadId, spec);
    yield* Effect.flip(store.apply(threadId, { type: "prepare", ticketId, specVersion: 1 }));
    const resumed = yield* store.apply(threadId, { type: "resume" });
    expect(yield* store.apply(threadId, hold)).toEqual(resumed);
    expect((yield* store.activeShared(start.projectId))?.threadId).toBe(threadId);
  }).pipe(Effect.provide(database())),
);

it.effect("pages only the current Swarm's messages after an earlier one filled its archive", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { apply, complete, store } = yield* openBoard([plan, plan]);
    const say = (id: string, count: number) =>
      Effect.forEach(Array.from({ length: count }), (_, i) =>
        apply({ type: "message", ticketId: id, from: "lead", text: `Row ${i}` }),
      );
    yield* apply({
      ...bind,
      ticketId: "T-2",
      taskId: NodeId.make("task-T-2"),
      childThreadId: ThreadId.make("child-T-2"),
      worktree: "/T-2",
    });
    yield* say("T-2", 205);
    yield* complete("T-1");
    yield* complete("T-2");
    const archived = sql<{ sequence: number }>`
      SELECT sequence FROM cq_ticket_history WHERE kind = 'message' ORDER BY sequence
    `;
    const before = yield* archived;
    yield* store.start({ ...start, runId: RunId.make("second") });
    expect(yield* archived).toEqual(before);
    // The limit counts one Swarm's tasks, whatever number they start at.
    yield* apply({ ...spec, tickets: Array.from({ length: TICKET_LIMIT }, () => plan) });
    yield* Effect.flip(apply({ type: "create", ticket: plan }));
    yield* apply({
      ...bind,
      ticketId: "T-3",
      specVersion: 2,
      taskId: NodeId.make("task-again"),
      childThreadId: ThreadId.make("again"),
    });
    yield* say("T-3", 203);
    const history = yield* store.messages(threadId);
    expect(history.map(({ text }) => text)).toEqual(
      Array.from({ length: 203 }, (_, i) => `Row ${i}`),
    );
    expect(new Set(history.map(({ id }) => id)).size).toBe(203);
    expect(yield* archived).toHaveLength(before.length + 3);
  }).pipe(Effect.provide(database())),
);

it.effect("keeps a finished board while another chat's Swarm is open", () =>
  Effect.gen(function* () {
    const { apply, store } = yield* openBoard([plan]);
    const finished = yield* apply({ type: "cancel", ticketId });
    const other = ThreadId.make("other");
    const open = yield* store.start({ ...start, threadId: other });
    const second = { ...start, runId: RunId.make("second") };
    yield* Effect.flip(store.start(second));
    // A replay of the finished Swarm's own start neither fails nor takes the project back.
    expect(yield* store.start(start)).toEqual(finished);
    expect((yield* store.activeShared(start.projectId))?.threadId).toBe(other);
    expect(yield* store.read(threadId)).toEqual(finished);
    const attempts = yield* Effect.forEach(
      ["second", "third"],
      (id) => store.start({ ...second, runId: RunId.make(id), replaces: other }),
      { concurrency: "unbounded" },
    );
    expect(attempts[0]).toEqual(attempts[1]);
    expect((yield* store.activeShared(start.projectId))?.threadId).toBe(threadId);
    expect(yield* store.read(other)).toEqual(open);
  }).pipe(Effect.provide(database())),
);

it.effect("replaces old and task-free boards without a stale run taking over later", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* TicketStore.TicketStore;
    const run = (id: string) => ({ ...start, runId: RunId.make(id) });
    const note = { type: "spec", expectedVersion: 0, content: "Notes" } as const;
    yield* store.start(start);
    yield* store.apply(threadId, note);
    // A board from before runs were recorded.
    yield* sql`DELETE FROM cq_ticket_runs`;
    const second = yield* store.start(run("second"));
    expect(second.previousSpecVersion).toBe(1);
    expect(second.previousTicketNumber).toBeUndefined();
    expect(yield* store.start(start)).toEqual(second);
    const finished = yield* store.apply(threadId, note);
    expect(yield* store.start(start)).toEqual(finished);
    yield* store.start(run("third"));
    expect((yield* store.apply(threadId, spec)).tickets[0]?.id).toBe("T-1");
    yield* store.apply(threadId, { type: "cancel", ticketId });

    // Numbers have no practical end, so a long-lived chat never gets a board it can't write to.
    yield* sql`
      UPDATE cq_ticket_threads SET board_json = json_set(board_json, '$.previousTicketNumber', 9998)
    `;
    const fourth = yield* store.start(run("fourth"));
    expect(fourth.previousTicketNumber).toBe(9999);
    expect((yield* store.apply(threadId, spec)).tickets[0]?.id).toBe("T-10000");
  }).pipe(Effect.provide(database())),
);

it.effect("closes a Swarm for good, also before its spec, and numbers the next one after it", () =>
  Effect.gen(function* () {
    const { apply, complete, launch, store } = yield* openBoard([plan]);
    yield* complete(ticketId);
    const run = (id: string) => ({ ...start, runId: RunId.make(id) });
    const close = (id: string) => apply({ type: "close", runId: RunId.make(id) });
    yield* store.start(run("second"));
    yield* Effect.flip(close("first"));
    const unwritten = yield* close("second");
    expect(unwritten).toMatchObject({ spec: null, previousSpecVersion: 1 });
    expect(unwritten.closedAt).toBeDefined();
    expect(yield* close("second")).toEqual(unwritten);
    // Neither a late first spec nor a replayed run brings it back.
    yield* Effect.flip(apply(spec));
    expect(yield* store.start(run("second"))).toEqual(unwritten);

    const third = yield* store.start(run("third"));
    expect(third).toMatchObject({ previousSpecVersion: 1, previousTicketNumber: 1, spec: null });
    expect(third.closedAt).toBeUndefined();
    // The first Swarm's worker still resolves, instead of making the board look damaged.
    const worker = yield* store.locate(ThreadId.make(`child-${ticketId}`));
    expect(worker?.state.runId).toBe("third");
    const dependent = { ...plan, dependsOn: ["T-2"] };
    const written = yield* apply({ ...spec, content: "Export", tickets: [plan, dependent] });
    expect(written.spec?.version).toBe(2);
    const writer = ThreadId.make("writer");
    yield* store.specAccess(threadId, writer, true);
    yield* apply({
      ...bind,
      ticketId: "T-2",
      specVersion: 2,
      taskId: NodeId.make("task-T-2"),
      childThreadId: ThreadId.make("child-T-2"),
    });
    yield* apply({ type: "block", ticketId: "T-2", issue: "Choose a format" });
    yield* apply({ type: "spec", expectedVersion: 2, content: "Export as CSV" });

    const closed = yield* close("third");
    expect(closed.tickets.map(({ id, status, issue }) => [id, status, issue])).toEqual([
      ["T-2", "cancelled", undefined],
      ["T-3", "cancelled", undefined],
    ]);
    expect(closed.tickets[0]?.childThreadId).toBe("child-T-2");
    expect(closed.reconciliation).toBeUndefined();
    expect(yield* store.editable(start.projectId, writer)).toBeNull();
    const steer = { type: "message", ticketId: "T-2", from: "human", text: "Go on" } as const;
    yield* Effect.flip(apply(steer));
    yield* Effect.flip(launch("T-3"));
    expect(yield* store.read(threadId)).toEqual(closed);
    // The project is free at once, for another chat too.
    yield* store.start({ ...run("other"), threadId: ThreadId.make("other") });
  }).pipe(Effect.provide(database())),
);

it.effect("keeps a Lead without a spec from working beside the Swarm that took its place", () =>
  Effect.gen(function* () {
    const { apply, store } = yield* openBoard([plan]);
    yield* apply({ type: "cancel", ticketId });
    const second = { ...start, runId: RunId.make("second") };
    const waiting = yield* store.start(second);
    const other = ThreadId.make("other");
    const chosen = store.activeShared(start.projectId).pipe(Effect.map((board) => board?.threadId));
    yield* store.start({ ...start, threadId: other, replaces: threadId });
    yield* store.apply(other, spec);

    // Neither an answer, a replayed run nor a new request brings the replaced board back.
    const refused = yield* Effect.flip(apply(spec));
    expect(refused.message).toContain("already has a Swarm in progress");
    yield* Effect.flip(store.start(second));
    const third = { ...start, runId: RunId.make("third") };
    yield* Effect.flip(store.start(third));
    expect(yield* store.read(threadId)).toEqual(waiting);
    expect(yield* chosen).toBe(other);

    // Once the other Swarm ends, the waiting board takes the project with its first spec.
    yield* store.apply(other, { type: "cancel", ticketId });
    const written = yield* apply(spec);
    expect(written.spec?.version).toBe(2);
    expect(yield* chosen).toBe(threadId);
    expect(yield* store.start(third)).toEqual(written);
    yield* Effect.flip(store.start({ ...third, threadId: other }));
  }).pipe(Effect.provide(database())),
);
