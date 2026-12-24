import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2DomainEvent,
  ProviderDriverKind,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  CheckpointScopeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import { resolveCodexRollbackTurnCount } from "./Adapters/CodexAdapter.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";

const unrelatedProject = Option.some({
  workspaceRoot: "/nonexistent/t3-rollback-project",
} as never);
const layerCheckpointRollbackService = CheckpointRollbackService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      NodeServices.layer,
      layerNoTaskFolders,
      Layer.mock(ServerConfig.ServerConfig)({ worktreesDir: "/synthetic-worktrees" } as never),
      ServerSettings.layerTest(),
      Layer.mock(GitWorkflow.GitWorkflowService)({}),
      Layer.mock(ProjectStore.ProjectStoreV2)({ get: () => Effect.succeed(unrelatedProject) }),
    ),
  ),
);

const seedRollbackHistory = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const threadId = ThreadId.make("rollback-history");
  const providerThreadId = ProviderThreadId.make("rollback-history-provider");
  const providerSessionId = ProviderSessionId.make("rollback-history-session");
  const providerInstanceId = ProviderInstanceId.make("codex");
  const driver = ProviderDriverKind.make("codex");
  const modelSelection = { instanceId: providerInstanceId, model: "test" };
  const scopeId = CheckpointScopeId.make("rollback-history-root");
  const runId = (ordinal: number) => RunId.make(`rollback-history-run-${ordinal}`);
  const nodeId = (ordinal: number) => NodeId.make(`rollback-history-node-${ordinal}`);
  const attemptId = (ordinal: number) => RunAttemptId.make(`rollback-history-attempt-${ordinal}`);
  const turnId = (ordinal: number) => ProviderTurnId.make(`rollback-history-turn-${ordinal}`);
  const checkpointId = (ordinal: number) =>
    CheckpointId.make(`rollback-history-checkpoint-${ordinal}`);
  type EventInput<Event = OrchestrationV2DomainEvent> = Event extends OrchestrationV2DomainEvent
    ? Omit<Event, "id" | "occurredAt" | "threadId">
    : never;
  let sequence = 0;
  const apply = (event: EventInput) =>
    store.apply({
      ...event,
      id: EventId.make(`rollback-history-event-${sequence++}`),
      threadId,
      occurredAt: now,
    } as OrchestrationV2DomainEvent);
  yield* apply({
    type: "thread.created",
    payload: {
      id: threadId,
      createdBy: "user",
      creationSource: "web",
      projectId: ProjectId.make("rollback-history-project"),
      title: "Rollback history",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: process.cwd(),
      activeProviderThreadId: providerThreadId,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  const providerThread = {
    id: providerThreadId,
    driver,
    providerInstanceId,
    providerSessionId,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle" as const,
    contextUsage: { usedTokens: 180_000, maxTokens: 200_000 },
    firstRunOrdinal: 1,
    lastRunOrdinal: 3,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
  yield* apply({ type: "provider-thread.updated", payload: providerThread });
  yield* apply({
    type: "checkpoint-scope.created",
    payload: {
      id: scopeId,
      threadId,
      runId: runId(1),
      nodeId: nodeId(1),
      parentScopeId: null,
      providerThreadId,
      kind: "root_run",
      ordinalWithinParent: 0,
      advancesAppRunCount: true,
      cwd: process.cwd(),
      createdAt: now,
    },
  });
  for (const ordinal of [1, 2, 3]) {
    yield* apply({
      type: "run.created",
      payload: {
        id: runId(ordinal),
        threadId,
        ordinal,
        providerInstanceId,
        modelSelection,
        providerThreadId,
        userMessageId: MessageId.make(`rollback-history-message-${ordinal}`),
        rootNodeId: nodeId(ordinal),
        activeAttemptId: attemptId(ordinal),
        status: "completed",
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId: checkpointId(ordinal),
        contextHandoffId: null,
      },
    });
    yield* apply({
      type: "node.updated",
      payload: {
        id: nodeId(ordinal),
        threadId,
        runId: runId(ordinal),
        parentNodeId: null,
        rootNodeId: nodeId(ordinal),
        kind: "root_turn",
        status: "completed",
        countsForRun: true,
        providerThreadId,
        providerTurnId: turnId(ordinal),
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: scopeId,
        startedAt: now,
        completedAt: now,
      },
    });
    yield* apply({
      type: "run-attempt.created",
      runId: runId(ordinal),
      payload: {
        id: attemptId(ordinal),
        runId: runId(ordinal),
        attemptOrdinal: 1,
        rootNodeId: nodeId(ordinal),
        providerInstanceId,
        providerThreadId,
        providerTurnId: turnId(ordinal),
        reason: "initial",
        status: "completed",
        startedAt: now,
        completedAt: now,
      },
    });
    yield* apply({
      type: "provider-turn.updated",
      payload: {
        id: turnId(ordinal),
        providerThreadId,
        nodeId: nodeId(ordinal),
        runAttemptId: attemptId(ordinal),
        nativeTurnRef: { driver, nativeId: `native-turn-${ordinal}`, strength: "strong" },
        ordinal,
        status: "completed",
        startedAt: now,
        completedAt: now,
      },
    });
    yield* apply({
      type: "checkpoint.captured",
      payload: {
        id: checkpointId(ordinal),
        threadId,
        scopeId,
        runId: runId(ordinal),
        nodeId: nodeId(ordinal),
        parentCheckpointId: null,
        ordinalWithinScope: ordinal,
        appRunOrdinal: ordinal,
        ref: CheckpointRef.make(`refs/t3/rollback-history/${ordinal}`),
        status: "ready",
        files: [],
        capturedAt: now,
      },
    });
  }

  const rollbackCounts: number[] = [];
  const restored: CheckpointId[] = [];
  const committed: OrchestrationV2DomainEvent[] = [];
  const duringProviderRewind: OrchestrationV2DomainEvent[] = [];
  const serviceLayer = layerCheckpointRollbackService.pipe(
    Layer.provide(
      Layer.mergeAll(
        ThreadCommandExecutor.layer,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
        Layer.mock(CheckpointService.CheckpointServiceV2)({
          deleteStaleRefs: () => Effect.void,
          discardRepositorySnapshots: () => Effect.void,
          restore: ({ targets }) =>
            Effect.sync(() => {
              restored.push(
                ...targets.map((target) => checkpointId(target.checkpoint.ordinalWithinScope)),
              );
            }),
        }),
        Layer.mock(EventSink.EventSinkV2)({
          write: ({ events }) =>
            Effect.gen(function* () {
              for (const event of events) yield* store.apply(event);
              committed.push(...events);
              return [];
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new EventSink.EventSinkWriteError({
                    eventCount: events.length,
                    cause,
                  }),
              ),
            ),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          open: () =>
            Effect.succeed({
              rollbackThread: (input: ProviderAdapter.ProviderAdapterRollbackThreadInput) =>
                Effect.gen(function* () {
                  rollbackCounts.push(yield* resolveCodexRollbackTurnCount(input));
                  for (const event of duringProviderRewind) yield* store.apply(event);
                  return { providerThread: input.providerThread };
                }),
            } as never),
        }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({ resolve: () => Effect.succeed({} as never) }),
      ),
    ),
  );
  const rollback = Effect.gen(function* () {
    const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
    yield* service.execute({ threadId, providerThreadId, scopeId, checkpointId: checkpointId(1) });
  }).pipe(Effect.provide(serviceLayer));

  return {
    store,
    now,
    threadId,
    runId,
    rollback,
    rollbackCounts,
    restored,
    committed,
    duringProviderRewind,
  };
});

const layerProjections = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

it.layer(layerProjections)("CheckpointRollbackService", (it) => {
  it.effect("blocks rewind before provider or file changes if later work is unfinished", () =>
    Effect.gen(function* () {
      const history = yield* seedRollbackHistory;
      const { threadId, store } = history;
      const run = (yield* store.getRun(threadId, history.runId(3)))!;
      for (const status of ["queued", "preparing", "starting", "running", "waiting"] as const) {
        yield* store.apply({
          id: EventId.make(`rollback-history-${status}`),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: history.now,
          payload: { ...run, status, completedAt: null },
        });
        const error = yield* Effect.flip(history.rollback);
        if (error._tag !== "CheckpointRollbackExecutionError") return yield* error;
        assert.equal(error.reason, "unfinished-runs");
        assert.deepEqual(history.rollbackCounts, []);
        assert.deepEqual(history.restored, []);
        assert.deepEqual(history.committed, []);
      }
    }),
  );

  it.effect("keeps a message sent while the provider rewinds", () =>
    Effect.gen(function* () {
      const history = yield* seedRollbackHistory;
      const { threadId, store, runId } = history;
      const run = (yield* store.getRun(threadId, runId(3)))!;
      history.duringProviderRewind.push({
        id: EventId.make("rollback-history-sent-during-rewind"),
        type: "run.created",
        threadId,
        runId: runId(4),
        occurredAt: history.now,
        payload: {
          ...run,
          id: runId(4),
          ordinal: 4,
          userMessageId: MessageId.make("rollback-history-message-4"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "starting",
          startedAt: null,
          completedAt: null,
          checkpointId: null,
        },
      });
      yield* history.rollback;
      const { runs } = yield* store.getThreadRecords(threadId, ["runs"]);
      assert.deepEqual(
        runs.map((candidate) => candidate.status),
        ["completed", "rolled_back", "rolled_back", "starting"],
      );
    }),
  );
});
