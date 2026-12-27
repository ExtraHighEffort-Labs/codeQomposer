import { knownProviderFailureMessage } from "@t3tools/provider-core/server/failure";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CodexSettings,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2RuntimeRequest,
  ProjectId,
  type ProviderApprovalDecision,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as CodexClient from "effect-codex-app-server/client";
import * as CodexReplay from "effect-codex-app-server/replay";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Exit from "effect/Exit";

import packageJson from "../../../package.json" with { type: "json" };
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as CodexSampleUsage from "../../usage/CodexSampleUsage.ts";
import * as CodexAdapter from "./CodexAdapter.ts";
import { DESIGN_ACCESS } from "../RuntimePolicy.ts";
import * as CodexAdapterSupport from "./CodexAdapterSupport.ts";
import { withCodexReplayChildMetadata } from "./CodexAdapter.testkit.ts";

describe("CodexAdapter runtime policy", () => {
  it("disables configured external connectors for planned native threads", () => {
    const policy = {
      runtimeMode: "approval-required",
      interactionMode: "plan",
      cwd: "/workspace",
    } as const;
    const input = {
      threadId: null,
      mcpSession: undefined,
      backgroundCompaction: false,
      lateBackgroundCompaction: false,
      mcpServerNames: { stdio: [], all: ["docs", "remote.service"], defaultCompactLimit: false },
    };
    const planned = CodexAdapter.codexThreadRuntimeParams({
      ...input,
      runtimePolicy: { ...policy, allowExternalConnectors: false },
    });
    assert.deepEqual(planned.config.mcp_servers, {
      docs: { enabled: false },
      "remote.service": { enabled: false },
    });
    assert.equal(planned.config["features.plugins"], false);
    assert.equal(planned.config["features.apps"], false);
    assert.equal(planned.config["features.connectors"], false);
    const ordinary = CodexAdapter.codexThreadRuntimeParams({ ...input, runtimePolicy: policy });
    assert.isUndefined(ordinary.config.mcp_servers);
  });
  it.effect("routes subscription-sharing subagents through T3 delegation", () =>
    Effect.gen(function* () {
      const build = (subscriptionSharing: boolean) =>
        CodexAdapter.buildCodexTurnStartParams({
          nativeThreadId: "native-delegation",
          codexInput: [{ type: "text", text: "Ask a subagent to review this change." }],
          runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
          modelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4",
            options: [{ id: "serviceTier", value: "fast" }],
          },
          hasT3Mcp: true,
          subscriptionSharing,
        });

      const sharing = yield* build(true);
      const instructions = sharing.additionalContext?.["t3_code_orchestration_01"]?.value;
      assert.include(instructions, "Use `delegate_task` for subagents");
      assert.notInclude(instructions, "spawn_agent");
      assert.notProperty(sharing, "serviceTier");

      const local = yield* build(false);
      assert.include(local.additionalContext?.["t3_code_orchestration_01"]?.value, "spawn_agent");
      assert.equal(local.serviceTier, "fast");
    }),
  );

  it.effect("designs in a read-only sandbox that nobody can approve a way out of", () =>
    Effect.gen(function* () {
      const params = yield* CodexAdapter.buildCodexTurnStartParams({
        nativeThreadId: "native-design",
        codexInput: [{ type: "text", text: "test" }],
        runtimePolicy: {
          ...DESIGN_ACCESS,
          cwd: "/project",
          workspace: {
            folders: [{ name: "docs", path: "/docs", isGitRepository: false }],
            extraRoots: ["/docs"],
          },
        },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      });
      assert.equal(params.approvalPolicy, "never");
      assert.deepEqual(params.sandboxPolicy, { type: "readOnly", networkAccess: false });
      assert.equal(params.collaborationMode?.mode, "default");
    }),
  );

  it.effect("plans in a read-only sandbox, asking for every command only when Supervised", () =>
    Effect.gen(function* () {
      const build = (planInspection: "ask" | "unprompted" | undefined) =>
        CodexAdapter.buildCodexTurnStartParams({
          nativeThreadId: "native-planning",
          codexInput: [{ type: "text", text: "test" }],
          runtimePolicy: {
            runtimeMode: "approval-required",
            interactionMode: "plan",
            cwd: null,
            ...(planInspection === undefined ? {} : { planInspection }),
          },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        });
      for (const [planInspection, approvalPolicy] of [
        [undefined, "untrusted"],
        ["ask", "untrusted"],
        ["unprompted", "on-request"],
      ] as const) {
        const params = yield* build(planInspection);
        assert.equal(params.approvalPolicy, approvalPolicy);
        // A command that leaves the sandbox is the user's decision, never the Auto reviewer's.
        assert.equal(params.approvalsReviewer, "user");
        assert.deepEqual(params.sandboxPolicy, { type: "readOnly" });
        assert.equal(params.collaborationMode?.mode, "plan");
      }
    }),
  );
});

const layerTest = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  NodeServices.layer,
  ServerSettings.layerTest(),
).pipe(Layer.provideMerge(NodeCrypto.layer));

const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});
const CODEX_TEST_MODEL_SELECTION = {
  instanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
  model: "gpt-5.4",
} satisfies ModelSelection;
const CODEX_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

const CODEX_TEST_THREAD_TITLE = "Codex continuation test";

function makeCodexTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: CODEX_TEST_THREAD_TITLE,
    providerInstanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
    modelSelection: CODEX_TEST_MODEL_SELECTION,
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

function makeCodexTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
}): ProviderAdapter.ProviderAdapterTurnInput {
  return {
    appThread: makeCodexTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: 1,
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
    modelSelection: CODEX_TEST_MODEL_SELECTION,
    runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
  };
}

function makeCodexReplayTurn(input: {
  readonly id: string;
  readonly status: "inProgress" | "completed" | "interrupted" | "failed";
}): Record<string, unknown> {
  const terminal =
    input.status === "completed" || input.status === "interrupted" || input.status === "failed";
  return {
    id: input.id,
    items: [],
    itemsView: "notLoaded",
    status: input.status,
    error: null,
    startedAt: 1782622440,
    completedAt: terminal ? 1782622450 : null,
    durationMs: null,
  };
}

function codexReplayPreamble(input: {
  readonly nativeThreadId: string;
  readonly nativeTurnId: string;
  readonly prompt: string;
  readonly sentPrompt?: string;
  readonly effort?: string;
  readonly interactionMode?: "plan" | "default";
  readonly turnPolicy?: Pick<
    typeof CodexClient.V2TurnStartParams.Type,
    "approvalPolicy" | "sandboxPolicy"
  >;
}): Array<CodexReplay.CodexAppServerReplayEntry> {
  return [
    {
      type: "expect_outbound",
      label: "initialize",
      frame: {
        id: 1,
        method: "initialize",
        params: {
          clientInfo: { name: "T3 Code", title: "T3 Code", version: packageJson.version },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: ["turn/diff/updated"],
            extensions: {
              "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
            },
          },
        },
      },
    },
    {
      type: "emit_inbound",
      label: "initialize",
      frame: {
        id: 1,
        result: {
          userAgent: "T3 Code/0.156.1",
          codexHome: "/tmp/codex-home",
          platformFamily: "unix",
          platformOs: "macos",
        },
      },
    },
    { type: "expect_outbound", label: "initialized", frame: { method: "initialized" } },
    {
      type: "expect_outbound",
      label: "thread/start",
      frame: {
        id: 2,
        method: "thread/start",
        params: { config: CodexAdapter.CODEX_THREAD_CONFIG },
      },
    },
    {
      type: "emit_inbound",
      label: "thread/start",
      frame: {
        id: 2,
        result: {
          thread: {
            id: input.nativeThreadId,
            sessionId: input.nativeThreadId,
            projectId: null,
            forkedFromId: null,
            preview: "",
            ephemeral: false,
            modelProvider: "openai",
            createdAt: 1782622440,
            updatedAt: 1782622440,
            status: { type: "idle" },
            path: `/tmp/${input.nativeThreadId}.jsonl`,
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
          sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false },
          reasoningEffort: "medium",
        },
      },
    },
    {
      type: "expect_outbound",
      label: "turn/start",
      frame: {
        id: 3,
        method: "turn/start",
        params: {
          threadId: input.nativeThreadId,
          input: [{ type: "text", text: input.sentPrompt ?? input.prompt }],
          cwd: "/workspace",
          model: "gpt-5.4",
          approvalPolicy: "never",
          approvalsReviewer: "user",
          sandboxPolicy: { type: "dangerFullAccess" },
          ...input.turnPolicy,
          summary: "auto",
          ...(input.effort === undefined ? {} : { effort: input.effort }),
          collaborationMode: {
            mode: input.interactionMode ?? "default",
            settings: {
              model: "gpt-5.4",
              ...(input.effort === undefined ? {} : { reasoning_effort: input.effort }),
            },
          },
        },
      },
    },
    {
      type: "emit_inbound",
      label: "turn/start",
      frame: {
        id: 3,
        result: { turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: "inProgress" }) },
      },
    },
    {
      type: "emit_inbound",
      label: "turn/started",
      frame: {
        method: "turn/started",
        params: {
          threadId: input.nativeThreadId,
          turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: "inProgress" }),
        },
      },
    },
  ];
}

/**
 * Every turn/start follows a config/read, and a thread's first turn on a connection names it
 * unless the transcript names it itself. A thread start, resume or fork follows a config/read
 * unless it retries a failed request or the transcript reads config itself. Inserts those
 * exchanges and shifts later client ids.
 */
function withConfigReadBeforeTurnStart(
  entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>,
  threadName = CODEX_TEST_THREAD_TITLE,
): Array<CodexReplay.CodexAppServerReplayEntry> {
  const result: Array<CodexReplay.CodexAppServerReplayEntry> = [];
  let offset = 0;
  let clientIds = new Map<number, number>();
  let namedThreads = new Set<unknown>();
  let transcriptReads = 0;
  let previousOutbound: { readonly method: string; readonly id: number } | undefined;
  let failedMethod: string | undefined;
  for (const entry of entries) {
    const frame = entry.type === "runtime_exit" ? undefined : entry.frame;
    if (!Predicate.isObject(frame) || typeof frame.id !== "number") {
      result.push(entry);
      continue;
    }
    if (entry.type === "expect_outbound" && typeof frame.method === "string") {
      const params = Predicate.isObject(frame.params) ? frame.params : {};
      if (frame.method === "initialize") {
        offset = 0;
        clientIds = new Map();
        namedThreads = new Set();
      }
      if (frame.method === "thread/name/set") namedThreads.add(params.threadId);
      const exchanges: Array<readonly [string, unknown, unknown]> = [];
      const isThreadRequest =
        frame.method === "thread/start" ||
        frame.method === "thread/resume" ||
        frame.method === "thread/fork";
      if (frame.method === "config/read") transcriptReads += 1;
      else if (isThreadRequest && transcriptReads > 0) transcriptReads -= 1;
      else if (
        isThreadRequest &&
        failedMethod !== frame.method &&
        previousOutbound?.method !== "thread/unarchive"
      ) {
        exchanges.push([
          "config/read",
          { ...(params.cwd === undefined ? {} : { cwd: params.cwd }), includeLayers: false },
          { config: {}, origins: {} },
        ]);
      }
      if (frame.method === "turn/start") {
        if (!namedThreads.has(params.threadId)) {
          namedThreads.add(params.threadId);
          exchanges.push(["thread/name/set", { threadId: params.threadId, name: threadName }, {}]);
        }
        exchanges.push([
          "config/read",
          { cwd: params.cwd, includeLayers: false },
          { config: {}, origins: {} },
        ]);
      }
      for (const [method, requestParams, response] of exchanges) {
        const id = frame.id + offset;
        result.push(
          {
            type: "expect_outbound",
            label: method,
            frame: { id, method, params: requestParams },
          },
          { type: "emit_inbound", label: method, frame: { id, result: response } },
        );
        offset += 1;
      }
      previousOutbound = { method: frame.method, id: frame.id };
      failedMethod = undefined;
      clientIds.set(frame.id, frame.id + offset);
      result.push(withReplayRequestId(entry, frame.id + offset));
      continue;
    }
    if (entry.type === "emit_inbound" && frame.id === previousOutbound?.id && "error" in frame) {
      failedMethod = previousOutbound.method;
    }
    const mapped = clientIds.get(frame.id);
    result.push(
      entry.type === "emit_inbound" && frame.method === undefined && mapped !== undefined
        ? withReplayRequestId(entry, mapped)
        : entry,
    );
  }
  return result;
}

function withConfigReads(
  transcript: CodexReplay.CodexAppServerReplayTranscript,
  threadName?: string,
): CodexReplay.CodexAppServerReplayTranscript {
  return { ...transcript, entries: withConfigReadBeforeTurnStart(transcript.entries, threadName) };
}

function makeCodexReplayTranscript(input: {
  readonly scenario: string;
  readonly entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>;
}): CodexReplay.CodexAppServerReplayTranscript {
  return {
    provider: "codex",
    protocol: "codex.app-server",
    version: "0.144.0",
    scenario: input.scenario,
    entries: input.entries,
  };
}

function withReplayRequestId(
  entry: CodexReplay.CodexAppServerReplayEntry,
  id: number,
): CodexReplay.CodexAppServerReplayEntry {
  return entry.type !== "runtime_exit" && Predicate.isObject(entry.frame)
    ? { ...entry, frame: { ...entry.frame, id } }
    : entry;
}

describe("CodexAdapter post-settle continuation", () => {
  // The harness notifies after every recorded event or continuation, so a wait
  // re-checks exactly when the state it reads changes. Subscribing before the
  // first check means a change that lands in between is not lost.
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

  const makeCodexReplayHarness = (
    transcript: CodexReplay.CodexAppServerReplayTranscript,
    onEvent: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<unknown> = () =>
      Effect.void,
    onRequest: (method: string, params: unknown) => Effect.Effect<void> = () => Effect.void,
  ) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(
        transcript.scenario,
      ).pipe(Effect.orDie);
      const changes = yield* makeChangeSignal;
      const driver = yield* CodexReplay.makeReplayDriver(withConfigReads(transcript));
      const clientFactory: CodexAdapterSupport.CodexAppServerClientFactoryShape = {
        open: (openInput) =>
          Layer.build(CodexReplay.layerReplayWithDriver(driver)).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterOpenSessionError({
                  driver: CodexAdapterSupport.CODEX_DRIVER_KIND,
                  providerSessionId: openInput.providerSessionId,
                  cause,
                }),
            ),
            Effect.flatMap((context) =>
              Effect.service(CodexClient.CodexAppServerClient).pipe(
                Effect.map((client) => withCodexReplayChildMetadata(client, transcript)),
                Effect.map(
                  (client) =>
                    ({
                      ...client,
                      request: (method, params) =>
                        onRequest(method, params).pipe(
                          Effect.andThen(client.request(method, params)),
                        ),
                      raw: {
                        ...client.raw,
                        request: (method, params) =>
                          onRequest(method, params).pipe(
                            Effect.andThen(client.raw.request(method, params)),
                          ),
                      },
                    }) satisfies CodexClient.CodexAppServerClient["Service"],
                ),
                Effect.provide(context),
              ),
            ),
          ),
      };
      const adapter = yield* CodexAdapter.makeCodexAdapter({
        instanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CODEX_SETTINGS,
        environment: {},
        clientFactory,
        digest: yield* Digest.Digest,
        fileSystem,
        idAllocator,
        serverConfig,
        sampleUsage: yield* CodexSampleUsage.CodexSampleUsage.pipe(
          Effect.provide(CodexSampleUsage.layer),
          Effect.provideService(ServerConfig.ServerConfig, serverConfig),
        ),
        continuationRequests: { offer: () => Effect.void },
        watchCommandStops: () => Effect.void,
      });
      const threadId = ThreadId.make(`thread-${transcript.scenario}`);
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(`provider-session-${transcript.scenario}`),
        modelSelection: CODEX_TEST_MODEL_SELECTION,
        runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CODEX_TEST_MODEL_SELECTION,
        runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
      });
      const events: Array<ProviderAdapter.ProviderAdapterEvent> = [];
      const firstTerminal = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
          }).pipe(
            Effect.andThen(
              event.type === "turn.terminal"
                ? Deferred.succeed(firstTerminal, undefined)
                : Effect.void,
            ),
            Effect.andThen(changes.notify),
            Effect.andThen(onEvent(event)),
          ),
        ),
        Effect.forkScoped,
      );
      const terminalEvents = () =>
        events.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterEvent, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        );
      const subagentUpdates = () =>
        events.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterEvent, { type: "subagent.updated" }> =>
            event.type === "subagent.updated",
        );
      return {
        runtime,
        providerThread,
        threadId,
        serverConfig,
        events,
        terminalEvents,
        subagentUpdates,
        firstTerminal: Deferred.await(firstTerminal),
        until: changes.until,
        awaitTerminal: (count: number) => changes.until(() => terminalEvents().length >= count),
      };
    });

  it.effect.each(["server", "app"] as const)(
    "withholds a planned prompt when the native thread still exposes a connector: %s",
    (kind) =>
      Effect.gen(function* () {
        const threadId = "connector-inventory";
        const preamble = codexReplayPreamble({
          nativeThreadId: threadId,
          nativeTurnId: "unused",
          prompt: "held",
        });
        const entries = preamble.slice(
          0,
          preamble.findIndex((e) => e.type === "expect_outbound" && e.label === "turn/start"),
        );
        entries.push(
          {
            type: "expect_outbound",
            frame: {
              id: 3,
              method: "thread/name/set",
              params: { threadId, name: CODEX_TEST_THREAD_TITLE },
            },
          },
          { type: "emit_inbound", frame: { id: 3, result: {} } },
          {
            type: "expect_outbound",
            frame: {
              id: 4,
              method: "config/read",
              params: { cwd: "/workspace", includeLayers: false },
            },
          },
          { type: "emit_inbound", frame: { id: 4, result: { config: {}, origins: {} } } },
          {
            type: "expect_outbound",
            frame: { id: 5, method: "mcpServerStatus/list", params: { threadId, limit: 100 } },
          },
          {
            type: "emit_inbound",
            frame: {
              id: 5,
              result: {
                data:
                  kind === "server"
                    ? [
                        {
                          name: "external",
                          authStatus: "unsupported",
                          resourceTemplates: [],
                          resources: [],
                          tools: {},
                        },
                      ]
                    : [],
              },
            },
          },
        );
        if (kind === "app")
          entries.push(
            {
              type: "expect_outbound",
              frame: { id: 6, method: "app/list", params: { threadId, limit: 100 } },
            },
            {
              type: "emit_inbound",
              frame: {
                id: 6,
                result: { data: [{ id: "fixture", name: "Fixture", isEnabled: true }] },
              },
            },
          );
        const requests: string[] = [];
        const h = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({ scenario: "connector-" + kind, entries }),
          () => Effect.void,
          (method) =>
            Effect.sync(() => {
              requests.push(method);
            }),
        );
        const turn = makeCodexTestTurnInput({
          threadId: h.threadId,
          providerThread: h.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("connector-attempt"),
          text: "held",
        });
        const failure = yield* h.runtime
          .startTurn({
            ...turn,
            runtimePolicy: { ...turn.runtimePolicy, allowExternalConnectors: false },
          })
          .pipe(Effect.flip);
        assert.include(
          knownProviderFailureMessage(failure) ?? "",
          kind === "server" ? "still reports MCP" : "connected apps",
        );
        assert.notInclude(requests, "turn/start");
        if (kind === "server") {
          const listCount = requests.filter((method) => method === "mcpServerStatus/list").length;
          const servers = yield* h.runtime.mcpApps!.listServers!({
            providerThread: h.providerThread,
          });
          assert.deepEqual(servers, []);
          assert.equal(
            requests.filter((method) => method === "mcpServerStatus/list").length,
            listCount,
          );
        }
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect(
    "lists external Codex MCP servers safely across pages without waking unloaded or uninitialized sessions",
    () =>
      Effect.gen(function* () {
        const requests: Array<string> = [];
        const fileSystem = yield* FileSystem.FileSystem;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const serverConfig =
          yield* ProviderReplayHarness.makeReplayServerConfig("guide-uninitialized");
        const uninitializedAdapter = yield* CodexAdapter.makeCodexAdapter({
          instanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CODEX_SETTINGS,
          environment: {},
          clientFactory: {
            open: () =>
              Effect.succeed({
                request: (method: string) =>
                  Effect.sync(() => {
                    requests.push(method);
                  }).pipe(Effect.andThen(Effect.die(`unexpected request ${method}`))),
                notify: () => Effect.void,
                handleServerNotification: () => Effect.void,
                handleServerRequest: () => Effect.void,
                awaitTermination: Effect.never,
                raw: {
                  request: (method: string) =>
                    Effect.sync(() => {
                      requests.push(method);
                    }).pipe(Effect.andThen(Effect.die(`unexpected raw request ${method}`))),
                },
              } as unknown as CodexClient.CodexAppServerClient["Service"]),
          },
          digest: yield* Digest.Digest,
          fileSystem,
          idAllocator,
          serverConfig,
          sampleUsage: yield* CodexSampleUsage.CodexSampleUsage.pipe(
            Effect.provide(CodexSampleUsage.layer),
            Effect.provideService(ServerConfig.ServerConfig, serverConfig),
          ),
          continuationRequests: { offer: () => Effect.void },
          watchCommandStops: () => Effect.void,
        });
        const uninitializedRuntime = yield* uninitializedAdapter.openSession({
          threadId: ThreadId.make("thread-guide-uninitialized"),
          providerSessionId: ProviderSessionId.make("provider-session-guide-uninitialized"),
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
        });
        assert.deepEqual(
          yield* uninitializedRuntime.mcpApps!.listServers!({
            providerThread: {
              id: ProviderThreadId.make("pt-guide-uninitialized"),
              driver: CodexAdapterSupport.CODEX_DRIVER_KIND,
              providerInstanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
              providerSessionId: ProviderSessionId.make("provider-session-guide-uninitialized"),
              appThreadId: ThreadId.make("thread-guide-uninitialized"),
              ownerNodeId: null,
              nativeThreadRef: {
                driver: CodexAdapterSupport.CODEX_DRIVER_KIND,
                nativeId: "uninitialized-thread",
                strength: "strong",
              },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              pendingBackgroundTasks: [],
              contextUsage: null,
              nativeMetadata: null,
              goal: null,
              createdAt: yield* DateTime.now,
              updatedAt: yield* DateTime.now,
            },
          }),
          [],
        );
        assert.deepEqual(requests, []);

        const nativeThreadId = "guide-codex-thread";
        const preamble = codexReplayPreamble({
          nativeThreadId,
          nativeTurnId: "unused",
          prompt: "init",
        }).slice(
          0,
          codexReplayPreamble({
            nativeThreadId,
            nativeTurnId: "unused",
            prompt: "init",
          }).findIndex((e) => e.type === "expect_outbound" && e.label === "turn/start"),
        );
        const pageRequests: Array<string> = [];
        const paginated = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario: "guide-paginated",
            entries: [
              ...preamble,
              {
                type: "expect_outbound",
                frame: {
                  id: 3,
                  method: "mcpServerStatus/list",
                  params: { threadId: nativeThreadId, detail: "toolsAndAuthOnly", limit: 100 },
                },
              },
              {
                type: "emit_inbound",
                frame: {
                  id: 3,
                  result: {
                    data: [
                      {
                        name: "t3-code",
                        authStatus: "bearerToken",
                        runtimeStatus: "connected",
                        resourceTemplates: [],
                        resources: [],
                        tools: {},
                      },
                      {
                        name: "t3-code-direct",
                        authStatus: "bearerToken",
                        runtimeStatus: "connected",
                        resourceTemplates: [],
                        resources: [],
                        tools: {},
                      },
                      {
                        name: "github",
                        authStatus: "oAuth",
                        httpOrigin: "https://api.example.com",
                        runtimeStatus: "connected",
                        toolsError: "secret error",
                        resourceTemplates: [],
                        resources: [{ name: "r", uri: "https://secret.example.com" }],
                        tools: {
                          read: {
                            name: "list_prs",
                            title: "List PRs",
                            description: "Lists PRs",
                            inputSchema: { type: "object" },
                            annotations: { readOnlyHint: true },
                            _meta: { token: "secret" },
                          },
                          write: {
                            name: "close_pr",
                            inputSchema: { type: "object" },
                            annotations: { destructiveHint: true },
                          },
                          mixed: {
                            name: "ambiguous",
                            inputSchema: { type: "object" },
                            annotations: { readOnlyHint: true, destructiveHint: true },
                          },
                        },
                      },
                    ],
                    nextCursor: "page-2",
                  },
                },
              },
              {
                type: "expect_outbound",
                frame: {
                  id: 4,
                  method: "mcpServerStatus/list",
                  params: {
                    threadId: nativeThreadId,
                    detail: "toolsAndAuthOnly",
                    limit: 100,
                    cursor: "page-2",
                  },
                },
              },
              {
                type: "emit_inbound",
                frame: {
                  id: 4,
                  result: {
                    data: [
                      {
                        name: "linear",
                        authStatus: "notLoggedIn",
                        runtimeStatus: "notStarted",
                        resourceTemplates: [],
                        resources: [],
                        tools: {},
                      },
                      {
                        name: "notion",
                        authStatus: "unknown",
                        runtimeStatus: "authenticationRequired",
                        resourceTemplates: [],
                        resources: [],
                        tools: {},
                      },
                      {
                        name: "off",
                        authStatus: "notLoggedIn",
                        runtimeStatus: "disabled",
                        resourceTemplates: [],
                        resources: [],
                        tools: {
                          hidden: { name: "hidden", inputSchema: { type: "object" } },
                        },
                      },
                      {
                        name: "down",
                        authStatus: "unsupported",
                        runtimeStatus: "failed",
                        resourceTemplates: [],
                        resources: [],
                        tools: {},
                      },
                    ],
                    nextCursor: "page-2",
                  },
                },
              },
            ],
          }),
          undefined,
          (method) =>
            Effect.sync(() => {
              pageRequests.push(method);
            }),
        );
        const servers = yield* paginated.runtime.mcpApps!.listServers!({
          providerThread: paginated.providerThread,
        });
        assert.deepEqual(servers, [
          {
            name: "github",
            status: "connected",
            tools: [
              { name: "list_prs", title: "List PRs", description: "Lists PRs", readOnly: true },
              { name: "close_pr", title: null, description: null, readOnly: false },
              { name: "ambiguous", title: null, description: null, readOnly: null },
            ],
          },
          { name: "linear", status: "auth", tools: [] },
          { name: "notion", status: "auth", tools: [] },
          { name: "off", status: "unavailable", tools: [] },
          { name: "down", status: "unavailable", tools: [] },
        ]);
        assert.equal(pageRequests.filter((m) => m === "mcpServerStatus/list").length, 2);

        const unloadedRequests: Array<string> = [];
        const unloaded = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario: "guide-unloaded",
            entries: [
              ...preamble,
              {
                type: "expect_outbound",
                frame: {
                  id: 3,
                  method: "mcpServerStatus/list",
                  params: { threadId: nativeThreadId, detail: "toolsAndAuthOnly", limit: 100 },
                },
              },
              {
                type: "emit_inbound",
                frame: {
                  id: 3,
                  error: { code: -32600, message: `thread not found: ${nativeThreadId}` },
                },
              },
            ],
          }),
          undefined,
          (method) =>
            Effect.sync(() => {
              unloadedRequests.push(method);
            }),
        );
        const stoppedError = yield* unloaded.runtime.mcpApps!.listServers!({
          providerThread: unloaded.providerThread,
        }).pipe(Effect.flip);
        assert.equal(stoppedError._tag, "ProviderAdapterSessionStoppedError");
        assert.notInclude(unloadedRequests, "thread/resume");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it("treats MCP servers a restricted thread turned off as closed, and nothing else", () => {
    assert.deepEqual(
      CodexAdapter.exposedCodexMcpServers([
        { name: "wiki", runtimeStatus: "disabled", tools: {} },
        { name: "node_repl", runtimeStatus: "disabled", tools: [] },
        { name: "leaky", runtimeStatus: "disabled", tools: { read: {} } },
        { name: "running", runtimeStatus: "connected", tools: {} },
        { name: "starting", runtimeStatus: "starting" },
        { name: "older", tools: {} },
      ]),
      ["leaky", "running", "starting", "older"],
    );
  });

  it.effect.each([
    { name: "dangerous command", networkApprovalContext: undefined },
    {
      name: "managed-network command",
      networkApprovalContext: { host: "example.com", protocol: "https" },
    },
  ] as const)("full access still asks about a $name", ({ networkApprovalContext }) =>
    Effect.gen(function* () {
      const nativeThreadId = "command-approval-thread";
      const nativeTurnId = "command-approval-turn";
      const prompt = "Clean node_modules.";
      const pending = yield* Queue.unbounded<OrchestrationV2RuntimeRequest>();
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: "full-access-command-approval",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }),
            {
              type: "emit_inbound",
              frame: {
                id: 0,
                method: "item/commandExecution/requestApproval",
                params: {
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  itemId: "exec-rm",
                  command: "/bin/bash -lc 'rm -rf ./node_modules'",
                  startedAtMs: 0,
                  ...(networkApprovalContext === undefined ? {} : { networkApprovalContext }),
                },
              },
            },
          ],
        }),
        (event) =>
          event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
            ? Queue.offer(pending, event.runtimeRequest)
            : Effect.void,
      );
      const turnInput = makeCodexTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make("command-approval-attempt"),
        text: prompt,
      });
      yield* harness.runtime.startTurn({
        ...turnInput,
        runtimePolicy: { ...turnInput.runtimePolicy, runtimeMode: "full-access" },
      });
      const request = yield* Effect.raceFirst(
        harness.firstTerminal.pipe(Effect.as(undefined)),
        Queue.take(pending),
      );
      assert.equal(request?.kind, "command");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  describe("Codex approvals across turns", () => {
    const nativeThreadId = "session-approval-thread";
    const turnId = (index: number) => `session-approval-turn-${index + 1}`;
    const turnText = (index: number) => `Review round ${index + 1}.`;
    const turnModes = {
      "approval-required": {
        native: { approvalPolicy: "untrusted", sandboxPolicy: { type: "readOnly" } },
        policy: { runtimeMode: "approval-required" },
      },
      "full-access": {
        native: {
          approvalPolicy: {
            granular: {
              mcp_elicitations: true,
              request_permissions: false,
              rules: false,
              sandbox_approval: false,
              skill_approval: false,
            },
          },
          sandboxPolicy: { type: "dangerFullAccess" },
        },
        policy: { runtimeMode: "full-access" },
      },
      "supervised planning": {
        native: { approvalPolicy: "untrusted", sandboxPolicy: { type: "readOnly" } },
        policy: {
          runtimeMode: "approval-required",
          interactionMode: "plan",
          planInspection: "ask",
        },
      },
      planning: {
        native: { approvalPolicy: "on-request", sandboxPolicy: { type: "readOnly" } },
        policy: {
          runtimeMode: "approval-required",
          interactionMode: "plan",
          planInspection: "unprompted",
        },
      },
    } as const;
    type TurnMode = keyof typeof turnModes;

    const preamble = codexReplayPreamble({
      nativeThreadId,
      nativeTurnId: turnId(0),
      prompt: turnText(0),
    }).slice(0, -3);
    const turnStart = (
      index: number,
      mode: TurnMode,
    ): ReadonlyArray<CodexReplay.CodexAppServerReplayEntry> => [
      {
        type: "expect_outbound",
        label: `turn ${index + 1} turn/start`,
        frame: {
          id: 3 + index,
          method: "turn/start",
          params: {
            threadId: nativeThreadId,
            input: [{ type: "text", text: turnText(index) }],
            cwd: "/workspace",
            model: "gpt-5.4",
            ...turnModes[mode].native,
            approvalsReviewer: "user",
            summary: "auto",
            collaborationMode: {
              mode: "interactionMode" in turnModes[mode].policy ? "plan" : "default",
              settings: { model: "gpt-5.4" },
            },
          },
        },
      },
      {
        type: "emit_inbound",
        label: `turn ${index + 1} turn/start`,
        frame: {
          id: 3 + index,
          result: { turn: makeCodexReplayTurn({ id: turnId(index), status: "inProgress" }) },
        },
      },
      turnEvent("turn/started", index, "inProgress"),
    ];
    const turnEvent = (
      method: "turn/started" | "turn/completed",
      index: number,
      status: "inProgress" | "completed" | "interrupted" = "completed",
    ): CodexReplay.CodexAppServerReplayEntry => ({
      type: "emit_inbound",
      label: `${turnId(index)} ${method}`,
      frame: {
        method,
        params: {
          threadId: nativeThreadId,
          turn: makeCodexReplayTurn({ id: turnId(index), status }),
        },
      },
    });
    const exchange = (
      id: number,
      method: string,
      params: Record<string, unknown>,
      result: Record<string, unknown>,
    ): [CodexReplay.CodexAppServerReplayEntry, CodexReplay.CodexAppServerReplayEntry] => [
      { type: "emit_inbound", label: `${method} ${id}`, frame: { id, method, params } },
      { type: "expect_outbound", label: `${method} ${id} answer`, frame: { id, result } },
    ];
    const itemParams = (id: number, index: number) => ({
      threadId: nativeThreadId,
      turnId: turnId(index),
      itemId: `item-${id}`,
      startedAtMs: 1782622441000,
    });
    const command = (id: number, index: number, decision: string) =>
      exchange(
        id,
        "item/commandExecution/requestApproval",
        { ...itemParams(id, index), command: `cat item-${id}` },
        { decision },
      );
    const patch = (id: number, index: number, decision: string) =>
      exchange(id, "item/fileChange/requestApproval", itemParams(id, index), { decision });
    const permissions = {
      fileSystem: {
        entries: [{ access: "write", path: { type: "glob_pattern", pattern: "/w/out/**" } }],
      },
    };
    const widen = (
      id: number,
      index: number,
      granted = true,
      other?: { cwd: string } | { permissions: Record<string, unknown> },
    ) =>
      exchange(
        id,
        "item/permissions/requestApproval",
        { ...itemParams(id, index), cwd: "/w", permissions, ...other },
        { permissions: granted ? permissions : {}, scope: "turn" },
      );

    const openHarness = (
      entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>,
      onRequest?: (method: string) => Effect.Effect<void>,
    ) =>
      Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario: "codex-session-approvals",
            entries: [...preamble, ...entries],
          }),
          undefined,
          onRequest,
        );
        const requests = () => [
          ...new Map(
            harness.events.flatMap((event) =>
              event.type === "runtime_request.updated"
                ? [[event.runtimeRequest.id, event.runtimeRequest] as const]
                : [],
            ),
          ).values(),
        ];
        const card = (request: OrchestrationV2RuntimeRequest) =>
          harness.events.flatMap((event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "approval_request" &&
            event.turnItem.requestId === request.id
              ? [event.turnItem]
              : [],
          );
        return {
          harness,
          requests,
          card,
          startTurn: (index: number, mode: TurnMode) =>
            Effect.gen(function* () {
              yield* harness.runtime.startTurn({
                ...makeCodexTestTurnInput({
                  threadId: harness.threadId,
                  providerThread: harness.providerThread,
                  now: yield* DateTime.now,
                  attemptId: RunAttemptId.make(`session-approvals-${index + 1}`),
                  text: turnText(index),
                }),
                runOrdinal: index + 1,
                providerTurnOrdinal: index + 1,
                runtimePolicy: { ...CODEX_TEST_RUNTIME_POLICY, ...turnModes[mode].policy },
              });
            }),
          /** Answers the count-th request the person is shown, as the window does. */
          answer: (
            count: number,
            kind: OrchestrationV2RuntimeRequest["kind"],
            decision: ProviderApprovalDecision,
          ) =>
            Effect.gen(function* () {
              yield* harness.until(() => requests().length === count);
              const request = requests()[count - 1]!;
              assert.equal(request.kind, kind);
              yield* harness.runtime.respondToRuntimeRequest({ requestId: request.id, decision });
              return request;
            }),
        };
      });

    it.effect(
      "plans, then runs in Full access on the same thread: each turn carries its own mode, and Codex's own check says so",
      () =>
        Effect.gen(function* () {
          const { harness, requests, card, startTurn, answer } = yield* openHarness([
            ...turnStart(0, "supervised planning"),
            ...command(100, 0, "decline"),
            turnEvent("turn/completed", 0),
            ...turnStart(1, "full-access"),
            ...command(101, 1, "accept"),
            ...patch(102, 1, "accept"),
            turnEvent("turn/completed", 1),
            ...turnStart(2, "approval-required"),
            ...command(103, 2, "accept"),
            turnEvent("turn/completed", 2),
          ]);
          yield* startTurn(0, "supervised planning");
          yield* answer(1, "command", "decline");
          yield* harness.awaitTerminal(1);
          yield* startTurn(1, "full-access");
          yield* answer(2, "command", "accept");
          yield* answer(3, "file-change", "accept");
          yield* harness.awaitTerminal(2);
          yield* startTurn(2, "approval-required");
          yield* answer(4, "command", "accept");
          yield* harness.awaitTerminal(3);
          // Only what Codex asked for despite Full access is marked; Supervised asks by design.
          assert.deepEqual(
            requests().map((request) => card(request)[0]?.fullAccessOverride),
            [undefined, "provider_check", "provider_check", undefined],
          );
        }).pipe(Effect.provide(layerTest)),
    );

    it.effect("keeps exactly the permissions allowed for the session, and not for planning", () =>
      Effect.gen(function* () {
        const { harness, requests, startTurn, answer } = yield* openHarness([
          ...turnStart(0, "approval-required"),
          ...widen(100, 0),
          ...widen(101, 0),
          ...widen(102, 0, false, { cwd: "/elsewhere" }),
          ...widen(103, 0, false, { permissions: { network: { enabled: true } } }),
          ...widen(104, 0),
          turnEvent("turn/completed", 0),
          ...turnStart(1, "planning"),
          ...widen(105, 1, false),
          turnEvent("turn/completed", 1),
        ]);
        yield* startTurn(0, "approval-required");
        yield* answer(1, "file-change", "acceptForSession");
        yield* answer(2, "file-change", "decline");
        yield* answer(3, "command", "decline");
        yield* harness.awaitTerminal(1);
        assert.lengthOf(requests(), 3);
        yield* startTurn(1, "planning");
        yield* answer(4, "file-change", "decline");
        yield* harness.awaitTerminal(2);
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("asks for every request while planning, whatever was allowed before it", () =>
      Effect.gen(function* () {
        const { harness, requests, card, startTurn, answer } = yield* openHarness([
          ...turnStart(0, "approval-required"),
          ...command(100, 0, "accept"),
          turnEvent("turn/completed", 0),
          ...turnStart(1, "supervised planning"),
          ...command(100, 1, "accept"),
          ...command(101, 1, "decline"),
          ...patch(102, 1, "accept"),
          ...patch(103, 1, "decline"),
          ...widen(104, 1),
          ...widen(105, 1, false),
          ...exchange(
            106,
            "execCommandApproval",
            {
              conversationId: nativeThreadId,
              callId: "legacy-command",
              command: ["cat", "legacy"],
              cwd: "/w",
              parsedCmd: [],
            },
            { decision: "approved" },
          ),
          ...exchange(
            107,
            "applyPatchApproval",
            { conversationId: nativeThreadId, callId: "legacy-patch", fileChanges: {} },
            { decision: "approved" },
          ),
          ...exchange(
            108,
            "mcpServer/elicitation/request",
            {
              threadId: nativeThreadId,
              turnId: turnId(1),
              serverName: "browser",
              mode: "form",
              message: "Allow ChatGPT to use Google Chrome?",
              requestedSchema: {
                type: "object",
                properties: {
                  approval: { type: "string", enum: ["once", "session", "always"] },
                },
                required: ["approval"],
              },
            },
            { action: "accept", content: { approval: "once" } },
          ),
          turnEvent("turn/completed", 1),
          ...turnStart(2, "planning"),
          ...command(100, 2, "decline"),
          turnEvent("turn/completed", 2),
          ...turnStart(3, "planning"),
          ...command(100, 3, "decline"),
          turnEvent("turn/completed", 3),
          ...turnStart(4, "approval-required"),
          ...command(100, 4, "accept"),
          turnEvent("turn/completed", 4),
        ]);

        yield* startTurn(0, "approval-required");
        yield* answer(1, "command", "acceptForSession");
        yield* harness.awaitTerminal(1);

        // Older clients still offer a session answer, so each is answered with one here.
        yield* startTurn(1, "supervised planning");
        yield* answer(2, "command", "acceptForSession");
        yield* answer(3, "command", "decline");
        yield* answer(4, "file-change", "acceptForSession");
        yield* answer(5, "file-change", "decline");
        yield* answer(6, "file-change", "acceptForSession");
        yield* answer(7, "file-change", "decline");
        yield* answer(8, "command", "acceptForSession");
        yield* answer(9, "file-change", "acceptForSession");
        yield* answer(10, "mcp-elicitation", "acceptAlways");
        yield* harness.awaitTerminal(2);

        yield* startTurn(2, "planning");
        yield* answer(11, "command", "decline");
        yield* harness.awaitTerminal(3);
        yield* startTurn(3, "planning");
        yield* answer(12, "command", "decline");
        yield* harness.awaitTerminal(4);
        yield* startTurn(4, "approval-required");
        yield* answer(13, "command", "accept");
        yield* harness.awaitTerminal(5);

        assert.lengthOf(requests(), 13);
        const offered = requests().map((request) =>
          card(request)[0]?.options?.map((option) => option.decision),
        );
        assert.deepEqual(
          offered,
          offered.map((_, index) =>
            index === 0 || index === 12 ? undefined : ["cancel", "decline", "accept"],
          ),
        );
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect(
      "withdraws what planning asked for when its turn ends, and refuses a late answer",
      () =>
        Effect.gen(function* () {
          const [asked, declined] = command(100, 0, "decline");
          const { harness, requests, card, startTurn, answer } = yield* openHarness([
            ...turnStart(0, "planning"),
            asked,
            turnEvent("turn/completed", 0),
            declined,
            ...turnStart(1, "approval-required"),
            ...command(101, 1, "accept"),
            turnEvent("turn/completed", 1),
          ]);
          yield* startTurn(0, "planning");
          yield* harness.awaitTerminal(1);
          const [request] = requests();
          assert.equal(request?.status, "cancelled");
          assert.deepEqual(
            card(request!).map((item) => item.status),
            ["waiting", "cancelled"],
          );
          const terminal = harness.events.findIndex((event) => event.type === "turn.terminal");
          const withdrawn = harness.events.findIndex(
            (event) =>
              event.type === "runtime_request.updated" &&
              event.runtimeRequest.status === "cancelled",
          );
          assert.isBelow(withdrawn, terminal);

          yield* startTurn(1, "approval-required");
          const late = yield* harness.runtime
            .respondToRuntimeRequest({ requestId: request!.id, decision: "accept" })
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(late));
          yield* answer(2, "command", "accept");
          yield* harness.awaitTerminal(2);
        }).pipe(Effect.provide(layerTest)),
    );

    it.effect("refuses an approval given after Stop was pressed on a planning turn", () =>
      Effect.gen(function* () {
        const [asked, declined] = command(100, 0, "decline");
        const stopping = yield* Deferred.make<void>();
        const answered = yield* Deferred.make<void>();
        const { harness, requests, startTurn } = yield* openHarness(
          [
            ...turnStart(0, "planning"),
            asked,
            declined,
            {
              type: "expect_outbound",
              label: "turn/interrupt",
              frame: {
                id: 4,
                method: "turn/interrupt",
                params: { threadId: nativeThreadId, turnId: turnId(0) },
              },
            },
            { type: "emit_inbound", label: "turn/interrupt", frame: { id: 4, result: {} } },
            turnEvent("turn/completed", 0, "interrupted"),
          ],
          (method) =>
            method === "turn/interrupt"
              ? Deferred.succeed(stopping, undefined).pipe(Effect.andThen(Deferred.await(answered)))
              : Effect.void,
        );
        yield* startTurn(0, "planning");
        yield* harness.until(() => requests().length === 1);
        const stop = yield* harness.runtime
          .interruptTurn({
            providerThread: harness.providerThread,
            providerTurnId: requests()[0]!.providerTurnId!,
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(stopping);
        const late = yield* harness.runtime
          .respondToRuntimeRequest({ requestId: requests()[0]!.id, decision: "accept" })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(late));
        yield* Deferred.succeed(answered, undefined);
        yield* Fiber.join(stop);
        yield* harness.awaitTerminal(1);
      }).pipe(Effect.provide(layerTest)),
    );
  });

  it.effect("declines what a child asks for once the planning that started it is over", () =>
    Effect.gen(function* () {
      const { spawned, rootFinished } = lateChildPrefix();
      const asked = (id: number): CodexReplay.CodexAppServerReplayEntry => ({
        type: "emit_inbound",
        label: `child command ${id}`,
        frame: {
          id,
          method: "item/commandExecution/requestApproval",
          params: {
            threadId: RESUME_CHILD_THREAD,
            turnId: RESUME_CHILD_TURN_1,
            itemId: `child-command-${id}`,
            startedAtMs: 1782622441000,
            command: `cat child-${id}`,
          },
        },
      });
      const answered = (id: number, decision: string): CodexReplay.CodexAppServerReplayEntry => ({
        type: "expect_outbound",
        label: `child command ${id} answer`,
        frame: { id, result: { decision } },
      });
      const planningStart = spawned.map((entry) =>
        entry.type === "expect_outbound" && entry.label === "turn/start"
          ? {
              ...entry,
              frame: {
                ...(entry.frame as Record<string, unknown>),
                params: {
                  ...(entry.frame as { readonly params: Record<string, unknown> }).params,
                  approvalPolicy: "on-request",
                  sandboxPolicy: { type: "readOnly" },
                  collaborationMode: { mode: "plan", settings: { model: "gpt-5.4" } },
                },
              },
            }
          : entry,
      );
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: RESUME_SCENARIO,
          entries: [
            ...planningStart,
            asked(100),
            answered(100, "accept"),
            asked(101),
            ...rootFinished,
            answered(101, "decline"),
            asked(102),
            answered(102, "decline"),
            childTurnCompleted(RESUME_CHILD_TURN_1),
          ],
        }),
      );
      const requests = () => [
        ...new Map(
          harness.events.flatMap((event) =>
            event.type === "runtime_request.updated"
              ? [[event.runtimeRequest.id, event.runtimeRequest] as const]
              : [],
          ),
        ).values(),
      ];
      yield* harness.runtime.startTurn({
        ...makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-codex-late-planning-child"),
          text: RESUME_PROMPT,
        }),
        runtimePolicy: {
          ...CODEX_TEST_RUNTIME_POLICY,
          runtimeMode: "approval-required",
          interactionMode: "plan",
          planInspection: "unprompted",
        },
      });
      yield* harness.until(() => requests().length === 1);
      yield* harness.runtime.respondToRuntimeRequest({
        requestId: requests()[0]!.id,
        decision: "acceptForSession",
      });
      yield* harness.awaitTerminal(1);
      yield* harness.until(() =>
        harness.subagentUpdates().some((event) => event.subagent.status === "completed"),
      );
      assert.deepEqual(
        requests().map((request) => request.status),
        ["pending", "cancelled"],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  const RESUME_SCENARIO = "codex-resume-subagent";
  const RESUME_NATIVE_THREAD = "native-codex-resume-thread";
  const RESUME_NATIVE_TURN = "native-codex-resume-root-turn";
  const RESUME_CHILD_THREAD = "native-codex-resume-child-thread";
  const RESUME_CHILD_TURN_1 = "native-codex-resume-child-turn-1";
  const RESUME_CHILD_TURN_2 = "native-codex-resume-child-turn-2";
  const RESUME_PROMPT = "Spawn a sub-agent, nudge it, and reply NUDGED.";

  const childAgentMessage = (input: {
    readonly id: string;
    readonly text: string;
    readonly turnId: string;
    readonly completedAtMs: number;
    readonly afterMs?: number;
    readonly omitPhase?: boolean;
  }): CodexReplay.CodexAppServerReplayEntry => ({
    type: "emit_inbound",
    label: `item/completed/${input.id}`,
    ...(input.afterMs === undefined ? {} : { afterMs: input.afterMs }),
    frame: {
      method: "item/completed",
      params: {
        item: {
          type: "agentMessage",
          id: input.id,
          text: input.text,
          ...(input.omitPhase ? {} : { phase: "final_answer" as const }),
          memoryCitation: null,
        },
        threadId: RESUME_CHILD_THREAD,
        turnId: input.turnId,
        completedAtMs: input.completedAtMs,
      },
    },
  });

  const childTurnStarted = (
    turnId: string,
    afterMs?: number,
  ): CodexReplay.CodexAppServerReplayEntry => ({
    type: "emit_inbound",
    label: `turn/started/${turnId}`,
    ...(afterMs === undefined ? {} : { afterMs }),
    frame: {
      method: "turn/started",
      params: {
        threadId: RESUME_CHILD_THREAD,
        turn: {
          ...makeCodexReplayTurn({ id: turnId, status: "inProgress" }),
          startedAt: turnId === RESUME_CHILD_TURN_2 ? 1782622470 : 1782622440,
        },
      },
    },
  });

  const childTurnCompleted = (
    turnId: string,
    afterMs?: number,
  ): CodexReplay.CodexAppServerReplayEntry => ({
    type: "emit_inbound",
    label: `turn/completed/${turnId}`,
    ...(afterMs === undefined ? {} : { afterMs }),
    frame: {
      method: "turn/completed",
      params: {
        threadId: RESUME_CHILD_THREAD,
        turn: makeCodexReplayTurn({ id: turnId, status: "completed" }),
      },
    },
  });

  const resumeSubagentTranscript = makeCodexReplayTranscript({
    scenario: RESUME_SCENARIO,
    entries: [
      ...codexReplayPreamble({
        nativeThreadId: RESUME_NATIVE_THREAD,
        nativeTurnId: RESUME_NATIVE_TURN,
        prompt: RESUME_PROMPT,
      }),
      {
        type: "emit_inbound",
        label: "item/completed/subAgentActivity-started",
        frame: {
          method: "item/completed",
          params: {
            item: {
              type: "subAgentActivity",
              id: "call-codex-resume-spawn",
              kind: "started",
              agentThreadId: RESUME_CHILD_THREAD,
              agentPath: "/root/resume_agent",
            },
            threadId: RESUME_NATIVE_THREAD,
            turnId: RESUME_NATIVE_TURN,
            completedAtMs: 1782622441000,
          },
        },
      },
      childTurnStarted(RESUME_CHILD_TURN_1),
      childAgentMessage({
        id: "child-first-answer",
        text: "CODEX_FIRST_DONE",
        turnId: RESUME_CHILD_TURN_1,
        completedAtMs: 1782622442000,
      }),
      childAgentMessage({
        id: "child-first-answer-empty",
        text: "",
        turnId: RESUME_CHILD_TURN_1,
        completedAtMs: 1782622442001,
        omitPhase: true,
      }),
      childAgentMessage({
        id: "child-first-answer-duplicate",
        text: "CODEX_FIRST_DONE",
        turnId: RESUME_CHILD_TURN_1,
        completedAtMs: 1782622442002,
      }),
      childTurnCompleted(RESUME_CHILD_TURN_1, 100),
      {
        type: "emit_inbound",
        label: "item/completed/root-answer",
        frame: {
          method: "item/completed",
          params: {
            item: {
              type: "agentMessage",
              id: "root-answer-resume",
              text: "NUDGED",
              phase: "final_answer",
              memoryCitation: null,
            },
            threadId: RESUME_NATIVE_THREAD,
            turnId: RESUME_NATIVE_TURN,
            completedAtMs: 1782622443000,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/completed/root",
        frame: {
          method: "turn/completed",
          params: {
            threadId: RESUME_NATIVE_THREAD,
            turn: makeCodexReplayTurn({ id: RESUME_NATIVE_TURN, status: "completed" }),
          },
        },
      },
      childTurnStarted(RESUME_CHILD_TURN_2, 30_000),
      childAgentMessage({
        id: "child-resume-answer",
        text: "CODEX_RESUME_DONE",
        turnId: RESUME_CHILD_TURN_2,
        completedAtMs: 1782622480000,
        afterMs: 30_000,
      }),
      childTurnCompleted(RESUME_CHILD_TURN_2),
    ],
  });

  const lateChildPrefix = () => {
    const entries = resumeSubagentTranscript.entries;
    const labelIndex = (label: string) =>
      entries.findIndex((entry) => entry.type === "emit_inbound" && entry.label === label);
    const rootCompleted = labelIndex("turn/completed/root");
    return {
      spawned: entries.slice(0, labelIndex(`turn/started/${RESUME_CHILD_TURN_1}`) + 1),
      rootFinished: entries.slice(rootCompleted - 1, rootCompleted + 1),
    };
  };
});
