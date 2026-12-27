import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  TurnItemId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const startAt = DateTime.makeUnsafe(startMs);
    const queries = yield* Queue.unbounded<number>();
    const settings = {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: false,
    };

    const databaseLayer = SqlitePersistence.layerMemory;
    const baseRuntime = ProviderReplayHarness.layerWithRegistry(
      { name: "usage-limit-recovery-worker" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer, runEffectWorker: false, settings },
    );
    const observedProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: (now) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
              Effect.andThen(store.getLimitRecoveryCandidates(now)),
            ),
        });
      }),
    ).pipe(Layer.provide(baseRuntime));

    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedProjectionStore,
      Scheduler.layer,
      ServerSettings.layerTest(settings),
    );

    const threadId = ThreadId.make("thread:limit-recovery-idle-sweep");
    const armedRunId = RunId.make("run:limit-recovery-armed");
    const failedRunId = RunId.make("run:limit-recovery-failed");

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      // Seed one armed thread whose resetAt is 60s ahead so SQLite reports a 60s wake time.
      const thread = makeThread(threadId, startAt, {
        limitRecovery: {
          runId: armedRunId,
          resetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000)),
          autoResume: true,
        },
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("event:limit-sweep:thread", thread, startAt),
          runEvent(
            "event:limit-sweep:armed-run",
            "run.created",
            makeRun(threadId, armedRunId, startAt, {
              status: "completed",
              completedAt: startAt,
            }),
            startAt,
          ),
        ],
      });

      yield* Layer.build(UsageLimitRecoveryWorker.layer);

      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);

      const streamingEvent: OrchestrationV2DomainEvent = turnItemUpdatedEvent(
        "event:limit-sweep:assistant-delta",
        {
          id: TurnItemId.make("item:limit-sweep:assistant"),
          threadId,
          runId: armedRunId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: DateTime.makeUnsafe(startMs + 60_000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(startMs + 60_000),
          type: "assistant_message",
          messageId: MessageId.make("message:limit-sweep:assistant"),
          text: "working",
          streaming: true,
        },
        DateTime.makeUnsafe(startMs + 60_000),
      );
      yield* sink.write({ events: [streamingEvent] });
      yield* TestClock.adjust("30 seconds");

      const failedAt = DateTime.makeUnsafe(startMs + 90_000);
      yield* sink.write({
        events: [
          runEvent(
            "event:limit-sweep:failed-run",
            "run.updated",
            makeRun(threadId, failedRunId, failedAt, {
              ordinal: 2,
              status: "failed",
              completedAt: failedAt,
            }),
            failedAt,
          ),
        ],
      });
      yield* TestClock.adjust("5 seconds");
      // A streaming item does not wake the worker; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(workerDeps));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("arms recent resets but only honors explicit thread choices after disabling auto-resume", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert(arm?.type === "thread.metadata.update" && arm.limitRecovery != null);
    const recovery = { ...arm.limitRecovery, autoResume: true, requestId: arm.commandId };
    const armed = { ...thread, limitRecovery: recovery };
    const resume = limitRecoveryCommand(armed, true, nowMs);
    assert(resume?.type === "message.dispatch");
    assert.isNull(limitRecoveryCommand(armed, false, nowMs));
    assert.deepEqual(limitRecoveryCommand(armed, true, nowMs + 1), resume);

    const manual = { ...recovery, requestId: CommandId.make("recovery:choice") };
    const requested = limitRecoveryCommand({ ...thread, limitRecovery: manual }, false, nowMs);
    assert(requested?.type === "message.dispatch");
    assert.equal(requested.usageLimitRecoveryRequestId, manual.requestId);
    assert.isNull(
      limitRecoveryCommand(
        { ...thread, limitRecovery: { ...manual, autoResume: false } },
        true,
        nowMs,
      ),
    );

    // A refused continuation retries for the choice made on the run it continued.
    const refused = {
      ...thread,
      latestRunId: RunId.make("run:refused"),
      refusedContinuationOfRunId: recovery.runId,
    };
    assert.isNull(limitRecoveryCommand({ ...refused, limitRecovery: recovery }, false, nowMs));
    const carry = limitRecoveryCommand({ ...refused, limitRecovery: manual }, false, nowMs);
    assert(carry?.type === "thread.metadata.update" && carry.limitRecovery != null);
    const carried = { ...carry.limitRecovery, autoResume: true, requestId: carry.commandId };
    const retry = limitRecoveryCommand({ ...refused, limitRecovery: carried }, false, nowMs);
    assert.equal(retry?.type, "message.dispatch");
  });

  it.effect.each([
    { cancel: "after its limit", cancelStatus: "failed", resumed: false },
    { cancel: "as its limit lands", cancelStatus: "cancel_requested", resumed: false },
    { cancel: "never", cancelStatus: null, resumed: true },
  ] as const)(
    "a delegated child whose task is cancelled $cancel resumes at the reset: $resumed",
    ({ cancel, cancelStatus, resumed }) =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("claudeAgent");
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const modelSelection = { instanceId, model: "claude-test" };
        const cwd = yield* checkpointWorkspace("task-cancel-usage-limit");
        let limitInFlight: Effect.Effect<void> = Effect.void;
        const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
        const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd,
          capabilities: ClaudeProviderCapabilities,
          turns,
          onInterrupt: () => Effect.suspend(() => limitInFlight),
        });
        const sweeps = new Map<string, Effect.Effect<void>>();
        const base = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-task-cancel-usage-limit-",
          name: "task-cancel-usage-limit",
          adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
          settings: { autoResumeLimitedThreads: true },
          environmentDescriptor: descriptorOf(
            EnvironmentId.make("environment:task-cancel-limit"),
            "Task Cancel Limit",
          ),
        });
        const layerTest = Layer.merge(
          OrchestratorMcpService.layer,
          UsageLimitRecoveryWorker.layer.pipe(
            Layer.provide(
              Layer.succeed(Scheduler.Scheduler, {
                register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                  Effect.gen(function* () {
                    const context = yield* Effect.context<R>();
                    sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                  }),
              }),
            ),
          ),
        ).pipe(Layer.provideMerge(base));

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const parentThreadId = ThreadId.make("thread:task-cancel-limit-parent");
          // Read the cursor before forking: `streamDomainEvents` reads it only once the fiber
          // runs, so an event committed in between would be missed and the join would hang.
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            eventSink
              .latestSequence()
              .pipe(
                Effect.flatMap((afterSequence) =>
                  orchestrator
                    .streamDomainEventsFrom(afterSequence)
                    .pipe(
                      Stream.filter(predicate),
                      Stream.take(1),
                      Stream.runDrain,
                      Effect.forkScoped,
                    ),
                ),
              );
          const turnRunning = () =>
            watch(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-parent"),
            threadId: parentThreadId,
            projectId: ProjectId.make("project:task-cancel-limit"),
            title: "Parent",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const parentRunning = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-parent"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:start-parent"),
            text: "Delegate a review",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(parentRunning);
          const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
          const childRunning = yield* turnRunning();
          const delegation = {
            type: "delegated_task.request",
            commandId: CommandId.make("delegate"),
            parentThreadId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task: "Review the change",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          } as const;
          yield* orchestrator.dispatch(delegation);
          yield* worker.drain();
          yield* Fiber.join(childRunning);
          const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
          const childThreadId = task.childThreadId!;
          const child = turns.find((entry) => entry.turn.threadId === childThreadId)!;
          const childTurn = (yield* orchestrator.getThreadProjection(childThreadId))
            .providerTurns[0]!;
          const sweep = Effect.andThen(
            Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
            worker.drain(),
          );
          const scope: McpInvocationScope = {
            environmentId: EnvironmentId.make("environment:task-cancel-limit"),
            requestNamespace: "provider-session:task-cancel-limit",
            thread: {
              threadId: parentThreadId,
              providerSessionId: "provider-session:task-cancel-limit",
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };
          const cancelTask = Effect.gen(function* () {
            const result = yield* service.cancelTask(scope, {
              taskId: task.id,
              clientRequestId: "cancel-task",
            });
            yield* worker.drain();
            return result.status;
          });
          const now = yield* DateTime.now;
          const childFailed = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === child.turn.runId &&
              event.payload.status === "failed",
          );
          const hitLimit = Effect.forEach(
            [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: { ...childTurn, status: "failed", completedAt: now },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: childTurn.providerThreadId,
                providerTurnId: childTurn.id,
                runOrdinal: child.turn.runOrdinal,
                failureItemOrdinal: 1,
                status: "failed",
                failure: {
                  class: "usage_limit",
                  message: "Claude usage limit reached.",
                  code: null,
                  retryable: null,
                  resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
                },
                threadDisposition: "reusable",
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
            (event) => Queue.offer(child.events, event),
            { discard: true },
          );
          let cancelled: string | null = null;
          if (cancel === "as its limit lands") {
            limitInFlight = hitLimit;
            cancelled = yield* cancelTask;
          } else {
            yield* hitLimit;
          }
          yield* Fiber.join(childFailed);
          yield* worker.drain();
          yield* sweep;
          if (cancel === "after its limit") cancelled = yield* cancelTask;
          if (cancel === "never") {
            const sibling = { ...delegation, commandId: CommandId.make("waiting-sibling") };
            yield* orchestrator.dispatch(sibling);
            const siblings = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents;
            const parked = yield* Deferred.make<void>();
            const start = yield* worker
              .runOnce({
                launchSlot: { capacity: 1, release: Deferred.succeed(parked, undefined) },
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(parked);
            yield* TestClock.adjust("59 seconds");
            yield* orchestrator.dispatch(sibling);
            assert.deepEqual(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.map(
                (item) => item.id,
              ),
              siblings.map((item) => item.id),
            );
            assert.lengthOf(turns, 2);
            yield* service.cancelTask(scope, {
              taskId: siblings.find((item) => item.id !== task.id)!.id,
              clientRequestId: "cancel-waiting",
            });
            yield* Fiber.join(start);
            yield* TestClock.adjust("1 second");
            assert.lengthOf(turns, 2);
          }
          assert.equal(cancelled, cancelStatus);
          if (cancel !== "never") yield* TestClock.adjust("1 minute");
          yield* sweep;
          const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
          assert.deepEqual(
            childAfter.messages.flatMap((message) =>
              message.role === "user" ? [message.text] : [],
            ),
            resumed ? ["Review the change", "Continue where you left off."] : ["Review the change"],
          );
        }).pipe(Effect.provide(layerTest));
      }),
  );
});

// The batch quota guard, applied to an unattended resume after a usage-limit reset.
const GUARD_START = Date.parse("2026-07-02T09:00:00.000Z");
const codex = ProviderInstanceId.make("codex");
const armedThread: ProjectionStore.ProjectionLimitRecoveryCandidate = {
  id: ThreadId.make("thread:guarded"),
  status: "failed",
  lastErrorClass: "usage_limit",
  usageLimitResetAt: "2026-07-02T08:00:00.000Z",
  latestRunId: RunId.make("run:guarded"),
  latestRunCompletedAt: DateTime.makeUnsafe(Date.parse("2026-07-02T07:00:00.000Z")),
  updatedAt: DateTime.makeUnsafe(Date.parse("2026-07-02T07:00:00.000Z")),
  archivedAt: null,
  settledOverride: null,
  pendingRuntimeRequest: null,
  limitRecovery: {
    runId: RunId.make("run:guarded"),
    resetAt: "2026-07-02T08:00:00.000Z",
    autoResume: true,
  },
  snoozedUntil: null,
  providerInstanceId: codex,
};
const reading = (usedPercent: number, checkedAtMs: number) =>
  ({
    checkedAt: DateTime.formatIso(DateTime.makeUnsafe(checkedAtMs)),
    windows: [{ id: "weekly", label: "Weekly", usedPercent }],
  }) as never;

const guardedSweep = (input: {
  readonly registry: boolean;
  readonly usage: Ref.Ref<unknown>;
  readonly refreshed: Queue.Queue<number>;
  readonly dispatched: Queue.Queue<string>;
  readonly afterRefresh: (nowMs: number) => unknown;
  readonly guard?: number | null;
  readonly autoResume?: () => boolean;
  readonly pendingReset?: string;
  /** How long the usage read takes; the test clock moves on by this much during it. */
  readonly refreshTakes?: Duration.Input;
  readonly refreshFails?: boolean;
  /** Receives "settled" when a sweep ends without acting. */
  readonly settled?: Queue.Queue<string>;
}) => {
  // A resumed thread runs again, so it is no longer a recovery candidate.
  const resumed = Ref.makeUnsafe(false);
  return UsageLimitRecoveryWorker.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Scheduler.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getLimitRecoveryCandidates: ({ includePendingResumes }) =>
            Ref.get(resumed).pipe(
              Effect.map((done) => {
                if (done || (input.pendingReset && !includePendingResumes)) return [];
                const resetAt = input.pendingReset ?? armedThread.usageLimitResetAt!;
                return [
                  {
                    ...armedThread,
                    latestRunModel: "gpt-5.6",
                    usageLimitResetAt: resetAt,
                    limitRecovery: { ...armedThread.limitRecovery!, resetAt },
                  },
                ];
              }),
            ),
          getLimitRecoveryWakeAt: () =>
            (input.settled ? Queue.offer(input.settled, "settled") : Effect.void).pipe(
              Effect.as(null),
            ),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          dispatch: (command) =>
            Ref.set(resumed, true).pipe(
              Effect.andThen(Queue.offer(input.dispatched, command.type)),
              Effect.as({}),
            ) as never,
        }),
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamReactorEvents: () => Stream.never,
          cancelAutomaticResume: () =>
            Ref.set(resumed, true).pipe(
              Effect.andThen(Queue.offer(input.dispatched, "cancelled")),
              Effect.asVoid,
            ),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.sync(
            () =>
              ({
                autoResumeLimitedThreads: input.autoResume?.() ?? true,
                snoozeLimitedThreads: false,
                autoResumeQuotaPercent: input.guard === null ? undefined : (input.guard ?? 90),
              }) as never,
          ),
          streamChanges: Stream.never,
        }),
        input.registry
          ? Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Ref.get(input.usage).pipe(
                Effect.map((usageLimits) => [{ instanceId: codex, usageLimits }] as never),
              ),
              refreshInstance: () =>
                Effect.gen(function* () {
                  if (input.refreshTakes !== undefined) yield* TestClock.adjust(input.refreshTakes);
                  const nowMs = yield* Clock.currentTimeMillis;
                  if (!input.refreshFails) yield* Ref.set(input.usage, input.afterRefresh(nowMs));
                  yield* Queue.offer(input.refreshed, nowMs - GUARD_START);
                  return input.refreshFails ? yield* Effect.fail("usage read failed") : [];
                }) as never,
            })
          : Layer.empty,
      ),
    ),
  );
};

it.effect("disabling auto-resume cancels a future reset without checking quota", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(GUARD_START);
    const outcomes = yield* Queue.unbounded<string>();
    const refreshed = yield* Queue.unbounded<number>();
    const layer = guardedSweep({
      registry: true,
      usage: yield* Ref.make<unknown>(undefined),
      refreshed,
      dispatched: outcomes,
      settled: outcomes,
      afterRefresh: () => undefined,
      autoResume: () => false,
      pendingReset: "2026-07-02T10:00:00.000Z",
    });
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(outcomes), "cancelled");
      assert.isTrue(Option.isNone(yield* Queue.poll(refreshed)));
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "auto-resume reads stale usage again, holds near the guard, and resumes once under it",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(GUARD_START);
      // The reading is from when the limit hit, two hours ago, at 100%.
      const usage = yield* Ref.make<unknown>(reading(100, GUARD_START - 2 * 60 * 60 * 1000));
      const refreshed = yield* Queue.unbounded<number>();
      const dispatched = yield* Queue.unbounded<string>();
      const layer = guardedSweep({
        registry: true,
        usage,
        refreshed,
        dispatched,
        // The fresh read says the window is still at 95%, past the 90% guard.
        afterRefresh: (nowMs) => reading(95, nowMs),
      });
      yield* Effect.gen(function* () {
        assert.equal(yield* Queue.take(refreshed), 0);
        yield* TestClock.adjust("1 minute");
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
        // The window drops to 40%; the next re-check, five minutes on, resumes the thread once.
        yield* Ref.set(usage, reading(40, GUARD_START + 4 * 60 * 1000));
        yield* TestClock.adjust("4 minutes");
        assert.equal(yield* Queue.take(dispatched), "message.dispatch");
        // A fresh reading under the guard needs no second read.
        assert.isTrue(Option.isNone(yield* Queue.poll(refreshed)));
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("auto-resume holds when no provider usage can be read", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(GUARD_START);
    const usage = yield* Ref.make<unknown>(undefined);
    const refreshed = yield* Queue.unbounded<number>();
    const dispatched = yield* Queue.unbounded<string>();
    const layer = guardedSweep({
      registry: false,
      usage,
      refreshed,
      dispatched,
      afterRefresh: () => undefined,
    });
    yield* Effect.gen(function* () {
      yield* TestClock.adjust("12 minutes");
      assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
    }).pipe(Effect.provide(layer));
  }),
);

// The usage read takes 30 seconds, so the sweep's own clock reading is old when it returns.
describe("auto-resume after a slow usage read", () => {
  const afterSlowRead = (input: {
    readonly afterRefresh: (nowMs: number) => unknown;
    readonly autoResume?: () => boolean;
    readonly guard?: number | null;
    readonly refreshFails?: boolean;
  }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(GUARD_START);
      // The reading from when the limit hit, two hours ago, at 100%.
      const usage = yield* Ref.make<unknown>(reading(100, GUARD_START - 2 * 60 * 60 * 1000));
      const refreshed = yield* Queue.unbounded<number>();
      // Resumes and sweeps that end without acting, in order.
      const outcomes = yield* Queue.unbounded<string>();
      const layer = guardedSweep({
        ...input,
        registry: true,
        usage,
        refreshed,
        dispatched: outcomes,
        settled: outcomes,
        refreshTakes: "30 seconds",
      });
      return { refreshed, outcomes, layer };
    });

  it.effect("cancels an existing automatic resume when disabled during the quota check", () =>
    Effect.gen(function* () {
      let enabled = true;
      const { outcomes, layer } = yield* afterSlowRead({
        autoResume: () => enabled,
        afterRefresh: (nowMs) => {
          enabled = false;
          return reading(40, nowMs);
        },
      });
      yield* Effect.gen(function* () {
        assert.equal(yield* Queue.take(outcomes), "cancelled");
        enabled = true;
        yield* TestClock.adjust("5 seconds");
        assert.equal(yield* Queue.take(outcomes), "settled");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([
    { label: "as the read returns", takenBeforeReturnMs: 0 },
    { label: "partway through the read", takenBeforeReturnMs: 10_000 },
  ])(
    "resumes exactly once on a fresh reading under the guard taken $label",
    ({ takenBeforeReturnMs }) =>
      Effect.gen(function* () {
        const { refreshed, outcomes, layer } = yield* afterSlowRead({
          afterRefresh: (nowMs) => reading(40, nowMs - takenBeforeReturnMs),
        });
        yield* Effect.gen(function* () {
          assert.equal(yield* Queue.take(refreshed), 30_000);
          assert.equal(yield* Queue.take(outcomes), "message.dispatch");
          // The next sweep has nothing left to resume and reads no usage.
          yield* TestClock.adjust("5 seconds");
          assert.equal(yield* Queue.take(outcomes), "settled");
          assert.isTrue(Option.isNone(yield* Queue.poll(refreshed)));
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect.each([
    { label: "future-dated", afterRefresh: (nowMs: number) => reading(40, nowMs + 60_000) },
    { label: "stale", afterRefresh: (nowMs: number) => reading(40, nowMs - 16 * 60_000) },
    { label: "missing", afterRefresh: () => undefined },
    { label: "at the guard", afterRefresh: (nowMs: number) => reading(90, nowMs) },
    { label: "failed", afterRefresh: () => undefined, refreshFails: true },
  ])("holds and sends no implementation request when the read is $label", (row) =>
    Effect.gen(function* () {
      const { refreshed, outcomes, layer } = yield* afterSlowRead(row);
      yield* Effect.gen(function* () {
        assert.equal(yield* Queue.take(refreshed), 30_000);
        assert.equal(yield* Queue.take(outcomes), "settled");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("without the guard, resumes exactly once and never reads usage", () =>
    Effect.gen(function* () {
      const { refreshed, outcomes, layer } = yield* afterSlowRead({
        guard: null,
        afterRefresh: (nowMs) => reading(40, nowMs),
      });
      yield* Effect.gen(function* () {
        assert.equal(yield* Queue.take(outcomes), "message.dispatch");
        yield* TestClock.adjust("5 seconds");
        assert.equal(yield* Queue.take(outcomes), "settled");
        assert.isTrue(Option.isNone(yield* Queue.poll(refreshed)));
      }).pipe(Effect.provide(layer));
    }),
  );
});
