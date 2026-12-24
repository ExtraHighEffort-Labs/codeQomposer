import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import type { Statement } from "effect/sql/Statement";
import * as Stream from "effect/Stream";
import * as EventStore from "./EventStore.ts";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecoveryService from "./ProviderRuntimeRecoveryService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = ThreadManagementService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerDatabase,
      ProjectionStore.layer.pipe(
        Layer.provide(NodeCrypto.layerDigest),
        Layer.provide(layerDatabase),
      ),
      EventStore.layer.pipe(Layer.provide(layerDatabase)),
      EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "thread-stop" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
);

const pullRequest = (number: number) => ({
  host: "github.com",
  repository: "pingdotgg/t3code",
  number,
});

const createWatchingThread = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:thread-stop"),
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* watch(threadId, number);
  });

const watch = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch:${threadId}:${number}`),
      threadId,
      ...pullRequest(number),
      watching: true,
      link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
    });
  });

const send = (threadId: ThreadId, text: string, type: "start_immediately" | "queue_after_active") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}:${text}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}:${text}`),
      text,
      attachments: [],
      dispatchMode: { type },
      createdBy: "user",
      creationSource: "web",
    });
  });

const threadState = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(threadId);
    return {
      runs: projection.runs.map((run) => `${run.status}${run.queueHeld === true ? ":held" : ""}`),
      watched: (projection.thread.pullRequests ?? [])
        .filter((link) => link.watch !== undefined)
        .map((link) => link.number),
    };
  });

it.effect("a delayed Stop cannot interrupt a new run, hold its queue or end its watches", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:delayed-stop");
    yield* createWatchingThread(threadId, 9);
    yield* send(threadId, "first", "start_immediately");
    const first = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    const now = yield* DateTime.now;
    yield* projections.apply({
      id: EventId.make("event:first-completed"),
      type: "run.updated",
      threadId,
      occurredAt: now,
      payload: { ...first, status: "completed", startedAt: now, completedAt: now },
    });
    yield* send(threadId, "second", "start_immediately");
    yield* send(threadId, "follow-up", "queue_after_active");
    const second = (yield* orchestrator.getThreadProjection(threadId)).runs[1]!;
    const stop = (expectedLatestRunId: RunId | null) =>
      orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`delayed-stop:${expectedLatestRunId}`),
        threadId,
        expectedLatestRunId,
      });
    for (const previous of [first.id, null]) {
      const result = yield* Effect.exit(stop(previous));
      assert.deepEqual(yield* threadState(threadId), {
        runs: ["completed", "starting", "queued"],
        watched: [9],
      });
      assert.isTrue(Exit.isFailure(result));
    }
    yield* stop(second.id);
    assert.deepEqual(yield* threadState(threadId), {
      runs: ["completed", "interrupted", "queued:held"],
      watched: [],
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "Stop cancels pending restart continuations (including completed background-work sources) and wins across double restarts",
  () =>
    Effect.gen(function* () {
      const layerDb = SqlitePersistence.layerMemory;
      const layerSettings = ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true });
      const layerReplay = ProviderReplayHarness.layerWithRegistry(
        { name: "thread-stop-continuation-double-restart" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        {
          databaseLayer: layerDb,
          runEffectWorker: false,
          continueThreadsAfterServerUpdate: true,
        },
      );
      const layerRecovery = ProviderRuntimeRecoveryService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerSettings,
            layerReplay,
            ProjectionStore.layer.pipe(
              Layer.provide(NodeCrypto.layerDigest),
              Layer.provide(layerDb),
            ),
            CommandReceiptStore.layer.pipe(Layer.provide(layerDb)),
            IdAllocator.layer,
          ),
        ),
      );
      const layerStopRecovery = Layer.mergeAll(
        layerDb,
        layerReplay,
        layerRecovery,
        ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDb)),
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const now = yield* DateTime.now;

        // 1) Completed run whose awaited native subagent was cancelled by restart -> pending continuation
        const threadCompleted = ThreadId.make("thread:stop-completed-continuation");
        yield* createWatchingThread(threadCompleted, 11);
        yield* send(threadCompleted, "initial", "start_immediately");
        const initialProj = yield* orchestrator.getThreadProjection(threadCompleted);
        const run1 = initialProj.runs[0]!;
        const pThread1 = initialProj.providerThreads[0]!;
        const sessionId1 = pThread1.providerSessionId!;
        const turnId1 = ProviderTurnId.make("turn:stop-completed-continuation");
        const subagentId1 = NodeId.make("subagent:stop-completed-continuation");
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("evt:sc:session"),
              type: "provider-session.attached",
              threadId: threadCompleted,
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: {
                id: sessionId1,
                driver: ProviderDriverKind.make("codex"),
                providerInstanceId: instanceId,
                status: "running",
                cwd: process.cwd(),
                model: modelSelection.model,
                capabilities: CodexProviderCapabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
            },
            {
              id: EventId.make("evt:sc:pthread"),
              type: "provider-thread.updated",
              threadId: threadCompleted,
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: {
                ...pThread1,
                status: "idle",
                nativeThreadRef: {
                  driver: ProviderDriverKind.make("codex"),
                  nativeId: "native:stop-completed",
                  strength: "strong",
                },
              },
            },
            {
              id: EventId.make("evt:sc:turn"),
              type: "provider-turn.updated",
              threadId: threadCompleted,
              runId: run1.id,
              nodeId: run1.rootNodeId!,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: {
                id: turnId1,
                providerThreadId: pThread1.id,
                nodeId: run1.rootNodeId!,
                runAttemptId: run1.activeAttemptId!,
                nativeTurnRef: null,
                ordinal: 1,
                status: "completed",
                startedAt: now,
                completedAt: now,
              },
            },
            {
              id: EventId.make("evt:sc:run"),
              type: "run.updated",
              threadId: threadCompleted,
              runId: run1.id,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { ...run1, status: "completed", startedAt: now, completedAt: now },
            },
            {
              id: EventId.make("evt:sc:subagent-item"),
              type: "turn-item.updated",
              threadId: threadCompleted,
              runId: run1.id,
              nodeId: subagentId1,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make("item:sc:subagent"),
                threadId: threadCompleted,
                runId: run1.id,
                nodeId: subagentId1,
                providerThreadId: pThread1.id,
                providerTurnId: turnId1,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 2,
                type: "subagent",
                subagentId: subagentId1,
                origin: "provider_native",
                driver: ProviderDriverKind.make("codex"),
                providerInstanceId: instanceId,
                childThreadId: null,
                prompt: "background review",
                title: "Background review",
                status: "running",
                result: null,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
              },
            },
          ],
        });
        yield* recovery.reconcile("startup");
        const contEffect = yield* outbox.get(`effect:restart-continuation:${run1.id}`);
        assert.isTrue(contEffect._tag === "Some" && contEffect.value.status === "pending");

        // Send a second user run while continuation is pending, then stop via run.interrupt(holdQueue)
        yield* send(threadCompleted, "manual follow-up", "start_immediately");
        const run2 = (yield* orchestrator.getThreadProjection(threadCompleted)).runs.at(-1)!;
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("stop:completed-continuation"),
          threadId: threadCompleted,
          runId: run2.id,
          holdQueue: true,
        });
        const afterStopEffect = yield* outbox.get(`effect:restart-continuation:${run1.id}`);
        assert.isTrue(
          afterStopEffect._tag === "Some" && afterStopEffect.value.status === "cancelled",
          "Stop must cancel pending provider-runtime.continue effects immediately",
        );

        // Restart twice and drain worker — no silent continuation may be dispatched.
        yield* TestClock.adjust("1 second");
        yield* recovery.reconcile("startup");
        yield* TestClock.adjust("1 second");
        yield* recovery.reconcile("startup");
        yield* worker.drain();
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadCompleted)).runs, 2);

        // 2) Stop recorded while run is actively running, then crash twice before provider confirms Stop.
        const threadRunning = ThreadId.make("thread:stop-running-then-crash");
        yield* createWatchingThread(threadRunning, 12);
        yield* send(threadRunning, "work", "start_immediately");
        const rProj = yield* orchestrator.getThreadProjection(threadRunning);
        const rRun = rProj.runs[0]!;
        const rPThread = rProj.providerThreads[0]!;
        const rSessionId = rPThread.providerSessionId!;
        const rTurnId = ProviderTurnId.make("turn:stop-running-then-crash");
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("evt:sr:session"),
              type: "provider-session.attached",
              threadId: threadRunning,
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: {
                id: rSessionId,
                driver: ProviderDriverKind.make("codex"),
                providerInstanceId: instanceId,
                status: "running",
                cwd: process.cwd(),
                model: modelSelection.model,
                capabilities: CodexProviderCapabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
            },
            {
              id: EventId.make("evt:sr:pthread"),
              type: "provider-thread.updated",
              threadId: threadRunning,
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: {
                ...rPThread,
                status: "active",
                nativeThreadRef: {
                  driver: ProviderDriverKind.make("codex"),
                  nativeId: "native:stop-running",
                  strength: "strong",
                },
              },
            },
            {
              id: EventId.make("evt:sr:turn"),
              type: "provider-turn.updated",
              threadId: threadRunning,
              runId: rRun.id,
              nodeId: rRun.rootNodeId!,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: {
                id: rTurnId,
                providerThreadId: rPThread.id,
                nodeId: rRun.rootNodeId!,
                runAttemptId: rRun.activeAttemptId!,
                nativeTurnRef: null,
                ordinal: 1,
                status: "running",
                startedAt: now,
                completedAt: null,
              },
            },
            {
              id: EventId.make("evt:sr:run"),
              type: "run.updated",
              threadId: threadRunning,
              runId: rRun.id,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { ...rRun, status: "running", startedAt: now },
            },
            {
              id: EventId.make("evt:sr:stop-req"),
              type: "turn-item.updated",
              threadId: threadRunning,
              runId: rRun.id,
              nodeId: rRun.rootNodeId!,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`turn-item:${rRun.id}:interrupt-request`),
                threadId: threadRunning,
                runId: rRun.id,
                nodeId: rRun.rootNodeId!,
                providerThreadId: rPThread.id,
                providerTurnId: rTurnId,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 3,
                type: "run_interrupt_request",
                status: "completed",
                title: "Interrupt requested",
                message: "Stopped by user",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        });
        yield* TestClock.adjust("1 second");
        yield* recovery.reconcile("startup");
        assert.equal(
          (yield* outbox.get(`effect:restart-continuation:${rRun.id}`))._tag,
          "None",
          "Recovery must not enqueue a continuation for a run with a recorded Stop",
        );
        yield* TestClock.adjust("1 second");
        yield* recovery.reconcile("startup");
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadRunning)).runs, 1);

        // 3) run.interrupt(holdQueue) on a waiting run holds queued follow-up without rejecting,
        // and run.interrupt before provider_turn.updated resets active providerThread to idle.
        const threadWaiting = ThreadId.make("thread:stop-waiting-and-active-pthread");
        yield* createWatchingThread(threadWaiting, 13);
        yield* send(threadWaiting, "first", "start_immediately");
        yield* send(threadWaiting, "queued", "queue_after_active");
        const wProj = yield* orchestrator.getThreadProjection(threadWaiting);
        const wRun = wProj.runs[0]!;
        const wPThread = wProj.providerThreads[0]!;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("evt:sw:run"),
              type: "run.updated",
              threadId: threadWaiting,
              runId: wRun.id,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { ...wRun, status: "waiting", startedAt: now },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("stop:waiting-run"),
          threadId: threadWaiting,
          runId: wRun.id,
          holdQueue: true,
        });
        const afterWaitingStop = yield* orchestrator.getThreadProjection(threadWaiting);
        assert.equal(afterWaitingStop.runs[0]?.status, "waiting");
        assert.equal(afterWaitingStop.runs[1]?.status, "queued");
        assert.isTrue(afterWaitingStop.runs[1]?.queueHeld);

        const threadPreTurn = ThreadId.make("thread:stop-before-provider-turn");
        yield* createWatchingThread(threadPreTurn, 14);
        yield* send(threadPreTurn, "pre-turn", "start_immediately");
        const ptProj = yield* orchestrator.getThreadProjection(threadPreTurn);
        const ptRun = ptProj.runs[0]!;
        const ptPThread = ptProj.providerThreads[0]!;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("evt:pt:pthread"),
              type: "provider-thread.updated",
              threadId: threadPreTurn,
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { ...ptPThread, status: "active", lastRunOrdinal: ptRun.ordinal },
            },
            {
              id: EventId.make("evt:pt:run"),
              type: "run.updated",
              threadId: threadPreTurn,
              runId: ptRun.id,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { ...ptRun, status: "running", startedAt: now },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("stop:pre-turn"),
          threadId: threadPreTurn,
          runId: ptRun.id,
          holdQueue: true,
        });
        const afterPreTurn = yield* orchestrator.getThreadProjection(threadPreTurn);
        assert.equal(afterPreTurn.runs[0]?.status, "interrupted");
        assert.equal(
          afterPreTurn.providerThreads.find((t) => t.id === ptPThread.id)?.status,
          "idle",
        );
        void wPThread;
      }).pipe(Effect.provide(layerStopRecovery.pipe(Layer.provideMerge(NodeCrypto.layer))));
    }),
);

it.effect(
  "Stop after dispatch before local confirmation preserves delivery uncertainty across restarts and keeps pre-dispatch classification",
  () =>
    Effect.gen(function* () {
      const startTurnCalls: Array<{
        readonly threadId: ThreadId;
        readonly runId: RunId;
        readonly messageId: MessageId;
      }> = [];
      let pauseMessageId: MessageId | undefined;
      let startEntered: Deferred.Deferred<void> | undefined;
      let startRelease: Deferred.Deferred<void> | undefined;
      let autoConfirm = false;

      const dispatchAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
        openSession: (openInput) =>
          Effect.gen(function* () {
            const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
            const now = yield* DateTime.now;
            return {
              instanceId,
              driver: ProviderDriverKind.make("codex"),
              providerSessionId: openInput.providerSessionId,
              providerSession: {
                id: openInput.providerSessionId,
                driver: ProviderDriverKind.make("codex"),
                providerInstanceId: instanceId,
                status: "ready",
                cwd: process.cwd(),
                model: modelSelection.model,
                capabilities: CodexProviderCapabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              events: Stream.fromQueue(events),
              ensureThread: ({ threadId }) =>
                Effect.succeed({
                  id: ProviderThreadId.make(`provider-thread:${threadId}`),
                  driver: ProviderDriverKind.make("codex"),
                  providerInstanceId: instanceId,
                  providerSessionId: openInput.providerSessionId,
                  appThreadId: threadId,
                  ownerNodeId: null,
                  nativeThreadRef: {
                    driver: ProviderDriverKind.make("codex"),
                    nativeId: `native-thread:${threadId}`,
                    strength: "strong",
                  },
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                }),
              resumeThread: ({ providerThread }) =>
                Effect.succeed({
                  ...providerThread,
                  providerSessionId: openInput.providerSessionId,
                  updatedAt: now,
                }),
              startTurn: (turn) =>
                Effect.gen(function* () {
                  startTurnCalls.push({
                    threadId: turn.appThread.id,
                    runId: turn.runId,
                    messageId: turn.message.messageId,
                  });
                  if (
                    pauseMessageId !== undefined &&
                    turn.message.messageId === pauseMessageId &&
                    startEntered !== undefined &&
                    startRelease !== undefined
                  ) {
                    yield* Deferred.succeed(startEntered, undefined);
                    yield* Deferred.await(startRelease);
                    return;
                  }
                  if (autoConfirm) {
                    const startedAt = yield* DateTime.now;
                    const turnId = ProviderTurnId.make(`provider-turn:${turn.attemptId}`);
                    yield* Queue.offer(events, {
                      type: "provider_turn.updated",
                      driver: ProviderDriverKind.make("codex"),
                      threadId: turn.appThread.id,
                      providerTurn: {
                        id: turnId,
                        providerThreadId: turn.providerThread.id,
                        nodeId: turn.rootNodeId,
                        runAttemptId: turn.attemptId,
                        nativeTurnRef: {
                          driver: ProviderDriverKind.make("codex"),
                          nativeId: `native-turn:${turn.attemptId}`,
                          strength: "strong",
                        },
                        ordinal: turn.providerTurnOrdinal,
                        status: "running",
                        startedAt,
                        completedAt: null,
                      },
                    });
                    yield* Queue.offer(events, {
                      type: "provider_turn.updated",
                      driver: ProviderDriverKind.make("codex"),
                      threadId: turn.appThread.id,
                      providerTurn: {
                        id: turnId,
                        providerThreadId: turn.providerThread.id,
                        nodeId: turn.rootNodeId,
                        runAttemptId: turn.attemptId,
                        nativeTurnRef: {
                          driver: ProviderDriverKind.make("codex"),
                          nativeId: `native-turn:${turn.attemptId}`,
                          strength: "strong",
                        },
                        ordinal: turn.providerTurnOrdinal,
                        status: "completed",
                        startedAt,
                        completedAt: startedAt,
                      },
                    });
                  }
                }),
              steerTurn: () => Effect.void,
              interruptTurn: () => Effect.void,
              respondToRuntimeRequest: () => Effect.void,
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            };
          }),
      };

      const layerDb = SqlitePersistence.layerMemory;
      const layerSettings = ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true });
      const layerReplay = ProviderReplayHarness.layerWithRegistry(
        { name: "thread-stop-dispatched-uncertainty" },
        ProviderAdapterRegistry.layerFromAdapters([dispatchAdapter]),
        {
          databaseLayer: layerDb,
          runEffectWorker: false,
          continueThreadsAfterServerUpdate: true,
        },
      );
      const layerRecovery = ProviderRuntimeRecoveryService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerSettings,
            layerReplay,
            ProjectionStore.layer.pipe(
              Layer.provide(NodeCrypto.layerDigest),
              Layer.provide(layerDb),
            ),
            CommandReceiptStore.layer.pipe(Layer.provide(layerDb)),
            IdAllocator.layer,
          ),
        ),
      );
      const layerLive = Layer.mergeAll(
        layerDb,
        layerReplay,
        layerRecovery,
        ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDb)),
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;

        // 1) Post-dispatch unconfirmed Stop before recovery (user send + unattended scheduled send).
        for (const variant of [
          {
            threadId: ThreadId.make("thread:stop-post-dispatch-user"),
            messageId: MessageId.make("msg:stop-post-dispatch-user"),
            text: "Deploy release",
            scheduled: false,
          },
          {
            threadId: ThreadId.make("thread:stop-post-dispatch-scheduled"),
            messageId: MessageId.make("msg:stop-post-dispatch-scheduled"),
            text: "Run scheduled billing job",
            scheduled: true,
          },
        ]) {
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`create:${variant.threadId}`),
            threadId: variant.threadId,
            projectId: ProjectId.make("project:thread-stop"),
            title: variant.threadId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: process.cwd(),
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`send:${variant.threadId}`),
            threadId: variant.threadId,
            messageId: variant.messageId,
            text: variant.text,
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: variant.scheduled ? "agent" : "user",
            creationSource: variant.scheduled ? "server" : "web",
            ...(variant.scheduled
              ? { scheduledTaskId: ScheduledTaskId.make(`sched:${variant.threadId}`) }
              : {}),
          });
          const beforeStop = yield* orchestrator.getThreadProjection(variant.threadId);
          const run = beforeStop.runs[0]!;
          const attemptId = run.activeAttemptId!;

          startEntered = yield* Deferred.make<void>();
          startRelease = yield* Deferred.make<void>();
          pauseMessageId = variant.messageId;
          const drainFiber = yield* worker.drain().pipe(Effect.forkScoped);
          yield* Deferred.await(startEntered);
          assert.include(yield* outbox.listDispatchedAttemptIds(variant.threadId), attemptId);

          yield* orchestrator.dispatch({
            type: "thread.stop",
            commandId: CommandId.make(`stop:${variant.threadId}`),
            threadId: variant.threadId,
          });
          yield* Fiber.join(drainFiber);
          pauseMessageId = undefined;

          // Two restarts + worker drains must keep uncertainty without any resend/continuation.
          yield* TestClock.adjust("1 second");
          yield* recovery.reconcile("startup");
          yield* worker.drain();
          yield* TestClock.adjust("1 second");
          yield* recovery.reconcile("startup");
          yield* worker.drain();

          const afterRecovery = yield* orchestrator.getThreadProjection(variant.threadId);
          assert.lengthOf(afterRecovery.runs, 1);
          assert.equal(afterRecovery.runs[0]?.status, "interrupted");
          assert.isUndefined(afterRecovery.runs[0]?.queueHeld);
          assert.equal(afterRecovery.providerThreads[0]?.status, "idle");
          assert.equal(
            afterRecovery.messages.find((candidate) => candidate.id === variant.messageId)?.text,
            variant.text,
          );
          const interruptResult = afterRecovery.turnItems.find(
            (item) => item.type === "run_interrupt_result" && item.runId === run.id,
          );
          assert.isDefined(interruptResult);
          if (interruptResult?.type === "run_interrupt_result") {
            assert.notEqual(interruptResult.message, "Run interrupted before provider start");
            assert.include(interruptResult.message, "without confirming delivery");
            assert.include(interruptResult.message, "not automatically repeated");
            assert.equal(interruptResult.title, "Interrupted: delivery unconfirmed");
          }
          const uncertaintyNotice = afterRecovery.turnItems.find(
            (item) => item.type === "system_notice" && item.runId === run.id,
          );
          assert.isDefined(uncertaintyNotice);
          if (uncertaintyNotice?.type === "system_notice") {
            assert.equal(uncertaintyNotice.title, "Interrupted: delivery unconfirmed");
            assert.equal(uncertaintyNotice.level, "warning");
            assert.include(uncertaintyNotice.message, "without confirming delivery");
            assert.include(uncertaintyNotice.message, "not automatically repeated");
          }
          assert.deepEqual(
            yield* outbox.listByCommandId(CommandId.make(`command:restart-resend:${run.id}`)),
            [],
          );
          assert.equal((yield* outbox.get(`effect:restart-continuation:${run.id}`))._tag, "None");
          assert.equal(
            startTurnCalls.filter((call) => call.messageId === variant.messageId).length,
            1,
          );
        }

        // Sending a follow-up after post-dispatch Stop runs only the follow-up.
        const followUpThreadId = ThreadId.make("thread:stop-post-dispatch-user");
        const followUpMessageId = MessageId.make("msg:stop-post-dispatch-followup");
        autoConfirm = true;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send:stop-post-dispatch-followup"),
          threadId: followUpThreadId,
          messageId: followUpMessageId,
          text: "Did the previous prompt arrive?",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        autoConfirm = false;
        assert.equal(
          startTurnCalls.filter(
            (call) => call.messageId === MessageId.make("msg:stop-post-dispatch-user"),
          ).length,
          1,
        );
        assert.equal(
          startTurnCalls.filter((call) => call.messageId === followUpMessageId).length,
          1,
        );

        // 2) Pre-dispatch Stop stays classified as before provider start with no uncertainty notice.
        const preThreadId = ThreadId.make("thread:stop-pre-dispatch-unchanged");
        const preMessageId = MessageId.make("msg:stop-pre-dispatch-unchanged");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:stop-pre-dispatch-unchanged"),
          threadId: preThreadId,
          projectId: ProjectId.make("project:thread-stop"),
          title: preThreadId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send:stop-pre-dispatch-unchanged"),
          threadId: preThreadId,
          messageId: preMessageId,
          text: "Never sent yet",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const preRun = (yield* orchestrator.getThreadProjection(preThreadId)).runs[0]!;
        yield* orchestrator.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("stop:stop-pre-dispatch-unchanged"),
          threadId: preThreadId,
        });
        yield* worker.drain();
        const afterPreStop = yield* orchestrator.getThreadProjection(preThreadId);
        assert.equal(afterPreStop.runs[0]?.status, "interrupted");
        const preResult = afterPreStop.turnItems.find(
          (item) => item.type === "run_interrupt_result" && item.runId === preRun.id,
        );
        assert.isDefined(preResult);
        if (preResult?.type === "run_interrupt_result") {
          assert.equal(preResult.title, "Interrupted");
          assert.equal(preResult.message, "Run interrupted before provider start");
        }
        assert.isUndefined(
          afterPreStop.turnItems.find(
            (item) => item.type === "system_notice" && item.runId === preRun.id,
          ),
        );
        assert.equal(startTurnCalls.filter((call) => call.messageId === preMessageId).length, 0);
      }).pipe(Effect.provide(layerLive.pipe(Layer.provideMerge(NodeCrypto.layer))));
    }),
);

it.effect(
  "blocks late markAttemptDispatched from sending after cancellation and upgrades Stop if dispatch won the commit race",
  () =>
    Effect.gen(function* () {
      const startTurnCalls: Array<ThreadId> = [];
      let pauseMarkerSql = false;
      let markerEntered: Deferred.Deferred<void> | undefined;
      let markerRelease: Deferred.Deferred<void> | undefined;
      let startTurnEntered: Deferred.Deferred<void> | undefined;
      let raceOnListDispatched = false;
      const raceAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
        openSession: (openInput) =>
          Effect.gen(function* () {
            const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
            const now = yield* DateTime.now;
            return {
              instanceId,
              driver: ProviderDriverKind.make("codex"),
              providerSessionId: openInput.providerSessionId,
              providerSession: {
                id: openInput.providerSessionId,
                driver: ProviderDriverKind.make("codex"),
                providerInstanceId: instanceId,
                status: "ready",
                cwd: process.cwd(),
                model: modelSelection.model,
                capabilities: CodexProviderCapabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              events: Stream.fromQueue(events),
              ensureThread: ({ threadId }) =>
                Effect.succeed({
                  id: ProviderThreadId.make(`provider-thread:${threadId}`),
                  driver: ProviderDriverKind.make("codex"),
                  providerInstanceId: instanceId,
                  providerSessionId: openInput.providerSessionId,
                  appThreadId: threadId,
                  ownerNodeId: null,
                  nativeThreadRef: {
                    driver: ProviderDriverKind.make("codex"),
                    nativeId: `native-thread:${threadId}`,
                    strength: "strong",
                  },
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                }),
              resumeThread: ({ providerThread }) =>
                Effect.succeed({
                  ...providerThread,
                  providerSessionId: openInput.providerSessionId,
                  updatedAt: now,
                }),
              startTurn: (turn) =>
                Effect.gen(function* () {
                  startTurnCalls.push(turn.appThread.id);
                  if (startTurnEntered !== undefined) {
                    yield* Deferred.succeed(startTurnEntered, undefined);
                  }
                }),
              steerTurn: () => Effect.void,
              interruptTurn: () => Effect.void,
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
                if (
                  pauseMarkerSql &&
                  markerEntered !== undefined &&
                  markerRelease !== undefined &&
                  templateSql.includes("UPDATE orchestration_v2_effect_outbox") &&
                  templateSql.includes("$.dispatchedAttemptId")
                ) {
                  pauseMarkerSql = false;
                  const entered = markerEntered;
                  const release = markerRelease;
                  return Deferred.succeed(entered, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.andThen(Reflect.apply(target, thisArg, argArray) as Statement<unknown>),
                  );
                }
                if (
                  raceOnListDispatched &&
                  markerRelease !== undefined &&
                  startTurnEntered !== undefined &&
                  templateSql.includes(
                    "SELECT DISTINCT json_extract(payload_json, '$.dispatchedAttemptId')",
                  )
                ) {
                  raceOnListDispatched = false;
                  const release = markerRelease;
                  const started = startTurnEntered;
                  return (Reflect.apply(target, thisArg, argArray) as Statement<unknown>).pipe(
                    Effect.tap(() =>
                      Deferred.succeed(release, undefined).pipe(
                        Effect.andThen(Deferred.await(started)),
                      ),
                    ),
                  );
                }
              }
              return Reflect.apply(target, thisArg, argArray);
            },
          });
        }),
      ).pipe(Layer.provide(rawDb));

      const layerReplay = ProviderReplayHarness.layerWithRegistry(
        { name: "thread-stop-marker-race" },
        ProviderAdapterRegistry.layerFromAdapters([raceAdapter]),
        { databaseLayer: interceptedDb, runEffectWorker: false },
      );
      const layerLive = Layer.mergeAll(
        interceptedDb,
        layerReplay,
        ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provide(interceptedDb),
        ),
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;

        // 1) Cancellation committed before signalCancellations reaches the fiber must block
        // markAttemptDispatched and prevent session.startTurn from being invoked.
        const cancelRaceThreadId = ThreadId.make("thread:stop-marker-cancel-race");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:stop-marker-cancel-race"),
          threadId: cancelRaceThreadId,
          projectId: ProjectId.make("project:thread-stop"),
          title: cancelRaceThreadId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send:stop-marker-cancel-race"),
          threadId: cancelRaceThreadId,
          messageId: MessageId.make("msg:stop-marker-cancel-race"),
          text: "Do not send after cancellation",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const cancelRun = (yield* orchestrator.getThreadProjection(cancelRaceThreadId)).runs[0]!;
        const cancelAttemptId = cancelRun.activeAttemptId!;

        markerEntered = yield* Deferred.make<void>();
        markerRelease = yield* Deferred.make<void>();
        startTurnEntered = undefined;
        pauseMarkerSql = true;
        const cancelDrainFiber = yield* worker.drain().pipe(Effect.forkScoped);
        yield* Deferred.await(markerEntered);

        // Model the SQLite commit of Stop before signalCancellations interrupts the worker fiber.
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("evt:stop-marker-cancel-race:run"),
              type: "run.updated",
              threadId: cancelRaceThreadId,
              runId: cancelRun.id,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { ...cancelRun, status: "interrupted", startedAt: now, completedAt: now },
            },
          ],
        });
        yield* outbox.cancelUnsettled({
          threadId: cancelRaceThreadId,
          effectTypes: ["provider-turn.start", "provider-turn.restart"],
          reason: "Stopped before dispatch.",
        });
        yield* Deferred.succeed(markerRelease, undefined);
        yield* Fiber.join(cancelDrainFiber);

        assert.equal(
          startTurnCalls.filter((id) => id === cancelRaceThreadId).length,
          0,
          "Cancelled attempt must never call session.startTurn after markAttemptDispatched fails",
        );
        assert.notInclude(
          yield* outbox.listDispatchedAttemptIds(cancelRaceThreadId),
          cancelAttemptId,
        );
        assert.equal(
          (yield* orchestrator.getThreadProjection(cancelRaceThreadId)).runs[0]?.status,
          "interrupted",
        );

        // 2) If markAttemptDispatched commits between dispatchRunInterrupt's read and commitCommand's
        // cancelUnsettled, Orchestrator.dispatch upgrades the interrupt result to delivery-unconfirmed.
        const commitRaceThreadId = ThreadId.make("thread:stop-marker-commit-race");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:stop-marker-commit-race"),
          threadId: commitRaceThreadId,
          projectId: ProjectId.make("project:thread-stop"),
          title: commitRaceThreadId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send:stop-marker-commit-race"),
          threadId: commitRaceThreadId,
          messageId: MessageId.make("msg:stop-marker-commit-race"),
          text: "Dispatched right before Stop commit",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const commitRun = (yield* orchestrator.getThreadProjection(commitRaceThreadId)).runs[0]!;
        const commitAttemptId = commitRun.activeAttemptId!;

        markerEntered = yield* Deferred.make<void>();
        markerRelease = yield* Deferred.make<void>();
        startTurnEntered = yield* Deferred.make<void>();
        pauseMarkerSql = true;
        const commitDrainFiber = yield* worker.drain().pipe(Effect.forkScoped);
        yield* Deferred.await(markerEntered);

        raceOnListDispatched = true;
        yield* orchestrator.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("stop:stop-marker-commit-race"),
          threadId: commitRaceThreadId,
        });
        yield* Fiber.join(commitDrainFiber);

        assert.include(yield* outbox.listDispatchedAttemptIds(commitRaceThreadId), commitAttemptId);
        assert.equal(startTurnCalls.filter((id) => id === commitRaceThreadId).length, 1);
        const afterCommitRace = yield* orchestrator.getThreadProjection(commitRaceThreadId);
        assert.equal(afterCommitRace.runs[0]?.status, "interrupted");
        const commitResult = afterCommitRace.turnItems.find(
          (item) => item.type === "run_interrupt_result" && item.runId === commitRun.id,
        );
        assert.isDefined(commitResult);
        if (commitResult?.type === "run_interrupt_result") {
          assert.notEqual(commitResult.message, "Run interrupted before provider start");
          assert.equal(commitResult.title, "Interrupted: delivery unconfirmed");
          assert.include(commitResult.message, "without confirming delivery");
        }
        const commitNotice = afterCommitRace.turnItems.find(
          (item) => item.type === "system_notice" && item.runId === commitRun.id,
        );
        assert.isDefined(commitNotice);
        if (commitNotice?.type === "system_notice") {
          assert.equal(commitNotice.title, "Interrupted: delivery unconfirmed");
          assert.equal(commitNotice.level, "warning");
        }
      }).pipe(Effect.provide(layerLive.pipe(Layer.provideMerge(NodeCrypto.layer))));
    }),
);
