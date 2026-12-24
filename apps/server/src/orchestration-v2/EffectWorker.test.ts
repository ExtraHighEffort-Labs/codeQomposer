import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  VcsProcessExitError,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import type { Statement } from "effect/sql/Statement";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "./ProviderTurnStartService.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const threadId = ThreadId.make("thread:effect-worker-restart");
const providerThreadId = ProviderThreadId.make("provider-thread:effect-worker-restart");
const runId = RunId.make("run:effect-worker-restart");
const { layerAll: layerPersistence } = makePersistenceLayers();

function makeExecutorLayer(input: {
  readonly continueAfterRestart?: boolean;
  readonly rollback?: CheckpointRollbackService.CheckpointRollbackServiceV2Shape["execute"];
  readonly steer?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["steer"];
  readonly decorateThreads: (
    threads: ThreadManagementService.ThreadManagementService["Service"],
  ) => ThreadManagementService.ThreadManagementService["Service"];
}) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const baseRuntime = ProviderReplayHarness.layerWithRegistry(
    { name: "effect-worker-executor" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings:
        input.continueAfterRestart === true ? { continueThreadsAfterServerUpdate: true } : {},
    },
  );
  const decoratedThreads = Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      return ThreadManagementService.ThreadManagementService.of(input.decorateThreads(threads));
    }),
  ).pipe(Layer.provide(baseRuntime));
  const overrides = Layer.mergeAll(
    decoratedThreads,
    ServerSettings.layerTest(
      input.continueAfterRestart === true ? { continueThreadsAfterServerUpdate: true } : {},
    ),
    Layer.effect(
      ProviderTurnControlService.ProviderTurnControlServiceV2,
      Effect.map(ProviderTurnControlService.ProviderTurnControlServiceV2, (control) => ({
        ...control,
        ...(input.steer === undefined ? {} : { steer: input.steer }),
      })),
    ).pipe(
      Layer.provide(ProviderTurnControlService.layer),
      Layer.provide(McpAppModelContext.layer.pipe(Layer.provide(layerDatabase))),
      Layer.provide(baseRuntime),
    ),
    Layer.succeed(
      ProviderTurnStartService.ProviderTurnStartServiceV2,
      ProviderTurnStartService.ProviderTurnStartServiceV2.of({
        failStartingRun: () => Effect.void,
        start: () => Effect.void,
      }),
    ),
    Layer.succeed(
      RunFinalizationService.RunFinalizationService,
      RunFinalizationService.RunFinalizationService.of({ finalize: () => Effect.void }),
    ),
    Layer.succeed(
      RuntimeRequestService.RuntimeRequestServiceV2,
      RuntimeRequestService.RuntimeRequestServiceV2.of({ respond: () => Effect.void }),
    ),
    Layer.succeed(
      CheckpointRollbackService.CheckpointRollbackServiceV2,
      CheckpointRollbackService.CheckpointRollbackServiceV2.of({
        execute: input.rollback ?? (() => Effect.void),
      }),
    ),
  );
  return Layer.fresh(EffectWorker.layerExecutor).pipe(
    Layer.provide(Layer.merge(baseRuntime, overrides)),
  );
}

it.effect(
  "a 429 delays only that provider and retries rotate parents at the configured capacity",
  () =>
    Effect.gen(function* () {
      const launches = yield* DelegateLaunches.DelegateLaunches;
      const instance = ProviderInstanceId.make("codex");
      const context = { timedRetries: new Map<string, number>() };
      const limit = {
        id: TurnItemId.make("retry"),
        providerThreadId,
        startedAt: yield* DateTime.now,
        failure: {
          class: "transport_error",
          code: "responseStreamDisconnected",
          message: "exceeded retry limit, last status: 429 Too Many Requests",
          retryable: true,
        },
        retry: { attempt: 1, maxAttempts: null, retryDelayMs: 10_000 },
      } as const;
      yield* launches.observe(
        instance,
        {
          ...limit,
          status: "running",
          updatedAt: yield* DateTime.now,
        },
        context,
      );
      const slot = { capacity: 1, release: Effect.void };
      const started: number[] = [];
      const first = yield* Deferred.make<void>();
      const batch = yield* Effect.forEach(
        [threadId, threadId, ThreadId.make("other-parent")],
        (parent, index) =>
          Effect.gen(function* () {
            const attempt = RunAttemptId.make(String(index));
            const { valid } = yield* launches.acquire(instance, parent, attempt, slot);
            assert.isTrue(yield* valid);
            started.push(index);
            if (index === 0) yield* Deferred.await(first);
            yield* launches.finish(attempt, true);
          }).pipe(Effect.scoped),
        { concurrency: "unbounded" },
      ).pipe(Effect.forkScoped);
      yield* TestClock.adjust(9_999);
      // A failed continuation emits both a failed retry item and the turn terminal.
      const failed = { ...limit, status: "failed", updatedAt: yield* DateTime.now } as const;
      yield* launches.observe(instance, failed, context);
      yield* launches.observe(
        instance,
        { ...failed, id: TurnItemId.make("continuation") },
        context,
      );
      const independent = yield* launches
        .acquire(ProviderInstanceId.make("other"), threadId, RunAttemptId.make("other"), slot)
        .pipe(
          Effect.flatMap((admission) => admission.valid),
          Effect.scoped,
        );
      assert.isTrue(independent);
      assert.deepEqual(started, []);
      yield* TestClock.adjust(1);
      assert.deepEqual(started, [0]);
      yield* TestClock.adjust("65 seconds");
      assert.deepEqual(started, [0]);
      yield* Deferred.succeed(first, undefined);
      yield* TestClock.adjust(1);
      assert.deepEqual(started, [0, 2]);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(batch);
      assert.deepEqual(started, [0, 2, 1]);
    }).pipe(
      Effect.provide(
        DelegateLaunches.layer.pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
      ),
    ),
);

const lockedIndexMessage =
  "Git's index is locked. Wait for other Git operations to finish, then try again.";
const rollbackCheckpointId = CheckpointId.make("checkpoint:effect-worker-rollback");
const rollbackScopeId = CheckpointScopeId.make("checkpoint-scope:effect-worker-rollback");

it.effect("reports a rollback blocked by a held Git index lock only after the last attempt", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const timestamp = DateTime.formatIso(now);
    const failures = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = makeExecutorLayer({
      rollback: () =>
        Effect.fail(
          new CheckpointRollbackService.CheckpointRollbackExecutionError({
            reason: "unexpected-failure",
            threadId,
            providerThreadId,
            checkpointId: rollbackCheckpointId,
            cause: new CheckpointService.CheckpointRestoreError({
              scopeId: rollbackScopeId,
              checkpointId: rollbackCheckpointId,
              cause: new VcsProcessExitError({
                operation: "GitVcsDriverCore.restoreCheckpoint",
                command: "git",
                cwd: "/private/repo",
                exitCode: 128,
                detail: lockedIndexMessage,
                failureKind: "command-failed",
              }),
            }),
          }),
        ),
      decorateThreads: (threads) => ({
        ...threads,
        dispatch: (command) =>
          Ref.update(failures, (current) =>
            command.type === "checkpoint.rollback.fail" ? [...current, command.message] : current,
          ).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
      }),
    });
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      const rollback: EffectOutbox.OrchestrationEffectV2 = {
        id: "effect:rollback:git-lock",
        commandId: CommandId.make("command:rollback:git-lock"),
        threadId,
        request: {
          type: "provider-thread.rollback",
          providerThreadId,
          checkpointId: rollbackCheckpointId,
          scopeId: rollbackScopeId,
          restoreFiles: true,
        },
        status: "running",
        attemptCount: 1,
        availableAt: timestamp,
        leaseOwner: "test-worker",
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        lastError: null,
      };
      yield* Effect.flip(executor.execute(rollback, { willRetry: true }));
      assert.deepEqual(yield* Ref.get(failures), []);
      yield* Effect.flip(executor.execute(rollback, { willRetry: false }));
    }).pipe(Effect.provide(layer));
    assert.deepEqual(yield* Ref.get(failures), [lockedIndexMessage]);
  }),
);

it.effect("settles a delegated child once its restart continuation fails for good", () =>
  Effect.gen(function* () {
    const timestamp = DateTime.formatIso(yield* DateTime.now);
    const recovered = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
    const layer = makeExecutorLayer({
      continueAfterRestart: true,
      decorateThreads: (threads) => ({
        ...threads,
        getThreadRecords: () => Effect.fail(new Error("provider instance removed") as never),
        recoverDelegatedTask: (childThreadId) =>
          Ref.update(recovered, (ids) => [...ids, childThreadId]),
      }),
    });
    const effect: EffectOutbox.OrchestrationEffectV2 = {
      id: `effect:restart-continuation:${runId}`,
      commandId: CommandId.make("command:restart-continuation-failure"),
      threadId,
      request: { type: "provider-runtime.continue", sourceRunId: runId },
      status: "running",
      attemptCount: 1,
      availableAt: timestamp,
      leaseOwner: "test-worker",
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
      lastError: null,
    };
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(executor.execute(effect, { willRetry: true }))),
      );
      assert.deepEqual(yield* Ref.get(recovered), []);
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(executor.execute(effect, { willRetry: false }))),
      );
      assert.deepEqual(yield* Ref.get(recovered), [threadId]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a steer never reads every run of the thread", () =>
  Effect.gen(function* () {
    const timestamp = DateTime.formatIso(yield* DateTime.now);
    const providerTurnId = ProviderTurnId.make("provider-turn:steer");
    const steer: EffectOutbox.OrchestrationEffectV2 = {
      id: "effect:steer",
      commandId: CommandId.make("command:steer"),
      threadId,
      request: {
        type: "provider-turn.steer",
        providerSessionId: ProviderSessionId.make("provider-session:steer"),
        providerThreadId,
        providerTurnId,
        messageId: MessageId.make("message:steer"),
      },
      status: "running",
      attemptCount: 1,
      availableAt: timestamp,
      leaseOwner: "test-worker",
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
      lastError: null,
    };
    const readsAfter = Effect.fnUntraced(function* (
      outcome: Effect.Effect<void, ProviderTurnControlService.ProviderTurnControlError>,
    ) {
      const reads = yield* Ref.make<ReadonlyArray<"every run" | "narrowed">>([]);
      yield* Effect.gen(function* () {
        const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
        yield* Effect.exit(executor.execute(steer, { willRetry: true }));
      }).pipe(
        Effect.provide(
          makeExecutorLayer({
            steer: () => outcome,
            decorateThreads: (threads) => ({
              ...threads,
              getThreadRecords: (id, fields, filter) =>
                Ref.update(reads, (current) => [
                  ...current,
                  fields.some((field) => field === "runs") &&
                  filter?.runForMessageId === undefined &&
                  filter?.runIds === undefined
                    ? ("every run" as const)
                    : ("narrowed" as const),
                ]).pipe(Effect.andThen(threads.getThreadRecords(id, fields, filter))),
            }),
          }),
        ),
      );
      return yield* Ref.get(reads);
    });

    const accepted = yield* readsAfter(Effect.void);
    const turnEnded = yield* readsAfter(
      Effect.fail(
        new ProviderTurnControlService.ProviderTurnControlError({
          threadId,
          operation: "steer",
          providerTurnId,
          turnCompleted: true,
        }),
      ),
    );
    assert.notInclude(accepted, "every run");
    assert.notInclude(turnEnded, "every run");
  }),
);

it.effect("keeps requeueing a failed claim while the database is locked", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const effectId = "effect:worker-requeue-lock-timeout";
    const workerId = "worker-requeue-lock-timeout";
    yield* outbox.enqueue([
      {
        id: effectId,
        commandId: CommandId.make("command:worker-requeue-lock-timeout"),
        threadId,
        request: { type: "provider-runtime.continue", sourceRunId: runId },
      },
    ]);

    const lockedWrites = yield* Ref.make(3);
    const requeued = yield* Ref.make(false);
    const firstLockTimeout = yield* Deferred.make<void>();
    const layerOutbox = Layer.succeed(
      EffectOutbox.EffectOutboxV2,
      EffectOutbox.EffectOutboxV2.of({
        ...outbox,
        retry: (input) =>
          Effect.gen(function* () {
            if ((yield* Ref.getAndUpdate(lockedWrites, (count) => count - 1)) > 0) {
              yield* Deferred.succeed(firstLockTimeout, undefined);
              return yield* new EffectOutbox.EffectOutboxError({
                operation: "retry",
                effectId,
                cause: new SqlError.SqlError({
                  reason: new SqlError.LockTimeoutError({ cause: null }),
                }),
              });
            }
            const result = yield* outbox.retry(input);
            yield* Ref.set(requeued, true);
            return result;
          }),
      }),
    );
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.fail(
            new EffectWorker.OrchestrationEffectExecutionError({
              effectId,
              effectType: "provider-runtime.continue",
              cause: "simulated database is locked",
            }),
          ),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const workerFiber = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.forkChild,
    );
    yield* Deferred.await(firstLockTimeout);
    yield* TestClock.adjust(Duration.millis(99));
    assert.isFalse(yield* Ref.get(requeued));
    yield* TestClock.adjust(Duration.seconds(1));
    yield* Effect.exit(Fiber.join(workerFiber));

    assert.isTrue(yield* Ref.get(requeued));
    const stored = yield* outbox.get(effectId);
    assert.isTrue(Option.isSome(stored));
    if (Option.isSome(stored)) {
      assert.equal(stored.value.status, "pending");
    }
  }).pipe(Effect.provide(Layer.fresh(layerPersistence))),
);

it.effect("arms cancellation before the durable pre-execution check", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const effectId = "effect:worker-cancellation-registration-race";
    const workerId = "worker-cancellation-registration-race";
    yield* outbox.enqueue([
      {
        id: effectId,
        commandId: CommandId.make("command:worker-cancellation-registration-race"),
        threadId: ThreadId.make("thread:worker-cancellation-registration-race"),
        request: { type: "terminal.cleanup" },
      },
    ]);

    const signal = yield* Deferred.make<void>();
    let cancellationArmed = false;
    const executionCount = yield* Ref.make(0);
    const settlementCount = yield* Ref.make(0);
    const layerOutbox = Layer.succeed(
      EffectOutbox.EffectOutboxV2,
      EffectOutbox.EffectOutboxV2.of({
        ...outbox,
        awaitCancellation: () => {
          cancellationArmed = true;
          return Deferred.await(signal);
        },
        get: (id) =>
          Effect.gen(function* () {
            if (id === effectId && cancellationArmed) {
              yield* Deferred.succeed(signal, undefined);
            }
            return yield* outbox.get(id);
          }),
        succeed: (input) =>
          outbox
            .succeed(input)
            .pipe(Effect.tap(() => Ref.update(settlementCount, (count) => count + 1))),
      }),
    );
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.yieldNow.pipe(Effect.andThen(Ref.update(executionCount, (count) => count + 1))),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    if (Exit.isFailure(exit)) {
      assert.fail(Cause.pretty(exit.cause));
    }
    assert.equal(yield* Ref.get(executionCount), 0);
    assert.equal(yield* Ref.get(settlementCount), 0);
  }).pipe(Effect.provide(Layer.fresh(layerPersistence))),
);

it.effect("terminalizes a process-bound claim when success settlement fails", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const effectId = "effect:worker-process-bound-settlement-failure";
    const workerId = "worker-process-bound-settlement-failure";
    yield* outbox.enqueue([
      {
        id: effectId,
        commandId: CommandId.make("command:worker-process-bound-settlement-failure"),
        threadId: ThreadId.make("thread:worker-process-bound-settlement-failure"),
        request: {
          type: "provider-turn.start",
          runId: RunId.make("run:worker-process-bound-settlement-failure"),
        },
      },
    ]);

    const retries = yield* Ref.make(0);
    const executionCount = yield* Ref.make(0);
    const layerOutbox = Layer.succeed(
      EffectOutbox.EffectOutboxV2,
      EffectOutbox.EffectOutboxV2.of({
        ...outbox,
        succeed: () =>
          Effect.fail(
            new EffectOutbox.EffectOutboxError({
              operation: "succeed",
              effectId,
              cause: "simulated success settlement failure",
            }),
          ),
        retry: (input) =>
          outbox.retry(input).pipe(Effect.tap(() => Ref.update(retries, (count) => count + 1))),
      }),
    );
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () => Ref.update(executionCount, (count) => count + 1),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    assert.isTrue(Exit.isFailure(exit));
    assert.equal(yield* Ref.get(executionCount), 1);
    assert.equal(yield* Ref.get(retries), 0);
    const stored = yield* outbox.get(effectId);
    assert.isTrue(Option.isSome(stored));
    if (Option.isSome(stored)) {
      assert.equal(stored.value.status, "failed");
      assert.include(stored.value.lastError ?? "", "after execution started");
      assert.include(stored.value.lastError ?? "", "simulated success settlement failure");
    }
  }).pipe(Effect.provide(Layer.fresh(layerPersistence))),
);

it.effect(
  "does not repeat live approval or steer delivery after an ambiguous provider ack failure",
  () =>
    Effect.gen(function* () {
      const driver = ProviderDriverKind.make("codex");
      const instanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId, model: "gpt-5.1-codex" };
      const ledger = { approvals: 0, steers: 0 };
      const eventQueues = new Map<
        ProviderSessionId,
        Queue.Queue<ProviderAdapter.ProviderAdapterEvent>
      >();
      const fakeAdapter = {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
        openSession: (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly modelSelection: { readonly model: string };
        }) =>
          Effect.gen(function* () {
            const now = yield* DateTime.now;
            const queue = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
            eventQueues.set(input.providerSessionId, queue);
            return {
              instanceId,
              driver,
              providerSessionId: input.providerSessionId,
              providerSession: {
                id: input.providerSessionId,
                driver,
                providerInstanceId: instanceId,
                status: "running" as const,
                cwd: process.cwd(),
                model: input.modelSelection.model,
                capabilities: CodexProviderCapabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              events: Stream.fromQueue(queue),
              ensureThread: ({ existingProviderThread }) =>
                Effect.succeed({
                  ...existingProviderThread!,
                  status: "idle" as const,
                  nativeThreadRef: {
                    driver,
                    nativeId: "native:uncertain-ack",
                    strength: "strong" as const,
                  },
                }),
              resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
              startTurn: (turn) =>
                Queue.offer(queue, {
                  type: "provider_turn.updated",
                  driver,
                  providerTurn: {
                    id: ProviderTurnId.make(`turn:${turn.attemptId}`),
                    providerThreadId: turn.providerThread.id,
                    nodeId: turn.rootNodeId,
                    runAttemptId: turn.attemptId,
                    nativeTurnRef: {
                      driver,
                      nativeId: `native-turn:${turn.attemptId}`,
                      strength: "strong",
                    },
                    ordinal: turn.providerTurnOrdinal,
                    status: "running",
                    startedAt: now,
                    completedAt: null,
                  },
                }).pipe(Effect.asVoid),
              steerTurn: () =>
                Effect.sync(() => {
                  ledger.steers += 1;
                }).pipe(
                  Effect.andThen(Effect.fail(new Error("transport ack lost after steer") as never)),
                ),
              interruptTurn: () => Effect.void,
              respondToRuntimeRequest: () =>
                Effect.sync(() => {
                  ledger.approvals += 1;
                }).pipe(
                  Effect.andThen(
                    Effect.fail(new Error("transport ack lost after approval") as never),
                  ),
                ),
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
          }),
      } as unknown as ProviderAdapter.ProviderAdapter["Service"];

      const layerDb = SqlitePersistence.layerMemory;
      const layerHarness = ProviderReplayHarness.layerWithRegistry(
        { name: "effect-worker-uncertain-ack" },
        ProviderAdapterRegistry.layerFromAdapters([fakeAdapter]),
        { databaseLayer: layerDb, runEffectWorker: false },
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const uncertainThreadId = ThreadId.make("thread:uncertain-ack");

        const runningTurn = orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:uncertain-ack"),
          threadId: uncertainThreadId,
          projectId: ProjectId.make("project:uncertain-ack"),
          title: "Uncertain ack",
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send:uncertain-ack"),
          threadId: uncertainThreadId,
          messageId: MessageId.make("msg:uncertain-ack"),
          text: "start",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const turnFiber = yield* runningTurn;
        yield* worker.drain();
        yield* Fiber.join(turnFiber);

        const activeProj = yield* orchestrator.getThreadProjection(uncertainThreadId);
        const activeRun = activeProj.runs[0]!;
        const activeSessionId = activeProj.providerThreads[0]!.providerSessionId!;
        const activeTurnId = activeProj.providerTurns[0]!.id;

        // 1) Approval response loses ack after provider accepted -> invoked ONCE, immediate fail & notice
        const approvalRequestId = RuntimeRequestId.make("req:uncertain-approval");
        const approvalNodeId = NodeId.make("node:uncertain-approval");
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("evt:uncertain-approval:node"),
              type: "node.updated",
              threadId: uncertainThreadId,
              runId: activeRun.id,
              nodeId: approvalNodeId,
              occurredAt: now,
              payload: {
                id: approvalNodeId,
                threadId: uncertainThreadId,
                runId: activeRun.id,
                parentNodeId: activeRun.rootNodeId,
                rootNodeId: activeRun.rootNodeId!,
                kind: "approval_request",
                status: "waiting",
                countsForRun: false,
                providerThreadId: activeRun.providerThreadId,
                providerTurnId: activeTurnId,
                nativeItemRef: null,
                runtimeRequestId: approvalRequestId,
                checkpointScopeId: null,
                startedAt: now,
                completedAt: null,
              },
            },
            {
              id: EventId.make("evt:uncertain-approval:req"),
              type: "runtime-request.updated",
              threadId: uncertainThreadId,
              runId: activeRun.id,
              nodeId: approvalNodeId,
              occurredAt: now,
              payload: {
                id: approvalRequestId,
                nodeId: approvalNodeId,
                providerTurnId: activeTurnId,
                nativeRequestRef: null,
                kind: "command",
                status: "pending",
                responseCapability: { type: "live", providerSessionId: activeSessionId },
                createdAt: now,
                resolvedAt: null,
              },
            },
          ],
        });

        const approveCommandId = CommandId.make("cmd:uncertain-approval");
        yield* orchestrator.dispatch({
          type: "runtime-request.respond",
          commandId: approveCommandId,
          threadId: uncertainThreadId,
          requestId: approvalRequestId,
          decision: "accept",
        });
        yield* worker.drain();
        for (let i = 0; i < 5; i++) {
          yield* TestClock.adjust("30 seconds");
          yield* worker.drain();
        }
        assert.equal(
          ledger.approvals,
          1,
          "Approval must never be repeated after ambiguous failure",
        );
        const [approvalEffect] = yield* outbox.listByCommandId(approveCommandId);
        assert.equal(approvalEffect?.status, "failed");
        assert.equal(approvalEffect?.attemptCount, 1);
        const afterApproval = yield* orchestrator.getThreadProjection(uncertainThreadId);
        assert.equal(
          afterApproval.runtimeRequests.find((req) => req.id === approvalRequestId)?.status,
          "resolved",
        );
        assert.isTrue(
          afterApproval.turnItems.some(
            (item) => item.type === "error" && item.title === "Answer delivery not confirmed",
          ),
        );

        // 2) Active steer loses ack while turn is still running -> invoked ONCE, immediate fail & notice
        const steerCommandId = CommandId.make("cmd:uncertain-steer");
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: steerCommandId,
          threadId: uncertainThreadId,
          messageId: MessageId.make("msg:uncertain-steer"),
          text: "adjust plan",
          attachments: [],
          dispatchMode: { type: "steer_active", targetRunId: activeRun.id },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        for (let i = 0; i < 5; i++) {
          yield* TestClock.adjust("30 seconds");
          yield* worker.drain();
        }
        assert.equal(ledger.steers, 1, "Steer must never be repeated after ambiguous failure");
        const [steerEffect] = yield* outbox.listByCommandId(steerCommandId);
        assert.equal(steerEffect?.status, "failed");
        assert.equal(steerEffect?.attemptCount, 1);
        const afterSteer = yield* orchestrator.getThreadProjection(uncertainThreadId);
        assert.isTrue(
          afterSteer.turnItems.some(
            (item) =>
              item.type === "system_notice" && item.title === "Steer delivery not confirmed",
          ),
        );
      }).pipe(Effect.provide(layerHarness));
    }),
);

it.effect.each([
  "lost-lease",
  "concurrent-claim",
  "cancelled-marker",
  "restart-lost-lease",
  "db-failure",
] as const)(
  "guards dispatch marker ownership and distinguishes database errors for %s",
  (scenario) =>
    Effect.gen(function* () {
      const driver = ProviderDriverKind.make("codex");
      const instanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId, model: "gpt-5.1-codex" };
      const restartModelSelection = { instanceId, model: "gpt-5.2-codex" };
      const startTurnCalls: Array<RunAttemptId> = [];
      const eventQueues = new Map<
        ProviderSessionId,
        Queue.Queue<ProviderAdapter.ProviderAdapterEvent>
      >();
      let pauseMarkerSql = false;
      let failMarkerWithSqlError = false;
      let markerEntered: Deferred.Deferred<void> | undefined;
      let markerRelease: Deferred.Deferred<void> | undefined;

      const fakeAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: ({ current, target }) =>
          Effect.succeed(
            current.model === target.model
              ? ({ type: "apply_on_next_turn" } as const)
              : ({ type: "restart_session" } as const),
          ),
        openSession: (openInput) =>
          Effect.gen(function* () {
            const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
            eventQueues.set(openInput.providerSessionId, events);
            const now = yield* DateTime.now;
            return {
              instanceId,
              driver,
              providerSessionId: openInput.providerSessionId,
              providerSession: {
                id: openInput.providerSessionId,
                driver,
                providerInstanceId: instanceId,
                status: "ready",
                cwd: process.cwd(),
                model: openInput.modelSelection.model,
                capabilities: CodexProviderCapabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              events: Stream.fromQueue(events),
              ensureThread: ({ threadId: targetThreadId, existingProviderThread }) =>
                Effect.succeed({
                  ...(existingProviderThread ?? {
                    id: ProviderThreadId.make(`provider-thread:${targetThreadId}`),
                    driver,
                    providerInstanceId: instanceId,
                    providerSessionId: openInput.providerSessionId,
                    appThreadId: targetThreadId,
                    ownerNodeId: null,
                    nativeConversationHeadRef: null,
                    firstRunOrdinal: null,
                    lastRunOrdinal: null,
                    handoffIds: [],
                    forkedFrom: null,
                    createdAt: now,
                  }),
                  providerSessionId: openInput.providerSessionId,
                  status: "idle",
                  nativeThreadRef: {
                    driver,
                    nativeId: `native-thread:${targetThreadId}`,
                    strength: "strong",
                  },
                  updatedAt: now,
                }),
              resumeThread: ({ providerThread }) =>
                Effect.succeed({
                  ...providerThread,
                  providerSessionId: openInput.providerSessionId,
                  updatedAt: now,
                }),
              startTurn: (turn) => {
                startTurnCalls.push(turn.attemptId);
                return scenario === "restart-lost-lease" && startTurnCalls.length === 1
                  ? Queue.offer(events, {
                      type: "provider_turn.updated",
                      driver,
                      providerTurn: {
                        id: ProviderTurnId.make(`turn:${turn.attemptId}`),
                        providerThreadId: turn.providerThread.id,
                        nodeId: turn.rootNodeId,
                        runAttemptId: turn.attemptId,
                        nativeTurnRef: {
                          driver,
                          nativeId: `native-turn:${turn.attemptId}`,
                          strength: "strong",
                        },
                        ordinal: turn.providerTurnOrdinal,
                        status: "running",
                        startedAt: now,
                        completedAt: null,
                      },
                    }).pipe(Effect.asVoid)
                  : Effect.void;
              },
              steerTurn: () => Effect.void,
              interruptTurn: ({ providerThread, providerTurnId: interruptedTurnId }) =>
                Queue.offerAll(events, [
                  {
                    type: "provider_turn.updated",
                    driver,
                    providerTurn: {
                      id: interruptedTurnId,
                      providerThreadId: providerThread.id,
                      nodeId: NodeId.make(`node:${interruptedTurnId}`),
                      runAttemptId: startTurnCalls[0] ?? null,
                      nativeTurnRef: null,
                      ordinal: 1,
                      status: "interrupted",
                      startedAt: now,
                      completedAt: now,
                    },
                  },
                  {
                    type: "turn.terminal",
                    driver,
                    providerThreadId: providerThread.id,
                    providerTurnId: interruptedTurnId,
                    runOrdinal: 1,
                    status: "interrupted",
                    failure: null,
                    threadDisposition: "reusable",
                  },
                ]).pipe(Effect.asVoid),
              respondToRuntimeRequest: () => Effect.void,
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            };
          }),
      };

      const rawDb = SqlitePersistence.layerMemory;
      const interceptedDb = Layer.effect(
        SqlClient.SqlClient,
        Effect.gen(function* () {
          const base = yield* SqlClient.SqlClient;
          return new Proxy(base, {
            get(target, prop, receiver) {
              return Reflect.get(target, prop, receiver);
            },
            apply(target, thisArg, argArray) {
              const first = argArray[0];
              if (Array.isArray(first) && first.every((part) => typeof part === "string")) {
                const templateSql = first.join(" ");
                const isMarkDispatched =
                  templateSql.includes("UPDATE orchestration_v2_effect_outbox") &&
                  templateSql.includes("$.dispatchedAttemptId");
                if (isMarkDispatched && failMarkerWithSqlError) {
                  failMarkerWithSqlError = false;
                  return Effect.fail(
                    new SqlError.SqlError({
                      reason: new SqlError.UnknownError({
                        cause: Object.assign(new Error("disk I/O error"), { errcode: 10 }),
                      }),
                    }),
                  );
                }
                if (
                  isMarkDispatched &&
                  pauseMarkerSql &&
                  markerEntered !== undefined &&
                  markerRelease !== undefined
                ) {
                  pauseMarkerSql = false;
                  const entered = markerEntered;
                  const release = markerRelease;
                  return Deferred.succeed(entered, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.andThen(Reflect.apply(target, thisArg, argArray) as Statement<unknown>),
                  );
                }
              }
              return Reflect.apply(target, thisArg, argArray);
            },
          });
        }),
      ).pipe(Layer.provide(rawDb));

      const layerHarness = ProviderReplayHarness.layerWithRegistry(
        { name: `effect-worker-dispatch-lease-${scenario}` },
        ProviderAdapterRegistry.layerFromAdapters([fakeAdapter]),
        { databaseLayer: interceptedDb, runEffectWorker: false },
      );
      const layerLive = Layer.mergeAll(interceptedDb, layerHarness);

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const sql = yield* SqlClient.SqlClient;

        const targetThreadId = ThreadId.make(`thread:${scenario}`);
        const sendCommandId = CommandId.make(`send:${scenario}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`create:${scenario}`),
          threadId: targetThreadId,
          projectId: ProjectId.make("project:dispatch-lease"),
          title: scenario,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
          createdBy: "user",
          creationSource: "web",
        });
        const runningTurn =
          scenario === "restart-lost-lease"
            ? yield* orchestrator.streamDomainEvents.pipe(
                Stream.filter(
                  (event) =>
                    event.type === "provider-turn.updated" && event.payload.status === "running",
                ),
                Stream.take(1),
                Stream.runDrain,
                Effect.forkScoped,
              )
            : undefined;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: sendCommandId,
          threadId: targetThreadId,
          messageId: MessageId.make(`msg:${scenario}`),
          text: scenario,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });

        if (scenario === "restart-lost-lease") {
          yield* worker.drain();
          yield* Fiber.join(runningTurn!);
          const runningProj = yield* orchestrator.getThreadProjection(targetThreadId);
          const activeRun = runningProj.runs[0]!;
          const restartCommandId = CommandId.make(`restart:${scenario}`);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: restartCommandId,
            threadId: targetThreadId,
            messageId: MessageId.make(`msg:${scenario}:steer`),
            text: "switch model and restart",
            attachments: [],
            modelSelection: restartModelSelection,
            dispatchMode: { type: "steer_active", targetRunId: activeRun.id },
            createdBy: "user",
            creationSource: "web",
          });
          const [restartEffectRow] = yield* outbox.listByCommandId(restartCommandId);
          assert.equal(restartEffectRow?.request.type, "provider-turn.restart");
          const restartProj = yield* orchestrator.getThreadProjection(targetThreadId);
          const restartAttemptId = restartProj.runs[0]!.activeAttemptId!;

          markerEntered = yield* Deferred.make<void>();
          markerRelease = yield* Deferred.make<void>();
          pauseMarkerSql = true;
          const restartFiber = yield* worker.runOnce().pipe(Effect.forkScoped);
          yield* Deferred.await(markerEntered);

          yield* sql`
            UPDATE orchestration_v2_effect_outbox
            SET lease_owner = 'other-worker'
            WHERE effect_id = ${restartEffectRow!.id}
          `;
          yield* Deferred.succeed(markerRelease, undefined);
          yield* Effect.exit(Fiber.join(restartFiber));

          assert.notInclude(startTurnCalls, restartAttemptId);
          assert.notInclude(
            yield* outbox.listDispatchedAttemptIds(targetThreadId),
            restartAttemptId,
          );
          const afterRestart = yield* orchestrator.getThreadProjection(targetThreadId);
          assert.equal(afterRestart.runs[0]?.status, "running");
          assert.equal(afterRestart.runs[0]?.activeAttemptId, restartAttemptId);
          assert.isFalse(afterRestart.turnItems.some((item) => item.type === "error"));
          return;
        }

        const projection = yield* orchestrator.getThreadProjection(targetThreadId);
        const run = projection.runs[0]!;
        const [effect] = yield* outbox.listByCommandId(sendCommandId);

        if (scenario === "db-failure") {
          failMarkerWithSqlError = true;
          yield* worker.runOnce();

          assert.equal(startTurnCalls.length, 0);
          assert.deepEqual(yield* outbox.listDispatchedAttemptIds(targetThreadId), []);
          const afterDbFailure = yield* orchestrator.getThreadProjection(targetThreadId);
          assert.equal(afterDbFailure.runs[0]?.status, "failed");
          const errorItem = afterDbFailure.turnItems.find((item) => item.type === "error");
          assert.isDefined(errorItem);
          if (errorItem?.type === "error") {
            assert.equal(errorItem.failure.class, "unknown");
            assert.notEqual(errorItem.failure.retryable, false);
            assert.include(errorItem.failure.message, "SQLITE_IOERR");
          }
          return;
        }

        markerEntered = yield* Deferred.make<void>();
        markerRelease = yield* Deferred.make<void>();
        pauseMarkerSql = true;
        const workerFiber = yield* worker.runOnce().pipe(Effect.forkScoped);
        yield* Deferred.await(markerEntered);

        const replacementEffectId = `effect:${scenario}:replacement`;
        if (scenario === "lost-lease") {
          yield* sql`
            UPDATE orchestration_v2_effect_outbox
            SET lease_owner = 'other-worker'
            WHERE effect_id = ${effect!.id}
          `;
        } else if (scenario === "concurrent-claim") {
          yield* outbox.cancelUnsettled({
            threadId: targetThreadId,
            effectTypes: ["provider-turn.start", "provider-turn.restart"],
            reason: "Superseded before dispatch.",
          });
          yield* outbox.enqueue([
            {
              id: replacementEffectId,
              commandId: CommandId.make(`command:${scenario}:replacement`),
              threadId: targetThreadId,
              request: { type: "provider-turn.start", runId: run.id },
            },
          ]);
          const replacementClaim = yield* outbox.claimNext({ workerId: "current-worker" });
          assert.equal(Option.getOrUndefined(replacementClaim)?.id, replacementEffectId);
        } else {
          yield* outbox.cancelUnsettled({
            threadId: targetThreadId,
            effectTypes: ["provider-turn.start", "provider-turn.restart"],
            reason: "Cancelled before dispatch.",
          });
        }

        yield* Deferred.succeed(markerRelease, undefined);
        yield* Effect.exit(Fiber.join(workerFiber));

        assert.equal(startTurnCalls.length, 0);
        assert.deepEqual(yield* outbox.listDispatchedAttemptIds(targetThreadId), []);
        const after = yield* orchestrator.getThreadProjection(targetThreadId);
        assert.equal(after.runs[0]?.status, "running");
        assert.isFalse(after.turnItems.some((item) => item.type === "error"));
        if (scenario === "concurrent-claim") {
          const replacementRow = Option.getOrUndefined(yield* outbox.get(replacementEffectId));
          assert.equal(replacementRow?.status, "running");
          assert.equal(replacementRow?.leaseOwner, "current-worker");
        }
      }).pipe(Effect.provide(layerLive));
    }),
);
