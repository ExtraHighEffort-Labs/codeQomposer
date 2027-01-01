import { assert, expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type PreviewVersion,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type TicketPlan,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as DesignFixtures from "../../testkit/DesignFixtures.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { makeTurnItem, turnItemUpdatedEvent } from "../../testkit/PersistenceFixtures.ts";
import { DesignSandbox } from "../design/DesignSandbox.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { OrchestratorDispatchError, OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { PreviewVersions } from "../preview/PreviewVersions.ts";
import * as PreviewVersionsTestkit from "../preview/PreviewVersions.testkit.ts";
import * as ReviewService from "../review/ReviewService.ts";
import { draft, setup as roleFixture } from "../../testkit/RoleFixtures.ts";
import { RoleStore } from "../roles/RoleStore.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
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
const reader = ThreadId.make("reader");
const layer = Layer.mergeAll(
  TicketStore.layer,
  Layer.effect(
    RoleStore,
    Effect.gen(function* () {
      const roles = yield* RoleStore;
      yield* roles.save({ projectId, role: draft("reader"), expectedRevision: null });
      yield* roles.bind({ projectId, threadId: reader, roleId: "reader" });
      return roles;
    }),
  ).pipe(
    Layer.provide(
      Layer.unwrap(Effect.sync(() => roleFixture(new Map(), { projectId, threadIds: [reader] }))),
    ),
  ),
  DesignFixtures.layerUnused,
  PreviewVersionsTestkit.layerEmpty(),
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

it.effect("shows no board for a Swarm that was stopped before its agent started", () =>
  Effect.gen(function* () {
    const { control, store } = yield* setup();
    const orchestrator = yield* OrchestratorV2;
    const threads = yield* ThreadManagementService;
    const stopped = ThreadId.make("stopped-lead");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-stopped"),
      threadId: stopped,
      projectId,
      title: "Stopped",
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
      commandId: CommandId.make("start-stopped"),
      threadId: stopped,
      messageId: MessageId.make("stopped-request"),
      text: "Plan dates",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const runs = threads
      .getThreadRecords(stopped, ["runs"])
      .pipe(Effect.map((records) => records.runs));
    yield* store.start({
      threadId: stopped,
      projectId,
      runId: (yield* runs)[0]!.id,
      replaces: threadId,
      autoDispatch: true,
    });
    const shown = Stream.runHead(control.changes({ threadId: stopped })).pipe(
      Effect.map(Option.getOrThrow),
    );
    expect((yield* shown)?.spec).toBeNull();
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-stopped"),
      threadId: stopped,
      stopDelegatedTasks: false,
      reason: "Stopped",
    });
    expect((yield* runs)[0]).toMatchObject({ status: "interrupted", startedAt: null });
    expect(yield* shown).toBeNull();
    const listed = Option.getOrThrow(yield* Stream.runHead(control.boards({ projectId })));
    expect(listed.boards.map((board) => board.threadId)).toEqual([threadId]);
  }).pipe(Effect.provide(layer)),
);

it.effect("saves before syncing, honors pause and delivers human steering only to the pair", () =>
  Effect.gen(function* () {
    const { control, bind, messages, store } = yield* setup();
    const threads = yield* ThreadManagementService;
    const mentions = Effect.fn("test.mentions")(function* (id: ThreadId, text: string) {
      return (yield* messages(id)).filter((m) => m.text.includes(text)).length;
    });
    const review = (roleId: string) => control.reviewer({ threadId, reviewer: { roleId } });
    yield* Effect.flip(review("someone"));
    expect((yield* review("reader")).reviewer).toEqual({ roleId: "reader" });
    yield* control.reviewer({ threadId, reviewer: null });
    const edit = { threadId, expectedVersion: 1, content: "Parse UTC dates" };
    const saved = yield* control.edit(edit);
    expect(saved.paused).toBe(true);
    expect(saved).toEqual(yield* store.read(threadId));
    yield* Effect.flip(control.edit({ ...edit, content: "Parse local dates" }));
    expect(yield* control.edit(edit)).toEqual(saved);
    yield* Effect.flip(control.resume({ threadId, expectedVersion: 1 }));
    // The first request, the edit and one queued reminder to reconcile it.
    expect(yield* messages(threadId)).toHaveLength(3);
    expect(yield* mentions(threadId, edit.content)).toBe(1);
    const resumed = yield* control.resume({ threadId, expectedVersion: 2 });
    expect(resumed.paused).toBe(false);
    expect(
      yield* mentions(
        threadId,
        "First settle Spec v2 with ticket_reconcile. Call ticket_dispatch to deliver",
      ),
    ).toBe(1);
    yield* store.apply(threadId, {
      type: "reconcile",
      specVersion: 2,
      tickets: [ticketId, "T-2"].map((id) => ({
        ticketId: id,
        affected: true,
        reason: "Dates are UTC",
      })),
    });
    const first = yield* bind(ticketId);
    const second = yield* bind("T-2");
    const pending = yield* Effect.flip(control.diff({ threadId, ticketId: "T-2" }));
    expect(pending.message).toContain("still being prepared");
    yield* control.edit({ ...edit, expectedVersion: 2, content: "Handle offsets" });
    expect(yield* mentions(threadId, "Handle offsets")).toBe(1);
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
    const reminders = runs.filter((run) => run.userMessageId.startsWith("ticket-resume:"));
    expect(reminders.map((run) => run.status)).toEqual(["cancelled", "queued"]);

    const taskEdit = { threadId, ticketId, planVersion: 1, edit: { task: "Parse ISO dates" } };
    const edited = yield* control.taskEdit(taskEdit);
    expect(edited.tickets[0]).toMatchObject({ ...taskEdit.edit, rework: { sent: false } });
    expect(yield* control.taskEdit(taskEdit)).toEqual(edited);
    yield* Effect.flip(control.taskEdit({ ...taskEdit, edit: { task: "Parse RFC dates" } }));
    expect(yield* mentions(threadId, `I edited ${ticketId}.`)).toBe(1);
    yield* store.apply(threadId, { type: "create", ticket });
    const cancel = { threadId, ticketId: "T-3", planVersion: 1 };
    const cancelled = yield* control.taskCancel(cancel);
    expect(cancelled.tickets[2]?.status).toBe("cancelled");
    expect(yield* control.taskCancel(cancel)).toEqual(cancelled);
    expect(yield* mentions(threadId, "I cancelled T-3.")).toBe(1);
    const working = yield* Effect.flip(control.taskCancel({ ...cancel, ticketId, planVersion: 2 }));
    expect(working.message).toContain("already started");
    // Only the Lead passes changes on, so a child is never told twice.
    for (const id of [first, second]) expect(yield* messages(id)).toHaveLength(1);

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

it.effect(
  "closes only the Swarm on screen, once its agents stop, and keeps the person's queue",
  () =>
    Effect.gen(function* () {
      const { bind, control, store } = yield* setup();
      const orchestrator = yield* OrchestratorV2;
      const threads = yield* ThreadManagementService;
      const queued = Effect.fn("test.queued")(function* (id: ThreadId) {
        const { runs } = yield* threads.getThreadRecords(id, ["runs"], { runStatuses: ["queued"] });
        return runs.map((run) => run.userMessageId);
      });
      yield* control.resume({ threadId, expectedVersion: 1 });
      const children = [yield* bind(ticketId), yield* bind("T-2")];
      yield* control.steer({ threadId, ticketId, message: "Check DST" });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("own"),
        threadId,
        messageId: MessageId.make("own"),
        text: "Then update the changelog",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      expect((yield* queued(threadId)).length).toBeGreaterThan(1);
      const board = (yield* store.read(threadId))!;
      const input = { threadId, runId: board.runId };
      const tasks = threads
        .getThreadRecords(threadId, ["subagents"])
        .pipe(Effect.map(({ subagents }) => subagents.map((task) => task.cancelledRunId)));

      yield* Effect.flip(control.close({ threadId, runId: RunId.make("earlier") }));
      const stuck = yield* makeTicketControl.pipe(
        Effect.provideService(
          ThreadManagementService,
          ThreadManagementService.of({
            ...threads,
            cancelDelegatedTask: ({ command }) =>
              Effect.fail(
                new OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause: "Not now",
                }),
              ),
          }),
        ),
      );
      const failed = yield* Effect.flip(stuck.close(input));
      expect(failed.message).toContain("stays open");
      expect(yield* store.read(threadId)).toEqual(board);
      expect(yield* tasks).toEqual([undefined, undefined]);

      // A second click and a steer wait for the same lock, then find the Swarm closed.
      const [closed, again, late] = yield* Effect.all(
        [
          control.close(input),
          control.close(input),
          Effect.flip(control.steer({ threadId, ticketId, message: "One more thing" })),
        ],
        { concurrency: "unbounded" },
      );
      expect(again).toEqual(closed);
      expect(late.message).toContain("closed");
      expect(closed.closedAt).toBeDefined();
      expect(closed.tickets.map(({ status }) => status)).toEqual(["cancelled", "cancelled"]);
      const { subagents } = yield* threads.getThreadRecords(threadId, ["subagents"]);
      for (const task of subagents) {
        expect(task.cancelledRunId).toBeDefined();
        expect(task.completionDelivery?.state).toBe("disposed");
      }
      for (const child of children) expect(yield* queued(child)).toEqual([]);
      expect(yield* queued(threadId)).toEqual(["own"]);
      // A stopped worker is not a blocked task any more when a client reconnects.
      yield* Stream.runHead(control.changes({ threadId }));
      expect(yield* store.read(threadId)).toEqual(closed);

      const next = { threadId, projectId, runId: RunId.make("next"), autoDispatch: true };
      const successor = yield* store.start(next);
      yield* Effect.flip(control.close(input));
      expect(yield* store.read(threadId)).toEqual(successor);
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

it.effect("builds a walkthrough only on request and shares one build between connections", () =>
  Effect.gen(function* () {
    const { bind, store } = yield* setup();
    const threads = yield* ThreadManagementService;
    const projection = yield* ProjectionStoreV2;
    yield* store.apply(threadId, { type: "resume" });
    const childId = yield* bind(ticketId);
    const run = (yield* threads.getThreadRecords(childId, ["runs"])).runs[0]!;
    const snapshotId = "11111111-1111-4111-8111-111111111111";
    const pictureId = "22222222-2222-4222-8222-222222222222";
    const pageId = "33333333-3333-4333-8333-333333333333";
    yield* projection.apply({
      type: "run.updated",
      id: EventId.make("design"),
      threadId: childId,
      occurredAt: run.requestedAt,
      payload: { ...run, design: { mode: "code", referenceSnapshotId: snapshotId } },
    });
    let lists = 0;
    const reading = yield* Deferred.make<void>();
    const opened = yield* Deferred.make<void>();
    const versions = yield* PreviewVersions;
    const sandbox = yield* DesignSandbox;
    const connect = makeTicketControl.pipe(
      Effect.provideService(PreviewVersions, {
        ...versions,
        list: (input) => {
          lists++;
          const saved = { threadId: childId, runId: run.id, version: 3, route: "/dates" };
          return Deferred.succeed(reading, undefined).pipe(
            Effect.andThen(Deferred.await(opened)),
            Effect.as({
              versions:
                input.threadId === childId
                  ? ([
                      { ...saved, id: pageId },
                      {
                        ...saved,
                        id: pictureId,
                        source: { kind: "design", snapshotId, number: 2 },
                      },
                    ] as PreviewVersion[])
                  : [],
            }),
          );
        },
      }),
      Effect.provideService(DesignSandbox, {
        ...sandbox,
        snapshotIndex: () =>
          Effect.succeed({ ids: new Set([snapshotId]), referenceSnapshotId: snapshotId }),
      }),
    );
    const control = yield* connect;
    const other = yield* connect;
    const request = { threadId, ticketId, expectedVersion: 1 };
    const early = yield* Effect.flip(control.walkthrough(request));
    expect(early.message).toContain("Wait until T-1 is verified");

    yield* store.apply(threadId, { type: "progress", ticketId, specVersion: 1, completed: [0] });
    yield* store.apply(threadId, {
      type: "submit",
      ticketId,
      specVersion: 1,
      runId: run.id,
      summary: "Dates parse",
    });
    const finished = yield* store.apply(threadId, {
      type: "verify",
      ticketId,
      specVersion: 1,
      verification: {
        headSha: "abc1234",
        submittedRunId: run.id,
        verifiedAt: "2026-12-27T00:00:00.000Z",
        checks: [],
        waiverReason: "Docs only",
        files: ["dates.md"],
      },
    });
    expect(finished.walkthroughs).toBeUndefined();
    expect(lists).toBe(0);
    yield* Effect.flip(control.walkthrough({ threadId, expectedVersion: 1 }));

    const pending = yield* control.walkthrough(request).pipe(Effect.forkScoped);
    yield* Deferred.await(reading);
    const waiting = yield* other
      .walkthrough(request)
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.succeed(opened, undefined);
    const built = yield* Fiber.join(pending);
    expect(yield* Fiber.join(waiting)).toEqual(built);
    // One read for the worker and one for the Lead.
    expect(lists).toBe(2);
    expect(built.tasks[0]).toMatchObject({
      waiverReason: "Docs only",
      files: [{ path: "dates.md", hunks: [] }],
      snapshots: [
        { kind: "design", threadId: childId, snapshotId, number: 2, previewVersionId: pictureId },
        { kind: "preview", threadId: childId, previewVersionId: pageId, version: 3 },
      ],
    });
    const saved = yield* store.read(threadId);
    const { generatedAt } = built;
    const streamed = Option.getOrThrow(yield* Stream.runHead(control.changes({ threadId })));
    expect(streamed?.walkthroughs).toEqual([
      { ticketId, specVersion: 1, generatedAt, stale: false },
    ]);
    expect(yield* control.walkthrough({ ...request, refresh: true })).toEqual(built);
    expect(lists).toBe(2);
    expect(yield* store.read(threadId)).toEqual(saved);

    yield* store.apply(threadId, { type: "spec", expectedVersion: 1, content: "Read UTC dates" });
    yield* Effect.flip(control.walkthrough(request));
    const latest = { ...request, expectedVersion: 2 };
    yield* Effect.flip(control.walkthrough({ ...latest, refresh: true }));
    expect(yield* control.walkthrough(latest)).toMatchObject({ specVersion: 1, stale: true });

    yield* store.apply(threadId, {
      type: "reconcile",
      specVersion: 2,
      tickets: [
        { ticketId, affected: false, reason: "Dates were UTC already" },
        { ticketId: "T-2", affected: true, reason: "Test UTC" },
      ],
    });
    const refreshed = yield* control.walkthrough({ ...latest, refresh: true });
    expect(refreshed).toMatchObject({ specVersion: 2, stale: false });
    expect(refreshed.tasks[0]?.gaps.join(" ")).toContain("Dates were UTC already");

    // Only T-1 remains, so it gets every requirement until another brief competes for them.
    yield* store.apply(threadId, { type: "cancel", ticketId: "T-2" });
    const only = yield* control.walkthrough({ ...latest, refresh: true });
    expect(only.steps.some((step) => step.kind === "requirement")).toBe(true);
    yield* store.apply(threadId, {
      type: "create",
      ticket: { ...ticket, title: "Reader", checklist: ["Read UTC dates"] },
    });
    expect((yield* control.walkthrough(latest)).stale).toBe(true);
    const reassigned = yield* control.walkthrough({ ...latest, refresh: true });
    expect(reassigned.steps.some((step) => step.kind === "requirement")).toBe(false);
    expect(reassigned.stale).toBe(false);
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
    const launched = yield* Effect.flip(
      control.taskCancel({ threadId, ticketId: "T-2", planVersion: 1 }),
    );
    expect(launched.message).toContain("already starting");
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

it.effect(
  "merges for a person only while the owning Lead is idle, and never verifies the task",
  () =>
    Effect.gen(function* () {
      const { bind, messages, store } = yield* setup();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = yield* GitVcsDriver;
      const projection = yield* ProjectionStoreV2;
      const threads = yield* ThreadManagementService;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "swarm-control-" });
      const main = path.join(root, "lead");
      const worktree = path.join(root, "worker");
      const exec = (cwd: string, ...args: string[]) =>
        git.execute({ cwd, operation: "test.git", args }).pipe(Effect.map((v) => v.stdout.trim()));
      yield* fs.makeDirectory(main);
      yield* exec(main, "init", "-b", "main");
      yield* exec(main, "config", "user.name", "Test");
      yield* exec(main, "config", "user.email", "test@example.invalid");
      yield* exec(main, "config", "commit.gpgsign", "false");
      yield* exec(main, "config", "core.hooksPath", path.join(main, ".git", "hooks"));
      yield* exec(main, "commit", "--allow-empty", "-m", "base");
      yield* exec(main, "worktree", "add", "-b", "worker", worktree);
      yield* exec(worktree, "commit", "--allow-empty", "-m", "work");
      const headSha = yield* exec(worktree, "rev-parse", "HEAD");
      const leadSha = yield* exec(main, "rev-parse", "HEAD");

      yield* store.apply(threadId, { type: "resume" });
      const childId = yield* bind("T-2");
      const task = { ticketId: "T-2", specVersion: 1 };
      const { taskId } = (yield* store.read(threadId))!.tickets[1]!;
      yield* store.apply(threadId, {
        ...task,
        type: "bind",
        taskId: taskId!,
        childThreadId: childId,
        worktree,
      });
      const run = (yield* threads.getThreadRecords(childId, ["runs"])).runs[0]!;
      yield* store.apply(threadId, { ...task, type: "progress", completed: [0] });
      yield* store.apply(threadId, { ...task, type: "submit", runId: run.id, summary: "Ready" });
      const checkedAt = "1970-01-01T00:00:00.000Z";
      yield* store.apply(threadId, {
        type: "integration",
        ticketId: "T-2",
        integration: { checkedAt, headSha, leadSha, conflicts: [], outsideScope: [], overlaps: [] },
      });
      const completed = { status: "completed" as const, completedAt: run.requestedAt };
      yield* projection.apply({
        type: "run.updated",
        id: EventId.make("done"),
        threadId: childId,
        occurredAt: run.requestedAt,
        payload: { ...run, ...completed },
      });
      const subagent = (yield* threads.getThreadRecords(threadId, ["subagents"])).subagents.find(
        ({ childThreadId }) => childThreadId === childId,
      )!;
      yield* projection.apply({
        type: "subagent.updated",
        id: EventId.make("task-done"),
        threadId,
        occurredAt: run.requestedAt,
        payload: { ...subagent, ...completed },
      });
      // A worker is not done while its workspace is still being prepared.
      for (const item of (yield* threads.getThreadRecords(childId, ["turnItems"])).turnItems) {
        if (item.status === "completed") continue;
        yield* projection.apply(
          turnItemUpdatedEvent(EventId.make(`settled-${item.id}`), {
            ...item,
            status: "completed",
            completedAt: run.requestedAt,
          }),
        );
      }
      const observedAt = DateTime.makeUnsafe(1000);
      const itemId = TurnItemId.make("worker-check");
      yield* projection.apply(
        turnItemUpdatedEvent(
          itemId,
          makeTurnItem(childId, itemId, observedAt, {
            type: "command_execution",
            runId: run.id,
            ordinal: 100,
            input: "vp test",
            output: "ok",
            exitCode: 0,
            swarmCheck: { headSha, observedAt: DateTime.formatIso(observedAt) },
          }),
        ),
      );

      let leadBusy = true;
      const control = yield* makeTicketControl.pipe(
        Effect.provideService(ThreadManagementService, {
          ...threads,
          getThreadShell: (id) =>
            threads.getThreadShell(id).pipe(
              Effect.map(
                (shell) =>
                  shell && {
                    ...shell,
                    worktreePath: id === threadId ? main : worktree,
                    ...(id === threadId && !leadBusy && { activeRunId: null }),
                  },
              ),
            ),
        }),
      );
      const input = { threadId, ticketId: "T-2", expectedVersion: 1, headSha, leadSha };
      yield* Effect.flip(control.integrate({ ...input, threadId: childId }));
      expect((yield* Effect.flip(control.integrate(input))).message).toContain("still working");
      expect(yield* exec(main, "rev-parse", "HEAD")).toBe(leadSha);

      leadBusy = false;
      const merged = yield* control.integrate(input);
      const commit = yield* exec(main, "rev-parse", "HEAD");
      expect(merged.tickets[1]).toMatchObject({
        status: "reviewing",
        integration: { mergedSha: commit, checks: [{ command: "vp test", passed: true }] },
      });
      expect(merged.tickets[1]?.verification).toBeUndefined();
      yield* control.integrate(input);
      expect(yield* exec(main, "rev-parse", "HEAD")).toBe(commit);
      const told = (yield* messages(threadId)).filter((m) =>
        m.text.includes("T-2 is in your branch"),
      );
      expect(told).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("lists the shared board live and moves its Lead only before a worker exists", () =>
  Effect.gen(function* () {
    const { bind, control, messages, store } = yield* setup();
    const orchestrator = yield* OrchestratorV2;
    const threads = yield* ThreadManagementService;
    const other = ThreadId.make("lead-dev");
    const planner = ThreadId.make("planner");
    for (const id of [other, reader, planner]) {
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`create-${id}`),
        threadId: id,
        projectId,
        title: id,
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: id === planner ? "plan" : "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
    }
    const pull = yield* Stream.toPull(control.boards({ projectId }));
    expect((yield* pull)[0]).toMatchObject({
      current: threadId,
      boards: [{ threadId, title: "Dates", available: true, open: true, specVersion: 1 }],
    });
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("rename"),
      threadId,
      title: "Calendars",
    });
    expect((yield* pull)[0]).toMatchObject({ boards: [{ title: "Calendars" }] });
    const { revision } = (yield* store.read(threadId))!;
    for (const id of [ThreadId.make("missing"), reader, planner]) {
      yield* Effect.flip(control.specAccess({ threadId, writerThreadId: id, allowed: true }));
      yield* Effect.flip(
        control.transfer({ threadId, toThreadId: id, expectedRevision: revision }),
      );
    }
    yield* control.specAccess({ threadId, writerThreadId: other, allowed: true });

    const board = (yield* store.read(threadId))!;
    const moved = yield* control.transfer({
      threadId,
      toThreadId: other,
      expectedRevision: board.revision,
    });
    expect(moved).toMatchObject({ threadId: other, paused: true });
    expect(moved.specWriters).toBeUndefined();
    expect(yield* messages(other)).toHaveLength(0);
    expect((yield* pull)[0]).toMatchObject({ current: other });
    const back = yield* control.transfer({
      threadId: other,
      toThreadId: threadId,
      expectedRevision: moved.revision,
    });
    expect((yield* pull)[0]).toMatchObject({ current: threadId });

    const resumed = yield* control.resume({ threadId, expectedVersion: 1 });
    // The new Lead is mid-turn, so its notice waits for a turn that has the Swarm tools.
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-other"),
      threadId: other,
      messageId: MessageId.make("other-request"),
      text: "Look around",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const active = yield* control.transfer({
      threadId,
      toThreadId: other,
      expectedRevision: resumed.revision,
    });
    const { runs } = yield* threads.getThreadRecords(other, ["runs"]);
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({ status: "queued" });
    expect((yield* messages(other)).at(-1)?.text).toContain("You lead this Swarm now");
    yield* control.transfer({
      threadId: other,
      toThreadId: threadId,
      expectedRevision: active.revision,
    });
    yield* bind(ticketId);
    const started = (yield* store.read(threadId))!;
    expect(started.revision).toBeGreaterThan(back.revision);
    yield* Effect.flip(
      control.transfer({ threadId, toThreadId: other, expectedRevision: started.revision }),
    );
    expect((yield* store.read(threadId))?.threadId).toBe(threadId);
  }).pipe(Effect.provide(layer)),
);
