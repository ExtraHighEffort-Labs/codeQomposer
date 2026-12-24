import { expect, it, vi } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ScheduledTaskId,
  ScheduledTaskUpsertInput,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import {
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
} from "../../testkit/PersistenceFixtures.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

it.effect("keeps one queued occurrence of a recurring task while its bound thread is busy", () =>
  Effect.gen(function* () {
    const startIso = "2026-07-01T09:00:00.000Z";
    const startAt = DateTime.makeUnsafe(startIso);
    yield* TestClock.setTime(Date.parse(startIso));

    const threadId = ThreadId.make("thread:busy");
    const projectId = ProjectId.make("project-busy-thread");

    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const outcomeDuringLookup = yield* Ref.make(false);
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const sentNow: Array<RunId> = [];
    const sql = yield* SqlClient.SqlClient;
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    } as const;

    const serviceLayer = makeScheduledTaskServiceLayer({
      sql,
      adapters: [
        makeCapturingCodexAdapter(capturedTurns, {
          response: "ok",
          modelSelection,
          holdTurn: Effect.never,
        }),
      ],
      // Capture the poll pass so the test drives each due interval directly.
      scheduler: {
        register: (name, work) =>
          name !== "scheduled-tasks"
            ? Effect.void
            : Effect.context<Effect.Services<typeof work>>().pipe(
                Effect.flatMap((context) =>
                  Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                ),
              ),
      },
      decorateLaunch: (real) => ({
        ...real,
        isNonGitProject: () => Effect.succeed(false),
      }),
      decorateThreadManagement: (real) => ({
        ...real,
        steerQueuedRun: (input) =>
          real
            .steerQueuedRun(input)
            .pipe(
              Effect.tap((steered) =>
                steered ? Effect.sync(() => void sentNow.push(input.queuedRunId)) : Effect.void,
              ),
            ),
        getThreadRecords: (id, fields, filter) =>
          Effect.gen(function* () {
            if (
              fields.some((field) => field === "messages") &&
              (yield* Ref.get(outcomeDuringLookup))
            ) {
              yield* Ref.set(outcomeDuringLookup, false);
              yield* sql`UPDATE scheduled_tasks SET last_run_status = 'failed',
                last_run_error = 'Provider failed' WHERE task_id = 'scheduled-task:busy-thread'`;
            }
            return yield* real.getThreadRecords(id, fields, filter);
          }).pipe(Effect.orDie),
      }),
    });

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const effectWorker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const service = yield* ScheduledTaskService.ScheduledTaskService;

      // Seed the bound thread and start a real running turn held open by the fake adapter.
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:busy:thread"),
            type: "thread.created",
            threadId,
            occurredAt: startAt,
            payload: makeThread(threadId, startAt, { projectId }),
          },
        ],
      });
      yield* threadManagement.sendToThread({
        commandId: CommandId.make("command:seed-busy-turn"),
        projectId,
        threadId,
        messageId: MessageId.make("message:active"),
        text: "Working on task",
        attachments: [],
        modelSelection,
        createdBy: "user",
        creationSource: "web",
        mode: "auto",
      });
      yield* effectWorker.drain();
      yield* threadManagement
        .streamStoredEventsFrom({
          threadId,
          afterSequence: 0,
          eventType: "provider-turn.updated",
        })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "provider-turn.updated" && event.payload.status === "running",
          ),
          Stream.runHead,
        );

      const input = yield* decodeUpsertInput({
        id: "scheduled-task:busy-thread",
        title: "Check progress",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId,
        threadId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: "codex", model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      const createdFrom = { threadId: ThreadId.make("thread:scheduler") };
      const { task } = yield* service.upsert({ ...input, createdFrom });

      const runPoll = (taskId: ScheduledTaskId = task.id) =>
        Effect.gen(function* () {
          const before = (yield* service.list()).tasks.find((candidate) => candidate.id === taskId);
          yield* Effect.flatten(Ref.get(runDueWork));
          yield* service.subscribeList().pipe(
            Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === taskId)),
            Stream.filter(
              (current) =>
                current !== undefined &&
                current.lastRunStatus !== "running" &&
                (current.nextRunAt !== before?.nextRunAt ||
                  current.updatedAt !== before?.updatedAt),
            ),
            Stream.runHead,
          );
        });

      for (let interval = 0; interval < 3; interval++) {
        yield* TestClock.adjust("61 seconds");
        yield* runPoll();
        // Each late poll keeps the next occurrence on the task's minute cadence.
        expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(
          `2026-07-01T09:0${interval + 2}:00.000Z`,
        );
      }

      const queuedOccurrencesOf = (taskId: typeof task.id) =>
        threadManagement.getThreadRecords(threadId, ["runs", "messages"]).pipe(
          Effect.map(
            ({ runs, messages }) =>
              runs
                .filter((run) => run.status === "queued")
                .map((run) => messages.find((message) => message.id === run.userMessageId))
                .filter((message) => message?.scheduledTaskId === taskId).length,
          ),
        );
      const queuedOccurrences = queuedOccurrencesOf(task.id);
      expect(yield* queuedOccurrences).toBe(1);
      // Skipped intervals still move the schedule forward.
      const [listed] = (yield* service.list()).tasks;
      expect(Date.parse(listed?.nextRunAt ?? "")).toBeGreaterThan(
        Date.parse("2026-07-01T09:03:03.000Z"),
      );
      // Accepted is not delivered: the agent has not read the waiting copy.
      expect(listed?.lastRunQueued).toBe(true);

      // A steering task sends the waiting copy now instead of skipping or adding a second one.
      const { task: edited } = yield* service.upsert({ ...input, sendMode: "auto" });
      expect(edited.createdFrom).toEqual(createdFrom);
      yield* TestClock.adjust("61 seconds");
      yield* runPoll();
      expect(sentNow).toHaveLength(1);

      // Promotion removed the queued run while the unread steer is still in flight; the next
      // interval sees the unread steer and does not enqueue a second copy.
      yield* TestClock.adjust("61 seconds");
      yield* runPoll();
      const recordsAfterSteer = yield* threadManagement.getThreadRecords(threadId, ["messages"]);
      expect(
        recordsAfterSteer.messages.filter((message) => message.scheduledTaskId === task.id),
      ).toHaveLength(1);

      // The provider declines the steer and its message returns to a held queue.
      yield* effectWorker.drain();
      const declinedMessage = recordsAfterSteer.messages.find(
        (message) => message.scheduledTaskId === task.id,
      )!;
      const heldRunId = RunId.make("run:held-requeued");
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:busy:steer-requeued"),
            type: "run.created",
            threadId,
            occurredAt: yield* DateTime.now,
            payload: makeRun(threadId, heldRunId, yield* DateTime.now, {
              ordinal: 3,
              status: "queued",
              queuePosition: 1,
              queueHeld: true,
              userMessageId: declinedMessage.id,
            }),
          },
        ],
      });
      yield* service.upsert({ ...input, sendMode: "queue" });
      yield* TestClock.adjust("61 seconds");
      yield* runPoll();
      const [blocked] = (yield* service.list()).tasks;
      expect(blocked?.lastRunStatus).toBe("failed");
      expect(blocked?.lastRunError).toBe(
        "A previous occurrence is held in the thread queue. Resume or remove it to run this task again.",
      );
      expect(yield* queuedOccurrences).toBe(1);

      // The prior run can finish while the poll is looking up its held occurrence.
      yield* sql`UPDATE scheduled_tasks SET last_run_status = 'succeeded', last_run_error = NULL
        WHERE task_id = ${task.id}`;
      yield* Ref.set(outcomeDuringLookup, true);
      yield* TestClock.adjust("61 seconds");
      yield* runPoll();
      const [raced] = (yield* service.list()).tasks;
      expect(raced?.lastRunStatus).toBe("failed");
      expect(raced?.lastRunError).toBe("Provider failed");
      expect(Date.parse(raced?.nextRunAt ?? "")).toBeGreaterThan(
        Date.parse(blocked?.nextRunAt ?? ""),
      );

      // Run now is an explicit request, so it still queues behind the held one.
      yield* service.runNow({ id: task.id });
      expect(yield* queuedOccurrences).toBe(2);

      // Once the queued copies start, the next interval sends again.
      const beforeStart = yield* threadManagement.getThreadRecords(threadId, ["runs"]);
      const queuedRuns = beforeStart.runs.filter((run) => run.status === "queued");
      const nowRunning = yield* DateTime.now;
      yield* eventSink.write({
        events: queuedRuns.map((run, index) => ({
          id: EventId.make(`seed:busy:start-queued:${index}`),
          type: "run.updated" as const,
          threadId,
          occurredAt: nowRunning,
          payload: { ...run, status: "running" as const, startedAt: nowRunning },
        })),
      });
      yield* TestClock.adjust("61 seconds");
      yield* runPoll();
      expect(yield* queuedOccurrences).toBe(1);
      const [resumed] = (yield* service.list()).tasks;
      expect(resumed?.lastRunStatus).toBe("succeeded");
      expect(resumed?.lastRunError).toBeNull();

      // A one-time task's only scheduled occurrence still sends behind a queued Run now.
      const { task: once } = yield* service.upsert(
        yield* decodeUpsertInput({
          id: "scheduled-task:busy-thread-once",
          title: "Check once",
          prompt: "Check once",
          enabled: true,
          schedule: {
            type: "once",
            runAt: DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 60 })),
          },
          projectId,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );
      yield* service.runNow({ id: once.id });
      yield* TestClock.adjust("61 seconds");
      yield* runPoll(once.id);
      expect(yield* queuedOccurrencesOf(once.id)).toBe(2);
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "idle polls still wake for tasks saved later, recorded due times, and beside far-future tasks",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
      const launched = yield* Deferred.make<string>();
      const serviceLayer = makeScheduledTaskServiceLayer({
        decorateLaunch: (real) => ({
          ...real,
          isNonGitProject: () => Effect.succeed(false),
          launch: (input) =>
            Deferred.succeed(launched, input.title).pipe(
              Effect.as(makeStubLaunchResult(ThreadId.make("thread-idle-poll"), input)),
            ),
        }),
      });
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        // The first poll finds no tasks and remembers that nothing is due.
        yield* TestClock.adjust("6 seconds");
        // Its year-10000+ next run sorts first as text; it must not hide the task below.
        yield* service.upsert(
          yield* decodeUpsertInput({
            title: "Far future",
            prompt: "Review the open pull requests.",
            enabled: true,
            schedule: { type: "interval", everyMs: 3e14 },
            projectId: "project-idle-poll",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        const created = yield* service.upsert(
          yield* decodeUpsertInput({
            title: "Idle poll",
            prompt: "Review the open pull requests.",
            enabled: true,
            schedule: { type: "interval", everyMs: 60_000 },
            projectId: "project-idle-poll",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        // This poll records the new task's due time; the later ones must still fire it.
        yield* TestClock.adjust("6 seconds");
        yield* TestClock.adjust("60 seconds");
        expect(yield* Deferred.await(launched)).toBe(created.task.title);
      }).pipe(Effect.provide(serviceLayer));
    }),
);

it.effect("a fixed-time slot missed while the server was off shows on the task", () =>
  Effect.gen(function* () {
    const at = (hour: number, minute = 0, day = 1) =>
      DateTime.makeZonedUnsafe(
        { year: 2026, month: 7, day, hour, minute, second: 0, millisecond: 0 },
        { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
      );
    yield* TestClock.setTime(DateTime.toEpochMillis(at(8)));
    const launches = yield* Ref.make(0);
    const sql = yield* SqlClient.SqlClient;
    const withServer = <A, E>(
      effect: Effect.Effect<A, E, ScheduledTaskService.ScheduledTaskService>,
    ) =>
      effect.pipe(
        Effect.provide(
          Layer.fresh(
            makeScheduledTaskServiceLayer({
              sql,
              decorateLaunch: (real) => ({
                ...real,
                isNonGitProject: () => Effect.succeed(false),
                launch: (input) =>
                  Ref.update(launches, (count) => count + 1).pipe(
                    Effect.as(makeStubLaunchResult(ThreadId.make("thread-missed-slot"), input)),
                  ),
              }),
            }),
          ),
        ),
      );

    const taskId = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert(
          yield* decodeUpsertInput({
            title: "Morning bookkeeping",
            prompt: "Update yesterday's notes.",
            enabled: true,
            schedule: { type: "fixed_time", timeOfDay: "09:00" },
            projectId: "project-missed-slot",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        yield* service.runNow({ id: task.id });
        return task.id;
      }),
    );

    // The server is off across the 09:00 slot and comes back at 09:30.
    yield* TestClock.setTime(DateTime.toEpochMillis(at(9, 30)));
    const [listed] = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        return (yield* service.list()).tasks;
      }),
    );

    expect(listed?.id).toBe(taskId);
    expect(yield* Ref.get(launches)).toBe(1);
    expect(listed?.nextRunAt).toBe(DateTime.formatIso(DateTime.toUtc(at(9, 0, 2))));
    // The skipped slot must not read as the earlier manual run's clean success.
    expect({ status: listed?.lastRunStatus, error: listed?.lastRunError }).not.toEqual({
      status: "succeeded",
      error: null,
    });

    // Off again across the next slot, it comes back five minutes into the one after: that one runs.
    yield* TestClock.setTime(DateTime.toEpochMillis(at(9, 5, 3)));
    const [later] = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        return (yield* service.list()).tasks;
      }),
    );

    expect(yield* Ref.get(launches)).toBe(2);
    expect(later?.nextRunAt).toBe(DateTime.formatIso(DateTime.toUtc(at(9, 0, 4))));

    // It stops during that run and stays off across the next slot. Five minutes into the one
    // after, that one runs too.
    yield* sql`UPDATE scheduled_tasks SET last_run_status = 'running'`;
    yield* TestClock.setTime(DateTime.toEpochMillis(at(9, 5, 5)));
    const [recovered] = yield* withServer(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        return (yield* service.list()).tasks;
      }),
    );

    expect(yield* Ref.get(launches)).toBe(3);
    expect(recovered?.nextRunAt).toBe(DateTime.formatIso(DateTime.toUtc(at(9, 0, 6))));

    // The slot was saved an hour's zone to the east, so its 09:00 is 08:00 here. The day still
    // gets one run, at 09:00 here.
    yield* sql`UPDATE scheduled_tasks SET next_run_at = ${DateTime.formatIso(DateTime.toUtc(at(8, 0, 6)))}`;
    const pollAt = (time: DateTime.Zoned) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(time));
        return yield* withServer(
          Effect.gen(function* () {
            const service = yield* ScheduledTaskService.ScheduledTaskService;
            yield* TestClock.adjust("6 seconds");
            return (yield* service.list()).tasks[0]?.nextRunAt;
          }),
        );
      });
    expect(yield* pollAt(at(8, 0, 6))).toBe(DateTime.formatIso(DateTime.toUtc(at(9, 0, 6))));
    expect(yield* Ref.get(launches)).toBe(3);
    expect(yield* pollAt(at(9, 0, 6))).toBe(DateTime.formatIso(DateTime.toUtc(at(9, 0, 7))));
    expect(yield* Ref.get(launches)).toBe(4);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "holds a fresh-session occurrence while the previous one awaits its background work",
  () =>
    Effect.gen(function* () {
      const startIso = "2026-07-01T09:00:00.000Z";
      const startAt = DateTime.makeUnsafe(startIso);
      yield* TestClock.setTime(Date.parse(startIso));

      const taskId = ScheduledTaskId.make("scheduled-task:awaiting");
      const projectId = ProjectId.make("project-awaiting");
      const threadId = ThreadId.make("thread:awaiting");
      const previousRunId = RunId.make("run:previous");
      const previousMessageId = MessageId.make("message:previous");
      const providerThreadId = ProviderThreadId.make("provider-thread:previous");

      const sends = yield* Ref.make(0);
      const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
      const serviceLayer = makeScheduledTaskServiceLayer({
        scheduler: {
          register: (name, work) =>
            name !== "scheduled-tasks"
              ? Effect.void
              : Effect.context<Effect.Services<typeof work>>().pipe(
                  Effect.flatMap((context) =>
                    Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                  ),
                ),
        },
        decorateLaunch: (real) => ({
          ...real,
          isNonGitProject: () => Effect.succeed(false),
        }),
        decorateThreadManagement: (real) => ({
          ...real,
          sendToThread: (input) =>
            Ref.update(sends, (count) => count + 1).pipe(Effect.andThen(real.sendToThread(input))),
        }),
      });

      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const service = yield* ScheduledTaskService.ScheduledTaskService;

        // Seed the previous occurrence that ended its turn while awaiting a running background command.
        const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
        const claudeModel = { instanceId: claudeInstanceId, model: "claude-haiku-4-5" };
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("seed:awaiting:thread"),
              type: "thread.created",
              threadId,
              occurredAt: startAt,
              payload: makeThread(threadId, startAt, {
                projectId,
                providerInstanceId: claudeInstanceId,
                modelSelection: claudeModel,
                activeProviderThreadId: providerThreadId,
              }),
            },
            {
              id: EventId.make("seed:awaiting:provider-thread"),
              type: "provider-thread.updated",
              threadId,
              occurredAt: startAt,
              payload: makeProviderThread(threadId, providerThreadId, startAt, {
                driver: ProviderDriverKind.make("claudeAgent"),
                providerInstanceId: claudeInstanceId,
                status: "idle",
                pendingBackgroundTasks: [
                  {
                    kind: "command",
                    taskId: "bg-1",
                    runId: previousRunId,
                    awaited: true,
                  },
                ],
              }),
            },
            {
              id: EventId.make("seed:awaiting:run"),
              type: "run.created",
              threadId,
              occurredAt: startAt,
              payload: makeRun(threadId, previousRunId, startAt, {
                status: "completed",
                providerInstanceId: claudeInstanceId,
                modelSelection: claudeModel,
                providerThreadId,
                // A steering restart replaced the input; the first prompt still names the task.
                userMessageId: MessageId.make("message:restart"),
              }),
            },
            {
              id: EventId.make("seed:awaiting:message"),
              type: "message.updated",
              threadId,
              occurredAt: startAt,
              payload: makeMessage(threadId, previousMessageId, startAt, {
                runId: previousRunId,
                role: "user",
                text: "Run the check",
                scheduledTaskId: taskId,
              }),
            },
            {
              id: EventId.make("seed:awaiting:prompt"),
              type: "turn-item.updated",
              threadId,
              occurredAt: startAt,
              payload: {
                id: TurnItemId.make("turn-item:previous"),
                threadId,
                runId: previousRunId,
                nodeId: null,
                providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 100,
                status: "completed",
                title: null,
                startedAt: startAt,
                completedAt: startAt,
                updatedAt: startAt,
                type: "user_message",
                createdBy: "user",
                creationSource: "web",
                messageId: previousMessageId,
                inputIntent: "turn_start",
                text: "Run the check",
                attachments: [],
                scheduledTaskId: taskId,
              },
            },
          ],
        });

        yield* service.upsert(
          yield* decodeUpsertInput({
            id: taskId,
            title: "Run the check",
            prompt: "Run the check",
            enabled: true,
            schedule: { type: "interval", everyMs: 60_000 },
            projectId,
            threadId,
            threadMode: "fresh_session",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );

        yield* TestClock.adjust("61 seconds");
        yield* Effect.flatten(Ref.get(runDueWork));

        expect(yield* Ref.get(sends)).toBe(0);
      }).pipe(Effect.provide(serviceLayer));
    }),
);

it.effect("a dispatch that never returns does not stop other due tasks", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const launched = yield* Ref.make<ReadonlyArray<string>>([]);
    const serviceLayer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: (input) =>
          Ref.update(launched, (titles) => [...titles, input.title]).pipe(
            Effect.andThen(
              input.title === "Hangs"
                ? Effect.never
                : Effect.succeed(
                    makeStubLaunchResult(ThreadId.make(`thread-${input.title}`), input),
                  ),
            ),
          ),
        isNonGitProject: () => Effect.succeed(false),
      }),
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const upsert = (title: string) =>
        decodeUpsertInput({
          title,
          prompt: "Review the open pull requests.",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: "project-hung-dispatch",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }).pipe(Effect.flatMap(service.upsert));
      yield* upsert("Hangs");
      yield* TestClock.adjust("1 second");
      yield* upsert("Healthy");
      // Both are due within one tick; the first one's launch never returns.
      for (let minute = 0; minute < 5; minute++) yield* TestClock.adjust("61 seconds");
      expect(yield* Ref.get(launched)).toContain("Healthy");
    }).pipe(Effect.provide(serviceLayer));
  }),
);

it.effect(
  "handles per-task fixed_time timeZone across save, edit, clear, resume, validation, and DST due runs",
  () =>
    Effect.gen(function* () {
      vi.stubEnv("TZ", "UTC");
      yield* TestClock.setTime(Date.parse("2026-03-08T04:00:00.000Z"));
      const launches = yield* Ref.make(0);
      const serviceLayer = makeScheduledTaskServiceLayer({
        sql: yield* SqlClient.SqlClient,
        decorateLaunch: (real) => ({
          ...real,
          launch: (request) =>
            Ref.updateAndGet(launches, (count) => count + 1).pipe(
              Effect.map((count) =>
                makeStubLaunchResult(ThreadId.make(`thread-tz-${count}`), request),
              ),
            ),
          isNonGitProject: () => Effect.succeed(false),
        }),
      });
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const sql = yield* SqlClient.SqlClient;
        const base = {
          id: "scheduled-task:tz-task",
          title: "Morning NY",
          prompt: "Check NY status.",
          enabled: true,
          projectId: "project-tz",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        };

        // Invalid timeZone rejected even when bypassed past schema decode and disabled.
        const rawInvalid = {
          ...(yield* decodeUpsertInput({
            ...base,
            enabled: false,
            schedule: { type: "fixed_time", timeOfDay: "09:00", timeZone: "UTC" },
          })),
          schedule: {
            type: "fixed_time" as const,
            timeOfDay: "09:00",
            timeZone: "Invalid/Zone",
          },
        };
        const invalidSave = yield* service.upsert(rawInvalid).pipe(Effect.flip);
        expect(invalidSave.message).toBe("Invalid time zone.");

        // 2026-03-08 04:00Z is Sat 23:00 EST in New York; Sunday 09:00 EDT is 13:00Z.
        const created = yield* service.upsert(
          yield* decodeUpsertInput({
            ...base,
            schedule: {
              type: "fixed_time",
              timeOfDay: "09:00",
              weekdays: [0],
              timeZone: "America/New_York",
            },
          }),
        );
        expect(created.task.nextRunAt).toBe("2026-03-08T13:00:00.000Z");

        // Editing timeZone recomputes nextRunAt; clearing returns to server TZ (UTC).
        const london = yield* service.upsert(
          yield* decodeUpsertInput({
            ...base,
            schedule: {
              type: "fixed_time",
              timeOfDay: "09:00",
              weekdays: [0],
              timeZone: "Europe/London",
            },
          }),
        );
        expect(london.task.nextRunAt).toBe("2026-03-08T09:00:00.000Z");

        const cleared = yield* service.upsert(
          yield* decodeUpsertInput({
            ...base,
            schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [0] },
          }),
        );
        expect(cleared.task.schedule).toEqual({
          type: "fixed_time",
          timeOfDay: "09:00",
          weekdays: [0],
        });
        expect(cleared.task.nextRunAt).toBe("2026-03-08T09:00:00.000Z");

        // Spring-forward gap: 02:30 America/New_York on 2026-03-08 runs at 03:30 EDT (07:30Z).
        const spring = yield* service.upsert(
          yield* decodeUpsertInput({
            ...base,
            schedule: {
              type: "fixed_time",
              timeOfDay: "02:30",
              timeZone: "America/New_York",
            },
          }),
        );
        expect(spring.task.nextRunAt).toBe("2026-03-08T07:30:00.000Z");

        // Toggling skipIfRunning preserves nextRunAt on the pending schedule.
        const toggledSkip = yield* service.upsert(
          yield* decodeUpsertInput({
            ...base,
            schedule: {
              type: "fixed_time",
              timeOfDay: "02:30",
              timeZone: "America/New_York",
              skipIfRunning: true,
            },
          }),
        );
        expect(toggledSkip.task.nextRunAt).toBe("2026-03-08T07:30:00.000Z");
        expect(
          toggledSkip.task.schedule.type === "fixed_time"
            ? toggledSkip.task.schedule.skipIfRunning
            : undefined,
        ).toBe(true);

        // Pause and resume recomputes using the stored task timeZone.
        yield* service.setEnabled({ id: created.task.id, enabled: false });
        const resumed = yield* service.setEnabled({ id: created.task.id, enabled: true });
        expect(resumed.task.nextRunAt).toBe("2026-03-08T07:30:00.000Z");

        // Due run fires at 07:30Z and advances to 2026-03-09 02:30 EDT (06:30Z).
        yield* TestClock.setTime(Date.parse("2026-03-08T07:30:00.000Z"));
        yield* TestClock.adjust("6 seconds");
        expect(yield* Ref.get(launches)).toBe(1);
        const [afterSpring] = (yield* service.list()).tasks;
        expect(afterSpring?.nextRunAt).toBe("2026-03-09T06:30:00.000Z");

        // Corrupt stored timeZone cannot be resumed.
        yield* service.setEnabled({ id: created.task.id, enabled: false });
        yield* sql`UPDATE scheduled_tasks SET schedule_json = '{"type":"fixed_time","timeOfDay":"09:00","timeZone":"Invalid/Zone"}' WHERE task_id = ${created.task.id}`;
        const badResume = yield* service
          .setEnabled({ id: created.task.id, enabled: true })
          .pipe(Effect.flip);
        expect(badResume.message).toBe("Could not decode schedule task row.");
      }).pipe(Effect.provide(serviceLayer));
    }).pipe(
      Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
      Effect.provide(SqlitePersistence.layerMemory),
    ),
);

it.effect(
  "skips overlapping scheduled runs on new threads only when skipIfRunning is enabled",
  () =>
    Effect.gen(function* () {
      vi.stubEnv("TZ", "UTC");
      const start = Date.parse("2026-07-01T08:59:00.000Z");
      yield* TestClock.setTime(start);
      const sql = yield* SqlClient.SqlClient;
      const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
      const launchedByTask = yield* Ref.make<ReadonlyArray<{ taskId: string; threadId: string }>>(
        [],
      );
      let nextThread = 0;

      const recordProjectedRun = (input: {
        taskId: string;
        threadId: string;
        runId: string;
        messageId: string;
        at: string;
        status: string;
      }) =>
        Effect.all(
          [
            sql`INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, archived_at, deleted_at, payload_json
            ) VALUES (
              ${input.threadId}, 'project-skip', 'Run', 'codex', 'full-access', 'default',
              ${input.at}, ${input.at}, NULL, NULL,
              ${JSON.stringify({ id: input.threadId, projectId: "project-skip", deletedAt: null })}
            )`,
            sql`INSERT INTO orchestration_v2_projection_runs (
              run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
            ) VALUES (
              ${input.runId}, ${input.threadId}, 1, 'codex', ${input.status}, ${input.at}, NULL,
              ${JSON.stringify({
                id: input.runId,
                threadId: input.threadId,
                ordinal: 1,
                provider: "codex",
                status: input.status,
                requestedAt: input.at,
                completedAt: null,
                userMessageId: input.messageId,
              })}
            )`,
            sql`INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
            ) VALUES (
              ${input.messageId}, ${input.threadId}, ${input.runId}, NULL, 'user', 0, ${input.at}, ${input.at},
              ${JSON.stringify({
                id: input.messageId,
                threadId: input.threadId,
                runId: input.runId,
                role: "user",
                text: "Run",
                scheduledTaskId: input.taskId,
                createdAt: input.at,
                updatedAt: input.at,
              })}
            )`,
          ],
          { discard: true },
        );

      const serviceLayer = makeScheduledTaskServiceLayer({
        sql,
        scheduler: {
          register: (name, work) =>
            name !== "scheduled-tasks"
              ? Effect.void
              : Effect.context<Effect.Services<typeof work>>().pipe(
                  Effect.flatMap((context) =>
                    Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                  ),
                ),
        },
        decorateLaunch: (real) => ({
          ...real,
          isNonGitProject: () => Effect.succeed(false),
          launch: (input) =>
            Effect.gen(function* () {
              nextThread += 1;
              const threadId = `thread-skip-${nextThread}`;
              const taskId = input.initialMessage?.scheduledTaskId ?? "";
              const messageId = input.initialMessage?.messageId ?? `msg-${nextThread}`;
              yield* Ref.update(launchedByTask, (items) => [...items, { taskId, threadId }]);
              yield* recordProjectedRun({
                taskId,
                threadId,
                runId: `run-skip-${nextThread}`,
                messageId,
                at: DateTime.formatIso(DateTime.toUtc(yield* DateTime.now)),
                status: "running",
              });
              return makeStubLaunchResult(ThreadId.make(threadId), input);
            }).pipe(Effect.orDie),
        }),
        decorateThreadManagement: (real) => ({
          ...real,
          getThreadShell: () => Effect.succeed(null),
        }),
      });

      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task: guarded } = yield* service.upsert(
          yield* decodeUpsertInput({
            id: "scheduled-task:skip-guarded",
            title: "Guarded",
            prompt: "Run guarded.",
            enabled: true,
            schedule: {
              type: "fixed_time",
              timeOfDay: "09:00",
              timeZone: "UTC",
              skipIfRunning: true,
            },
            projectId: "project-skip",
            threadMode: "new_thread",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        const { task: legacy } = yield* service.upsert(
          yield* decodeUpsertInput({
            id: "scheduled-task:skip-legacy",
            title: "Legacy",
            prompt: "Run legacy.",
            enabled: true,
            schedule: { type: "fixed_time", timeOfDay: "09:00", timeZone: "UTC" },
            projectId: "project-skip",
            threadMode: "new_thread",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );

        // Day 1: both launch; both dispatch rows become 'succeeded' while runs stay 'running'.
        yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
        yield* Effect.flatten(Ref.get(runDueWork));
        expect((yield* Ref.get(launchedByTask)).map((entry) => entry.taskId)).toEqual([
          guarded.id,
          legacy.id,
        ]);
        const activity = yield* service.activity();
        expect(activity.runs.map((run) => [run.taskId, run.status, run.number])).toEqual([
          [legacy.id, "running", 1],
          [guarded.id, "running", 1],
        ]);

        // Day 2: guarded skips (active projected run), legacy still launches a new thread.
        yield* TestClock.setTime(Date.parse("2026-07-02T09:00:00.000Z"));
        yield* Effect.flatten(Ref.get(runDueWork));
        const afterDay2 = yield* Ref.get(launchedByTask);
        expect(afterDay2.filter((entry) => entry.taskId === guarded.id)).toHaveLength(1);
        expect(afterDay2.filter((entry) => entry.taskId === legacy.id)).toHaveLength(2);
        const guardedAfterDay2 = (yield* service.list()).tasks.find(
          (task) => task.id === guarded.id,
        );
        expect(guardedAfterDay2?.nextRunAt).toBe("2026-07-03T09:00:00.000Z");
        expect(guardedAfterDay2?.runCount).toBe(1);
        expect(guardedAfterDay2?.lastRunStatus).toBe("succeeded");

        // Manual runNow is still allowed while a projected run is active.
        const manual = yield* service.runNow({ id: guarded.id });
        expect(manual.threadId).toBe(ThreadId.make("thread-skip-4"));

        // Completing both projected runs unblocks Day 3.
        yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = '2026-07-02T10:00:00.000Z' WHERE run_id IN ('run-skip-1', 'run-skip-4')`;
        yield* TestClock.setTime(Date.parse("2026-07-03T09:00:00.000Z"));
        yield* Effect.flatten(Ref.get(runDueWork));
        const afterDay3 = yield* Ref.get(launchedByTask);
        expect(afterDay3.filter((entry) => entry.taskId === guarded.id)).toHaveLength(3);
      }).pipe(Effect.provide(serviceLayer));
    }).pipe(
      Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
      Effect.provide(SqlitePersistence.layerMemory),
    ),
);
