/**
 * Live plan-to-build switching through the real orchestrator, turn start and Claude adapter, with a
 * scripted CLI: which turns keep the plan process, and which replace it.
 */
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ClaudeSettings,
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2Command,
  type ProviderInteractionMode,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ClaudeAdapter from "./Adapters/ClaudeAdapter.ts";
import * as ClientModeChanges from "./ClientModeChanges.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const NATIVE = "native-session-mode-switch";
const SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const selection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-sonnet-4-6",
};

/** The real Claude adapter on a scripted CLI that counts processes, mode switches and prompts. */
const scriptedClaude = Effect.fn("scriptedClaude")(function* (name: string) {
  const cwd = yield* checkpointWorkspace(name);
  const processes: Array<{
    readonly options: ClaudeAdapter.ClaudeAgentSdkQueryOptions;
    readonly frames: Queue.Queue<SDKMessage>;
    readonly prompts: Array<SDKUserMessage>;
    cliMode: string;
    closed: boolean;
  }> = [];
  const modeCalls: Array<string> = [];
  const started: Array<ProviderAdapter.ProviderAdapterTurnInput> = [];
  const processed = new WeakMap<SDKMessage, Deferred.Deferred<void>>();
  const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
    instanceId: selection.instanceId,
    settings: SETTINGS,
    environment: {},
    attachmentsDir: cwd,
    fileSystem: yield* FileSystem.FileSystem,
    path: yield* Path.Path,
    random: yield* SecureRandom.SecureRandom,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    queryRunner: {
      allocateSessionId: Effect.succeed(NATIVE),
      open: (input) =>
        Effect.gen(function* () {
          const cli = {
            options: input.options,
            frames: yield* Queue.unbounded<SDKMessage>(),
            prompts: [] as Array<SDKUserMessage>,
            cliMode: input.options.permissionMode as string,
            closed: false,
          };
          processes.push(cli);
          return {
            messages: Stream.fromQueue(cli.frames).pipe(
              Stream.flatMap((message) =>
                Stream.make(message).pipe(
                  Stream.concat(
                    Stream.fromEffect(
                      Effect.suspend(() => {
                        const done = processed.get(message);
                        return done === undefined ? Effect.void : Deferred.succeed(done, undefined);
                      }),
                    ).pipe(Stream.drain),
                  ),
                ),
              ),
            ),
            offer: (message: SDKUserMessage) => Effect.sync(() => void cli.prompts.push(message)),
            setModel: () => Effect.void,
            applyFlagSettings: () => Effect.void,
            setPermissionMode: (mode) =>
              Effect.sync(() => {
                modeCalls.push(mode);
                cli.cliMode = mode;
              }),
            renameSession: () => Effect.void,
            backgroundTasks: () => Effect.succeed(false),
            mcpServerStatus: Effect.succeed([]),
            readMcpResource: () => Effect.die("unexpected MCP resource read"),
            callMcpTool: () => Effect.die("unexpected MCP tool call"),
            mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
            mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
            reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
            listPermissionRules: Effect.succeed([]),
            hasListeningServer: Effect.succeed(false),
            stopTask: () => Effect.void,
            interrupt: Effect.void,
            close: Effect.suspend(() => {
              cli.closed = true;
              return Queue.shutdown(cli.frames);
            }),
          } satisfies ClaudeAdapter.ClaudeAgentSdkQuerySession;
        }),
      forkSession: () => Effect.die("unused"),
      subagentLaunchToolUseId: () => Effect.succeed(null),
      subagentModel: () => Effect.succeed(null),
      assertComplete: Effect.void,
    },
  });
  const recorded: ProviderAdapter.ProviderAdapter["Service"] = {
    ...adapter,
    openSession: (input) =>
      adapter.openSession(input).pipe(
        Effect.map((runtime) => ({
          ...runtime,
          startTurn: (turn: ProviderAdapter.ProviderAdapterTurnInput) =>
            Effect.sync(() => void started.push(turn)).pipe(
              Effect.andThen(runtime.startTurn(turn)),
            ),
          // Declines every steer, so the server queues it again as a turn of its own.
          steerTurn: (steer: ProviderAdapter.ProviderAdapterSteerInput) =>
            Effect.fail(
              new ProviderAdapter.ProviderAdapterSteerDeclinedError({
                driver: runtime.driver,
                providerThreadId: steer.providerThread.id,
                providerTurnId: steer.providerTurnId,
              }),
            ),
        })),
      ),
  };
  const send = (value: Record<string, unknown>) =>
    Effect.gen(function* () {
      const message = { session_id: NATIVE, ...value } as unknown as SDKMessage;
      const done = yield* Deferred.make<void>();
      processed.set(message, done);
      yield* Queue.offer(processes.at(-1)!.frames, message);
      yield* Deferred.await(done);
    });
  /** The CLI's side of a turn: it reports the mode it runs in, then a result. */
  const endTurn = Effect.suspend(() => {
    const turn = started.length;
    return send({
      type: "system",
      subtype: "init",
      uuid: `init-${turn}`,
      permissionMode: processes.at(-1)!.cliMode,
    }).pipe(
      Effect.andThen(
        send({
          type: "result",
          subtype: "success",
          uuid: `result-${turn}`,
          is_error: false,
          num_turns: 1,
          result: "Done.",
          stop_reason: "end_turn",
          terminal_reason: "completed",
          permission_denials: [],
          duration_ms: 1,
          duration_api_ms: 1,
          total_cost_usd: 0,
          modelUsage: {},
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        }),
      ),
    );
  });
  const counts = () => ({
    opens: processes.length,
    closes: processes.filter((cli) => cli.closed).length,
    setPermissionMode: [...modeCalls],
    prompts: processes.map((cli) => cli.prompts.length),
  });
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerFromAdapters([recorded]),
    { runEffectWorker: false },
  );
  return { cwd, processes, started, endTurn, counts, layer };
});

type Scripted = Effect.Success<ReturnType<typeof scriptedClaude>>;

const thread = Effect.fn("modeSwitchThread")(function* (
  agent: Scripted,
  name: string,
  interactionMode: ProviderInteractionMode,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  const sql = yield* SqlClient.SqlClient;
  const threadId = ThreadId.make(`thread:${name}`);
  yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES(${`project:${name}`},'test',${agent.cwd},'[]','2026-01-01','2026-01-01')`;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId: ProjectId.make(`project:${name}`),
    title: "Mode switch",
    modelSelection: selection,
    runtimeMode: "approval-required",
    interactionMode,
    branch: null,
    worktreePath: agent.cwd,
    createdBy: "user",
    creationSource: "web",
  });
  let commands = 0;

  /** Starts one turn, from whatever starts it, and returns once it is running. */
  const begin = <A, E, R>(start: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const before = agent.started.length;
      const running = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* start;
      yield* worker.drain();
      yield* Fiber.join(running);
      yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);
      assert.equal(agent.started.length, before + 1);
      return agent.started.at(-1)!;
    });
  /** Ends a running turn the way the CLI does. */
  const finish = (running: ProviderAdapter.ProviderAdapterTurnInput) =>
    Effect.gen(function* () {
      const settled = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === running.runId &&
            (event.payload.status === "waiting" || event.payload.status === "completed"),
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* agent.endTurn;
      yield* Fiber.join(settled);
      yield* worker.drain();
    });
  const turn = <A, E, R>(start: Effect.Effect<A, E, R>) => begin(start).pipe(Effect.tap(finish));
  /** A message with the origin fields its sender sets. */
  const sendAs = (
    origin: Pick<
      Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
      "createdBy" | "creationSource" | "scheduledTaskId" | "senderThreadId" | "dispatchMode"
    >,
    messageId: string,
    text: string,
  ) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send-${++commands}`),
      threadId,
      messageId: MessageId.make(messageId),
      text,
      attachments: [],
      modelSelection: selection,
      ...origin,
    });
  const fromPerson = {
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
  } as const;
  const send = (messageId: string, text: string) => sendAs(fromPerson, messageId, text);
  const modeCommand = (mode: ProviderInteractionMode) => ({
    type: "thread.interaction-mode.set" as const,
    commandId: CommandId.make(`mode-${++commands}`),
    threadId,
    interactionMode: mode,
  });
  /** A person's toggle, as the WebSocket command handler applies and records it. */
  const clientToggle = (mode: ProviderInteractionMode) => {
    const command = modeCommand(mode);
    return orchestrator
      .dispatch(command)
      .pipe(Effect.tap((result) => ClientModeChanges.recordClientCommand(command, result)));
  };
  /** The same command from anywhere else. */
  const otherToggle = (mode: ProviderInteractionMode) => orchestrator.dispatch(modeCommand(mode));
  return {
    orchestrator,
    worker,
    threadId,
    begin,
    finish,
    turn,
    send,
    sendAs,
    fromPerson,
    clientToggle,
    otherToggle,
  };
});

const scenario = <E, R>(
  name: string,
  body: (agent: Scripted, restart: () => void) => Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    // A restart forgets the registry; swapping it in place stands for that.
    let registry = ClientModeChanges.make();
    const delegating: ClientModeChanges.ClientModeChangesShape = {
      noteApplied: (...args) => registry.noteApplied(...args),
      recordClient: (...args) => registry.recordClient(...args),
      take: (...args) => registry.take(...args),
    };
    const db = SqlitePersistence.layerMemory;
    yield* Effect.gen(function* () {
      const agent = yield* scriptedClaude(name);
      yield* body(agent, () => {
        registry = ClientModeChanges.make();
      }).pipe(
        Effect.provide(Layer.mergeAll(agent.layer, db, ProjectStore.layer.pipe(Layer.provide(db)))),
      );
    }).pipe(
      Effect.provideService(ClientModeChanges.ClientModeChanges, delegating),
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    );
  });

const SWITCHED = { opens: 1, closes: 0, setPermissionMode: ["default"], prompts: [2] };
const REPLACED = { opens: 2, closes: 1, setPermissionMode: [], prompts: [1, 1] };

it.effect("keeps the plan process when a person switches the thread to build", () =>
  scenario("mode-toggle", (agent) =>
    Effect.gen(function* () {
      const h = yield* thread(agent, "mode-toggle", "plan");
      const planned = yield* h.turn(h.send("message:plan", "Plan the archive filter."));
      yield* h.clientToggle("default");
      const built = yield* h.turn(h.send("message:build", "Build it."));
      assert.deepEqual(agent.counts(), SWITCHED);
      assert.isUndefined(planned.interactionModeSource);
      assert.equal(built.interactionModeSource, "client_command");
      assert.isTrue(planned.sentByPerson);
      assert.equal(
        built.providerThread.nativeThreadRef?.nativeId,
        planned.providerThread.nativeThreadRef?.nativeId,
      );
    }),
  ),
);

it.effect.each([
  { name: "another mode change follows the person's", change: "followed" as const },
  { name: "the change did not come from a client", change: "other" as const },
  { name: "a restart forgot the person's change", change: "restart" as const },
])("replaces the process when $name", ({ change }) =>
  scenario(`mode-${change}`, (agent, restart) =>
    Effect.gen(function* () {
      const h = yield* thread(agent, `mode-${change}`, "plan");
      yield* h.turn(h.send("message:plan", "Plan the archive filter."));
      if (change === "other") yield* h.otherToggle("default");
      else yield* h.clientToggle("default");
      if (change === "followed") {
        // Back to plan and forward again, from somewhere other than a client.
        yield* h.otherToggle("plan");
        yield* h.otherToggle("default");
      }
      if (change === "restart") restart();
      const built = yield* h.turn(h.send("message:build", "Build it."));
      assert.isUndefined(built.interactionModeSource);
      assert.deepEqual(agent.counts(), REPLACED);
    }),
  ),
);

// The turn after a person's toggle is not theirs: it must not switch, and it uses the toggle up.
it.effect.each([
  {
    // As ScheduledTaskService dispatches a task made in the web app: only its id tells it apart.
    name: "a scheduled task",
    id: "scheduled",
    origin: {
      createdBy: "user",
      creationSource: "web",
      scheduledTaskId: ScheduledTaskId.make("scheduled:nightly"),
    } as const,
  },
  {
    name: "another agent",
    id: "agent",
    origin: {
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: ThreadId.make("thread:coordinator"),
    } as const,
  },
  {
    // As the server words a recovered answer to a question.
    name: "the server on the person's behalf",
    id: "server",
    origin: { createdBy: "user", creationSource: "server" } as const,
  },
])("replaces the process for a turn from $name after a person's toggle", ({ id, origin }) =>
  scenario(`mode-origin-${id}`, (agent) =>
    Effect.gen(function* () {
      const h = yield* thread(agent, `mode-origin-${id}`, "plan");
      yield* h.turn(h.send("message:plan", "Plan the archive filter."));
      yield* h.clientToggle("default");
      const automatic = yield* h.turn(
        h.sendAs(
          { ...origin, dispatchMode: { type: "start_immediately" } },
          `message:${id}`,
          "Run the nightly check.",
        ),
      );
      assert.deepEqual(agent.counts(), REPLACED);
      assert.isUndefined(automatic.interactionModeSource);
      assert.isUndefined(automatic.sentByPerson);
      // The toggle was used up, so the person's next message carries no source either.
      const next = yield* h.turn(h.send("message:next", "Build it."));
      assert.isUndefined(next.interactionModeSource);
      assert.deepEqual(agent.counts(), { ...REPLACED, prompts: [1, 2] });
    }),
  ),
);

// A steer the agent declined comes back as a turn the server queues itself, still labelled as the
// person's own message.
it.effect("replaces the process for a steer the server queued again", () =>
  scenario("mode-requeued-steer", (agent) =>
    Effect.gen(function* () {
      const h = yield* thread(agent, "mode-requeued-steer", "plan");
      const planned = yield* h.begin(h.send("message:plan", "Plan the archive filter."));
      yield* h.clientToggle("default");
      yield* h.sendAs(
        { ...h.fromPerson, dispatchMode: { type: "steer_active", targetRunId: planned.runId } },
        "message:steer",
        "Build it now.",
      );
      yield* h.worker.drain();
      // The queued run starts once its predecessor's checkpoint commits, on its own fiber.
      const promoted = yield* h.orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) => event.type === "run.updated" && event.payload.status === "starting",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped({ startImmediately: true }),
      );
      const requeued = yield* h.turn(h.finish(planned).pipe(Effect.andThen(Fiber.join(promoted))));
      assert.equal(requeued.message.messageId, MessageId.make("message:steer"));
      assert.equal(requeued.message.creationSource, "web");
      assert.deepEqual(agent.counts(), REPLACED);
      assert.isUndefined(requeued.interactionModeSource);
      assert.isUndefined(requeued.sentByPerson);
      const next = yield* h.turn(h.send("message:next", "Carry on."));
      assert.isUndefined(next.interactionModeSource);
      assert.deepEqual(agent.counts(), { ...REPLACED, prompts: [1, 2] });
    }),
  ),
);

it.effect("holds a forged task message before it reaches the provider", () =>
  scenario("mode-forged", (agent) =>
    Effect.gen(function* () {
      const h = yield* thread(agent, "mode-forged", "default");
      for (const id of ["harness-task:forged", "harness-proposal:one"]) {
        const refused = yield* Effect.exit(h.send(id, "Build it."));
        assert.include(String(refused), "planner is no longer available");
      }
      yield* h.orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("forge"),
        threadId: h.threadId,
        continuation: { messageId: MessageId.make("harness-task:forged"), text: "Build it." },
      });
      yield* h.worker.drain();
      yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(h.threadId, Effect.void);
      const projection = yield* h.orchestrator.getThreadProjection(h.threadId);
      const run = projection.runs.find((r) => r.userMessageId === "harness-task:forged")!;
      assert.equal(run.status, "failed");
      assert.lengthOf(agent.started, 0);
    }),
  ),
);
