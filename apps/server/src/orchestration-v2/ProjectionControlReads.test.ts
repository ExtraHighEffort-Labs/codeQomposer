import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  type KnowledgeSelection,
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
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { estimateTextTokens } from "@t3tools/provider-core/server/handoffBudget";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import * as Config from "../config.ts";
import * as Settings from "../serverSettings.ts";
import * as KnowledgeIndex from "../knowledge/KnowledgeIndex.ts";
import { internalDirectory } from "../knowledge/KnowledgeScope.ts";
import * as KnowledgeVaultService from "../knowledge/KnowledgeVaultService.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as RoleFiles from "../roles/RoleFiles.ts";
import * as RoleStore from "../roles/RoleStore.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import { restartSteerPrompt } from "./restartSteerPrompt.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import {
  makeProviderSession,
  makeTurnItem,
  messageUpdatedEvent,
  runEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { draft } from "../../testkit/RoleFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";

const threadId = ThreadId.make("thread:control-reads");
const providerThreadId = ProviderThreadId.make("provider-thread:control-reads");
const providerTurnId = ProviderTurnId.make("provider-turn:control-reads");
const providerSessionId = ProviderSessionId.make("session:control-reads");
const attemptId = RunAttemptId.make("attempt:control-reads");
const runId = RunId.make("run:control-reads");
const messageId = MessageId.make("message:control-reads");
const requestId = RuntimeRequestId.make("request:control-reads");
const nodeId = NodeId.make("node:control-reads");
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-6" };

function fixtureEvents(now: DateTime.Utc): ReadonlyArray<OrchestrationV2DomainEvent> {
  const common = { threadId, occurredAt: now };
  return [
    {
      ...common,
      id: EventId.make("control:thread"),
      type: "thread.created",
      payload: {
        id: threadId,
        projectId: ProjectId.make("project:control-reads"),
        title: "Control reads",
        providerInstanceId,
        modelSelection,
        createdBy: "user",
        creationSource: "web",
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/workspace",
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
    },
    {
      ...common,
      id: EventId.make("control:provider-thread"),
      type: "provider-thread.updated",
      payload: {
        id: providerThreadId,
        driver,
        providerInstanceId,
        providerSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: "native-control-thread", strength: "strong" },
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      ...common,
      id: EventId.make("control:run"),
      type: "run.created",
      payload: {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: attemptId,
        status: "running",
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    },
    {
      ...common,
      id: EventId.make("control:attempt"),
      type: "run-attempt.created",
      payload: {
        id: attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId: nodeId,
        providerInstanceId,
        providerThreadId,
        providerTurnId,
        reason: "initial",
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    },
    {
      ...common,
      id: EventId.make("control:turn"),
      type: "provider-turn.updated",
      payload: {
        id: providerTurnId,
        providerThreadId,
        nodeId,
        runAttemptId: attemptId,
        nativeTurnRef: { driver, nativeId: "native-control-turn", strength: "strong" },
        ordinal: 1,
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    },
    {
      ...common,
      id: EventId.make("control:message"),
      type: "message.updated",
      payload: {
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: "Use the smaller fix.",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      ...common,
      id: EventId.make("control:request"),
      type: "runtime-request.updated",
      payload: {
        id: requestId,
        nodeId,
        providerTurnId,
        nativeRequestRef: null,
        kind: "command",
        status: "resolved",
        responseCapability: { type: "live", providerSessionId },
        createdAt: now,
        resolvedAt: now,
      },
    },
  ];
}

const { layerAll: layerPersistence } = makePersistenceLayers();

function makeControlSession(
  now: DateTime.Utc,
  calls: Array<string>,
): ProviderAdapter.ProviderAdapterSessionRuntime {
  const unsupported = () => Effect.die("Unexpected session call in ProjectionControlReads");
  return {
    instanceId: providerInstanceId,
    driver,
    providerSessionId,
    providerSession: makeProviderSession(providerSessionId, now, { status: "ready" }),
    events: Stream.empty,
    ensureThread: unsupported,
    resumeThread: unsupported,
    startTurn: unsupported,
    steerTurn: (input) =>
      Effect.sync(() => {
        assert.equal(input.runId, runId);
        calls.push(input.message.text);
      }),
    interruptTurn: () =>
      Effect.sync(() => {
        calls.push("interrupt");
      }),
    respondToRuntimeRequest: () =>
      Effect.sync(() => {
        calls.push("reply");
      }),
    unloadThread: () => Effect.void,
    readThreadSnapshot: unsupported,
    rollbackThread: unsupported,
    forkThread: unsupported,
  };
}

it.effect("finds the active root turn without an attempt reverse link", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const events = fixtureEvents(now).map((event) =>
      event.type === "run-attempt.created"
        ? { ...event, payload: { ...event.payload, providerTurnId: null } }
        : event,
    );
    yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
    const running = yield* store.getRunningTurnContext(threadId);
    assert.equal(running.providerTurn?.id, providerTurnId);
    const turnEvent = events.find((event) => event.type === "provider-turn.updated")!;
    yield* store.apply({
      ...turnEvent,
      payload: { ...turnEvent.payload, status: "completed", completedAt: now },
    });
    assert.isUndefined((yield* store.getRunningTurnContext(threadId)).providerTurn);
  }).pipe(Effect.provide(Layer.fresh(layerPersistence))),
);

function controlSessions(getSession: () => ProviderAdapter.ProviderAdapterSessionRuntime) {
  return Layer.succeed(
    ProviderSessionManager.ProviderSessionManagerV2,
    ProviderSessionManager.ProviderSessionManagerV2.of({
      shutdown: Effect.void,
      checkCompatible: () => Effect.void,
      open: () => Effect.die("Unexpected open in ProjectionControlReads"),
      get: () => Effect.succeedSome(getSession()),
      isLive: () => Effect.succeed(true),
      close: () => Effect.void,
      closeInstance: () => Effect.void,
      release: () => Effect.void,
      detach: () => Effect.void,
      otherWorkingThreads: () => Effect.succeed([]),
      releaseUnlessBusy: () => Effect.succeed(true),
      forgetLoadedProviderThread: () => Effect.void,
      holdForTurnStart: (_input, effect) => effect,
      subscribePromptSuggestion: () => Stream.empty,
      suppliesPromptSuggestions: () => Effect.succeed(false),
      offerPromptSuggestion: () => Effect.void,
    }),
  );
}

const layerVault = KnowledgeVaultService.layer.pipe(
  Layer.provide(KnowledgeIndex.layer),
  Layer.provideMerge(Settings.layerTest()),
  Layer.provideMerge(Config.layerTest(".", { prefix: "cq-steer-" })),
  Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

function steerItem(now: DateTime.Utc) {
  return makeTurnItem(threadId, TurnItemId.make("item:steer"), now, {
    type: "user_message",
    runId,
    messageId,
    providerThreadId,
    providerTurnId,
    inputIntent: "steer",
    text: "Use the smaller fix.",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
  });
}

it.effect("distinguishes a silent steer from a pending or rejected one when the run ends", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const run = fixtureEvents(now).find((event) => event.type === "run.created")!.payload;
    const item = steerItem(now);
    const pending = turnItemUpdatedEvent("pending", {
      ...item,
      status: "pending",
      completedAt: null,
    });
    const cancelled = turnItemUpdatedEvent("cancelled", { ...item, status: "cancelled" });
    const completed = turnItemUpdatedEvent("completed", item);
    const ended = runEvent("ended", "run.updated", {
      ...run,
      status: "completed",
      completedAt: now,
    });
    const restarted = runEvent("restart", "run.updated", {
      ...run,
      activeAttemptId: RunAttemptId.make("replacement"),
    });
    const accepted = (...events: OrchestrationV2DomainEvent[]) =>
      ProviderTurnControlService.awaitSteerAcceptance(
        Stream.fromArray(events.map((event, sequence) => ({ commandId: null, sequence, event }))),
        { runId, attemptId, messageId, pending: false },
      );
    assert.isTrue(yield* accepted(ended));
    assert.isFalse(yield* accepted(pending, ended));
    assert.isFalse(yield* accepted(pending, cancelled, ended));
    assert.isFalse(yield* accepted(pending, restarted, completed));
    assert.isTrue(yield* accepted(pending, completed, ended));
  }),
);

it.effect("records only the attached Knowledge notes after steer acceptance", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const sink = yield* EventSink.EventSinkV2;
    const events = fixtureEvents(now);
    yield* sink.write({ events });
    const message = events.find((event) => event.type === "message.updated")!.payload;
    const { projectId } = events.find((event) => event.type === "thread.created")!.payload;
    const vault = yield* KnowledgeVaultService.KnowledgeVaultService;
    const settings = yield* Settings.ServerSettingsService;
    const capture = (title: string) =>
      vault.write({ projectId, threadId, title, content: title + " guidance for a smaller fix." });
    const orchard = yield* capture("Orchard");
    const rules = yield* capture("Rules");
    const auto = yield* capture("Automatic");
    const hidden = yield* capture("Hidden");
    yield* settings.updateSettings({
      knowledgeRootsBase: [],
      projectSettingsBase: {},
      projectSettingsOverrides: {
        [projectId]: {
          knowledge: {
            mappings: [],
            pins: [rules.noteId, hidden.noteId],
            policy: "balanced",
            budget: 400,
          },
        },
      },
    });
    const sources = vault
      .changes({ projectId, threadId, receiptRunIds: [runId] })
      .pipe(Stream.map((state) => state.turnReceipts?.[0]));
    const calls: string[] = [];
    const session = makeControlSession(now, calls);
    let declined = false;
    let reportsSteerAcceptance = false;
    const sessions = controlSessions(() => ({
      ...session,
      reportsSteerAcceptance,
      steerTurn: (input) =>
        declined
          ? Effect.fail(
              new ProviderAdapter.ProviderAdapterSteerDeclinedError({
                driver,
                providerThreadId,
                providerTurnId,
              }),
            )
          : session.steerTurn(input),
    }));
    const services = yield* Layer.build(
      ProviderTurnControlService.layer.pipe(
        Layer.provide(Layer.merge(sessions, McpAppModelContext.layerEmpty)),
      ),
    );
    const control = Context.get(services, ProviderTurnControlService.ProviderTurnControlServiceV2);
    const steer = control.steer({
      threadId,
      providerThreadId,
      providerTurnId,
      providerSessionId,
      messageId,
    });
    yield* steer;
    assert.deepEqual(calls, [message.text]);
    const attach = (id: string, knowledge: KnowledgeSelection) =>
      sink.write({
        events: [
          messageUpdatedEvent(id, { ...message, context: { version: 1, records: [], knowledge } }),
        ],
      });
    yield* attach("control:knowledge", {
      include: [orchard.noteId, rules.noteId, hidden.noteId, auto.noteId],
      explicitCount: 3,
      exclude: [hidden.noteId],
    });
    declined = true;
    assert.isTrue((yield* Effect.flip(steer)).steerDeclined);
    assert.isUndefined((yield* yield* Stream.toPull(sources))[0]);
    declined = false;
    yield* steer;
    const sent = calls.at(-1)!;
    assert.include(sent, "Orchard guidance");
    assert.include(sent, "Rules guidance");
    assert.include(sent, message.text);
    assert.notInclude(sent, "<note_index>");
    assert.notInclude(sent, "Automatic guidance");
    assert.notInclude(sent, "Hidden guidance");
    const item = steerItem(now);
    const pending = { ...item, status: "pending" as const, completedAt: null };
    // Some adapters queue a steer without advertising reportsSteerAcceptance.
    yield* sink.write({ events: [turnItemUpdatedEvent("control:pending", pending)] });
    assert.isUndefined((yield* yield* Stream.toPull(sources))[0]);
    yield* sink.write({ events: [turnItemUpdatedEvent("control:delivered", item)] });
    const [receipt] = yield* yield* Stream.toPull(
      sources.pipe(Stream.filter((source) => source !== undefined)),
    );
    assert.equal(receipt.runId, runId);
    assert.equal(receipt.mapTokens, 0);
    assert.equal(receipt.deliveredTokens, estimateTextTokens(sent.split("\n\nUser message:")[0]!));
    assert.sameDeepMembers(
      receipt.notes.map(({ noteId, via }) => [noteId, via]),
      [
        [orchard.noteId, "explicit"],
        [rules.noteId, "explicit"],
      ],
    );
    reportsSteerAcceptance = true;
    yield* attach("control:manual", { include: [auto.noteId], exclude: [] });
    yield* sink.write({ events: [turnItemUpdatedEvent("control:queued", pending)] });
    yield* steer;
    assert.deepEqual((yield* yield* Stream.toPull(sources))[0], receipt);
    yield* sink.write({ events: [turnItemUpdatedEvent("control:accepted", item)] });
    const [accepted] = yield* yield* Stream.toPull(
      sources.pipe(
        Stream.filter((source) => (source?.deliveredTokens ?? 0) > receipt.deliveredTokens),
      ),
    );
    assert.sameMembers(
      accepted!.notes.map(({ noteId }) => noteId),
      [orchard.noteId, rules.noteId, auto.noteId],
    );
  }).pipe(Effect.provide(Layer.merge(Layer.fresh(layerPersistence), layerVault))),
);

it.effect("steers a role's memory only into that role's own chat", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const sink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const events = fixtureEvents(now);
    yield* sink.write({ events });
    const message = events.find((event) => event.type === "message.updated")!.payload;
    const { projectId } = events.find((event) => event.type === "thread.created")!.payload;
    const vault = yield* KnowledgeVaultService.KnowledgeVaultService;
    const { noteId } = yield* vault.write({
      projectId,
      threadId,
      title: "Orchard",
      content: "Orchard guidance",
    });
    const roles = yield* RoleStore.RoleStore;
    for (const slug of ["reviewer", "builder"])
      yield* roles.save({ projectId, role: draft(slug), expectedRevision: null });
    const { stateDir } = yield* Config.ServerConfig;
    const internal = yield* Effect.promise(() => internalDirectory(stateDir, projectId));
    yield* fs.writeFileString(`${internal}/roles/reviewer.memory.md`, "Quince decision");
    const knowledge = { include: [noteId, "cq-internal/roles/reviewer.memory.md"], exclude: [] };
    yield* sink.write({
      events: [
        messageUpdatedEvent("control:memory", {
          ...message,
          context: { version: 1, records: [], knowledge },
        }),
      ],
    });
    const calls: string[] = [];
    const services = yield* Layer.build(
      ProviderTurnControlService.layer.pipe(
        Layer.provide(controlSessions(() => makeControlSession(now, calls))),
        Layer.provide(McpAppModelContext.layerEmpty),
      ),
    );
    const control = Context.get(services, ProviderTurnControlService.ProviderTurnControlServiceV2);
    const thread = { projectId, threadId };
    const cases = [
      { arrange: Effect.void, role: null, copies: 0 },
      { arrange: roles.bind({ ...thread, roleId: "builder" }), role: "builder", copies: 0 },
      {
        arrange: sql`UPDATE cq_roles SET card_json = '{' WHERE role_id = 'builder'`,
        role: "unreadable",
        copies: 0,
      },
      {
        arrange: sql`DELETE FROM cq_role_threads WHERE thread_id = ${threadId}`.pipe(
          Effect.andThen(roles.bind({ ...thread, roleId: "reviewer" })),
        ),
        role: "reviewer",
        copies: 1,
      },
    ];
    for (const { arrange, role, copies } of cases) {
      yield* arrange;
      const current = yield* roles.forThread(thread).pipe(
        Effect.map((bound) => bound?.id ?? null),
        Effect.orElseSucceed(() => "unreadable"),
      );
      assert.equal(current, role);
      yield* control.steer({
        threadId,
        providerThreadId,
        providerTurnId,
        providerSessionId,
        messageId,
      });
      const sent = calls.at(-1)!;
      assert.include(sent, "Orchard guidance");
      assert.include(sent, message.text);
      assert.lengthOf(sent.split("Quince decision"), copies + 1);
    }
  }).pipe(
    Effect.provide(
      Layer.merge(
        layerVault,
        RoleStore.layer.pipe(
          Layer.provide(RoleFiles.layer),
          Layer.provide(KnowledgeIndex.layer),
          Layer.provide(layerVault),
        ),
      ).pipe(
        Layer.provideMerge(Layer.fresh(layerPersistence)),
        Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("resolves pending steer attachments alongside the replacement's own selection", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const events = fixtureEvents(now);
    const prior = events.find((event) => event.type === "run-attempt.created")!.payload;
    const message = events.find((event) => event.type === "message.updated")!.payload;
    const { projectId } = events.find((event) => event.type === "thread.created")!.payload;
    const vault = yield* KnowledgeVaultService.KnowledgeVaultService;
    const { noteId } = yield* vault.write({
      projectId,
      threadId,
      title: "Orchard",
      content: "Check the orchard.",
    });
    const replacement = yield* vault.write({
      projectId,
      threadId,
      title: "Rules",
      content: "Check the rules.",
    });
    const pending = turnItemUpdatedEvent("restart:pending", {
      ...steerItem(now),
      status: "pending",
      completedAt: null,
      context: {
        version: 1,
        records: [],
        knowledge: {
          include: [noteId, "vault/Hidden.md", "vault/Auto.md"],
          explicitCount: 2,
          exclude: ["vault/Hidden.md"],
        },
      },
    });
    const sink = yield* EventSink.EventSinkV2;
    yield* sink.write({ events: [...events, pending] });
    const replacementAttemptId = RunAttemptId.make("replacement");
    const prompt = yield* restartSteerPrompt({
      attempt: {
        ...prior,
        id: replacementAttemptId,
        reason: "steering_restart",
        attemptOrdinal: 2,
      },
      attempts: [prior],
      manualResume: false,
      session: { ...makeControlSession(now, []), supportsRestartSteerReceipts: () => true },
      providerMessage: {
        ...message,
        id: MessageId.make("replacement"),
        text: "Continue.",
        context: {
          version: 1,
          records: [],
          knowledge: { include: [replacement.noteId], exclude: [] },
        },
      },
    });
    assert.equal(prompt.carriedKnowledgeMessageId, messageId);
    assert.sameMembers([...prompt.knowledgeSelection!.include], [noteId, replacement.noteId]);
    const lookup = yield* vault.lookup({
      projectId,
      query: prompt.promptText,
      selection: prompt.knowledgeSelection!,
    });
    assert.sameMembers(
      lookup.matches.map(({ note }) => note.id),
      [noteId, replacement.noteId],
    );
    const afterSequence = yield* sink.latestSequence({ threadId });
    const target = {
      runId,
      attemptId: replacementAttemptId,
      messageId: prompt.carriedKnowledgeMessageId!,
      pending: true,
    };
    const run = events.find((event) => event.type === "run.created")!.payload;
    const ended = runEvent("restart:ended", "run.updated", {
      ...run,
      activeAttemptId: replacementAttemptId,
      status: "completed",
      completedAt: now,
    });
    assert.isFalse(
      yield* ProviderTurnControlService.awaitSteerAcceptance(
        Stream.make({ event: ended, sequence: 1, commandId: null }),
        target,
      ),
    );
    yield* sink.write({ events: [turnItemUpdatedEvent("restart:accepted", steerItem(now))] });
    assert.isTrue(
      yield* ProviderTurnControlService.awaitSteerAcceptance(
        sink.stream({ threadId, afterSequence }),
        target,
      ),
    );
  }).pipe(Effect.provide(Layer.merge(Layer.fresh(layerPersistence), layerVault))),
);

it.effect("controls and replies read only their exact durable targets", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const events = fixtureEvents(now);
    yield* eventSink.write({ events });
    yield* sql`INSERT INTO orchestration_v2_projection_messages
      (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
      VALUES ('message:unrelated-obsolete', ${threadId}, ${runId}, ${nodeId}, 'assistant', 0,
        ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)}, '{"obsolete":"transcript"}')`;
    assert.equal((yield* Effect.exit(store.getThreadProjection(threadId)))._tag, "Failure");
    const queryPlan = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN
      SELECT payload_json FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} AND node_id = ${nodeId}
        AND type IN ('approval_request', 'user_input_request')
        AND json_extract(payload_json, '$.requestId') = ${requestId}
      ORDER BY ordinal ASC LIMIT 1`;
    assert.isTrue(queryPlan.some((row) => row.detail.includes("turn_items_node_ordinal_idx")));

    const tracedStatements: Array<string> = [];
    const sqlTracer = Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        const end = span.end.bind(span);
        span.end = (endTime, exit) => {
          end(endTime, exit);
          const query = span.attributes.get("db.query.text");
          if (typeof query === "string") tracedStatements.push(query);
        };
        return span;
      },
    });
    const running = yield* store.getRunningTurnContext(threadId).pipe(Effect.withTracer(sqlTracer));
    assert.deepEqual(
      yield* store.getHeldQueuedRuns(threadId).pipe(Effect.withTracer(sqlTracer)),
      [],
    );
    assert.deepEqual(
      yield* store
        .getInheritedBackgroundTurnItems({
          threadId,
          currentProviderThreadId: providerThreadId,
          currentRunOrdinal: 2,
        })
        .pipe(Effect.withTracer(sqlTracer)),
      [],
    );
    for (const [needle, index] of [
      ["status = 'running'", "orchestration_v2_projection_runs_thread_status_idx"],
      ["status = 'queued'", "orchestration_v2_projection_runs_thread_status_idx"],
      [
        "orchestration_v2_projection_turn_items AS item",
        "orchestration_v2_projection_turn_items_active_ordinal_idx",
      ],
    ] as const) {
      const statement = tracedStatements.find((query) => query.includes(needle));
      assert.isDefined(statement);
      const plan = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${statement}`,
      );
      assert.isTrue(plan.some((row) => row.detail.includes(index)));
    }
    assert.equal(running.run?.id, runId);
    assert.equal(running.providerThread?.id, providerThreadId);
    assert.equal(running.providerTurn?.id, providerTurnId);
    const providerContext = yield* store.getThreadProviderContext(threadId, providerInstanceId);
    assert.equal(providerContext.thread.id, threadId);
    assert.deepEqual(
      providerContext.providerThreads.map((thread) => thread.id),
      [providerThreadId],
    );
    const responseContext = yield* store.getRuntimeResponseContext(threadId, requestId);
    assert.equal(responseContext.request?.id, requestId);
    const target = { providerThreadId, providerTurnId, attemptId, messageId };
    const context = yield* store.getProviderControlContext(threadId, target);
    assert.equal(context.providerThread?.id, providerThreadId);
    assert.equal(context.providerTurn?.id, providerTurnId);
    assert.equal(context.attempt?.id, attemptId);
    assert.equal(context.message?.text, "Use the smaller fix.");
    assert.equal(context.run?.id, runId);
    assert.equal((yield* store.getRuntimeRequest(threadId, requestId))?.status, "resolved");
    assert.isUndefined(
      yield* store.getRuntimeRequest(threadId, RuntimeRequestId.make("request:missing")),
    );
    const absent = yield* store.getProviderControlContext(threadId, {
      providerThreadId: ProviderThreadId.make("provider-thread:missing"),
      providerTurnId: ProviderTurnId.make("provider-turn:missing"),
    });
    assert.isUndefined(absent.providerThread);
    assert.isUndefined(absent.providerTurn);
    const missingThread = yield* store
      .getRuntimeRequest(ThreadId.make("thread:missing"), requestId)
      .pipe(Effect.flip);
    assert.instanceOf(missingThread, ProjectionStore.ProjectionStoreThreadNotFoundError);

    const calls: string[] = [];
    const controlSession = makeControlSession(now, calls);
    const layerSessions = controlSessions(() => controlSession);
    // Each pull is announced, so a second pull proves Stop evaluated the first event and kept waiting.
    const pulls = yield* Queue.unbounded<void>();
    const layerEvents = Layer.succeed(
      EventSink.EventSinkV2,
      EventSink.EventSinkV2.of({
        ...eventSink,
        stream: (input) =>
          Stream.unwrap(
            Effect.map(
              Stream.toQueue(eventSink.stream(input), { capacity: "unbounded" }),
              (queue) =>
                Stream.fromEffectRepeat(
                  Queue.offer(pulls, undefined).pipe(
                    Effect.andThen(Queue.take(queue)),
                    Effect.catchIf(Cause.isDone, () => Effect.never),
                  ),
                ),
            ),
          ),
      }),
    );
    yield* Effect.gen(function* () {
      const control = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
      const reply = yield* RuntimeRequestService.RuntimeRequestServiceV2;
      const interrupt = control.interrupt({
        threadId,
        providerThreadId,
        providerTurnId,
        providerSessionId,
      });
      // The provider never reports the turn settled, so Stop returns at the bound.
      const unconfirmed = yield* Effect.forkChild(interrupt);
      yield* Queue.take(pulls);
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(unconfirmed);
      yield* control.steer({
        threadId,
        providerThreadId,
        providerTurnId,
        providerSessionId,
        messageId,
      });
      yield* reply.respond({ threadId, providerSessionId, requestId, decision: "accept" });
      assert.deepEqual(calls, ["interrupt", "Use the smaller fix.", "reply"]);
      const wrongSession = ProviderSessionId.make("session:wrong");
      assert.equal(
        (yield* Effect.exit(
          control.interrupt({
            threadId,
            providerThreadId,
            providerTurnId,
            providerSessionId: wrongSession,
          }),
        ))._tag,
        "Failure",
      );
      assert.equal(
        (yield* Effect.exit(
          reply.respond({
            threadId,
            providerSessionId: wrongSession,
            requestId,
            decision: "accept",
          }),
        ))._tag,
        "Failure",
      );
      assert.lengthOf(calls, 3);
      const confirmed = yield* Effect.forkChild(interrupt);
      yield* Queue.take(pulls);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("control:turn-completed"),
            type: "provider-turn.updated",
            threadId,
            occurredAt: now,
            payload: { ...context.providerTurn!, status: "completed", completedAt: now },
          },
        ],
      });
      // A settled provider turn is not enough; Stop must pull again rather than finishing early.
      const outcome = yield* Effect.raceFirst(
        Queue.take(pulls).pipe(Effect.as("kept-waiting" as const)),
        Fiber.await(confirmed).pipe(Effect.as("finished-early" as const)),
      );
      assert.equal(outcome, "kept-waiting");
      assert.isUndefined(confirmed.pollUnsafe());
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("control:attempt-completed"),
            type: "run-attempt.updated",
            threadId,
            occurredAt: now,
            payload: { ...context.attempt!, status: "completed", completedAt: now },
          },
        ],
      });
      yield* Fiber.join(confirmed);
      yield* interrupt;
      assert.deepEqual(calls, [
        "interrupt",
        "Use the smaller fix.",
        "reply",
        "interrupt",
        "interrupt",
      ]);
    }).pipe(
      Effect.provide(
        Layer.merge(ProviderTurnControlService.layer, RuntimeRequestService.layer).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ProjectionStore.ProjectionStoreV2, store),
              layerSessions,
              layerEvents,
              McpAppModelContext.layerEmpty,
            ),
          ),
        ),
      ),
    );
  }).pipe(Effect.provide(Layer.fresh(layerPersistence))),
);
