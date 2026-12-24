import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerSettings from "../serverSettings.ts";

it.effect(
  "does not auto-repeat an unattended or user run whose startTurn crossed to the provider before acceptance was stored",
  () =>
    Effect.gen(function* () {
      const driver = ProviderDriverKind.make("codex");
      const instanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId, model: "gpt-5.1-codex" };
      const ledger: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
      let failStartTurn = false;
      let startGate: Deferred.Deferred<void> | undefined;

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
              events: Stream.never,
              ensureThread: ({ existingProviderThread }) =>
                Effect.succeed({
                  ...existingProviderThread!,
                  status: "idle" as const,
                  nativeThreadRef: {
                    driver,
                    nativeId: `native:${existingProviderThread!.id}`,
                    strength: "strong" as const,
                  },
                }),
              resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
              startTurn: (turn) =>
                Effect.gen(function* () {
                  ledger.push({ threadId: turn.threadId, text: turn.message.text });
                  if (startGate !== undefined) {
                    yield* Deferred.succeed(startGate, undefined);
                    if (failStartTurn) {
                      return yield* Effect.fail(
                        new Error("ack lost after external accept") as never,
                      );
                    }
                    return yield* Effect.never;
                  }
                }),
              steerTurn: () => Effect.void,
              interruptTurn: () => Effect.void,
              respondToRuntimeRequest: () => Effect.void,
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
          }),
      } as unknown as ProviderAdapter.ProviderAdapter["Service"];

      const layerDb = SqlitePersistence.layerMemory;
      const layerSettings = ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true });
      const layerHarness = ProviderReplayHarness.layerWithRegistry(
        { name: "recovery-uncertain-start" },
        ProviderAdapterRegistry.layerFromAdapters([fakeAdapter]),
        {
          databaseLayer: layerDb,
          runEffectWorker: false,
          continueThreadsAfterServerUpdate: true,
        },
      );
      const layerRecovery = ProviderRuntimeRecovery.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerSettings,
            layerHarness,
            ProjectionStore.layer.pipe(
              Layer.provide(NodeCrypto.layerDigest),
              Layer.provide(layerDb),
            ),
            CommandReceiptStore.layer.pipe(Layer.provide(layerDb)),
            IdAllocator.layer,
          ),
        ),
      );
      const layerFull = Layer.mergeAll(
        layerDb,
        layerHarness,
        layerRecovery,
        IdAllocator.layer,
      ).pipe(Layer.provideMerge(NodeCrypto.layer));

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const recovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;

        // 1) Unattended scheduled run crosses startTurn, provider accepts, crash before provider_turn.updated
        const schedThreadId = ThreadId.make("thread:d06-scheduled");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:d06-scheduled"),
          threadId: schedThreadId,
          projectId: ProjectId.make("project:d06"),
          title: "D06 scheduled",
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
          commandId: CommandId.make("send:d06-scheduled"),
          threadId: schedThreadId,
          messageId: MessageId.make("msg:d06-scheduled"),
          scheduledTaskId: ScheduledTaskId.make("sched:d06"),
          text: "Run nightly transfer",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        startGate = yield* Deferred.make<void>();
        failStartTurn = false;
        const schedFiber = yield* worker.runOnce().pipe(Effect.forkChild);
        yield* Deferred.await(startGate);
        yield* Fiber.interrupt(schedFiber);
        startGate = undefined;
        assert.equal(ledger.filter((e) => e.threadId === schedThreadId).length, 1);

        // Two restarts + worker drains must NEVER auto-resend or auto-continue!
        yield* recovery.reconcile("startup");
        yield* TestClock.adjust("1 second");
        yield* recovery.reconcile("startup");
        yield* worker.drain();
        assert.equal(
          ledger.filter((e) => e.threadId === schedThreadId).length,
          1,
          "Scheduled run with uncertain acceptance must never be auto-repeated",
        );
        const schedProj = yield* orchestrator.getThreadProjection(schedThreadId);
        assert.equal(schedProj.runs[0]?.status, "cancelled");
        assert.isTrue(
          schedProj.turnItems.some(
            (item) =>
              item.type === "system_notice" &&
              item.title === "Server restarted: delivery unconfirmed",
          ),
        );
        assert.deepEqual(
          yield* outbox.listByCommandId(
            CommandId.make(`command:restart-resend:${schedProj.runs[0]!.id}`),
          ),
          [],
        );

        // 2) User send crosses startTurn, provider accepts, crash before provider_turn.updated ->
        // cancelled with delivery-unconfirmed notice (NOT held queue that next message auto-unholds!)
        const userThreadId = ThreadId.make("thread:d06-user");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:d06-user"),
          threadId: userThreadId,
          projectId: ProjectId.make("project:d06"),
          title: "D06 user",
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
          commandId: CommandId.make("send:d06-user-1"),
          threadId: userThreadId,
          messageId: MessageId.make("msg:d06-user-1"),
          text: "First uncertain send",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        startGate = yield* Deferred.make<void>();
        failStartTurn = false;
        const userFiber = yield* worker.runOnce().pipe(Effect.forkChild);
        yield* Deferred.await(startGate);
        yield* Fiber.interrupt(userFiber);
        startGate = undefined;
        assert.equal(ledger.filter((e) => e.threadId === userThreadId).length, 1);

        yield* TestClock.adjust("1 second");
        yield* recovery.reconcile("startup");
        const userAfterCrash = yield* orchestrator.getThreadProjection(userThreadId);
        assert.equal(userAfterCrash.runs[0]?.status, "cancelled");
        assert.isTrue(
          userAfterCrash.turnItems.some(
            (item) =>
              item.type === "system_notice" &&
              item.title === "Server restarted: delivery unconfirmed",
          ),
        );
        // Sending a new user message must NOT auto-resend the uncertain first message.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send:d06-user-2"),
          threadId: userThreadId,
          messageId: MessageId.make("msg:d06-user-2"),
          text: "Did the first one land?",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        assert.deepEqual(
          ledger.filter((e) => e.threadId === userThreadId).map((e) => e.text),
          ["First uncertain send", "Did the first one land?"],
        );

        // 3) Restart continuation crosses startTurn and throws an ambiguous error ->
        // must NOT schedule a 60s continuation retry!
        const contThreadId = ThreadId.make("thread:d06-continuation");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:d06-continuation"),
          threadId: contThreadId,
          projectId: ProjectId.make("project:d06"),
          title: "D06 continuation",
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
          commandId: CommandId.make("send:d06-continuation-orig"),
          threadId: contThreadId,
          messageId: MessageId.make("msg:d06-continuation-orig"),
          text: "Original task",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const origRun = (yield* orchestrator.getThreadProjection(contThreadId)).runs[0]!;
        // Cancel original run via recovery (simulate cut turn), then dispatch a continuation run.
        yield* TestClock.adjust("1 second");
        yield* recovery.reconcile("startup");
        // Mark origRun cancelled (like a cut mid-turn run) and dispatch its continuation.
        const now = yield* DateTime.now;
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: yield* (yield* IdAllocator.IdAllocatorV2).allocate.event({
                threadId: contThreadId,
              }),
              type: "run.updated",
              threadId: contThreadId,
              runId: origRun.id,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { ...origRun, status: "cancelled", startedAt: now, completedAt: now },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`command:restart-continuation:${origRun.id}`),
          threadId: contThreadId,
          messageId: MessageId.make(`message:restart-continuation:${origRun.id}`),
          text: "Continue where you left off.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
          restartContinuationOfRunId: origRun.id,
        });
        const contRun = (yield* orchestrator.getThreadProjection(contThreadId)).runs.at(-1)!;
        startGate = yield* Deferred.make<void>();
        failStartTurn = true;
        yield* worker.drain();
        startGate = undefined;
        failStartTurn = false;
        assert.equal(ledger.filter((e) => e.threadId === contThreadId).length, 1);
        // Advance past the 60s continuation retry window and drain worker.
        yield* TestClock.adjust("120 seconds");
        yield* worker.drain();
        assert.equal(
          (yield* outbox.get(`effect:restart-continuation:${contRun.id}`))._tag,
          "None",
          "Ambiguous startTurn failure on continuation must not schedule an auto-retry",
        );
        assert.equal(ledger.filter((e) => e.threadId === contThreadId).length, 1);
      }).pipe(Effect.provide(layerFull));
    }),
);
