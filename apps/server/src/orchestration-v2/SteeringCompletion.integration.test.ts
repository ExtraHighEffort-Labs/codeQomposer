import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  type ModelSelection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");

const runSelection = {
  instanceId,
  model: "test-model",
  options: [{ id: "effort", value: "xhigh" }],
};

const nextTurnSelectionHarness = Effect.fn("nextTurnSelectionHarness")(function* (
  name: string,
  canRestart = false,
  canSteer = true,
  interruptTurn: Effect.Effect<void> = Effect.void,
  steeringAcceptsAttachments = true,
  nativeGoals?: boolean,
  onSteer: (
    turn: ProviderAdapter.ProviderAdapterSteerInput,
  ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterError> = () => Effect.void,
  extraAdapters: ReadonlyArray<ProviderAdapter.ProviderAdapter["Service"]> = [],
  needsOwnTurn?: ProviderAdapter.ProviderAdapter["Service"]["needsOwnTurn"],
) {
  const driver = ProviderDriverKind.make(nativeGoals === undefined ? "codex" : "opencode");
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
  const turnReceived = yield* Deferred.make<void>();
  const started: ProviderAdapter.ProviderAdapterTurnInput[] = [];
  const steered: string[] = [];
  const steeredSelections: Array<ModelSelection | undefined> = [];
  const interrupted: ProviderTurnId[] = [];
  const hooks: {
    onResume: (
      input: Parameters<ProviderAdapter.ProviderAdapterSessionRuntime["resumeThread"]>[0],
    ) => Effect.Effect<void>;
  } = { onResume: () => Effect.void };
  const capabilities = {
    ...CodexProviderCapabilities,
    turns: {
      ...CodexProviderCapabilities.turns,
      supportsActiveSteering: canSteer,
      supportsSteeringByInterruptRestart: canRestart,
      activeSteeringAcceptsAttachments: steeringAcceptsAttachments,
      ...(nativeGoals === undefined ? {} : { supportsNativeGoals: nativeGoals }),
    },
  };
  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    ...(needsOwnTurn === undefined ? {} : { needsOwnTurn }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const turnUpdated = (
          turn: ProviderAdapter.ProviderAdapterTurnInput,
          status: "running" | "interrupted",
        ) =>
          Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: {
              id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
              providerThreadId: turn.providerThread.id,
              nodeId: turn.rootNodeId,
              runAttemptId: turn.attemptId,
              nativeTurnRef: {
                driver,
                nativeId: `native:${turn.attemptId}`,
                strength: "strong",
              },
              ordinal: turn.providerTurnOrdinal,
              status,
              startedAt: now,
              completedAt: status === "running" ? null : now,
            },
          });
        const startTurn = (turn: ProviderAdapter.ProviderAdapterTurnInput) =>
          Effect.gen(function* () {
            started.push(turn);
            yield* Deferred.succeed(turnReceived, undefined);
            yield* turnUpdated(turn, "running");
          });
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: runSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: (input) => hooks.onResume(input).pipe(Effect.as(input.providerThread)),
          startTurn,
          compactThread: startTurn,
          steerTurn: (turn) =>
            Effect.sync(() => {
              steered.push(turn.message.text);
              steeredSelections.push(turn.modelSelection);
            }).pipe(Effect.andThen(onSteer(turn))),
          interruptTurn: ({ providerTurnId }) =>
            Effect.sync(() => {
              interrupted.push(providerTurnId);
            }).pipe(
              Effect.andThen(interruptTurn),
              Effect.andThen(
                Effect.forEach(
                  started.filter(
                    (turn) =>
                      ProviderTurnId.make(`provider-turn:${turn.attemptId}`) === providerTurnId,
                  ),
                  (turn) =>
                    turnUpdated(turn, "interrupted").pipe(
                      Effect.andThen(
                        Queue.offer(events, {
                          type: "turn.terminal",
                          driver,
                          providerThreadId: turn.providerThread.id,
                          providerTurnId,
                          runOrdinal: turn.runOrdinal,
                          status: "interrupted",
                          failure: null,
                          threadDisposition: "reusable",
                        }),
                      ),
                    ),
                  { discard: true },
                ),
              ),
            ),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  const registry = ProviderAdapterRegistry.layerFromAdapters([adapter, ...extraAdapters]);
  const layer = ProviderReplayHarness.layerWithRegistry({ name }, registry, {
    runEffectWorker: false,
  });
  const startFirstTurnWith = <A, E, R>(
    submit: (
      orchestrator: Orchestrator.OrchestratorV2["Service"],
      threadId: ThreadId,
    ) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make(`thread:${name}`);
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make(`project:${name}`),
        title: "Steer with changed options",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: "user",
        creationSource: "web",
      });
      const running = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* submit(orchestrator, threadId);
      yield* worker.drain();
      yield* Fiber.join(running);
      // Ingestion checks turn ownership under this lock after committing the running turn.
      yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);
      return threadId;
    });
  const startFirstTurn = startFirstTurnWith((orchestrator, threadId) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("first"),
      threadId,
      messageId: MessageId.make("message:first"),
      text: "first",
      attachments: [],
      modelSelection: runSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    }),
  );
  return {
    cwd,
    events,
    started,
    steered,
    steeredSelections,
    interrupted,
    hooks,
    registry,
    layer,
    startFirstTurn,
    startFirstTurnWith,
    turnReceived,
  };
});

it.effect.each([false, true])(
  "recovers an interrupted active run with continuation %s",
  (enabled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "eng-002b-recovery-" });
      const before = path.join(home, "before.sqlite");
      const after = path.join(home, "after.sqlite");
      const marker = path.join(home, "adapter.marker");
      const name = "eng-002b-restart";
      const threadId = ThreadId.make(`thread:${name}`);
      const { registry, startFirstTurn, started } = yield* nextTurnSelectionHarness(name);
      const database = (filename: string) =>
        SqlitePersistence.layerFromPath(filename).pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
      const db = database(path.join(home, "source.sqlite"));
      const original = yield* Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`CREATE TABLE harness_intent (command_id TEXT PRIMARY KEY)`;
          yield* sql`INSERT INTO harness_intent VALUES ('first')`;
          yield* sql`VACUUM INTO ${before}`;
          // A fresh connection at the pre-acceptance cut sees the intent alone.
          const prior = database(before);
          yield* CommandReceiptStore.CommandReceiptStoreV2.use((store) =>
            store.getByCommandId(CommandId.make("first")),
          ).pipe(
            Effect.tap((row) => Effect.sync(() => assert.equal(row._tag, "None"))),
            Effect.provide(CommandReceiptStore.layer.pipe(Layer.provide(prior))),
          );
          assert.isFalse(yield* fs.exists(marker));
          yield* startFirstTurn;
          assert.lengthOf(started, 1);
          assert.deepEqual(
            yield* sql`SELECT status FROM orchestration_command_receipts WHERE command_id = 'first'`,
            [{ status: "accepted" }],
          );
          // A benign external effect after the test adapter has received the input.
          yield* fs.writeFileString(marker, started[0]!.message.text);
          yield* sql`VACUUM INTO ${after}`;
          return started[0]!.runId;
        }).pipe(
          Effect.provide(
            Layer.merge(
              db,
              ProviderReplayHarness.layerWithRegistry({ name }, registry, {
                databaseLayer: db,
                runEffectWorker: false,
              }),
            ),
          ),
        ),
      );
      const old = database(before);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
          assert.equal((yield* receipts.getByCommandId(CommandId.make("first")))._tag, "None");
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* sql`SELECT command_id FROM harness_intent`, [
            { command_id: "first" },
          ]);
          assert.equal(yield* fs.readFileString(marker), "first");
        }).pipe(Effect.provide(CommandReceiptStore.layer.pipe(Layer.provideMerge(old)))),
      );
      const next = yield* nextTurnSelectionHarness(name);
      const restored = database(after);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* worker.drain();
          if (enabled) yield* Deferred.await(next.turnReceived);
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const source = projection.runs.find((run) => run.id === original);
          assert.equal(source?.status, "cancelled");
          const successors = projection.runs.filter(
            (run) => run.restartContinuationOfRunId === original,
          );
          assert.lengthOf(successors, enabled ? 1 : 0);
          assert.deepEqual(
            next.started.map((turn) => turn.runId),
            successors.map((run) => run.id),
          );
          assert.lengthOf(projection.runs, enabled ? 2 : 1);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry({ name }, next.registry, {
              databaseLayer: restored,
              recoverOnStartup: true,
              continueThreadsAfterServerUpdate: enabled,
            }),
          ),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("delivers the edited queued message and resolves permissions at turn start", () =>
  Effect.gen(function* () {
    const { started, events, layer, startFirstTurn } =
      yield* nextTurnSelectionHarness("eng-002b-queue");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const messageId = MessageId.make("message:eng-002b");
      const start = {
        type: "message.dispatch",
        commandId: CommandId.make("start:1"),
        threadId,
        messageId,
        text: "Revision A",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      } as const;
      const accepted = yield* orchestrator.dispatch(start);
      const replay = yield* orchestrator.dispatch(start);
      assert.equal(replay.sequence, accepted.sequence);
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const queued = projection.runs.find((run) => run.userMessageId === messageId)!;
      assert.equal(queued.status, "queued");
      assert.equal(projection.thread.runtimeMode, "full-access");
      yield* orchestrator.dispatch({
        type: "queued-run.edit",
        commandId: CommandId.make("edit:1"),
        threadId,
        runId: queued.id,
        text: "Revision B",
      });
      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make("mode:1"),
        threadId,
        runtimeMode: "approval-required",
      });
      const first = started[0]!;
      const settled = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === first.runId &&
            event.payload.status === "completed",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
      yield* Queue.offer(events, {
        type: "provider_turn.updated",
        driver,
        providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
      });
      yield* Queue.offer(events, {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThreadId,
        providerTurnId: turn.id,
        runOrdinal: first.runOrdinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Fiber.join(settled);
      yield* worker.drain();
      yield* orchestrator.resumeQueuedRuns;
      yield* worker.drain();

      assert.equal(started.length, 2);
      const delivered = started[1]!;
      assert.equal(delivered.runId, queued.id);
      assert.equal(delivered.message.text, "Revision B");
      assert.equal(delivered.runtimePolicy.runtimeMode, "approval-required");
      assert.isUndefined(delivered.runtimePolicy.allowExternalConnectors);
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(
        after.runs.filter((run) => run.userMessageId === messageId),
        1,
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect.each(["auto", "steer", "restart"] as const)(
  "retains %s delivery to an ordinary running turn",
  (intent) =>
    Effect.gen(function* () {
      const harness = yield* nextTurnSelectionHarness(`ordinary-delivery-${intent}`, true);
      yield* Effect.gen(function* () {
        const threadId = yield* harness.startFirstTurn;
        const commandId = CommandId.make("follow-up");
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          threadId,
          commandId,
          messageId: MessageId.make("follow-up"),
          text: "Read a second note",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          deliveryIntent: intent,
          createdBy: "user",
          creationSource: "web",
        });
        const effects = yield* (yield* EffectOutbox.EffectOutboxV2).listByCommandId(commandId);
        assert.include(
          effects.map((effect) => effect.request.type),
          intent === "restart" ? "provider-turn.restart" : "provider-turn.steer",
        );
        yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
        if (intent === "restart") {
          assert.lengthOf(harness.interrupted, 1);
          assert.lengthOf(harness.started, 2);
          assert.equal(harness.started[1]!.message.messageId, MessageId.make("follow-up"));
        } else {
          assert.deepEqual(harness.steered, ["Read a second note"]);
          assert.isEmpty(harness.interrupted);
        }
      }).pipe(Effect.provide(harness.layer));
    }),
);
