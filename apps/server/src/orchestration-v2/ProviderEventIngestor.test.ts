import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  OrchestrationV2DomainEventJson,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2TurnItem,
  type OutputTiming,
  type TurnTokenUsage,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const threadId = ThreadId.make("thread:ingest-plan");
const instanceId = ProviderInstanceId.make("acp");
const originRunId = RunId.make("run:ingest-plan:origin");
const laterRunId = RunId.make("run:ingest-plan:later");

const plan: OrchestrationV2PlanArtifact = {
  id: PlanId.make("plan:ingest-plan"),
  threadId,
  runId: originRunId,
  nodeId: NodeId.make("node:ingest-plan"),
  status: "active",
  kind: "todo_list",
  steps: [{ id: "1", text: "Count to three", status: "running" }],
};

const layer = (() => {
  const database = SqlitePersistence.layerMemory;
  const stores = Layer.merge(
    EventStore.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
  ).pipe(Layer.provide(database));
  const git = GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ingest-plan-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return ProviderEventIngestor.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        database,
        stores,
        EventSink.layer.pipe(Layer.provide(Layer.mergeAll(stores, database))),
        IdAllocator.layer,
        ThreadCommandExecutor.layer,
        ProviderInstanceRegistry.layerEmpty,
      ).pipe(Layer.provideMerge(git)),
    ),
  );
})();

const reportedBy = (runId: RunId) =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const [event] = yield* ingestor.normalize({
      providerSessionId: ProviderSessionId.make("provider-session:ingest-plan"),
      providerInstanceId: instanceId,
      threadId,
      runId,
      event: { type: "plan.updated", driver: ProviderDriverKind.make("acp"), plan },
    });
    assert(event?.type === "plan.updated" && event.payload.kind === "todo_list");
    assert.equal(event.payload.runId, originRunId);
    return event.payload.reportedByRunId;
  });

const createThread = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* eventSink.write({
    events: [
      {
        id: yield* idAllocator.allocate.event({ threadId }),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:ingest-plan"),
          title: "Plan",
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          branchPullRequest: null,
          activeOrderKey: null,
          activeProviderThreadId: null,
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
      },
    ],
  });
});

describe("ProviderEventIngestor plan updates", () => {
  it.effect("records the run that reported each todo list update", () =>
    Effect.gen(function* () {
      yield* createThread;
      assert.equal(yield* reportedBy(laterRunId), laterRunId);
      assert.equal(yield* reportedBy(originRunId), originRunId);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProviderEventIngestor progress writes", () => {
  it.effect(
    "stores tool nodes, command items and messages exactly as the JSON event codec encodes them",
    () =>
      Effect.gen(function* () {
        yield* createThread;
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
        const eventStore = yield* EventStore.EventStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const driver = ProviderDriverKind.make("acp");
        const startedAt = DateTime.makeUnsafe("2026-03-01T10:00:00.123Z");
        const nativeItemRef = { driver, nativeId: "  call-1  ", strength: "strong" as const };
        const node: OrchestrationV2ExecutionNode = {
          id: NodeId.make("node:ingest-tool"),
          threadId,
          runId: null,
          parentNodeId: null,
          rootNodeId: NodeId.make("node:ingest-root"),
          kind: "tool_call",
          status: "running",
          countsForRun: true,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt,
          completedAt: null,
        };
        const item: OrchestrationV2TurnItem = {
          type: "command_execution",
          id: TurnItemId.make("item:ingest-tool"),
          threadId,
          runId: null,
          nodeId: node.id,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef,
          parentItemId: null,
          ordinal: 4,
          status: "completed",
          title: null,
          toolSource: { key: " shell ", name: "Shell", kind: "integration" },
          input: "ls",
          output: "a\nb",
          exitCode: 0,
          startedAt,
          completedAt: DateTime.makeUnsafe("2026-03-01T10:00:01Z"),
          updatedAt: startedAt,
        };
        const message: OrchestrationV2ConversationMessage = {
          createdBy: "agent",
          creationSource: "provider",
          id: MessageId.make("message:ingest-tool"),
          threadId,
          runId: null,
          nodeId: node.id,
          role: "assistant",
          text: "  partial  ",
          attachments: [],
          streaming: true,
          createdAt: startedAt,
          updatedAt: startedAt,
        };
        // Its notification source encodes to a legacy shape, so it cannot be stringified as decoded.
        const notice: OrchestrationV2ConversationMessage = {
          ...message,
          id: MessageId.make("message:ingest-notice"),
          notification: { source: { kind: "subagent" }, outcome: "completed", summary: "Done" },
        };
        const extraNode = { ...node, extra: "dropped" };
        const ingest = (event: ProviderEventIngestor.ProviderEventIngestInput["event"]) =>
          ingestor.ingestNormalized({
            providerSessionId: ProviderSessionId.make("provider-session:ingest-tool"),
            providerInstanceId: instanceId,
            threadId,
            event,
          });
        const stored = [
          ...(yield* ingest({ type: "node.updated", driver, node: extraNode })),
          ...(yield* ingest({ type: "turn_item.updated", driver, turnItem: item })),
          ...(yield* ingest({ type: "message.updated", driver, message })),
          ...(yield* ingest({ type: "message.updated", driver, message: notice })),
        ];
        assert.deepEqual(yield* ingest({ type: "node.updated", driver, node: extraNode }), []);
        assert.equal(stored.length, 4);
        const encode = Schema.encodeEffect(OrchestrationV2DomainEventJson);
        for (const { event, sequence } of stored) {
          const [row] = yield* sql<{
            readonly event_type: string;
            readonly occurred_at: string;
            readonly payload_json: string;
          }>`SELECT event_type, occurred_at, payload_json FROM orchestration_events WHERE sequence = ${sequence}`;
          const encoded = yield* encode(event);
          assert.deepEqual(row, {
            event_type: encoded.type,
            occurred_at: encoded.occurredAt,
            payload_json: JSON.stringify(encoded.payload),
          });
        }
        const replayed = yield* eventStore
          .read({ threadId, afterSequence: stored[0]!.sequence - 1 })
          .pipe(Stream.runCollect);
        assert.deepEqual(replayed, stored);
      }).pipe(Effect.provide(layer)),
  );
});

describe("ProviderEventIngestor output timing", () => {
  const COMPLETE: TurnTokenUsage = {
    usageScope: "main_agent",
    usageStatus: "complete",
    inputTokens: 9,
    outputTokens: 100,
    reasoningTokens: 40,
    hasSubagents: false,
  };
  type Output = readonly [
    atMs: number,
    type: "reasoning" | "assistant_message" | "proposed_plan",
    text: string,
  ];
  type Step =
    | Output
    | readonly [
        atMs: number,
        type: "command_execution" | "compaction" | "error" | "system_notice" | "steer",
      ];
  /** A prompt sent at one second, thought about at 1.5 and answered from 2 to 3.5 seconds. */
  const THOUGHT: ReadonlyArray<Step> = [
    [1_500, "reasoning", "Hmm"],
    [1_800, "reasoning", "Hmm, two"],
  ];
  const ANSWER: ReadonlyArray<Step> = [
    [2_000, "assistant_message", "One"],
    [3_500, "assistant_message", "One two"],
  ];
  const REPLY = [...THOUGHT, ...ANSWER];

  const playTurn = Effect.fnUntraced(function* (input: {
    readonly driver?: string;
    readonly startedAtMs?: number | null;
    readonly steps: ReadonlyArray<Step>;
    /** The server delivers replies only once they finish. */
    readonly held?: boolean;
    readonly usage?: TurnTokenUsage;
    readonly adapterTiming?: OutputTiming;
    readonly status?: "completed" | "interrupted";
    /** The event that ends a turn whose usage was reported while it ran. */
    readonly endedBy?: "provider_turn.updated" | "turn.terminal";
  }) {
    yield* createThread;
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const driver = ProviderDriverKind.make(input.driver ?? "opencode");
    const { startedAtMs = 1_000 } = input;
    const base = {
      threadId,
      runId: null,
      nodeId: NodeId.make("node:timed"),
      providerThreadId: ProviderThreadId.make("provider-thread:timed"),
      providerTurnId: ProviderTurnId.make("provider-turn:timed"),
      nativeItemRef: null,
      parentItemId: null,
      title: null,
    };
    const ingest = (event: ProviderEventIngestor.ProviderEventIngestInput["event"]) =>
      ingestor.ingestNormalized({
        providerSessionId: ProviderSessionId.make("provider-session:timed"),
        providerInstanceId: instanceId,
        threadId,
        runId: originRunId,
        event,
      });
    const turn: OrchestrationV2ProviderTurn = {
      id: base.providerTurnId,
      providerThreadId: base.providerThreadId,
      nodeId: base.nodeId,
      runAttemptId: RunAttemptId.make("attempt:timed"),
      nativeTurnRef: null,
      ordinal: 1,
      status: "running",
      startedAt: startedAtMs === null ? null : DateTime.makeUnsafe(startedAtMs),
      completedAt: null,
    };
    yield* TestClock.setTime(1_000);
    yield* ingest({ type: "provider_turn.updated", driver, providerTurn: turn });

    const started = new Map<string, DateTime.Utc>();
    const emit = Effect.fnUntraced(function* ([, type, text = ""]: Step, streaming: boolean) {
      const now = yield* DateTime.now;
      if (type === "steer") return yield* ingestor.observeSteer(originRunId);
      const startedAt = started.get(type) ?? now;
      started.set(type, startedAt);
      const common = {
        ...base,
        id: TurnItemId.make(`item:timed:${type}`),
        ordinal: started.size,
        status: streaming ? ("running" as const) : ("completed" as const),
        startedAt,
        completedAt: streaming ? null : now,
        updatedAt: now,
      };
      const turnItem = (): OrchestrationV2TurnItem => {
        switch (type) {
          case "command_execution":
            return { ...common, type, input: "ls" };
          case "compaction":
            return { ...common, type, driver };
          case "system_notice":
            return { ...common, type, message: "Quota is low" };
          case "error":
            return {
              ...common,
              type,
              failure: { class: "provider_error", message: "Busy", code: null, retryable: true },
            };
          case "reasoning":
            return { ...common, type, text, streaming };
          // Cursor stamps a plan with its turn's start.
          case "proposed_plan":
            return {
              ...common,
              type,
              startedAt: turn.startedAt,
              planId: PlanId.make("plan:timed"),
              markdown: text,
              streaming,
            };
          case "assistant_message":
            return {
              ...common,
              type,
              text,
              streaming,
              messageId: MessageId.make("message:timed"),
            };
        }
      };
      if (input.held && streaming) return yield* ingestor.observeTurnItem(turnItem());
      yield* ingest({ type: "turn_item.updated", driver, turnItem: turnItem() });
    });
    for (const step of input.steps) {
      yield* TestClock.setTime(step[0]);
      yield* emit(step, true);
    }
    // The provider can keep a finished reply open, which is not time spent writing.
    yield* TestClock.setTime(9_000);
    const last = input.steps.at(-1);
    if (last !== undefined) yield* emit(last, false);

    const tokenUsage = {
      usedTokens: 109,
      updatedAt: DateTime.formatIso(yield* DateTime.now),
      ...(input.adapterTiming && { outputTiming: input.adapterTiming }),
    };
    if (input.endedBy !== undefined)
      yield* ingest({
        type: "provider_turn.updated",
        driver,
        providerTurn: { ...turn, tokenUsage },
      });
    const ended = {
      ...turn,
      status: input.status ?? ("completed" as const),
      completedAt: yield* DateTime.now,
      ...(input.endedBy === undefined && { tokenUsage }),
      turnTokenUsage: input.usage ?? COMPLETE,
    };
    const [stored] = yield* ingest(
      input.endedBy === "turn.terminal"
        ? {
            type: "turn.terminal",
            driver,
            providerThreadId: ended.providerThreadId,
            providerTurnId: ended.id,
            runOrdinal: 1,
            status: ended.status,
            failure: null,
            threadDisposition: "reusable",
          }
        : { type: "provider_turn.updated", driver, providerTurn: ended },
    );
    assert(stored?.event.type === "provider-turn.updated");
    return { ingest, driver, ended, timing: stored.event.payload.tokenUsage?.outputTiming };
  });

  const UNAVAILABLE: TurnTokenUsage = {
    usageScope: "main_agent",
    usageStatus: "unavailable",
    hasSubagents: false,
  };
  const timed = { tokens: 50, ms: 1_000 };
  const adapterTiming = { firstOutputMs: 7, response: timed };
  it.effect.each<{
    readonly name: string;
    readonly turn: Parameters<typeof playTurn>[0];
    readonly timing: OutputTiming | undefined;
  }>([
    {
      name: "only its first output when a tool ran between its outputs",
      turn: { steps: [...THOUGHT, [1_900, "command_execution"], ...ANSWER] },
      timing: { firstOutputMs: 500, unmeasured: "turn_totals" },
    },
    {
      name: "only a reason when a tool came before any output",
      turn: { steps: [[1_200, "command_execution"], ...REPLY] },
      timing: { unmeasured: "turn_totals" },
    },
    {
      name: "only its first output when the reply came in one piece",
      turn: {
        steps: [[2_000, "assistant_message", "One two"]],
        usage: { ...COMPLETE, reasoningTokens: 0 },
      },
      timing: { firstOutputMs: 1_000, unmeasured: "too_short" },
    },
    {
      name: "only its first output when the thought came in one piece",
      turn: { steps: [[1_900, "reasoning", "Hmm, two"], ...ANSWER] },
      timing: { firstOutputMs: 900, unmeasured: "too_short" },
    },
    {
      name: "the speed of a plan from when it first showed",
      turn: {
        steps: [
          [2_000, "proposed_plan", ""],
          [4_000, "proposed_plan", "# Plan"],
        ],
        usage: { ...COMPLETE, reasoningTokens: 0 },
      },
      timing: {
        firstOutputMs: 1_000,
        response: { tokens: 100, ms: 2_000 },
        turn: { tokens: 100, ms: 2_000 },
      },
    },
    {
      name: "the speed of a reply that was held until it finished",
      turn: { steps: ANSWER, held: true, usage: { ...COMPLETE, reasoningTokens: 0 } },
      timing: {
        firstOutputMs: 1_000,
        response: { tokens: 100, ms: 1_500 },
        turn: { tokens: 100, ms: 1_500 },
      },
    },
    {
      name: "the speed of a reply a notice interrupted",
      turn: { steps: [...THOUGHT, ANSWER[0]!, [2_500, "system_notice"], ANSWER[1]!] },
      timing: {
        firstOutputMs: 500,
        response: { tokens: 100, ms: 2_000 },
        turn: { tokens: 100, ms: 2_000 },
      },
    },
    {
      name: "only a reason when a second prompt joined the turn",
      turn: {
        steps: [...REPLY, [4_000, "steer"], [8_000, "assistant_message", "One two three"]],
      },
      timing: { firstOutputMs: 500, unmeasured: "turn_totals" },
    },
    {
      name: "only its first output when the provider reports no tokens",
      turn: { steps: REPLY, usage: UNAVAILABLE },
      timing: { firstOutputMs: 500, unmeasured: "no_token_counts" },
    },
    {
      name: "only its first output when the counted reasoning was never shown",
      turn: { steps: ANSWER },
      timing: { firstOutputMs: 1_000, unmeasured: "hidden_reasoning" },
    },
    {
      name: "only its first output when nothing says how much was reasoning",
      turn: {
        steps: ANSWER,
        usage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 9,
          outputTokens: 100,
          hasSubagents: false,
        },
      },
      timing: { firstOutputMs: 1_000, unmeasured: "unreported_reasoning" },
    },
    {
      name: "that other work ran, not tools, when the provider retried",
      turn: { steps: [[1_200, "error"], ...REPLY] },
      timing: { firstOutputMs: 500, unmeasured: "other_work" },
    },
    {
      name: "that a stopped turn ended before anything was timed",
      turn: { steps: REPLY, usage: UNAVAILABLE, status: "interrupted" },
      timing: { firstOutputMs: 500, unmeasured: "ended" },
    },
    {
      name: "only its first output when the provider counted part of the turn",
      turn: { steps: REPLY, usage: { ...COMPLETE, usageStatus: "partial" } },
      timing: { firstOutputMs: 500, unmeasured: "no_token_counts" },
    },
    ...(["provider_turn.updated", "turn.terminal"] as const).map((endedBy) => ({
      name: `that a ${endedBy} ended a turn its adapter still timed`,
      turn: {
        driver: "claudeAgent",
        steps: [],
        adapterTiming: { unmeasured: "pending" as const },
        status: "interrupted" as const,
        endedBy,
      },
      timing: { unmeasured: "ended" as const },
    })),
    {
      name: "nothing for a turn that only compacted",
      turn: { steps: [[1_200, "compaction"]], usage: UNAVAILABLE },
      timing: undefined,
    },
    {
      name: "only a reason when it was running before the server started",
      turn: { steps: REPLY, startedAtMs: -1_000 },
      timing: { unmeasured: "joined_late" },
    },
    {
      name: "only a reason when its start is unknown",
      turn: { steps: REPLY, startedAtMs: null },
      timing: { unmeasured: "joined_late" },
    },
    {
      name: "what an adapter that times its own stream measured",
      turn: { driver: "claudeAgent", steps: REPLY, adapterTiming },
      timing: adapterTiming,
    },
    {
      name: "what the items show when an adapter ended without timing a response",
      turn: { steps: REPLY, adapterTiming: { unmeasured: "pending" } },
      timing: {
        firstOutputMs: 500,
        response: { tokens: 100, ms: 2_000 },
        turn: { tokens: 100, ms: 2_000 },
      },
    },
    {
      name: "its first output with the responses an adapter timed",
      turn: {
        steps: [...THOUGHT, [1_900, "command_execution"]],
        adapterTiming: { includesWait: true, response: timed, turn: timed },
      },
      timing: { firstOutputMs: 500, includesWait: true, response: timed, turn: timed },
    },
  ])("stores $name", ({ turn, timing }) =>
    Effect.gen(function* () {
      assert.deepEqual((yield* playTurn(turn)).timing, timing);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("times a written reply once its usage arrives, on the turn and on its thread", () =>
    Effect.gen(function* () {
      const { ingest, driver, ended, timing } = yield* playTurn({ steps: REPLY });
      const reply = { tokens: 100, ms: 2_000 };
      assert.deepEqual(timing, { firstOutputMs: 500, response: reply, turn: reply });
      assert.deepEqual(
        yield* ingest({ type: "provider_turn.updated", driver, providerTurn: ended }),
        [],
      );
      const now = yield* DateTime.now;
      const providerThread: OrchestrationV2ProviderThread = {
        id: ended.providerThreadId,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        contextUsage: { usedTokens: 109 },
        nativeMetadata: null,
        goal: null,
        createdAt: now,
        updatedAt: now,
      };
      const threadTiming = ingest({ type: "provider_thread.updated", driver, providerThread }).pipe(
        Effect.map(([stored]) => {
          assert(stored?.event.type === "provider-thread.updated");
          return stored.event.payload.contextUsage?.outputTiming;
        }),
      );
      assert.deepEqual(yield* threadTiming, timing);

      const compacting: OrchestrationV2ProviderTurn = {
        ...ended,
        id: ProviderTurnId.make("provider-turn:compaction"),
        ordinal: 2,
        status: "running",
        startedAt: now,
        completedAt: null,
        turnTokenUsage: UNAVAILABLE,
      };
      yield* ingest({ type: "provider_turn.updated", driver, providerTurn: compacting });
      const item = {
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: ended.providerThreadId,
        providerTurnId: compacting.id,
        nativeItemRef: null,
        parentItemId: null,
        title: null,
        status: "completed" as const,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      };
      for (const turnItem of [
        { ...item, id: TurnItemId.make("item:compaction"), ordinal: 8, type: "compaction", driver },
        {
          ...item,
          id: TurnItemId.make("item:compacted"),
          ordinal: 9,
          type: "assistant_message",
          text: "Context compacted.",
          streaming: false,
          messageId: MessageId.make("message:compacted"),
        },
      ] satisfies ReadonlyArray<OrchestrationV2TurnItem>)
        yield* ingest({ type: "turn_item.updated", driver, turnItem });
      yield* ingest({
        type: "provider_turn.updated",
        driver,
        providerTurn: { ...compacting, status: "completed", completedAt: now },
      });
      assert.deepEqual(yield* threadTiming, timing);
    }).pipe(Effect.provide(layer)),
  );
});
