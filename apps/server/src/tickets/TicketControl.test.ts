import { assert, expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type TicketPlan,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ReviewService from "../review/ReviewService.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import { makeTicketControl } from "./TicketControl.ts";
import { ticketDiff } from "./TicketDiff.ts";

const threadId = ThreadId.make("lead");
const projectId = ProjectId.make("project");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
const ticketId = "T-1";
const ticket: TicketPlan = {
  title: "Parser",
  task: "Parse dates",
  checklist: ["Check leap years"],
  isolation: "shared",
};

const base = McpToolkitSupport.makeMcpTestBaseLayer({
  name: "ticket-control",
  adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
    McpToolkitSupport.makeScriptedProviderAdapter({
      ...modelSelection,
      driver: ProviderDriverKind.make("codex"),
      cwd: "/acme",
      capabilities: CodexProviderCapabilities,
      turns: [],
    }),
  ]),
});
const layer = Layer.merge(
  TicketStore.layer,
  ReviewService.layer.pipe(Layer.provide(KnownWorkspaces.layer)),
).pipe(Layer.provideMerge(base));

const setup = Effect.fn("test.setup")(function* () {
  const projects = yield* ProjectStoreV2;
  const orchestrator = yield* OrchestratorV2;
  const threads = yield* ThreadManagementService;
  const store = yield* TicketStore.TicketStore;
  const control = yield* makeTicketControl;
  const now = "2026-12-25T00:00:00.000Z";
  const eventFields = {
    aggregateKind: "project" as const,
    aggregateId: projectId,
    sequence: 1,
    eventId: EventId.make("create-project"),
    occurredAt: now,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
  };
  yield* projects.apply({
    ...eventFields,
    type: "project.created",
    payload: {
      projectId,
      title: "Dates",
      workspaceRoot: "/acme",
      defaultModelSelection: null,
      scripts: [],
      createdAt: now,
      updatedAt: now,
    },
  });
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId,
    title: "Dates",
    modelSelection,
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("start"),
    threadId,
    messageId: MessageId.make("request"),
    text: "Read dates",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const run = (yield* threads.getThreadRecords(threadId, ["runs"])).runs[0]!;
  yield* store.start({ threadId, projectId, runId: run.id, autoDispatch: false });
  yield* store.apply(threadId, {
    type: "spec",
    expectedVersion: 0,
    content: "Read dates",
    tickets: [ticket, { ...ticket, title: "Tests", isolation: "worktree" }],
  });
  const bind = Effect.fn("test.bind")(function* (id: string, marker = id) {
    const result = yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate-" + id),
      parentThreadId: threadId,
      parentRunId: run.id,
      parentNodeId: run.rootNodeId!,
      task: "Read dates",
      ticket: { ticketId: marker, mode: "code" },
      ...(id === "T-2" && {
        workspaceStrategy: { type: "worktree" as const, baseRef: "main", startFromOrigin: false },
      }),
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      completionWake: "always",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const event = result.storedEvents.find(({ event }) => event.type === "subagent.updated")?.event;
    assert(event?.type === "subagent.updated" && event.payload.childThreadId);
    const { id: taskId, childThreadId } = event.payload;
    const board = yield* store.read(threadId);
    yield* store.apply(threadId, {
      type: "bind",
      ticketId: id,
      specVersion: board!.spec!.version,
      taskId,
      childThreadId,
    });
    return childThreadId;
  });
  const messages = Effect.fn("test.messages")(function* (id: ThreadId) {
    return (yield* threads.getThreadRecords(id, ["messages"])).messages;
  });
  const removeProject = projects.apply({
    ...eventFields,
    type: "project.deleted",
    sequence: 2,
    eventId: EventId.make("delete-project"),
    payload: { projectId, deletedAt: now },
  });
  return { bind, control, messages, removeProject, store };
});

it.effect("saves before syncing, honors pause and delivers human steering only to the pair", () =>
  Effect.gen(function* () {
    const { control, bind, messages, store } = yield* setup();
    const edit = { threadId, expectedVersion: 1, content: "Parse UTC dates" };
    const saved = yield* control.edit(edit);
    expect(saved.paused).toBe(true);
    expect(saved).toEqual(yield* store.read(threadId));
    yield* Effect.flip(control.edit(edit));
    yield* Effect.flip(control.resume({ threadId, expectedVersion: 1 }));
    const lead = yield* messages(threadId);
    expect(lead).toHaveLength(2);
    expect(lead.some((m) => m.text.includes(edit.content))).toBe(true);
    const resumed = yield* control.resume({ threadId, expectedVersion: 2 });
    expect(resumed.paused).toBe(false);
    expect((yield* messages(threadId)).some((m) => m.text.includes("ticket_dispatch"))).toBe(true);
    const first = yield* bind(ticketId);
    const second = yield* bind("T-2");
    const pending = yield* Effect.flip(control.diff({ threadId, ticketId: "T-2" }));
    expect(pending.message).toContain("still being prepared");
    yield* control.edit({ ...edit, expectedVersion: 2, content: "Handle offsets" });
    for (const id of [threadId, first, second]) {
      expect((yield* messages(id)).filter((m) => m.text.includes("Handle offsets"))).toHaveLength(
        1,
      );
    }
    const board = yield* control.steer({ threadId, ticketId, message: "Check DST" });
    expect(board.messages.at(-1)).toMatchObject({ ticketId, from: "human", text: "Check DST" });
    for (const id of [threadId, first]) {
      const message = (yield* messages(id)).find((m) => m.text.includes("Check DST"));
      expect(message).toMatchObject({ createdBy: "user", creationSource: "web" });
      expect(message?.senderThreadId).toBeUndefined();
    }
    expect((yield* messages(second)).some((m) => m.text.includes("Check DST"))).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.effect("reconciles stopped children on reconnect and accepts a fresh steer", () =>
  Effect.gen(function* () {
    const { control, bind, store } = yield* setup();
    const threads = yield* ThreadManagementService;
    const projection = yield* ProjectionStoreV2;
    yield* control.resume({ threadId, expectedVersion: 1 });
    const childId = yield* bind(ticketId);
    const run = (yield* threads.getThreadRecords(childId, ["runs"])).runs[0]!;
    const reply = yield* store.apply(threadId, {
      type: "message",
      ticketId,
      from: "lead",
      text: "Check local time.",
    });
    const sent = yield* threads.sendToThread({
      projectId,
      threadId: childId,
      commandId: CommandId.make("lead-reply"),
      messageId: MessageId.make(
        "message:mcp:fixture:thread-send:" +
          encodeURIComponent(`ticket:message:${ticketId}:${reply.revision}`),
      ),
      senderThreadId: threadId,
      mode: "queue",
      text: "[T-1 · Spec v1 · Lead] Check local time.",
      attachments: [],
      createdBy: "agent",
      creationSource: "mcp",
    });
    const held = (yield* threads.getThreadRecords(childId, ["runs"])).runs.find(
      (r) => r.status === "queued",
    );
    assert(held && sent.delivery === "queued");
    yield* projection.apply({
      type: "run.updated",
      id: EventId.make("held"),
      threadId: childId,
      occurredAt: run.requestedAt,
      payload: { ...held, queueHeld: true },
    });
    yield* projection.apply({
      type: "run.updated",
      id: EventId.make("stopped"),
      threadId: childId,
      occurredAt: run.requestedAt,
      payload: { ...run, status: "cancelled", completedAt: run.requestedAt },
    });
    const reconnect = Stream.runHead(control.changes({ threadId }));
    const blocked = yield* reconnect;
    const saved = yield* store.read(threadId);
    expect(saved?.tickets[0]?.status).toBe("blocked");
    expect(saved?.tickets[0]?.issue).toContain("Steer");
    expect(yield* reconnect).toEqual(blocked);
    expect(yield* store.read(threadId)).toEqual(saved);
    const steered = yield* control.steer({ threadId, ticketId, message: "Check DST" });
    expect(steered.tickets[0]?.status).toBe("working");
    expect(steered.tickets[0]?.issue).toBeUndefined();
    const resumed = yield* threads.getThreadShell(childId);
    assert(resumed?.activeRunId);
    expect(resumed.activeRunId).not.toBe(run.id);
    const after = yield* threads.getThreadRecords(childId, ["runs"]);
    expect(after.runs.find((r) => r.id === held.id)?.status).toBe("cancelled");
    expect(steered.messages.some((m) => m.text === "Check local time.")).toBe(true);
    yield* reconnect;
    expect(yield* store.read(threadId)).toEqual(steered);
  }).pipe(Effect.provide(layer)),
);

it.effect("an edit arriving during publication keeps the last artifact receipt", () =>
  Effect.gen(function* () {
    const { store } = yield* setup();
    let readStarted = false;
    const control = yield* makeTicketControl.pipe(
      Effect.provideService(TicketStore.TicketStore, {
        ...store,
        read: (id) => {
          readStarted = true;
          return store.read(id);
        },
      }),
    );
    const edit = yield* store.withLeadLock(
      threadId,
      Effect.gen(function* () {
        const pending = yield* control
          .edit({ threadId, expectedVersion: 1, content: "Parse UTC dates" })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        assert.isFalse(readStarted);
        yield* store.apply(threadId, {
          type: "artifact",
          expectedVersion: 1,
          artifactId: "dates",
          artifactVersion: 1,
        });
        return pending;
      }),
    );
    const saved = yield* Fiber.join(edit);
    expect(saved.spec).toMatchObject({
      version: 2,
      content: "Parse UTC dates",
      artifactId: "dates",
      artifactVersion: 1,
      publishedSpecVersion: 1,
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects a mismatched child before steering or diff and rechecks an open stream", () =>
  Effect.gen(function* () {
    const { control, bind, messages, removeProject, store } = yield* setup();
    yield* control.resume({ threadId, expectedVersion: 1 });
    const other = yield* bind(ticketId, "T-2");
    const before = yield* store.read(threadId);
    const target = { threadId, ticketId };
    const denied = yield* Effect.flip(control.diff(target));
    expect(denied.message).toContain("no longer available");
    yield* Effect.flip(control.steer({ ...target, message: "Stop" }));
    expect(yield* messages(other)).toHaveLength(1);
    expect(yield* store.read(threadId)).toEqual(before);
    const pull = yield* Stream.toPull(control.changes({ threadId }));
    expect((yield* pull)[0]).toEqual(before);
    yield* removeProject;
    yield* store.apply(threadId, { type: "create", ticket });
    expect((yield* Effect.flip(pull))._tag).toBe("TicketError");
  }).pipe(Effect.provide(layer)),
);

it("keeps file boundaries and partial patches when untracked totals exceed the preview budget", () => {
  const patch =
    "diff --git a/new file b/new file\nnew file mode 100644\n--- /dev/null\n+++ b/new file\n@@ -0,0 +1 @@\n+hello\n";
  const diff =
    patch + "diff --git a/lib b/lib\n--- a/lib\n+++ b/lib\n@@ -1 +1 @@\n-before\n+after\n";
  const result = ticketDiff({ diff, truncated: true });
  expect(result.truncated).toBe(true);
  expect(result.files).toMatchObject([
    { path: "new file", additions: 1, deletions: 0, patch },
    { path: "lib", additions: 1, deletions: 1 },
  ]);
});
