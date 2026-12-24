import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  RunId,
  ThreadId,
  type ThreadWork,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import {
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "./threadHistoryPaging.ts";
import { buildBoundedThreadStreamSnapshot } from "./ThreadStream.ts";
import { projectStoredEventForWire } from "./WireProjection.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed to publish work"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "thread-work" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const spec = (version: number, extra: Partial<ThreadWork> = {}): ThreadWork => ({
  kind: "artifact",
  artifactId: "spec",
  version,
  title: `Spec v${version}`,
  body: `# Spec ${version}`,
  format: "markdown",
  ...extra,
});

const refusal = <A, R>(effect: Effect.Effect<A, Orchestrator.OrchestratorV2Error, R>) =>
  Effect.flip(effect).pipe(Effect.map((error) => String("cause" in error ? error.cause : error)));

/** A thread whose run has started and reached its provider turn, as when an agent publishes. */
const startRun = Effect.fn("ThreadWorkTest.startRun")(function* (name: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make(`thread:${name}`);
  const now = yield* DateTime.now;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${name}`),
    threadId,
    projectId: ProjectId.make(`project:${name}`),
    title: "Work",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`start:${name}`),
    threadId,
    messageId: MessageId.make(`message:${name}`),
    text: "Write the spec",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
  const providerTurnId = ProviderTurnId.make(`provider-turn:${name}`);
  yield* projections.apply({
    id: EventId.make(`event:${name}:provider-turn`),
    type: "provider-turn.updated",
    threadId,
    runId: run.id,
    occurredAt: now,
    payload: {
      id: providerTurnId,
      providerThreadId: run.providerThreadId!,
      nodeId: run.rootNodeId!,
      runAttemptId: run.activeAttemptId,
      nativeTurnRef: null,
      ordinal: 1,
      status: "running",
      startedAt: now,
      completedAt: null,
    },
  });
  const itemId = (key: string) => TurnItemId.make(`turn-item:work:${name}:${key}`);
  const publish = (
    key: string,
    work: ThreadWork,
    options: {
      readonly turnItemId?: TurnItemId;
      readonly runId?: RunId;
      readonly nodeId?: NodeId;
      readonly markdown?: string;
    } = {},
  ) =>
    orchestrator.dispatch({
      type: "work.publish",
      commandId: CommandId.make(`publish:${name}:${key}`),
      threadId,
      runId: options.runId ?? run.id,
      nodeId: options.nodeId ?? run.rootNodeId!,
      turnItemId: options.turnItemId ?? itemId(key),
      work,
      ...(options.markdown === undefined ? {} : { markdown: options.markdown }),
    });
  const decide = (
    key: string,
    turnItemId: TurnItemId,
    decision: "accepted" | "changes_requested",
    expectedDecision?: "accepted" | "changes_requested",
  ) =>
    orchestrator.dispatch({
      type: "thread.artifact.decide",
      commandId: CommandId.make(`decide:${name}:${key}`),
      threadId,
      turnItemId,
      decision,
      expectedDecision,
    });
  return { orchestrator, projections, threadId, run, now, providerTurnId, itemId, publish, decide };
});

it.effect("streams published work versions and takes one decision on the latest artifact", () =>
  Effect.gen(function* () {
    const { orchestrator, projections, threadId, run, providerTurnId, itemId, publish, decide } =
      yield* startRun("publish");

    const published = yield* publish("spec-1", spec(1));
    const live = published.storedEvents.map((stored) => projectStoredEventForWire(stored).event);
    assert.deepEqual(
      live.map((event) =>
        event.type === "turn-item.updated" && event.payload.type === "system_notice"
          ? {
              id: event.payload.id,
              status: event.payload.status,
              message: event.payload.message,
              level: event.payload.level,
              work: event.payload.work,
              providerTurnId: event.payload.providerTurnId,
            }
          : event.type,
      ),
      [
        {
          id: itemId("spec-1"),
          status: "completed",
          message: "Spec v1",
          level: "info",
          work: spec(1),
          providerTurnId,
        },
      ],
    );

    const plan: ThreadWork = {
      kind: "plan",
      artifactId: "plan",
      version: 1,
      title: "Plan",
      body: "<ol><li>Write</li></ol>",
      format: "html",
    };
    assert.match(yield* refusal(publish("plan-1", plan)), /accepts artifacts only/);

    // What a client subscribing to the thread receives, after persistence.
    const snapshot = buildBoundedThreadStreamSnapshot({
      ...(yield* orchestrator.getThreadSnapshotWindow(threadId, {
        rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
        deferWork: true,
        userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
      })),
      dedupeBodies: true,
    });
    const streamed = new Map(
      snapshot.projection.visibleTurnItems.map((row) => [row.item.id, row.item]),
    );
    const streamedNotice = streamed.get(itemId("spec-1"));
    assert.deepEqual(
      streamedNotice?.type === "system_notice" ? streamedNotice.work : streamedNotice,
      spec(1),
    );
    assert.equal(streamed.has(itemId("plan-1")), false);
    assert.deepEqual(snapshot.projection.plans, []);

    const refusals = [
      ["stale version", publish("stale", spec(1)), /Publish version 2 of artifact spec/],
      ["skipped version", publish("skipped", spec(3)), /Publish version 2 of artifact spec/],
      [
        "changed kind",
        publish("changed-kind", spec(2, { kind: "review" })),
        /published as artifact, not review/,
      ],
      [
        "prefilled decision",
        publish("prefilled", spec(2, { decision: "accepted" })),
        /Only the user decides/,
      ],
      [
        "reused item id",
        publish("reused", spec(2), { turnItemId: itemId("spec-1") }),
        /already exists/,
      ],
      [
        "earlier root",
        publish("earlier-root", spec(2), { nodeId: NodeId.make("node:earlier-root") }),
        /is not the root of run/,
      ],
      [
        "other run",
        publish("other-run", spec(2), { runId: RunId.make("run:other-thread") }),
        /was not found/,
      ],
    ] as const;
    for (const [name, attempt, cause] of refusals) {
      assert.match(yield* refusal(attempt), cause, name);
    }

    yield* publish("spec-2", spec(2));
    for (const version of [1, 2, undefined]) {
      const selected = yield* projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["system_notice", "proposed_plan"],
        publishedWork: { artifactId: "spec", version },
      });
      assert.deepEqual(
        selected.turnItems.map((item) => item.id),
        [itemId(version === 1 ? "spec-1" : "spec-2")],
      );
    }
    assert.match(
      yield* refusal(decide("stale", itemId("spec-1"), "accepted")),
      /Revision 1 of artifact spec is no longer the latest/,
    );

    const accepted = yield* decide("accept", itemId("spec-2"), "accepted");
    assert.deepEqual(
      accepted.storedEvents.map(({ event }) =>
        event.type === "turn-item.updated" && event.payload.type === "system_notice"
          ? event.payload.work
          : event.type,
      ),
      [spec(2, { decision: "accepted" })],
    );
    const firstVersion = yield* projections.getTurnItem({ threadId, itemId: itemId("spec-1") });
    assert.deepEqual(
      firstVersion?.type === "system_notice" ? firstVersion.work : firstVersion,
      spec(1),
    );
    // Accepting starts nothing.
    const after = yield* projections.getThreadRecords(threadId, ["runs", "messages"]);
    assert.deepEqual(
      after.runs.map((candidate) => candidate.id),
      [run.id],
    );
    assert.equal(after.messages.length, 1);

    const again = yield* decide("accept-again", itemId("spec-2"), "accepted");
    assert.deepEqual(again.storedEvents, []);
    assert.match(
      yield* refusal(decide("conflict", itemId("spec-2"), "changes_requested")),
      /Revision 2 of artifact spec was already decided/,
    );
    const change = yield* decide("change", itemId("spec-2"), "changes_requested", "accepted");
    assert.equal(change.storedEvents.length, 1);
    yield* decide("reconsider", itemId("spec-2"), "accepted", "changes_requested");
    const updated = yield* projections.getTurnItem({ threadId, itemId: itemId("spec-2") });
    assert.deepEqual(
      updated?.type === "system_notice" && updated.work,
      spec(2, { decision: "accepted" }),
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("refuses work from an ended run and anything on a deleted thread", () =>
  Effect.gen(function* () {
    const { orchestrator, projections, threadId, run, now, itemId, publish, decide } =
      yield* startRun("ended");
    yield* publish("spec-1", spec(1));

    yield* projections.apply({
      id: EventId.make("event:ended:run-completed"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "completed", completedAt: now },
    });
    assert.match(yield* refusal(publish("after-run", spec(2))), /Run .* is not active/);

    yield* orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete:ended"),
      threadId,
    });
    assert.match(yield* refusal(publish("deleted", spec(2))), /is deleted/);
    assert.match(yield* refusal(decide("deleted", itemId("spec-1"), "accepted")), /is deleted/);
  }).pipe(Effect.provide(layerTest)),
);
