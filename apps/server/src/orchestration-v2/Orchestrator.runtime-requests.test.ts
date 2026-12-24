import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.1-codex" };
const other = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-4-6" };
const adapters = [selection, other].map(
  ({ instanceId }) =>
    ({
      instanceId,
      driver: ProviderDriverKind.make(instanceId),
      getCapabilities: () =>
        Effect.succeed(
          instanceId === selection.instanceId
            ? CodexProviderCapabilities
            : ClaudeProviderCapabilities,
        ),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
      openSession: () => Effect.die("Unexpected provider start"),
    }) as ProviderAdapter.ProviderAdapter["Service"],
);
const databaseLayer = SqlitePersistence.layerMemory;
const layer = Layer.mergeAll(
  EffectOutbox.layer.pipe(Layer.provide(databaseLayer)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "runtime-requests" },
    ProviderAdapterRegistry.layerFromAdapters(adapters),
    { databaseLayer, runEffectWorker: false },
  ),
);

const seedRequest = Effect.fn("test.seedRequest")(function* (
  mode: "live" | "message" | "approval",
  status: "running" | "completed" | "interrupted",
  runless = false,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sink = yield* EventSink.EventSinkV2;
  const threadId = ThreadId.make("thread:request");
  const requestId = RuntimeRequestId.make("request");
  const nodeId = NodeId.make("node:request");
  yield* orchestrator.dispatch({
    type: "thread.create",
    threadId,
    commandId: CommandId.make("create"),
    projectId: ProjectId.make("project"),
    title: "Pending question",
    modelSelection: selection,
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    threadId,
    commandId: CommandId.make("send"),
    messageId: MessageId.make("message"),
    text: "Ask for a color",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const [run] = (yield* orchestrator.getThreadProjection(threadId)).runs;
  assert.ok(run?.providerThreadId);
  const now = yield* DateTime.now;
  const common = { threadId, occurredAt: now };
  const providerSessionId = ProviderSessionId.make("session");
  if (mode !== "message") {
    yield* sink.write({
      commandId: CommandId.make("attach"),
      events: [
        {
          ...common,
          id: EventId.make("session"),
          type: "provider-session.attached",
          payload: {
            id: providerSessionId,
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId: selection.instanceId,
            status: "running",
            cwd: "/repo",
            model: selection.model,
            capabilities: CodexProviderCapabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
        },
      ],
    });
  }
  const owner = {
    threadId,
    runId: runless ? null : run.id,
    providerThreadId: run.providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    status: "waiting" as const,
    startedAt: now,
    completedAt: null,
  };
  yield* sink.write({
    commandId: CommandId.make("seed"),
    events: [
      {
        ...common,
        id: EventId.make("run"),
        type: "run.updated",
        runId: run.id,
        payload: { ...run, status, startedAt: now, completedAt: status === "running" ? null : now },
      },
      {
        ...common,
        id: EventId.make("node"),
        type: "node.updated",
        nodeId,
        payload: {
          ...owner,
          id: nodeId,
          parentNodeId: null,
          rootNodeId: run.rootNodeId ?? nodeId,
          kind: mode === "approval" ? "approval_request" : "user_input_request",
          countsForRun: false,
          runtimeRequestId: requestId,
          checkpointScopeId: null,
        },
      },
      {
        ...common,
        id: EventId.make("request"),
        type: "runtime-request.updated",
        nodeId,
        payload: {
          id: requestId,
          nodeId,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: mode === "approval" ? "permission" : "user_input",
          status: "pending",
          responseCapability:
            mode === "message" ? { type: "message" } : { type: "live", providerSessionId },
          createdAt: now,
          resolvedAt: null,
        },
      },
      {
        ...common,
        id: EventId.make("item"),
        type: "turn-item.updated",
        nodeId,
        payload: {
          ...owner,
          id: TurnItemId.make("item:request"),
          nodeId,
          parentItemId: null,
          ordinal: 2,
          title: null,
          updatedAt: now,
          requestId,
          ...(mode === "approval"
            ? { type: "approval_request" as const, requestKind: "permission" as const }
            : {
                type: "user_input_request" as const,
                questions: [
                  { id: "color", header: "Color", question: "Which color?", options: [] },
                ],
              }),
        },
      },
    ],
  });
  const answer = {
    type: "runtime-request.respond" as const,
    commandId: CommandId.make("answer"),
    threadId,
    requestId,
    ...(mode === "approval" ? { decision: "accept" as const } : { answers: { color: "Blue" } }),
  };
  return { orchestrator, threadId, run, answer };
});

it.effect.each([
  { runless: false, named: false },
  { runless: true, named: false },
  { runless: false, named: true },
])(
  "keeps a message question on its original provider unless another is named (%o)",
  ({ runless, named }) =>
    Effect.gen(function* () {
      const { orchestrator, threadId, answer } = yield* seedRequest(
        "message",
        "completed",
        runless,
      );
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const change = {
        type: "provider.switch" as const,
        threadId,
        commandId: CommandId.make("switch"),
        modelSelection: other,
      };
      yield* orchestrator.dispatch(change);
      const before = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(before.thread.providerInstanceId, other.instanceId);
      assert.equal(before.runtimeRequests[0]?.status, "pending");
      const rejected = yield* Effect.result(orchestrator.dispatch(answer));
      assert.equal(rejected._tag, "Failure");
      if (rejected._tag === "Failure") {
        assert.instanceOf(rejected.failure, Orchestrator.OrchestratorDispatchError);
        assert.include(String(rejected.failure.cause), "original provider");
      }
      assert.deepEqual(yield* orchestrator.getThreadProjection(threadId), before);
      assert.deepEqual(yield* outbox.listByCommandId(answer.commandId), []);

      // Idle, so a named selection is honored even when it is already the thread's own.
      if (!named) {
        yield* orchestrator.dispatch({
          ...change,
          commandId: CommandId.make("switch-back"),
          modelSelection: selection,
        });
      }
      yield* orchestrator.dispatch({
        ...answer,
        commandId: CommandId.make("retry"),
        ...(named ? { modelSelection: other } : {}),
      });
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(after.runtimeRequests[0]?.status, "resolved");
      assert.lengthOf(after.runs, 2);
      assert.equal(after.runs[1]?.providerInstanceId, (named ? other : selection).instanceId);
      assert.equal(after.messages.at(-1)?.text, "Which color?\nBlue");
    }).pipe(Effect.provide(layer)),
);

it.effect("refuses a picked provider once work has started, instead of answering on another", () =>
  Effect.gen(function* () {
    const { orchestrator, threadId, answer } = yield* seedRequest("message", "running");
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const before = yield* orchestrator.getThreadProjection(threadId);
    const rejected = yield* Effect.result(
      orchestrator.dispatch({ ...answer, modelSelection: other }),
    );
    assert.equal(rejected._tag, "Failure");
    assert.deepEqual(yield* orchestrator.getThreadProjection(threadId), before);
    assert.deepEqual(yield* outbox.listByCommandId(answer.commandId), []);
  }).pipe(Effect.provide(layer)),
);

it.effect.each(["live", "message", "approval"] as const)(
  "Stop cancels a pending %s request before a late response",
  (mode) =>
    Effect.gen(function* () {
      const { orchestrator, threadId, answer, run } = yield* seedRequest(mode, "running");
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop"),
        threadId,
      });
      const stopped = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(stopped.runs[0]?.status, "interrupted");
      const rejected = yield* Effect.result(orchestrator.dispatch(answer));
      assert.equal(rejected._tag, "Failure");
      assert.deepEqual(yield* outbox.listByCommandId(answer.commandId), []);
      assert.deepEqual(yield* orchestrator.getThreadProjection(threadId), stopped);
      const [request] = stopped.runtimeRequests;
      assert.equal(request?.status, "cancelled");
      assert.isUndefined(request?.answers);
      assert.isUndefined(request?.decision);
      assert.equal(
        stopped.nodes.find((node) => node.id === request?.nodeId)?.status,
        "interrupted",
      );
      assert.equal(
        stopped.turnItems.find((item) => item.nodeId === request?.nodeId)?.status,
        "interrupted",
      );
      assert.equal(stopped.nodes.find((node) => node.id === run.rootNodeId)?.status, "interrupted");
    }).pipe(Effect.provide(layer)),
);

it.effect("refuses a late approval reported after the run was interrupted", () =>
  Effect.gen(function* () {
    const { orchestrator, threadId, answer } = yield* seedRequest("approval", "interrupted");
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const before = yield* orchestrator.getThreadProjection(threadId);
    assert.equal((yield* Effect.result(orchestrator.dispatch(answer)))._tag, "Failure");
    assert.deepEqual(yield* orchestrator.getThreadProjection(threadId), before);
    assert.deepEqual(yield* outbox.listByCommandId(answer.commandId), []);
  }).pipe(Effect.provide(layer)),
);
