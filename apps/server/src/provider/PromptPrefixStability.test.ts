import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ClaudeSettings,
  CodexSettings,
  EnvironmentId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { assert, describe, it } from "@effect/vitest";
import { beforeEach, vi } from "vite-plus/test";
import * as CodexClient from "effect-codex-app-server/client";
import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import * as ClaudeAdapter from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as CodexAdapter from "../orchestration-v2/Adapters/CodexAdapter.ts";
import * as CodexAdapterSupport from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CodexSampleUsage from "../usage/CodexSampleUsage.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { buildCodexAdditionalContext } from "./CodexDeveloperInstructions.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof ClaudeSdk>()),
  resolveSettings: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(ClaudeSdk.resolveSettings).mockReset().mockResolvedValue({
    effective: {},
    provenance: {},
    sources: [],
  });
});

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});

const CLAUDE_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make(ClaudeAdapter.CLAUDE_PROVIDER),
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "high" }],
} satisfies ModelSelection;

const CODEX_MODEL_SELECTION = {
  instanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
  model: "gpt-5.4",
  options: [{ id: "reasoningEffort", value: "high" }],
} satisfies ModelSelection;

const TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

const TestLayer = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  NodeServices.layer,
  ServerSettings.layerTest(),
).pipe(Layer.provideMerge(NodeCrypto.layer));

const assertByteIdentical = (actual: string, expected: string, label: string) => {
  const actualBuf = Buffer.from(actual, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  assert.isTrue(actualBuf.equals(expectedBuf), `${label} differed in UTF-8 bytes`);
};

function makeTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly modelSelection: ModelSelection;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: "Prefix stability test",
    providerInstanceId: input.providerInstanceId,
    modelSelection: input.modelSelection,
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

function makeTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly modelSelection: ModelSelection;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
  readonly providerTurnOrdinal: number;
  readonly nativeThreadHasTurns?: boolean;
}): ProviderAdapter.ProviderAdapterTurnInput {
  return {
    appThread: makeTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: input.providerTurnOrdinal,
    providerTurnOrdinal: input.providerTurnOrdinal,
    ...(input.nativeThreadHasTurns === undefined
      ? {}
      : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: [],
    },
    modelSelection: input.modelSelection,
    runtimePolicy: TEST_RUNTIME_POLICY,
  };
}

const makeClaudeResultFrame = (
  uuid: string,
  sessionId: string,
  result: string,
): ClaudeSdk.SDKMessage =>
  ({
    type: "result",
    subtype: "success",
    duration_ms: 10,
    duration_api_ms: 10,
    is_error: false,
    num_turns: 1,
    result,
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
    uuid,
    session_id: sessionId,
  }) as unknown as ClaudeSdk.SDKMessage;

const extractClaudeSystemPrompt = (options: ClaudeAdapter.ClaudeAgentSdkQueryOptions) => {
  assert.isObject(options.systemPrompt);
  return options.systemPrompt as {
    readonly type: string;
    readonly preset: string;
    readonly append?: string;
    readonly snapshot?: boolean;
    readonly excludeDynamicSections?: boolean;
  };
};

describe("Prompt prefix stability", () => {
  it("keeps Claude systemPrompt.append byte-identical across turns and enables explicit snapshot (O5b)", () => {
    const turn1 = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: CLAUDE_MODEL_SELECTION,
      nativeThreadId: "native-claude-stability",
      resume: false,
      cwd: "/workspace",
      settings: { ...DEFAULT_CLAUDE_SETTINGS, launchArgs: '--append-system-prompt "Rule one"' },
      appendSystemPromptFileText: "File rule\n",
      mcpServers: {
        "t3-code": {
          type: "http",
          url: "http://127.0.0.1:4100/mcp",
          headers: { Authorization: "Bearer token-turn-1" },
        },
      },
      deviceToolsAvailable: true,
    });
    const turn2 = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: CLAUDE_MODEL_SELECTION,
      nativeThreadId: "native-claude-stability",
      resume: true,
      cwd: "/workspace",
      settings: { ...DEFAULT_CLAUDE_SETTINGS, launchArgs: '--append-system-prompt "Rule one"' },
      appendSystemPromptFileText: "File rule\n",
      mcpServers: {
        "t3-code": {
          type: "http",
          url: "http://127.0.0.1:4100/mcp",
          headers: { Authorization: "Bearer token-turn-2" },
        },
      },
      deviceToolsAvailable: true,
    });

    const prompt1 = extractClaudeSystemPrompt(turn1);
    const prompt2 = extractClaudeSystemPrompt(turn2);
    assert.equal(prompt1.type, "preset");
    assert.equal(prompt1.preset, "claude_code");
    assert.equal(prompt1.snapshot, true);
    assert.equal(prompt2.snapshot, true);
    assert.isUndefined(prompt1.excludeDynamicSections);
    assertByteIdentical(prompt1.append ?? "", prompt2.append ?? "", "Claude systemPrompt.append");
  });

  it("changes Claude systemPrompt.append bytes only on legitimate configuration changes", () => {
    const base = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: CLAUDE_MODEL_SELECTION,
      nativeThreadId: "native-claude-diff",
      resume: false,
      cwd: "/workspace",
      mcpServers: { "t3-code": { type: "http", url: "http://127.0.0.1/mcp" } },
      deviceToolsAvailable: false,
    });
    const withDevice = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: CLAUDE_MODEL_SELECTION,
      nativeThreadId: "native-claude-diff",
      resume: false,
      cwd: "/workspace",
      mcpServers: { "t3-code": { type: "http", url: "http://127.0.0.1/mcp" } },
      deviceToolsAvailable: true,
    });
    const withoutMcp = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: CLAUDE_MODEL_SELECTION,
      nativeThreadId: "native-claude-diff",
      resume: false,
      cwd: "/workspace",
      deviceToolsAvailable: false,
    });
    const withLaunchAppend = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: CLAUDE_MODEL_SELECTION,
      nativeThreadId: "native-claude-diff",
      resume: false,
      cwd: "/workspace",
      settings: { ...DEFAULT_CLAUDE_SETTINGS, launchArgs: '--append-system-prompt "Extra policy"' },
      mcpServers: { "t3-code": { type: "http", url: "http://127.0.0.1/mcp" } },
      deviceToolsAvailable: false,
    });

    const baseAppend = extractClaudeSystemPrompt(base).append ?? "";
    assert.notEqual(extractClaudeSystemPrompt(withDevice).append, baseAppend);
    assert.notEqual(extractClaudeSystemPrompt(withoutMcp).append, baseAppend);
    assert.notEqual(extractClaudeSystemPrompt(withLaunchAppend).append, baseAppend);
  });

  it.effect(
    "keeps Codex additionalContext byte-identical across successive turns via builder and changes on config change",
    () =>
      Effect.gen(function* () {
        const turn1 = yield* CodexAdapter.buildCodexTurnStartParams({
          nativeThreadId: "native-codex-stability",
          codexInput: [{ type: "text", text: "Turn 1 prompt" }],
          runtimePolicy: TEST_RUNTIME_POLICY,
          modelSelection: CODEX_MODEL_SELECTION,
          hasT3Mcp: true,
          browserToolsAvailable: true,
          deviceToolsAvailable: true,
        });
        const turn2 = yield* CodexAdapter.buildCodexTurnStartParams({
          nativeThreadId: "native-codex-stability",
          codexInput: [{ type: "text", text: "Turn 2 prompt with different user message" }],
          runtimePolicy: TEST_RUNTIME_POLICY,
          modelSelection: CODEX_MODEL_SELECTION,
          hasT3Mcp: true,
          browserToolsAvailable: true,
          deviceToolsAvailable: true,
        });
        assert.isDefined(turn1.additionalContext);
        assert.deepEqual(
          Object.keys(turn1.additionalContext!),
          Object.keys(turn2.additionalContext!),
        );
        assertByteIdentical(
          JSON.stringify(turn1.additionalContext),
          JSON.stringify(turn2.additionalContext),
          "Codex turn/start additionalContext",
        );

        const changedModel = yield* CodexAdapter.buildCodexTurnStartParams({
          nativeThreadId: "native-codex-stability",
          codexInput: [{ type: "text", text: "Turn 3 prompt" }],
          runtimePolicy: TEST_RUNTIME_POLICY,
          modelSelection: {
            ...CODEX_MODEL_SELECTION,
            model: "gpt-5.3-codex",
          },
          hasT3Mcp: true,
          browserToolsAvailable: true,
          deviceToolsAvailable: true,
        });
        const withoutDevice = yield* CodexAdapter.buildCodexTurnStartParams({
          nativeThreadId: "native-codex-stability",
          codexInput: [{ type: "text", text: "Turn 4 prompt" }],
          runtimePolicy: TEST_RUNTIME_POLICY,
          modelSelection: CODEX_MODEL_SELECTION,
          hasT3Mcp: true,
          browserToolsAvailable: true,
          deviceToolsAvailable: false,
        });
        const withoutMcp = yield* CodexAdapter.buildCodexTurnStartParams({
          nativeThreadId: "native-codex-stability",
          codexInput: [{ type: "text", text: "Turn 5 prompt" }],
          runtimePolicy: TEST_RUNTIME_POLICY,
          modelSelection: CODEX_MODEL_SELECTION,
          hasT3Mcp: false,
        });

        const baseSerialized = JSON.stringify(turn1.additionalContext);
        assert.notEqual(JSON.stringify(changedModel.additionalContext), baseSerialized);
        assert.notEqual(JSON.stringify(withoutDevice.additionalContext), baseSerialized);
        assert.isUndefined(withoutMcp.additionalContext);

        // Direct builder check for reasoningEffort change.
        const lowEffort = buildCodexAdditionalContext(
          { model: "gpt-5.4", reasoningEffort: "low" },
          { browser: true, device: true },
        );
        assert.notEqual(JSON.stringify(lowEffort), baseSerialized);
      }),
  );

  it.effect(
    "captures identical ClaudeAdapter query options across turns regardless of MCP capability Set order",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const random = yield* SecureRandom.SecureRandom;
          const idAllocator = yield* IdAllocator.IdAllocatorV2;
          const opened: Array<ClaudeAdapter.ClaudeAgentSdkQueryOptions> = [];
          const nativeSessionId = "native-claude-adapter-stability";

          const makeAdapter = () =>
            ClaudeAdapter.makeClaudeAdapter({
              instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
              settings: DEFAULT_CLAUDE_SETTINGS,
              environment: {},
              attachmentsDir: "/tmp/claude-prefix-attachments",
              fileSystem,
              path,
              random,
              idAllocator,
              queryRunner: {
                allocateSessionId: Effect.succeed(nativeSessionId),
                open: (input) =>
                  Effect.gen(function* () {
                    opened.push(input.options);
                    const queue = yield* Queue.unbounded<ClaudeSdk.SDKMessage>();
                    return {
                      messages: Stream.fromQueue(queue),
                      offer: () =>
                        Queue.offer(
                          queue,
                          makeClaudeResultFrame(
                            `00000000-0000-4000-8000-00000000000${opened.length}`,
                            nativeSessionId,
                            `Turn ${opened.length}`,
                          ),
                        ).pipe(Effect.asVoid),
                      setModel: () => Effect.void,
                      applyFlagSettings: () => Effect.void,
                      setPermissionMode: () => Effect.void,
                      renameSession: () => Effect.void,
                      backgroundTasks: () => Effect.succeed(false),
                      mcpServerStatus: Effect.succeed([]),
                      readMcpResource: () => Effect.die("unused"),
                      callMcpTool: () => Effect.die("unused"),
                      mcpAuthenticate: () => Effect.die("unused"),
                      mcpSubmitOAuthCallbackUrl: () => Effect.die("unused"),
                      reconnectMcpServer: () => Effect.die("unused"),
                      listPermissionRules: Effect.die("unused"),
                      hasListeningServer: Effect.succeed(false),
                      stopTask: () => Effect.void,
                      interrupt: Effect.void,
                      close: Queue.shutdown(queue),
                    };
                  }),
                forkSession: () => Effect.die("unused"),
                subagentLaunchToolUseId: () => Effect.succeed(null),
                subagentModel: () => Effect.succeed(null),
                assertComplete: Effect.void,
              },
            });

          const threadId = ThreadId.make("thread-claude-prefix-stability");
          const now = yield* DateTime.now;

          // Turn 1: capabilities Set inserted in order ["orchestration", "preview", "device"].
          yield* mcpSessions.set({
            environmentId: EnvironmentId.make("env-1"),
            threadId,
            providerSessionId: "mcp-session-1",
            providerInstanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
            endpoint: "http://127.0.0.1:4101/mcp",
            authorizationHeader: "Bearer rotated-secret-1",
            browserToolsAvailable: true,
            capabilities: new Set(["orchestration", "preview", "device"]),
          });
          const adapter1 = yield* makeAdapter();
          const runtime1 = yield* adapter1.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make("provider-session-claude-1"),
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimePolicy: TEST_RUNTIME_POLICY,
          });
          const turn1Done = yield* Deferred.make<void>();
          yield* runtime1.events.pipe(
            Stream.runForEach((event) =>
              event.type === "turn.terminal" ? Deferred.succeed(turn1Done, undefined) : Effect.void,
            ),
            Effect.forkScoped,
          );
          const providerThread1 = yield* runtime1.ensureThread({
            threadId,
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimePolicy: TEST_RUNTIME_POLICY,
          });
          yield* runtime1.startTurn(
            makeTestTurnInput({
              threadId,
              providerInstanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
              modelSelection: CLAUDE_MODEL_SELECTION,
              providerThread: providerThread1,
              now,
              attemptId: RunAttemptId.make("attempt-claude-1"),
              text: "First turn",
              providerTurnOrdinal: 1,
            }),
          );
          yield* Deferred.await(turn1Done);

          // Turn 2 (resumed launch): permuted capabilities Set order + rotated MCP token.
          yield* mcpSessions.set({
            environmentId: EnvironmentId.make("env-1"),
            threadId,
            providerSessionId: "mcp-session-2",
            providerInstanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
            endpoint: "http://127.0.0.1:4102/mcp",
            authorizationHeader: "Bearer rotated-secret-2",
            browserToolsAvailable: true,
            capabilities: new Set(["device", "preview", "orchestration"]),
          });
          const adapter2 = yield* makeAdapter();
          const runtime2 = yield* adapter2.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make("provider-session-claude-2"),
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimePolicy: TEST_RUNTIME_POLICY,
          });
          const turn2Done = yield* Deferred.make<void>();
          yield* runtime2.events.pipe(
            Stream.runForEach((event) =>
              event.type === "turn.terminal" ? Deferred.succeed(turn2Done, undefined) : Effect.void,
            ),
            Effect.forkScoped,
          );
          const providerThread2 = yield* runtime2.ensureThread({
            threadId,
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimePolicy: TEST_RUNTIME_POLICY,
          });
          yield* runtime2.startTurn(
            makeTestTurnInput({
              threadId,
              providerInstanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
              modelSelection: CLAUDE_MODEL_SELECTION,
              providerThread: { ...providerThread2, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-claude-2"),
              text: "Second turn",
              providerTurnOrdinal: 2,
              nativeThreadHasTurns: true,
            }),
          );
          yield* Deferred.await(turn2Done);

          assert.lengthOf(opened, 2);
          const prompt1 = extractClaudeSystemPrompt(opened[0]!);
          const prompt2 = extractClaudeSystemPrompt(opened[1]!);
          assert.equal(prompt1.snapshot, true);
          assert.equal(prompt2.snapshot, true);
          assertByteIdentical(
            prompt1.append ?? "",
            prompt2.append ?? "",
            "ClaudeAdapter captured systemPrompt.append",
          );
        }).pipe(Effect.provide(TestLayer)),
      ),
  );

  it.effect(
    "captures identical CodexAdapter turn/start additionalContext across turns regardless of capability Set order",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const scenario = "codex-prefix-stability";
          const nativeThreadId = "native-codex-adapter-stability";
          const threadId = ThreadId.make(`thread-${scenario}`);
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const input = yield* Queue.unbounded<Uint8Array, Cause.Done>();
          const emit = (frame: unknown) =>
            Queue.offer(input, new TextEncoder().encode(JSON.stringify(frame) + "\n"));

          const threadStartRequests: Array<Record<string, unknown>> = [];
          const turnStartRequests: Array<Record<string, unknown>> = [];
          const makeTurnObj = (num: number, status: "inProgress" | "completed") => ({
            id: `turn-stability-${num}`,
            items: [],
            itemsView: "notLoaded",
            status,
            error: null,
            startedAt: 1782622440,
            completedAt: status === "completed" ? 1782622450 : null,
            durationMs: null,
          });
          let startedCount = 0;
          let completedCount = 0;
          const turn1Started = yield* Deferred.make<void>();
          const turn1Done = yield* Deferred.make<void>();
          const turn2Started = yield* Deferred.make<void>();
          const turn2Done = yield* Deferred.make<void>();

          const client = yield* CodexClient.make(
            Stdio.make({
              args: Effect.succeed([]),
              stdin: Stream.fromQueue(input),
              stdout: () =>
                Sink.forEach((chunk: string | Uint8Array) =>
                  Effect.gen(function* () {
                    const raw = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
                    for (const line of raw.split(/\r?\n/).filter((part) => part.length > 0)) {
                      const frame = JSON.parse(line) as {
                        readonly id?: number;
                        readonly method?: string;
                        readonly params?: Record<string, unknown>;
                      };
                      if (frame.method === "initialize" && frame.id !== undefined) {
                        yield* emit({
                          id: frame.id,
                          result: {
                            userAgent: "T3 Code/0.156.1",
                            codexHome: "/tmp/codex-home",
                            platformFamily: "unix",
                            platformOs: "macos",
                          },
                        });
                      } else if (frame.method === "config/read" && frame.id !== undefined) {
                        yield* emit({ id: frame.id, result: { config: {}, origins: {} } });
                      } else if (frame.method === "thread/start" && frame.id !== undefined) {
                        threadStartRequests.push(frame.params ?? {});
                        yield* emit({
                          id: frame.id,
                          result: {
                            thread: {
                              id: nativeThreadId,
                              sessionId: nativeThreadId,
                              projectId: null,
                              forkedFromId: null,
                              preview: "",
                              ephemeral: false,
                              modelProvider: "openai",
                              createdAt: 1782622440,
                              updatedAt: 1782622440,
                              status: { type: "idle" },
                              path: `/tmp/${nativeThreadId}.jsonl`,
                              cwd: "/workspace",
                              cliVersion: "0.144.0",
                              source: "vscode",
                              threadSource: null,
                              agentNickname: null,
                              agentRole: null,
                              gitInfo: null,
                              name: null,
                              turns: [],
                            },
                            model: "gpt-5.4",
                            modelProvider: "openai",
                            serviceTier: null,
                            cwd: "/workspace",
                            instructionSources: [],
                            approvalPolicy: "on-request",
                            approvalsReviewer: "user",
                            sandbox: {
                              type: "workspaceWrite",
                              writableRoots: [],
                              networkAccess: false,
                            },
                            reasoningEffort: "medium",
                          },
                        });
                      } else if (frame.method === "thread/name/set" && frame.id !== undefined) {
                        yield* emit({ id: frame.id, result: {} });
                      } else if (frame.method === "turn/start" && frame.id !== undefined) {
                        turnStartRequests.push(frame.params ?? {});
                        const turnNumber = turnStartRequests.length;
                        yield* emit({
                          id: frame.id,
                          result: { turn: makeTurnObj(turnNumber, "inProgress") },
                        });
                      }
                    }
                  }),
                ),
              stderr: () => Sink.drain,
            }),
            {},
            Effect.die("unexpected process exit"),
          );

          const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(scenario).pipe(
            Effect.orDie,
          );
          const adapter = yield* CodexAdapter.makeCodexAdapter({
            instanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
            settings: DEFAULT_CODEX_SETTINGS,
            environment: {},
            clientFactory: { open: () => Effect.succeed(client) },
            digest: yield* Digest.Digest,
            fileSystem: yield* FileSystem.FileSystem,
            idAllocator: yield* IdAllocator.IdAllocatorV2,
            serverConfig,
            sampleUsage: yield* CodexSampleUsage.CodexSampleUsage.pipe(
              Effect.provide(CodexSampleUsage.layer),
              Effect.provideService(ServerConfig.ServerConfig, serverConfig),
            ),
          });

          // Turn 1: capability Set insertion order ["orchestration", "preview", "device"].
          yield* mcpSessions.set({
            environmentId: EnvironmentId.make("env-1"),
            threadId,
            providerSessionId: "mcp-codex-1",
            providerInstanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
            endpoint: "http://127.0.0.1:4201/mcp",
            authorizationHeader: "Bearer codex-secret-1",
            browserToolsAvailable: true,
            capabilities: new Set(["orchestration", "preview", "device"]),
          });

          const runtime = yield* adapter.openSession({
            threadId,
            providerSessionId: ProviderSessionId.make(`session-${scenario}`),
            modelSelection: CODEX_MODEL_SELECTION,
            runtimePolicy: TEST_RUNTIME_POLICY,
          });
          yield* runtime.events.pipe(
            Stream.runForEach((event) =>
              Effect.gen(function* () {
                if (
                  event.type === "provider_turn.updated" &&
                  event.providerTurn.status === "running"
                ) {
                  startedCount += 1;
                  if (startedCount === 1) yield* Deferred.succeed(turn1Started, undefined);
                  else if (startedCount === 2) yield* Deferred.succeed(turn2Started, undefined);
                } else if (event.type === "turn.terminal") {
                  completedCount += 1;
                  if (completedCount === 1) yield* Deferred.succeed(turn1Done, undefined);
                  else if (completedCount === 2) yield* Deferred.succeed(turn2Done, undefined);
                }
              }),
            ),
            Effect.forkScoped,
          );
          const providerThread = yield* runtime.ensureThread({
            threadId,
            modelSelection: CODEX_MODEL_SELECTION,
            runtimePolicy: TEST_RUNTIME_POLICY,
          });
          const now = yield* DateTime.now;

          yield* runtime.startTurn(
            makeTestTurnInput({
              threadId,
              providerInstanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
              modelSelection: CODEX_MODEL_SELECTION,
              providerThread,
              now,
              attemptId: RunAttemptId.make("attempt-codex-1"),
              text: "First Codex turn",
              providerTurnOrdinal: 1,
            }),
          );
          yield* emit({
            method: "turn/started",
            params: { threadId: nativeThreadId, turn: makeTurnObj(1, "inProgress") },
          });
          yield* Deferred.await(turn1Started);
          yield* emit({
            method: "turn/completed",
            params: { threadId: nativeThreadId, turn: makeTurnObj(1, "completed") },
          });
          yield* Deferred.await(turn1Done);

          // Turn 2: permuted capability Set order + rotated MCP token.
          yield* mcpSessions.set({
            environmentId: EnvironmentId.make("env-1"),
            threadId,
            providerSessionId: "mcp-codex-2",
            providerInstanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
            endpoint: "http://127.0.0.1:4202/mcp",
            authorizationHeader: "Bearer codex-secret-2",
            browserToolsAvailable: true,
            capabilities: new Set(["device", "preview", "orchestration"]),
          });
          yield* runtime.startTurn(
            makeTestTurnInput({
              threadId,
              providerInstanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
              modelSelection: CODEX_MODEL_SELECTION,
              providerThread: { ...providerThread, status: "active" },
              now,
              attemptId: RunAttemptId.make("attempt-codex-2"),
              text: "Second Codex turn",
              providerTurnOrdinal: 2,
              nativeThreadHasTurns: true,
            }),
          );
          yield* emit({
            method: "turn/started",
            params: { threadId: nativeThreadId, turn: makeTurnObj(2, "inProgress") },
          });
          yield* Deferred.await(turn2Started);
          yield* emit({
            method: "turn/completed",
            params: { threadId: nativeThreadId, turn: makeTurnObj(2, "completed") },
          });
          yield* Deferred.await(turn2Done);

          assert.lengthOf(threadStartRequests, 1);
          assert.isUndefined(threadStartRequests[0]!.developerInstructions);
          assert.isUndefined(threadStartRequests[0]!.baseInstructions);
          assert.lengthOf(turnStartRequests, 2);
          assert.isDefined(turnStartRequests[0]!.additionalContext);
          assertByteIdentical(
            JSON.stringify(turnStartRequests[0]!.additionalContext),
            JSON.stringify(turnStartRequests[1]!.additionalContext),
            "CodexAdapter captured turn/start additionalContext",
          );

          yield* Queue.end(input);
        }).pipe(Effect.provide(TestLayer)),
      ),
  );
});
