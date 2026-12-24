import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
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
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as EffectOutbox from "./EffectOutbox.ts";

const threadId = ThreadId.make("thread:restart");
const runId = RunId.make("run:restart");
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const providerThreadId = ProviderThreadId.make("provider-thread:restart");
const sessionId = ProviderSessionId.make("session:restart");
const attemptId = RunAttemptId.make("attempt:restart");
const now = DateTime.makeUnsafe("2026-10-03T12:00:00.000Z");

function makeProjection() {
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("restart-project"),
      providerInstanceId: instanceId,
      archivedAt: null,
      deletedAt: null,
      lineage: { parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
    },
    runs: [
      {
        id: runId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "gpt-6" },
        providerThreadId,
        activeAttemptId: attemptId,
        status: "running",
        requestedAt: now,
        completedAt: null,
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        appThreadId: threadId,
        ownerNodeId: null,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: sessionId,
        nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
        status: "active",
      },
    ],
    providerSessions: [
      { id: sessionId, driver, providerInstanceId: instanceId, status: "running" },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make("turn:restart"),
        providerThreadId,
        runAttemptId: attemptId,
        status: "running",
      },
    ],
    runtimeRequests: [],
    attempts: [],
    nodes: [],
    subagents: [],
    messages: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
}

it.effect.each([
  ["local turn only", false],
  ["unacknowledged continuation", false],
  ["streaming reply", true],
  ["message before item", true],
  ["completed tool", true],
  ["pending approval", false],
  ["earlier accepted attempt", true],
  ["strong turn", true],
  ["other weak driver", true],
  ["stopped while streaming", false],
] as const)("checks ACP delivery before restart with %s", ([scenario, continues]) =>
  Effect.gen(function* () {
    const base = makeProjection();
    const kind = ProviderDriverKind.make(scenario === "other weak driver" ? "pi" : "acpRegistry");
    const turn = {
      ...base.providerTurns[0]!,
      ordinal: 1,
      nativeTurnRef: {
        driver: kind,
        nativeId: scenario === "strong turn" ? "remote-id" : "native-thread:turn:1",
        strength: scenario === "strong turn" ? "strong" : "weak",
      },
    };
    const previousId = RunAttemptId.make("attempt:earlier");
    const earlier = scenario === "earlier accepted attempt";
    const stopped = scenario === "stopped while streaming";
    const approval = scenario === "pending approval";
    const progress = {
      runId,
      providerTurnId: turn.id,
      nativeItemRef: { driver: kind, nativeId: "output", strength: "weak" },
    };
    const projection = {
      ...base,
      runs: [
        {
          ...base.runs[0]!,
          startedAt: now,
          ...(scenario === "unacknowledged continuation"
            ? { restartContinuationOfRunId: RunId.make("run:previous") }
            : {}),
        },
      ],
      attempts: [
        { id: attemptId, runId, status: "running" },
        ...(earlier ? [{ id: previousId, runId, status: "interrupted" }] : []),
      ],
      providerSessions: [{ ...base.providerSessions[0]!, driver: kind }],
      providerThreads: [
        {
          ...base.providerThreads[0]!,
          driver: kind,
          nativeThreadRef: { driver: kind, nativeId: "native-thread", strength: "strong" },
        },
      ],
      providerTurns: [turn],
      messages:
        scenario === "message before item"
          ? [{ runId, role: "assistant", creationSource: "provider", streaming: true }]
          : [],
      runtimeRequests: approval
        ? [
            {
              id: RuntimeRequestId.make("request:acp"),
              nodeId: NodeId.make("node:acp"),
              providerTurnId: turn.id,
              kind: "command",
              status: "pending",
              responseCapability: { type: "live", providerSessionId: sessionId },
            },
          ]
        : [],
      turnItems: [
        ...(scenario === "streaming reply" || stopped
          ? [{ ...progress, type: "assistant_message", status: "running", streaming: true }]
          : []),
        ...(stopped ? [{ runId, type: "run_interrupt_request", status: "completed" }] : []),
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    // Startup loads only live work. The scoped history read can also see completed items.
    const history = {
      ...projection,
      providerTurns: [
        turn,
        ...(earlier
          ? [
              {
                ...turn,
                id: ProviderTurnId.make("earlier"),
                runAttemptId: previousId,
                status: "completed",
              },
            ]
          : []),
      ],
      turnItems: [
        ...projection.turnItems,
        { runId, type: "user_message", status: "completed", providerTurnId: null },
        { runId, type: "command_execution", status: "completed", providerTurnId: null },
        {
          ...progress,
          type: "command_execution",
          status: "completed",
          providerTurnId:
            scenario === "completed tool" ? turn.id : ProviderTurnId.make("unrelated"),
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    const commits: Parameters<EventSink.EventSinkV2["Service"]["commitCommand"]>[0][] = [];
    const writes: Parameters<EventSink.EventSinkV2["Service"]["writeWithEffects"]>[0][] = [];
    const recovery = yield* ProviderRuntimeRecovery.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getRecoveryThreadIds: () => Effect.succeed([threadId]),
            getRuntimeRecoveryProjection: () => Effect.succeed(projection),
            getThreadRecords: (_threadId, _fields, filter) =>
              Effect.succeed({
                ...history,
                providerTurns: history.providerTurns.filter(
                  (entry) =>
                    entry.runAttemptId !== null &&
                    filter?.providerTurnAttemptIds?.includes(entry.runAttemptId),
                ),
                turnItems: filter?.turnItemRunIds?.includes(runId) ? history.turnItems : [],
              }),
          }),
          Layer.mock(EventSink.EventSinkV2)({
            writeWithEffects: (input) => {
              writes.push(input);
              return Effect.succeed([]);
            },
            commitCommand: (input) => {
              commits.push(input);
              return Effect.succeed({ committed: true, cancelledEffectCount: 0 } as never);
            },
          }),
          IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
          Layer.mock(EffectOutbox.EffectOutboxV2)({
            get: () => Effect.succeedNone,
            listDispatchedAttemptIds: () => Effect.succeed([attemptId]),
            reconcileAfterProcessLoss: Effect.succeed({ requeued: 0, cancelled: 0 }),
          }),
        ),
      ),
    );
    yield* recovery.prepareForShutdown;
    yield* recovery.reconcile("startup");
    const expected = continues ? ["provider-runtime.continue"] : [];
    assert.deepEqual(
      commits.flatMap((c) => c.effects.map((e) => e.request.type)),
      expected,
    );
    assert.deepEqual(
      writes.flatMap((w) => w.effects.map((e) => e.request.type)),
      expected,
    );
    const events = commits[0]!.events;
    if (approval) {
      assert.isTrue(
        events.some(
          (e) =>
            e.type === "runtime-request.updated" &&
            e.payload.status === "expired" &&
            e.payload.responseCapability.type === "not_resumable",
        ),
      );
    }
    assert.isTrue(events.some((e) => e.type === "run.updated" && e.payload.status === "cancelled"));
    assert.isTrue(
      events.some((e) => e.type === "provider-turn.updated" && e.payload.status === "cancelled"),
    );
    assert.equal(
      events.some(
        (e) =>
          e.type === "turn-item.updated" &&
          e.payload.type === "system_notice" &&
          e.payload.title === "Server restarted: delivery unconfirmed",
      ),
      !continues && !stopped && !approval,
    );
  }),
);
