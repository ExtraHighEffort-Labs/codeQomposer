import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  type TicketPlan,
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
const verify = { type: "verify", ticketId, evidence: "Checked rows", specVersion: 1 } as const;

const database = (filename = ":memory:") =>
  TicketStore.layer.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename })));

it.effect("keeps recent messages in order and refuses to overwrite an unreadable board", () =>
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
    yield* sql`UPDATE cq_ticket_threads SET board_json = 'invalid' WHERE thread_id = ${threadId}`;
    yield* Effect.flip(store.locate(bind.childThreadId));
    yield* Effect.flip(store.start(start));
    yield* Effect.flip(store.apply(threadId, progress));
    expect(
      yield* sql`SELECT board_json FROM cq_ticket_threads WHERE thread_id = ${threadId}`,
    ).toEqual([{ board_json: "invalid" }]);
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
    expect((yield* store.read(threadId))?.tickets[0]?.submittedRunId).toBe(submit.runId);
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
    yield* apply(second);
    const edited = yield* apply({ type: "spec", expectedVersion: 1, content: "Import CSV" });
    expect(edited.tickets[0]?.status).toBe("working");
    expect(edited.messages.some((entry) => entry.text.includes(verify.evidence))).toBe(true);
    expect(edited.tickets[0]?.submittedRunId).toBeUndefined();
    yield* Effect.flip(apply(submit));
    yield* Effect.flip(apply(progress));
    expect(yield* store.read(threadId)).toEqual(edited);
    yield* apply({ ...progress, specVersion: 2 });
    yield* Effect.flip(apply(submit));
    yield* apply({ ...submit, specVersion: 2 });
    yield* Effect.flip(apply(verify));
    yield* Effect.flip(apply({ ...progress, specVersion: 2, ticketId: "T-2" }));
    yield* apply({ ...verify, specVersion: 2 });
    yield* apply({ ...progress, specVersion: 2, ticketId: "T-2" });
  }).pipe(Effect.provide(database())),
);

it.effect("requires the updated spec before binding a child launched on an earlier version", () =>
  Effect.gen(function* () {
    const store = yield* TicketStore.TicketStore;
    yield* store.start(start);
    yield* store.apply(threadId, spec);
    yield* store.apply(threadId, { type: "prepare", ticketId, specVersion: 1 });
    yield* store.apply(threadId, { type: "spec", expectedVersion: 1, content: "Import CSV" });
    yield* Effect.flip(store.apply(threadId, bind));
    expect(yield* store.locate(bind.childThreadId)).toBeNull();
    yield* store.apply(threadId, { ...bind, specVersion: 2 });
    expect((yield* store.locate(bind.childThreadId))?.ticket).toMatchObject({
      dispatchedSpecVersion: 1,
      specVersion: 2,
    });
    yield* Effect.flip(store.apply(threadId, progress));
    yield* store.apply(threadId, { ...progress, specVersion: 2 });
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
    const steered = yield* apply({
      type: "message",
      ticketId,
      from: "human",
      text: "Recheck with a larger file",
    });
    const ticket = steered.tickets[0];
    expect(ticket?.status).toBe("working");
    expect(ticket?.summary).toBeUndefined();
    expect(ticket?.submittedRunId).toBeUndefined();
    expect(ticket?.checklist.every((item) => !item.done)).toBe(true);
    yield* Effect.flip(apply(verify));
    yield* Effect.flip(apply(submit));
    yield* apply(progress);
    yield* Effect.flip(apply(verify));
    const runId = RunId.make("recheck");
    yield* apply({ ...submit, runId });
    expect((yield* apply(verify)).tickets[0]?.submittedRunId).toBe(runId);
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
