import { expect, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  ProjectId,
  type RoleBinding,
  RunId,
  ScheduledTaskId,
  type StudioStopInput,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  makeMessage,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  runEvent,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { OrchestratorDispatchError } from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  type ThreadManagementService,
  ThreadManagementThreadNotFoundError,
} from "../orchestration-v2/ThreadManagementService.ts";
import { stopStudio } from "./StudioStop.ts";

type Dispatch = ThreadManagementService["Service"]["dispatch"];
type Command = Parameters<Dispatch>[0];

const projectId = ProjectId.make("project");
const lead = ThreadId.make("lead");
const designer = ThreadId.make("designer");
const privateChat = ThreadId.make("private");
const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 0, 1, 0, minute));
const runId = (threadId: ThreadId, ordinal: number) => RunId.make(`${threadId}:${ordinal}`);

const handoffFrom = (sourceThreadId: ThreadId, autoApproved: boolean) => ({
  context: {
    version: 1 as const,
    records: [],
    roleHandoff: {
      handoffId: `from:${sourceThreadId}`,
      origin: "agent" as const,
      sourceRoleId: sourceThreadId,
      sourceName: sourceThreadId,
      sourceThreadId,
      summary: "Review the import screen.",
      notes: [],
      ...(autoApproved && { autoApproved: true as const }),
    },
  },
});

/** Saved chats, with a dispatcher that ends turns the way the orchestrator records it. */
const setup = Effect.fn("test.setup")(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const commands: string[] = [];
  const bindings: RoleBinding[] = [
    { roleId: "lead", threadId: lead, studio: true },
    { roleId: "designer", threadId: designer, studio: true },
    { roleId: "lead", threadId: privateChat },
  ];
  const hooks: { beforeDispatch?: (command: Command) => Effect.Effect<void> } = {};
  let next = 0;
  const id = () => `event:${next++}`;
  for (const threadId of [lead, designer, privateChat]) {
    yield* sink.write({
      events: [threadCreatedEvent(id(), makeThread(threadId, at(0), { projectId }))],
    });
  }

  const add = Effect.fn("test.add")(function* (
    threadId: ThreadId,
    ordinal: number,
    status: OrchestrationV2Run["status"],
    message: Partial<OrchestrationV2ConversationMessage> = {},
  ) {
    const run = makeRun(threadId, runId(threadId, ordinal), at(ordinal), {
      ordinal,
      status,
      userMessageId: MessageId.make(`${threadId}:${ordinal}:ask`),
    });
    yield* sink.write({
      events: [
        runEvent(id(), "run.created", run),
        messageUpdatedEvent(
          id(),
          makeMessage(threadId, run.userMessageId, at(ordinal), {
            role: "user",
            runId: run.id,
            ...message,
          }),
        ),
      ],
    });
  });
  /** A subagent that keeps working after the turn that started it. */
  const delegate = (threadId: ThreadId, ordinal: number) => {
    const name = `${threadId}:${ordinal}:task`;
    return sink.write({
      events: [
        turnItemUpdatedEvent(
          id(),
          makeTurnItem(threadId, TurnItemId.make(name), at(ordinal), {
            type: "subagent",
            runId: runId(threadId, ordinal),
            subagentId: NodeId.make(name),
            origin: "app_owned",
            driver: TEST_PROVIDER_DRIVER,
            providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
            childThreadId: ThreadId.make(name),
            prompt: "Check the import screen.",
            result: null,
            status: "running",
            completedAt: null,
          }),
        ),
      ],
    });
  };
  const runsOf = (threadId: ThreadId) =>
    projections.getThreadRecords(threadId, ["runs"]).pipe(
      Effect.orDie,
      Effect.map(({ runs }) => runs),
    );
  const setStatus = Effect.fn("test.setStatus")(function* (
    threadId: ThreadId,
    ordinal: number,
    status: OrchestrationV2Run["status"],
  ) {
    const run = (yield* runsOf(threadId)).find((candidate) => candidate.ordinal === ordinal)!;
    yield* sink.write({ events: [runEvent(id(), "run.updated", { ...run, status })] });
  }, Effect.orDie);

  const dispatch: Dispatch = Effect.fnUntraced(function* (command) {
    const hook = hooks.beforeDispatch;
    delete hooks.beforeDispatch;
    if (hook) yield* hook(command);
    const refused = (cause: string) =>
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause,
      });
    if (command.type === "thread.stop") {
      const runs = yield* runsOf(command.threadId);
      const live = runs.findLast(({ status }) => status === "running");
      const latest = live ?? runs.findLast(({ status }) => status !== "queued");
      if (!latest || latest.id !== command.expectedLatestRunId) {
        return yield* refused("The run changed.");
      }
      if (live) yield* setStatus(command.threadId, live.ordinal, "interrupted");
      commands.push(`stop ${latest.id}`);
    } else if (command.type === "queued-run.cancel") {
      const run = (yield* runsOf(command.threadId)).find(({ id }) => id === command.runId);
      if (run?.status !== "queued") return yield* refused("The run is not queued.");
      yield* setStatus(command.threadId, run.ordinal, "cancelled");
      commands.push(`cancel ${run.id}`);
    } else {
      return yield* refused("Unexpected command.");
    }
    return { sequence: next, storedEvents: [] };
  });

  return {
    add,
    bindings,
    commands,
    delegate,
    hooks,
    setStatus,
    statuses: (threadId: ThreadId) =>
      runsOf(threadId).pipe(Effect.map((runs) => runs.map(({ status }) => status))),
    stop: (input: Omit<StudioStopInput, "projectId"> = {}) =>
      stopStudio({
        input: { projectId, ...input },
        store: {
          team: () => Effect.succeed({ projectId, roles: [], bindings, handoffs: [] }),
        },
        threads: {
          dispatch,
          getThreadShell: (threadId) => projections.getThreadShell(threadId).pipe(Effect.orDie),
          getProjectThreadRecords: (target, fields, filter) =>
            projections.getThreadRecords(target.threadId, fields, filter).pipe(
              Effect.orDie,
              Effect.filterOrFail(
                ({ thread }) => thread.projectId === target.projectId,
                () => new ThreadManagementThreadNotFoundError(target),
              ),
            ),
        },
      }),
  };
});

const provide = <A, E>(
  test: Effect.Effect<A, E, EventSink.EventSinkV2 | ProjectionStore.ProjectionStoreV2>,
) =>
  TestClock.setTime(DateTime.toEpochMillis(at(30))).pipe(
    Effect.andThen(test),
    Effect.provide(makePersistenceLayers().layerAll),
  );

it.effect("stops the team's turns and automatic handoffs, and nothing else", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    yield* room.add(lead, 1, "running");
    yield* room.add(lead, 2, "queued", handoffFrom(designer, true));
    yield* room.add(lead, 3, "queued", handoffFrom(designer, false));
    yield* room.add(lead, 4, "queued");
    yield* room.add(designer, 1, "running", { scheduledTaskId: ScheduledTaskId.make("daily") });
    yield* room.add(designer, 2, "queued", handoffFrom(lead, true));
    yield* room.add(privateChat, 1, "running");

    yield* room.stop();

    expect(yield* room.statuses(lead)).toEqual(["interrupted", "cancelled", "queued", "queued"]);
    expect(yield* room.statuses(designer)).toEqual(["running", "cancelled"]);
    expect(yield* room.statuses(privateChat)).toEqual(["running"]);
  }).pipe(provide),
);

it.effect("spares a turn that began before the chat was shared", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    room.bindings[0] = { ...room.bindings[0]!, sharedFrom: DateTime.formatIso(at(5)) };
    yield* room.add(lead, 1, "running");
    yield* room.stop();
    expect(room.commands).toEqual([]);
  }).pipe(provide),
);

it.effect("stops delegated work that outlives a room turn, but never a private one's", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    room.bindings[0] = { ...room.bindings[0]!, sharedFrom: DateTime.formatIso(at(5)) };
    yield* room.add(privateChat, 1, "completed");
    yield* room.delegate(privateChat, 1);
    yield* room.add(lead, 1, "completed");
    yield* room.delegate(lead, 1);
    yield* room.add(lead, 6, "completed");
    yield* room.stop();
    expect(room.commands).toEqual([]);

    yield* room.delegate(lead, 6);
    yield* room.stop();
    expect(room.commands).toEqual([`stop ${runId(lead, 6)}`]);
  }).pipe(provide),
);

it.effect("catches a handoff that starts while Stop is removing it", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    yield* room.add(designer, 1, "queued", handoffFrom(lead, true));
    room.hooks.beforeDispatch = () => room.setStatus(designer, 1, "running");
    yield* room.stop();
    expect(room.commands).toEqual([`stop ${runId(designer, 1)}`]);
  }).pipe(provide),
);

it.effect("stops one role and the handoffs it sent, and leaves its teammate working", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    yield* room.add(lead, 1, "running");
    yield* room.add(designer, 1, "running");
    yield* room.add(designer, 2, "queued", handoffFrom(lead, true));
    yield* room.add(designer, 3, "queued", handoffFrom(privateChat, true));

    yield* room.stop({ threadId: lead, expectedLatestRunId: runId(lead, 1) });

    expect(yield* room.statuses(lead)).toEqual(["interrupted"]);
    expect(yield* room.statuses(designer)).toEqual(["running", "cancelled", "queued"]);
  }).pipe(provide),
);

it.effect("spares a newer message, but not a handoff that took over the stopped turn", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    const late = { threadId: lead, expectedLatestRunId: runId(lead, 1) };
    yield* room.add(lead, 1, "completed");
    yield* room.add(lead, 2, "running");
    expect((yield* Effect.flip(room.stop(late))).message).toContain("newer message");
    expect(room.commands).toEqual([]);

    yield* room.setStatus(lead, 2, "completed");
    yield* room.add(lead, 3, "running", handoffFrom(designer, true));
    yield* room.stop(late);
    expect(room.commands).toEqual([`stop ${runId(lead, 3)}`]);
  }).pipe(provide),
);

it.effect("refuses a chat outside the room", () =>
  Effect.gen(function* () {
    const room = yield* setup();
    yield* room.add(privateChat, 1, "running");
    yield* Effect.flip(room.stop({ threadId: privateChat }));
    expect(room.commands).toEqual([]);
  }).pipe(provide),
);
