import type * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ClaudeSettings,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { DESIGN_ACCESS } from "../RuntimePolicy.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const CLAUDE_TEST_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make(ClaudeAdapter.CLAUDE_PROVIDER),
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "ultrathink" }],
} satisfies ModelSelection;
const CLAUDE_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

function makeClaudeTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly title?: string;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: input.title ?? "Claude attachment test",
    providerInstanceId: ProviderInstanceId.make(ClaudeAdapter.CLAUDE_PROVIDER),
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: input.providerThread.id,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function makeClaudeTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
  readonly attachments: ProviderAdapter.ProviderAdapterTurnInput["message"]["attachments"];
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly title?: string;
  readonly messageCreatedBy?: ProviderAdapter.ProviderAdapterTurnInput["message"]["createdBy"];
  readonly messageCreationSource?: ProviderAdapter.ProviderAdapterTurnInput["message"]["creationSource"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterRuntimePolicy;
}): ProviderAdapter.ProviderAdapterTurnInput {
  return {
    appThread: makeClaudeTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: input.providerTurnOrdinal ?? 1,
    ...(input.nativeThreadHasTurns === undefined
      ? {}
      : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: input.messageCreatedBy ?? "user",
      creationSource: input.messageCreationSource ?? "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: input.attachments,
    },
    modelSelection: input.modelSelection ?? CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: input.runtimePolicy ?? CLAUDE_TEST_RUNTIME_POLICY,
  };
}

describe("ClaudeAdapter runtime query policy", () => {
  it("restricts external connectors without changing Claude shell permission mode", () => {
    const base = {
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      nativeThreadId: "planned",
      resume: false,
      cwd: "/workspace",
      permissionMode: "acceptEdits" as const,
    };
    const ordinary = ClaudeAdapter.makeClaudeQueryOptions(base);
    const planned = ClaudeAdapter.makeClaudeQueryOptions({
      ...base,
      disableExternalConnectors: true,
    });
    assert.isTrue(planned.strictMcpConfig);
    assert.deepEqual(planned.disallowedTools, ["mcp__*"]);
    assert.deepNestedInclude(planned.settings, {
      "env.ENABLE_CLAUDEAI_MCP_SERVERS": "false",
      "env.CLAUDE_CODE_PLUGIN_DIRS": "",
      syncClaudeAiPlugins: false,
    });
    assert.equal(planned.permissionMode, ordinary.permissionMode);
    assert.deepEqual(planned.tools, ordinary.tools);
    assert.isUndefined(ordinary.strictMcpConfig);
    assert.throws(
      () =>
        ClaudeAdapter.makeClaudeQueryOptions({
          ...base,
          disableExternalConnectors: true,
          settings: { ...DEFAULT_CLAUDE_SETTINGS, launchArgs: "--mcp-config external.json" },
        }),
      /launch arguments conflict/,
    );
  });

  it("holds a Design turn read-only against launch arguments and the user's MCP servers", () => {
    const { permissionMode, tools } = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy({
      ...DESIGN_ACCESS,
      cwd: null,
    });
    const optionsWith = (launchArgs: string) =>
      ClaudeAdapter.makeClaudeQueryOptions({
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        nativeThreadId: "design",
        resume: false,
        cwd: "/workspace",
        permissionMode,
        ...(tools === undefined ? {} : { tools }),
        readOnlySandbox: true,
        settings: { ...DEFAULT_CLAUDE_SETTINGS, launchArgs },
      });
    for (const launchArgs of [
      "",
      "--dangerously-skip-permissions",
      "--permission-mode bypassPermissions",
      "--chrome",
    ]) {
      const options = optionsWith(launchArgs);
      assert.notProperty(options.extraArgs, "chrome");
      assert.isNull(options.extraArgs?.["no-chrome"]);
      assert.equal(options.permissionMode, "dontAsk");
      assert.deepEqual(options.tools, ["Read", "Glob", "Grep"]);
      assert.isTrue(options.strictMcpConfig);
    }
    for (const launchArgs of [
      "--mcp-config external.json",
      "--allowedTools Bash",
      "--allowed-tools Bash",
      "--tools Bash",
      "--agents custom.json",
    ]) {
      assert.throws(() => optionsWith(launchArgs), /keep the project read-only/);
    }
  });
});

describe("ClaudeAdapter background wake turns", () => {
  const WAKE_NATIVE_SESSION = "native-thread-claude-wake";

  function claudeSdkFrame(frame: unknown): SDKMessage {
    if (
      typeof frame !== "object" ||
      frame === null ||
      typeof Reflect.get(frame, "type") !== "string"
    ) {
      throw new Error("Frame is not a Claude Agent SDK message.");
    }
    return frame as SDKMessage;
  }
  const makeAssistantTextFrame = (input: {
    readonly uuid: string;
    readonly text: string;
    readonly model?: string;
  }) =>
    claudeSdkFrame({
      type: "assistant",
      message: {
        model: input.model ?? "claude-sonnet-4-6",
        id: `msg_${input.uuid}`,
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: input.text }],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
      parent_tool_use_id: null,
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });
  const makeResultFrame = (input: { readonly uuid: string; readonly result: string }) =>
    claudeSdkFrame({
      type: "result",
      subtype: "success",
      duration_ms: 10,
      duration_api_ms: 10,
      is_error: false,
      num_turns: 1,
      result: input.result,
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      modelUsage: {},
      permission_denials: [],
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
      terminal_reason: "completed",
    });

  // Every recorded event and prompt notifies, and a wait subscribes before its first check,
  // so a change that lands in between is not lost.
  const makeChangeSignal = Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<void>();
    const until = (predicate: () => boolean): Effect.Effect<void> =>
      Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          while (!predicate()) yield* PubSub.take(subscription);
        }),
      );
    return { notify: PubSub.publish(changes, undefined), until };
  });

  const makeWakeHarness = (options?: {
    readonly mcpServerStatus?: ClaudeAdapter.ClaudeAgentSdkQuerySession["mcpServerStatus"];
    readonly offer?: (
      message: SDKUserMessage,
    ) => Effect.Effect<void, ClaudeAdapter.ClaudeAgentSdkQueryRunnerError>;
  }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const sdkMessages = yield* Queue.unbounded<SDKMessage>();
      const processedMessages = new WeakMap<SDKMessage, Deferred.Deferred<void>>();
      const offerAndWait = Effect.fnUntraced(function* (message: SDKMessage) {
        const processed = yield* Deferred.make<void>();
        processedMessages.set(message, processed);
        yield* Queue.offer(sdkMessages, message);
        yield* Deferred.await(processed);
      });
      const changes = yield* makeChangeSignal;
      const offeredMessages: Array<SDKUserMessage> = [];
      let openedOptions: ClaudeAdapter.ClaudeAgentSdkQueryOptions | undefined;
      const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
        instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CLAUDE_SETTINGS,
        environment: {
          CLAUDE_CONFIG_DIR: yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-claude-v2-home-",
          }),
        },
        attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-v2-wake-" }),
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        resolveSettings: async () => ({ effective: {}, provenance: {}, sources: [] }),
        continuationRequests: { offer: () => Effect.void },
        queryRunner: {
          allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
          open: (input) =>
            Effect.sync(() => {
              openedOptions = input.options;
              return {
                messages: Stream.fromQueue(sdkMessages).pipe(
                  Stream.flatMap((message) =>
                    Stream.make(message).pipe(
                      Stream.concat(
                        Stream.fromEffect(
                          Effect.suspend(() => {
                            const processed = processedMessages.get(message);
                            return processed === undefined
                              ? Effect.void
                              : Deferred.succeed(processed, undefined);
                          }),
                        ).pipe(Stream.drain),
                      ),
                    ),
                  ),
                ),
                offer: (message) =>
                  Effect.sync(() => {
                    offeredMessages.push(message);
                  }).pipe(
                    Effect.andThen(changes.notify),
                    Effect.andThen(options?.offer?.(message) ?? Effect.void),
                  ),
                setModel: () => Effect.void,
                applyFlagSettings: () => Effect.void,
                setPermissionMode: () => Effect.void,
                renameSession: () => Effect.void,
                backgroundTasks: () => Effect.succeed(false),
                mcpServerStatus: options?.mcpServerStatus ?? Effect.succeed([]),
                readMcpResource: () => Effect.die("unexpected MCP resource read"),
                callMcpTool: () => Effect.die("unexpected MCP tool call"),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: Effect.succeed([]),
                hasListeningServer: Effect.succeed(false),
                stopTask: () => Effect.void,
                interrupt: Effect.void,
                close: Effect.void,
              };
            }),
          forkSession: () => Effect.die("unexpected fork"),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make("thread-claude-wake");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-wake"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const events: Array<ProviderAdapter.ProviderAdapterEvent> = [];
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
          }).pipe(Effect.andThen(changes.notify)),
        ),
        Effect.forkScoped,
      );
      return {
        runtime,
        providerThread,
        threadId,
        offerAndWait,
        offeredMessages,
        promptUuid: (index: number) => {
          const uuid = offeredMessages[index]?.uuid;
          assert.isDefined(uuid);
          return uuid;
        },
        events,
        getOpenedOptions: () => openedOptions,
        awaitTerminal: (count: number) =>
          changes.until(
            () => events.filter((event) => event.type === "turn.terminal").length >= count,
          ),
      };
    });

  const layerTest = Layer.mergeAll(
    IdAllocator.layer,
    McpProviderSessions.layer,
    NodeServices.layer,
  ).pipe(Layer.provideMerge(NodeCrypto.layer));

  it.effect("a wake after a switch into Design never runs on the process that could write", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness();
      const now = yield* DateTime.now;
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now,
          attemptId: RunAttemptId.make("attempt-code"),
          text: "Run the build.",
          attachments: [],
        }),
      );
      yield* harness.offerAndWait(makeResultFrame({ uuid: "result-code", result: "Built." }));
      yield* harness.awaitTerminal(1);
      const wake = (attemptId: string, runtimePolicy: typeof CLAUDE_TEST_RUNTIME_POLICY) =>
        harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make(attemptId),
            text: "Background work finished.",
            attachments: [],
            messageCreatedBy: "agent",
            messageCreationSource: "provider",
            runtimePolicy,
          }),
        );
      const codeProcess = harness.getOpenedOptions();
      yield* wake("attempt-design", { ...DESIGN_ACCESS, cwd: CLAUDE_TEST_RUNTIME_POLICY.cwd });
      assert.notStrictEqual(harness.getOpenedOptions(), codeProcess);
      assert.equal(harness.getOpenedOptions()?.permissionMode, "dontAsk");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("reports a dropped server-owned steer as cancelled, since nothing resends it", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness();
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attemptId = RunAttemptId.make("attempt-server-steer-dropped");
      const input = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId,
        text: "Run the build.",
        attachments: [],
      });
      yield* harness.runtime.startTurn(input);
      for (const id of ["message-steer-started", "message-steer-dropped"]) {
        yield* harness.runtime.steerTurn({
          threadId: harness.threadId,
          runId: input.runId,
          providerThread: harness.providerThread,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: ClaudeAdapter.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${attemptId}`,
          }),
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make(id),
            text: `Steer ${id}`,
            attachments: [],
          },
          ...(id === "message-steer-dropped" ? { serverOwned: true } : {}),
        });
      }
      const lifecycle = (index: number, state: string, uuid: string) =>
        harness.offerAndWait(
          claudeSdkFrame({
            type: "command_lifecycle",
            command_uuid: harness.promptUuid(index),
            state,
            uuid,
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000002500", result: "Built." }),
          user_message_uuid: harness.promptUuid(0),
        }),
      );
      yield* lifecycle(1, "started", "00000000-0000-4000-8000-000000002501");
      yield* lifecycle(2, "cancelled", "00000000-0000-4000-8000-000000002502");
      yield* harness.offerAndWait(
        makeAssistantTextFrame({
          uuid: "00000000-0000-4000-8000-000000002503",
          text: "Steer reply.",
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          ...makeResultFrame({ uuid: "00000000-0000-4000-8000-000000002504", result: "Done." }),
          user_message_uuid: harness.promptUuid(1),
        }),
      );
      yield* harness.awaitTerminal(1);
      const reply = harness.events.find(
        (event) => event.type === "message.updated" && event.message.text === "Steer reply.",
      );
      assert.equal(reply?.type === "message.updated" ? reply.message.runId : null, input.runId);
      assert.deepEqual(
        harness.events.flatMap((event) =>
          event.type === "steer.updated" ? [[event.messageId, event.status]] : [],
        ),
        [
          ["message-steer-started", "pending"],
          ["message-steer-dropped", "pending"],
          ["message-steer-started", "completed"],
          ["message-steer-dropped", "cancelled"],
        ],
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  // A failed offer and a turn that ends before Claude reads the steer are not reads, so a
  // server's own steer never reports them completed. A user's steer still reports completed,
  // which clears its pending item as before.
  it.effect.each([
    { owner: "server", outcome: "offer fails", statuses: ["pending"] },
    { owner: "server", outcome: "read, then offer fails", statuses: ["pending", "completed"] },
    { owner: "server", outcome: "unread at the result", statuses: ["pending"] },
    { owner: "user", outcome: "offer fails", statuses: ["pending", "completed"] },
    { owner: "user", outcome: "unread at the result", statuses: ["pending", "completed"] },
  ] as const)(
    "reports a $owner steer whose $outcome as $statuses",
    ({ owner, outcome, statuses }) =>
      Effect.gen(function* () {
        let duringOffer: (
          message: SDKUserMessage,
        ) => Effect.Effect<void, ClaudeAdapter.ClaudeAgentSdkQueryRunnerError> = () => Effect.void;
        const harness = yield* makeWakeHarness({
          offer: (message) =>
            message.priority === "next" ? Effect.suspend(() => duringOffer(message)) : Effect.void,
        });
        const rejected = new ClaudeAdapter.ClaudeAgentSdkQueryRunnerError({
          method: "offer",
          cause: "rejected offer",
        });
        duringOffer = (message) =>
          outcome === "offer fails"
            ? Effect.fail(rejected)
            : outcome === "read, then offer fails"
              ? harness
                  .offerAndWait(
                    claudeSdkFrame({
                      type: "command_lifecycle",
                      command_uuid: message.uuid,
                      state: "started",
                      uuid: "00000000-0000-4000-8000-000000002520",
                      session_id: WAKE_NATIVE_SESSION,
                    }),
                  )
                  .pipe(Effect.andThen(Effect.fail(rejected)))
              : Effect.void;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const attemptId = RunAttemptId.make("attempt-steer-not-read");
        const input = makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId,
          text: "Run the build.",
          attachments: [],
        });
        yield* harness.runtime.startTurn(input);
        const steer = yield* harness.runtime
          .steerTurn({
            threadId: harness.threadId,
            runId: input.runId,
            providerThread: harness.providerThread,
            providerTurnId: idAllocator.derive.providerTurn({
              driver: ClaudeAdapter.CLAUDE_PROVIDER,
              nativeTurnId: `turn:${attemptId}`,
            }),
            message: {
              createdBy: "user",
              creationSource: owner === "server" ? "server" : "web",
              messageId: MessageId.make("message-steer-not-read"),
              text: "Steer",
              attachments: [],
            },
            ...(owner === "server" ? { serverOwned: true } : {}),
          })
          .pipe(Effect.exit);
        assert.equal(Exit.isFailure(steer), outcome !== "unread at the result");
        // The result echoes no prompt, so it cannot show that Claude will still read the steer.
        yield* harness.offerAndWait(
          makeResultFrame({ uuid: "00000000-0000-4000-8000-000000002521", result: "Built." }),
        );
        yield* harness.awaitTerminal(1);
        assert.deepEqual(
          harness.events.flatMap((event) => (event.type === "steer.updated" ? [event.status] : [])),
          [...statuses],
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  const PROBE_SERVER_STATUS = {
    name: "probe.server",
    status: "connected",
    tools: [
      { name: "show_weather", _meta: { ui: { resourceUri: "ui://probe/weather.html" } } },
      {
        name: "refresh_weather",
        annotations: { readOnly: true, destructive: false },
        _meta: { ui: { visibility: ["app"] } },
      },
    ],
  } satisfies ClaudeSdk.McpServerStatus;

  it.effect("checks the active Claude connector inventory before offering a planned prompt", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarness({
        mcpServerStatus: Effect.succeed([PROBE_SERVER_STATUS]),
      });
      const turn = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make("restricted"),
        text: "must be held",
        attachments: [],
      });
      yield* harness.runtime
        .startTurn({
          ...turn,
          runtimePolicy: { ...turn.runtimePolicy, allowExternalConnectors: false },
        })
        .pipe(Effect.flip);
      assert.isTrue(harness.getOpenedOptions()?.strictMcpConfig);
      assert.deepEqual(harness.offeredMessages, []);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect(
    "lists external Claude MCP servers for live sessions without waking, executing tools, or leaking config",
    () =>
      Effect.gen(function* () {
        let statusCalls = 0;
        const harness = yield* makeWakeHarness({
          mcpServerStatus: Effect.sync(() => {
            statusCalls += 1;
            return [
              {
                name: "t3-code",
                status: "connected",
                tools: [{ name: "hidden" }],
              },
              {
                name: "github",
                status: "connected",
                error: "secret-error",
                serverInfo: { name: "github-server", version: "1.0.0" },
                config: { type: "http", url: "https://user:pw@example.com/mcp?token=abc" },
                tools: [
                  {
                    name: "list_prs",
                    description: "List pull requests",
                    annotations: { readOnly: true, destructive: false },
                    _meta: { ui: { resourceUri: "ui://gh/prs.html" } },
                  },
                  {
                    name: "merge_pr",
                    annotations: { readOnly: false, destructive: true },
                  },
                  {
                    name: "conflicted",
                    annotations: { readOnly: true, destructive: true },
                  },
                ],
              },
              { name: "linear", status: "needs-auth", tools: [] },
              { name: "down", status: "failed", error: "boom", tools: [] },
              {
                name: "off",
                status: "disabled",
                tools: [{ name: "must_hide" }],
              },
            ] satisfies ReadonlyArray<ClaudeSdk.McpServerStatus>;
          }),
        });
        const mcpApps = harness.runtime.mcpApps;
        assert.ok(mcpApps?.listServers, "Claude runtime must expose mcpApps.listServers");
        const stoppedError = yield* mcpApps
          .listServers({ providerThread: harness.providerThread })
          .pipe(Effect.flip);
        assert.equal(stoppedError._tag, "ProviderAdapterSessionStoppedError");
        assert.equal(statusCalls, 0);

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("guide-servers"),
            text: "hi",
            attachments: [],
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "init",
            uuid: "guide-servers-init",
            session_id: WAKE_NATIVE_SESSION,
            capabilities: [],
          }),
        );
        yield* harness.offerAndWait(makeResultFrame({ uuid: "guide-servers-done", result: "ok" }));
        yield* harness.awaitTerminal(1);

        const servers = yield* mcpApps.listServers({ providerThread: harness.providerThread });
        assert.equal(statusCalls, 1);
        assert.deepEqual(servers, [
          {
            name: "github",
            status: "connected",
            tools: [
              {
                name: "list_prs",
                title: null,
                description: "List pull requests",
                readOnly: true,
              },
              { name: "merge_pr", title: null, description: null, readOnly: false },
              { name: "conflicted", title: null, description: null, readOnly: null },
            ],
          },
          { name: "linear", status: "auth", tools: [] },
          { name: "down", status: "unavailable", tools: [] },
          { name: "off", status: "unavailable", tools: [] },
        ]);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect("returns empty MCP servers for a restricted Claude session without probing", () =>
    Effect.gen(function* () {
      let statusCalls = 0;
      const harness = yield* makeWakeHarness({
        mcpServerStatus: Effect.sync(() => {
          statusCalls += 1;
          return [];
        }),
      });
      const turn = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make("guide-restricted"),
        text: "hi",
        attachments: [],
      });
      yield* harness.runtime.startTurn({
        ...turn,
        runtimePolicy: { ...turn.runtimePolicy, allowExternalConnectors: false },
      });
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "system",
          subtype: "init",
          uuid: "guide-restricted-init",
          session_id: WAKE_NATIVE_SESSION,
          capabilities: [],
        }),
      );
      yield* harness.offerAndWait(makeResultFrame({ uuid: "guide-restricted-done", result: "ok" }));
      yield* harness.awaitTerminal(1);
      assert.equal(statusCalls, 1);

      const servers = yield* harness.runtime.mcpApps!.listServers!({
        providerThread: harness.providerThread,
      });
      assert.deepEqual(servers, []);
      assert.equal(statusCalls, 1);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
