import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { SqlError, classifySqliteError } from "effect/sql/SqlError";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";

const mockEventSink = (implementation: Partial<EventSink.EventSinkV2["Service"]>) =>
  Layer.mock(EventSink.EventSinkV2)({
    consumeProviderEvents: (source, process, after) =>
      source.pipe(
        Stream.mapEffect((event) => process(event).pipe(Effect.andThen(after))),
        Stream.takeUntil(Boolean),
        Stream.runDrain,
      ),
    ...implementation,
  });

const driver = ProviderDriverKind.make("codex");
const rootAppThread = (id: ThreadId) =>
  ({
    id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  }) as OrchestrationV2AppThread;

const layerTurnItemPositionsTest = Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({
  allocate: () => Effect.succeed(1),
});

it.effect(
  "leaves the run to restart recovery when shutdown interrupts an in-flight startTurn",
  () =>
    Effect.gen(function* () {
      const startEntered = yield* Deferred.make<void>();
      const subscriptionClosed = yield* Deferred.make<void>();
      const written = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
      const fiber = yield* captureRootRunTermination({
        key: "start-turn:shutdown",
        shouldFinalizeRun: () => Effect.succeed(true),
        events: () => Stream.never,
        onSubscriptionClose: Deferred.succeed(subscriptionClosed, undefined).pipe(Effect.asVoid),
        startTurn: () =>
          Deferred.succeed(startEntered, undefined).pipe(Effect.andThen(Effect.never)),
        beforeTerminalWrite: (request) =>
          Ref.update(written, (events) => [...events, ...request.events]).pipe(Effect.as(true)),
      }).pipe(Effect.forkChild);
      yield* Deferred.await(startEntered);
      yield* Fiber.interrupt(fiber);
      yield* Deferred.await(subscriptionClosed);
      assert.deepEqual(yield* Ref.get(written), []);
    }),
);

it.effect.each([
  { mode: "start", resume: false, messageText: "Send prompt" },
  { mode: "resume", resume: true, messageText: "" },
  { mode: "compact", resume: false, messageText: "/compact" },
] as const)(
  "aborts $mode silently when beforeProviderDispatch loses its lease and fails the run on a database error",
  ({ mode, resume, messageText }) =>
    Effect.gen(function* () {
      let eagerInvocations = 0;
      const invokeProvider = () => {
        eagerInvocations += 1;
        return Effect.void;
      };
      const lostLease = yield* captureRootRunTermination({
        key: `dispatch-guard-lost-${mode}`,
        resume,
        messageText,
        shouldStartProviderTurn: () => Effect.succeed(true),
        shouldFinalizeRun: () => Effect.succeed(true),
        beforeProviderDispatch: Effect.succeed(false),
        events: () => Stream.never,
        startTurn: invokeProvider,
        resumeTurn: invokeProvider,
        compactThread: invokeProvider,
      });
      assert.equal(eagerInvocations, 0);
      assert.deepEqual(lostLease.observed, []);
      assert.deepEqual(lostLease.finalEvents, []);
      assert.isTrue(lostLease.previewActivityEnded);

      const dbFailure = yield* captureRootRunTermination({
        key: `dispatch-guard-db-error-${mode}`,
        resume,
        messageText,
        shouldStartProviderTurn: () => Effect.succeed(true),
        shouldFinalizeRun: () => Effect.succeed(true),
        beforeProviderDispatch: Effect.fail(
          new SqlError({
            reason: classifySqliteError(Object.assign(new Error("database busy"), { errcode: 5 })),
          }),
        ),
        events: () => Stream.never,
        startTurn: invokeProvider,
        resumeTurn: invokeProvider,
        compactThread: invokeProvider,
      });
      assert.equal(eagerInvocations, 0);
      assert.deepEqual(dbFailure.observed, ["run:failed", "pull-requests-refreshed"]);
      assert.isTrue(dbFailure.previewActivityEnded);
      const errorItem = dbFailure.written.find((item) => item.type === "error");
      assert.isDefined(errorItem);
      if (errorItem?.type === "error") {
        assert.equal(errorItem.failure.class, "unknown");
        assert.notEqual(errorItem.failure.retryable, false);
        assert.include(errorItem.failure.message, "SQLITE_BUSY");
      }
    }),
);

function captureRootRunTermination(input: {
  readonly key: string;
  readonly shouldFinalizeRun: () => Effect.Effect<boolean, ProjectionStore.ProjectionStoreV2Error>;
  readonly events: () => Stream.Stream<ProviderAdapter.ProviderAdapterEvent>;
  readonly startTurn?: ProviderAdapter.ProviderAdapterSessionRuntime["startTurn"];
  readonly resumeTurn?: ProviderAdapter.ProviderAdapterSessionRuntime["resumeTurn"];
  readonly compactThread?: ProviderAdapter.ProviderAdapterSessionRuntime["compactThread"];
  readonly resume?: boolean;
  readonly messageText?: string;
  readonly onSubscriptionClose?: Effect.Effect<void>;
  readonly shouldStartProviderTurn?: RunExecutionService.RunExecutionServiceV2StartRootRunInput["shouldStartProviderTurn"];
  readonly beforeProviderDispatch?: RunExecutionService.RunExecutionServiceV2StartRootRunInput["beforeProviderDispatch"];
  readonly beforeTerminalWrite?: (
    request: Parameters<EventSink.EventSinkV2["Service"]["writeIfRunCurrent"]>[0],
  ) => Effect.Effect<boolean, EventSink.EventSinkV2Error>;
}) {
  return Effect.gen(function* () {
    const ids = scenarioIds(input.key);
    const providerInstanceId = ProviderInstanceId.make("codex");
    const writtenItems = yield* Ref.make<ReadonlyArray<OrchestrationV2TurnItem>>([]);
    const finalEvents = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
    const observed = yield* Ref.make<ReadonlyArray<string>>([]);
    const ingestionDone = yield* Deferred.make<void>();
    const captureTurnItem = (payload: OrchestrationV2TurnItem) =>
      Ref.update(writtenItems, (current) => [...current, payload]);
    const captureFinalEvents = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
      Effect.gen(function* () {
        yield* Ref.update(finalEvents, (current) => [...current, ...events]);
        for (const event of events) {
          if (event.type === "turn-item.updated") {
            yield* captureTurnItem(event.payload);
          }
          if (event.type === "run.updated") {
            yield* Ref.update(observed, (current) => [...current, `run:${event.payload.status}`]);
          }
        }
      });
    const layerTest = RunExecutionService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(McpAppModelContext.McpAppModelContext)({
            forThread: () => Effect.succeed([]),
          }),
          Layer.mock(CheckpointService.CheckpointServiceV2)({ captureBaseline: () => Effect.void }),
          layerTurnItemPositionsTest,
          mockEventSink({
            write: (payload) =>
              Effect.gen(function* () {
                for (const event of payload.events) {
                  if (event.type === "turn-item.updated") {
                    yield* captureTurnItem(event.payload);
                  }
                }
                return [];
              }),
            writeWithEffects: (payload) =>
              Effect.gen(function* () {
                yield* captureFinalEvents(payload.events);
                return [];
              }),
            writeIfRunCurrent: (payload) =>
              Effect.gen(function* () {
                if (
                  input.beforeTerminalWrite !== undefined &&
                  !(yield* input.beforeTerminalWrite(payload))
                ) {
                  return { committed: false, storedEvents: [] };
                }
                yield* captureFinalEvents(payload.events);
                return { committed: true, storedEvents: [] };
              }),
          }),
          DelegateLaunches.layer.pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
          IdAllocator.layer,
          ThreadCommandExecutor.layer,
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            observeTurnItem: () => Effect.void,
            ingestNormalized: () => Effect.succeed([]),
          }),
          ServerSettings.layerTest(),
          Layer.succeed(RunFinalizationService.RunFinalizationObserver, {
            refresh: () => Effect.void,
            refreshRepositories: () => Effect.void,
            refreshAfterTurn: () =>
              Ref.update(observed, (current) => [...current, "pull-requests-refreshed"]),
          }),
        ),
      ),
      Layer.provide(ThreadViewers.layer),
      Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
      Layer.provideMerge(PreviewAgentActivity.layer),
    );

    const previewActivityEnded = yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      const start = runExecution.startRootRun({
        commandId: CommandId.make(`command:${input.key}`),
        appThread: rootAppThread(ids.threadId),
        providerSessionId: ProviderSessionId.make(`session:${input.key}`),
        session: {
          driver,
          providerSession: { capabilities: CodexProviderCapabilities },
          events: Stream.empty,
          subscribeEvents: () =>
            Effect.succeed({
              events: input.events(),
              close: Deferred.succeed(ingestionDone, undefined).pipe(
                Effect.andThen(input.onSubscriptionClose ?? Effect.void),
              ),
            }),
          startTurn: input.startTurn ?? (() => Effect.void),
          ...(input.resumeTurn === undefined ? {} : { resumeTurn: input.resumeTurn }),
          ...(input.compactThread === undefined ? {} : { compactThread: input.compactThread }),
          interruptTurn: () => Effect.void,
        } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
        run: {
          id: ids.runId,
          threadId: ids.threadId,
          ordinal: 1,
          providerInstanceId,
        } as OrchestrationV2Run,
        rootNode: {
          id: ids.rootNodeId,
          providerTurnId: ids.rootProviderTurnId,
        } as OrchestrationV2ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make(`checkpoint-scope:${input.key}`),
        } as OrchestrationV2CheckpointScope,
        providerThread: {
          id: ids.providerThreadId,
          driver,
        } as OrchestrationV2ProviderThread,
        attempt: {
          id: ids.attemptId,
          providerTurnId: ids.rootProviderTurnId,
        } as OrchestrationV2RunAttempt,
        attemptId: ids.attemptId,
        providerTurnOrdinal: 1,
        ...(input.resume === undefined ? {} : { resume: input.resume }),
        shouldFinalizeRun: input.shouldFinalizeRun,
        loadUnsettledWork: () => Effect.succeed({ subagents: [], nodes: [], turnItems: [] }),
        ...(input.shouldStartProviderTurn === undefined
          ? {}
          : { shouldStartProviderTurn: input.shouldStartProviderTurn }),
        ...(input.beforeProviderDispatch === undefined
          ? {}
          : { beforeProviderDispatch: input.beforeProviderDispatch }),
        message: {
          messageId: MessageId.make(`message:${input.key}`),
          text: input.messageText ?? "interrupt projection",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "readOnly",
            access: { type: "fullAccess" },
            networkAccess: false,
          },
        },
      });
      yield* start;
      yield* Deferred.await(ingestionDone);
      const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
      return !(yield* activity.active(ids.threadId));
    }).pipe(Effect.provide(layerTest));

    return {
      previewActivityEnded,
      written: yield* Ref.get(writtenItems),
      finalEvents: yield* Ref.get(finalEvents),
      observed: yield* Ref.get(observed),
    };
  });
}

function scenarioIds(key: string) {
  return {
    threadId: ThreadId.make(`thread:${key}`),
    runId: RunId.make(`run:${key}`),
    attemptId: RunAttemptId.make(`attempt:${key}`),
    providerThreadId: ProviderThreadId.make(`provider-thread:${key}`),
    rootProviderTurnId: ProviderTurnId.make(`provider-turn:${key}`),
    rootNodeId: NodeId.make(`node:${key}`),
  };
}
