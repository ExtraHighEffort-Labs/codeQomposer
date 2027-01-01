import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import type { McpServerStatus, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ClaudeSettings,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type ModelSelection,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { beforeEach, vi } from "vite-plus/test";

import { DESIGN_ACCESS } from "../RuntimePolicy.ts";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";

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

const NATIVE = "native-mode-switch";
const SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const SELECTION = {
  instanceId: ProviderInstanceId.make(ClaudeAdapter.CLAUDE_PROVIDER),
  model: "claude-sonnet-4-6",
} satisfies ModelSelection;

type RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";
type Source = "client_command" | "approved_task";

/** What one turn changes about its input; everything unset stays as the earlier turn had it. */
interface TurnOptions {
  readonly mode: "plan" | "default";
  readonly source?: Source | undefined;
  readonly runtimeMode?: RuntimeMode;
  readonly text?: string;
  readonly cwd?: string;
  readonly selection?: ModelSelection;
  readonly allowExternalConnectors?: boolean;
  readonly resume?: true;
  readonly policy?: Partial<ProviderAdapter.ProviderAdapterRuntimePolicy>;
}

const frame = (value: Record<string, unknown>) =>
  ({ session_id: NATIVE, ...value }) as unknown as SDKMessage;

/** The Claude adapter on a scripted CLI that counts processes, mode switches and prompts. */
type LaunchArgs = (
  directory: string,
) => Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem>;

const makeHarness = Effect.fn("makeModeSwitchHarness")(function* (options?: {
  readonly launchArgs?: LaunchArgs;
  readonly mcpServerStatus?: (
    launched: ClaudeAdapter.ClaudeAgentSdkQueryOptions,
  ) => ReadonlyArray<McpServerStatus>;
  readonly setPermissionMode?: () => Effect.Effect<
    void,
    ClaudeAdapter.ClaudeAgentSdkQueryRunnerError
  >;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-mode-" });
  const launchArgs = options?.launchArgs ? yield* options.launchArgs(directory) : "";
  const processes: Array<{
    readonly options: ClaudeAdapter.ClaudeAgentSdkQueryOptions;
    readonly frames: Queue.Queue<SDKMessage>;
    readonly prompts: Array<SDKUserMessage>;
    cliMode: string;
    closed: boolean;
  }> = [];
  const modeCalls: Array<string> = [];
  const processed = new WeakMap<SDKMessage, Deferred.Deferred<void>>();
  const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
    instanceId: SELECTION.instanceId,
    settings: { ...SETTINGS, launchArgs },
    environment: { CLAUDE_CONFIG_DIR: path.join(directory, "claude-home") },
    attachmentsDir: directory,
    fileSystem,
    path,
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
              Effect.sync(() => void modeCalls.push(mode)).pipe(
                Effect.andThen(options?.setPermissionMode?.() ?? Effect.void),
                Effect.andThen(Effect.sync(() => void (cli.cliMode = mode))),
              ),
            renameSession: () => Effect.void,
            backgroundTasks: () => Effect.succeed(false),
            mcpServerStatus: Effect.sync(() => options?.mcpServerStatus?.(cli.options) ?? []),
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
  const threadId = ThreadId.make("thread-mode-switch");
  const initialPolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
    runtimeMode: "approval-required",
    interactionMode: "plan",
    cwd: directory,
  });
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("provider-session-mode-switch"),
    modelSelection: SELECTION,
    runtimePolicy: initialPolicy,
    promptSuggestions: Effect.succeed(false),
  });
  const providerThread = yield* runtime.ensureThread({
    threadId,
    modelSelection: SELECTION,
    runtimePolicy: initialPolicy,
  });
  const terminals = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
  const requests =
    yield* Queue.unbounded<
      Extract<ProviderAdapter.ProviderAdapterEvent, { type: "runtime_request.updated" }>
    >();
  yield* runtime.events.pipe(
    Stream.runForEach((event) =>
      event.type === "turn.terminal"
        ? Queue.offer(terminals, event)
        : event.type === "runtime_request.updated"
          ? Queue.offer(requests, event)
          : Effect.void,
    ),
    Effect.forkScoped,
  );

  let ordinal = 0;
  let runtimeMode: RuntimeMode = "approval-required";
  const startTurn = (turn: TurnOptions) =>
    Effect.gen(function* () {
      ordinal++;
      runtimeMode = turn.runtimeMode ?? runtimeMode;
      const now = yield* DateTime.now;
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode,
        interactionMode: turn.mode,
        cwd: turn.cwd ?? directory,
        ...(turn.allowExternalConnectors === undefined
          ? {}
          : { allowExternalConnectors: turn.allowExternalConnectors }),
        ...turn.policy,
      });
      yield* runtime.startTurn({
        appThread: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project-mode-switch"),
          title: "Mode switch",
          providerInstanceId: SELECTION.instanceId,
          modelSelection: SELECTION,
          runtimeMode,
          interactionMode: turn.mode,
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThread.id,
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
        threadId,
        runId: RunId.make(`run-${ordinal}`),
        runOrdinal: ordinal,
        providerTurnOrdinal: ordinal,
        attemptId: RunAttemptId.make(`attempt-${ordinal}`),
        rootNodeId: NodeId.make(`node-${ordinal}`),
        providerThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make(`message-${ordinal}`),
          text: turn.text ?? (turn.mode === "plan" ? "Plan the change." : "Build it."),
          attachments: [],
        },
        modelSelection: turn.selection ?? SELECTION,
        runtimePolicy,
        ...(turn.source === undefined ? {} : { interactionModeSource: turn.source }),
        ...(turn.resume === undefined ? {} : { resume: turn.resume }),
      });
    });
  /** Hands the live process one frame and returns once the adapter has handled it. */
  const send = (value: Record<string, unknown>) =>
    Effect.gen(function* () {
      const message = frame(value);
      const done = yield* Deferred.make<void>();
      processed.set(message, done);
      yield* Queue.offer(processes.at(-1)!.frames, message);
      yield* Deferred.await(done);
    });
  /** The CLI's side of a turn: it reports the mode it runs in, then a result. */
  const finish = (report?: { readonly init?: false; readonly mode?: string }) =>
    Effect.gen(function* () {
      if (report?.init !== false)
        yield* send({
          type: "system",
          subtype: "init",
          uuid: `init-${ordinal}`,
          permissionMode: report?.mode ?? processes.at(-1)!.cliMode,
        });
      yield* send({
        type: "result",
        subtype: "success",
        uuid: `result-${ordinal}`,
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
      });
      yield* Queue.take(terminals);
    });
  const turn = (input: TurnOptions) => startTurn(input).pipe(Effect.andThen(finish()));
  const counts = () => ({
    opens: processes.length,
    closes: processes.filter((cli) => cli.closed).length,
    setPermissionMode: [...modeCalls],
    prompts: processes.map((cli) => cli.prompts.length),
  });
  const setMcp = (authorization: string, capabilities: ReadonlyArray<string> = []) =>
    mcpSessions.set({
      environmentId: EnvironmentId.make("environment-mode-switch"),
      threadId,
      providerSessionId: "mcp-provider-session",
      providerInstanceId: SELECTION.instanceId,
      endpoint: "http://127.0.0.1/mcp",
      authorizationHeader: authorization,
      browserToolsAvailable: false,
      capabilities: new Set(capabilities),
    });
  return {
    directory,
    runtime,
    processes,
    requests,
    modeCalls,
    startTurn,
    finish,
    turn,
    send,
    counts,
    setMcp,
    fileSystem,
    path,
  };
});

type Harness = Effect.Success<ReturnType<typeof makeHarness>>;

const services = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  NodeServices.layer,
).pipe(Layer.provideMerge(NodeCrypto.layer));

const scenario = <E>(body: Effect.Effect<void, E, Layer.Success<typeof services> | Scope.Scope>) =>
  body.pipe(Effect.scoped, Effect.provide(services));

/** The build turn's counts when the plan process was replaced: it is closed, and only the new one is prompted. */
const REPLACED = { opens: 2, closes: 1, setPermissionMode: [], prompts: [1, 1] };

describe("ClaudeAdapter live plan-to-build switch", () => {
  it.effect.each([
    { runtimeMode: "approval-required", source: "client_command", target: "default" },
    { runtimeMode: "approval-required", source: "approved_task", target: "default" },
    { runtimeMode: "auto-accept-edits", source: "client_command", target: "acceptEdits" },
    { runtimeMode: "auto-accept-edits", source: "approved_task", target: "acceptEdits" },
  ] as const)(
    "keeps the process for $source in $runtimeMode, switching it to $target once",
    ({ runtimeMode, source, target }) =>
      scenario(
        Effect.gen(function* () {
          const h = yield* makeHarness();
          yield* h.setMcp("Bearer same", ["device"]);
          yield* h.turn({ mode: "plan", runtimeMode });
          yield* h.turn({ mode: "default", source });
          assert.deepEqual(h.counts(), {
            opens: 1,
            closes: 0,
            setPermissionMode: [target],
            prompts: [2],
          });
          // The switched process is now an ordinary build process.
          yield* h.turn({ mode: "default" });
          assert.deepEqual(h.counts(), {
            opens: 1,
            closes: 0,
            setPermissionMode: [target],
            prompts: [3],
          });
        }),
      ),
  );

  it.effect("switches full access downgraded to default by settings, keeping approval checks", () =>
    scenario(
      Effect.gen(function* () {
        const h = yield* makeHarness({
          launchArgs: () =>
            Effect.succeed(
              `--settings '{"permissions":{"disableBypassPermissionsMode":"disable","disableAutoMode":"disable"}}'`,
            ),
        });
        yield* h.turn({ mode: "plan", runtimeMode: "full-access" });
        yield* h.turn({ mode: "default", source: "client_command" });
        assert.deepEqual(h.counts(), {
          opens: 1,
          closes: 0,
          setPermissionMode: ["default"],
          prompts: [2],
        });
      }),
    ),
  );

  // The control for the changed-file cases below: reading the same files again is no difference.
  it.effect("switches with launch arguments that read unchanged files", () =>
    scenario(
      Effect.gen(function* () {
        const h = yield* makeHarness({
          launchArgs: (directory) =>
            Effect.gen(function* () {
              const fileSystem = yield* FileSystem.FileSystem;
              const root = directory.replaceAll("\\", "/");
              yield* fileSystem.writeFileString(`${root}/settings.json`, `{"env":{"A":"1"}}`);
              yield* fileSystem.writeFileString(`${root}/append.md`, "First.");
              return `--settings ${root}/settings.json --append-system-prompt-file ${root}/append.md`;
            }),
        });
        yield* h.turn({ mode: "plan" });
        yield* h.turn({ mode: "default", source: "client_command" });
        assert.deepEqual(h.counts(), {
          opens: 1,
          closes: 0,
          setPermissionMode: ["default"],
          prompts: [2],
        });
      }),
    ),
  );

  it.effect("restores the build mode after Claude re-enters plan on a switched process", () =>
    scenario(
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.turn({ mode: "plan" });
        yield* h.turn({ mode: "default", source: "client_command" });
        yield* h.send({
          type: "system",
          subtype: "status",
          status: null,
          permissionMode: "plan",
          uuid: "entered-plan",
        });
        yield* h.turn({ mode: "default" });
        assert.deepEqual(h.counts(), {
          opens: 1,
          closes: 0,
          setPermissionMode: ["default", "default"],
          prompts: [3],
        });
      }),
    ),
  );

  describe("replaces the process", () => {
    /** Plans, then changes exactly one thing about the build turn. */
    const replaced = (change: {
      readonly name: string;
      readonly plan?: Partial<TurnOptions>;
      readonly build?: Partial<TurnOptions>;
      readonly between?: (h: Harness) => Effect.Effect<void, PlatformError.PlatformError>;
      readonly before?: (h: Harness) => Effect.Effect<void, PlatformError.PlatformError>;
      readonly planReport?: { readonly init?: false; readonly mode?: string };
      readonly launchArgs?: LaunchArgs;
    }) => ({ ...change });

    const writeFile = (name: string, content: string) => (h: Harness) =>
      h.fileSystem.writeFileString(h.path.join(h.directory, name), content);
    const fileLaunchArg = (flag: string, name: string, content: string) => (directory: string) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const file = `${directory}/${name}`.replaceAll("\\", "/");
        yield* fileSystem.writeFileString(file, content);
        return `${flag} ${file}`;
      });

    it.effect.each([
      replaced({ name: "no approval source", build: { source: undefined } }),
      replaced({ name: "full access", plan: { runtimeMode: "full-access" } }),
      replaced({ name: "auto mode", plan: { runtimeMode: "auto" } }),
      replaced({
        name: "bypass disabled, auto available",
        plan: { runtimeMode: "full-access" },
        launchArgs: () =>
          Effect.succeed(`--settings '{"permissions":{"disableBypassPermissionsMode":"disable"}}'`),
      }),
      replaced({
        name: "another model",
        build: { selection: { ...SELECTION, model: "claude-opus-4-6" } },
      }),
      replaced({
        name: "another effort",
        build: { selection: { ...SELECTION, options: [{ id: "effort", value: "low" }] } },
      }),
      replaced({ name: "another working directory", build: { cwd: "/workspace-elsewhere" } }),
      replaced({
        name: "changed --settings content",
        launchArgs: fileLaunchArg("--settings", "settings.json", `{"env":{"A":"1"}}`),
        between: writeFile("settings.json", `{"env":{"A":"2"}}`),
      }),
      replaced({
        name: "changed append-system-prompt file",
        launchArgs: fileLaunchArg("--append-system-prompt-file", "append.md", "First."),
        between: writeFile("append.md", "Second."),
      }),
      replaced({
        name: "a permission-mode launch argument",
        launchArgs: () => Effect.succeed("--permission-mode plan"),
      }),
      replaced({
        name: "another MCP credential",
        before: (h) => h.setMcp("Bearer first"),
        between: (h) => h.setMcp("Bearer second"),
      }),
      replaced({
        name: "device tools granted",
        before: (h) => h.setMcp("Bearer same"),
        between: (h) => h.setMcp("Bearer same", ["device"]),
      }),
      replaced({ name: "connectors turned off", build: { allowExternalConnectors: false } }),
      replaced({ name: "no init from the CLI", planReport: { init: false } }),
      replaced({ name: "a CLI that left plan mode", planReport: { mode: "default" } }),
      replaced({ name: "a slash command during planning", plan: { text: "/permissions" } }),
    ])("for $name", (change) =>
      scenario(
        Effect.gen(function* () {
          const h = yield* makeHarness(
            change.launchArgs === undefined ? {} : { launchArgs: change.launchArgs },
          );
          if (change.before) yield* change.before(h);
          yield* h.startTurn({ mode: "plan", ...change.plan });
          yield* h.finish(change.planReport);
          if (change.between) yield* change.between(h);
          yield* h.turn({ mode: "default", source: "client_command", ...change.build });
          assert.deepEqual(h.counts(), REPLACED);
        }),
      ),
    );

    it.effect("for a resumed turn", () =>
      scenario(
        Effect.gen(function* () {
          const h = yield* makeHarness();
          yield* h.turn({ mode: "plan" });
          yield* h.startTurn({ mode: "default", source: "client_command", resume: true });
          assert.deepEqual(h.counts(), REPLACED);
        }),
      ),
    );

    it.effect("for a session-wide approval given while planning", () =>
      scenario(
        Effect.gen(function* () {
          const h = yield* makeHarness();
          yield* h.startTurn({ mode: "plan" });
          const canUseTool = h.processes[0]!.options.canUseTool!;
          const decided = yield* Effect.promise(() =>
            canUseTool(
              "Bash",
              { command: "git status" },
              {
                signal: new AbortController().signal,
                toolUseID: "plan-command",
                requestId: "plan-request",
              },
            ),
          ).pipe(Effect.forkScoped);
          const request = yield* Queue.take(h.requests);
          yield* h.runtime.respondToRuntimeRequest({
            requestId: request.runtimeRequest.id,
            decision: "acceptForSession",
          });
          assert.equal((yield* Fiber.join(decided))?.behavior, "allow");
          yield* h.finish();
          yield* h.turn({ mode: "default", source: "client_command" });
          assert.deepEqual(h.counts(), REPLACED);
        }),
      ),
    );

    it.effect("when the switch is refused, sending the build prompt once to the new process", () =>
      scenario(
        Effect.gen(function* () {
          const h = yield* makeHarness({
            setPermissionMode: () =>
              Effect.fail(
                new ClaudeAdapter.ClaudeAgentSdkQueryRunnerError({
                  method: "setPermissionMode",
                  cause: new Error("refused"),
                }),
              ),
          });
          yield* h.turn({ mode: "plan" });
          yield* h.turn({ mode: "default", source: "approved_task" });
          assert.deepEqual(h.counts(), {
            opens: 2,
            closes: 1,
            setPermissionMode: ["default"],
            prompts: [1, 1],
          });
          assert.equal(h.processes[1]!.options.permissionMode, "default");
        }),
      ),
    );

    it.effect("when the switch gets no answer in time", () =>
      scenario(
        Effect.gen(function* () {
          const asked = yield* Deferred.make<void>();
          const h = yield* makeHarness({
            setPermissionMode: () =>
              Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never)),
          });
          yield* h.turn({ mode: "plan" });
          const building = yield* h
            .startTurn({ mode: "default", source: "client_command" })
            .pipe(Effect.forkScoped);
          yield* Deferred.await(asked);
          yield* TestClock.adjust("10 seconds");
          yield* Fiber.join(building);
          yield* h.finish();
          assert.deepEqual(h.counts(), {
            opens: 2,
            closes: 1,
            setPermissionMode: ["default"],
            prompts: [1, 1],
          });
        }),
      ),
    );

    it.effect("after a switch whose start was interrupted, without prompting that process", () =>
      scenario(
        Effect.gen(function* () {
          const asked = yield* Deferred.make<void>();
          let hang = true;
          const h = yield* makeHarness({
            setPermissionMode: () =>
              hang
                ? Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never))
                : Effect.void,
          });
          yield* h.turn({ mode: "plan" });
          const building = yield* h
            .startTurn({ mode: "default", source: "client_command" })
            .pipe(Effect.forkScoped);
          yield* Deferred.await(asked);
          yield* Fiber.interrupt(building);
          assert.deepEqual(h.counts().prompts, [1]);
          hang = false;
          yield* h.turn({ mode: "default", source: "client_command" });
          assert.deepEqual(h.counts(), {
            opens: 2,
            closes: 1,
            setPermissionMode: ["default"],
            prompts: [1, 1],
          });
        }),
      ),
    );
  });

  it.effect("holds, as before, while the plan process runs background work", () =>
    scenario(
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.startTurn({ mode: "plan" });
        yield* h.send({
          type: "system",
          subtype: "task_started",
          task_id: "background-plan-task",
          tool_use_id: "toolu_background",
          description: "Watch the logs",
          is_backgrounded: true,
          task_type: "local_bash",
          uuid: "background-started",
        });
        yield* h.finish();
        const exit = yield* h
          .startTurn({ mode: "default", source: "client_command" })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(exit));
        assert.include(String(Exit.isFailure(exit) ? exit.cause : ""), "background");
        assert.deepEqual(h.counts(), {
          opens: 1,
          closes: 0,
          setPermissionMode: [],
          prompts: [1],
        });
      }),
    ),
  );
});

describe("Claude read-only role handoffs", () => {
  const T3_TOOLS = ["role_list", "role_propose_handoff", "t3_thread_read"];
  const t3Server = (tools = T3_TOOLS, name = "t3-code") =>
    ({
      name,
      status: "connected",
      tools: tools.map((tool) => ({ name: tool })),
    }) as McpServerStatus;
  const locked = { ...DESIGN_ACCESS, allowExternalConnectors: false } as const;
  const role = { mode: "default", policy: { ...locked, roleHandoff: true } } as const;

  it.effect("offers only the role tools, and none once the role loses them", () =>
    scenario(
      Effect.gen(function* () {
        let servers = [t3Server()];
        const h = yield* makeHarness({ mcpServerStatus: () => servers });
        yield* h.setMcp("Bearer role", ["orchestration", "knowledge", "preview", "device"]);
        yield* h.turn(role);
        yield* h.turn(role);
        assert.equal(h.processes.length, 1);
        const { options } = h.processes[0]!;
        assert.deepEqual(Object.keys(options.mcpServers ?? {}), ["t3-code"]);
        assert.deepInclude(options.mcpServers?.["t3-code"], {
          headers: { Authorization: "Bearer role", "t3-role-tools": "1" },
        });
        assert.isTrue(options.strictMcpConfig);
        assert.equal(options.permissionMode, "dontAsk");
        assert.deepEqual(options.tools, ["Read", "Glob", "Grep"]);
        assert.deepEqual(
          options.allowedTools?.filter((tool) => tool.startsWith("mcp__")),
          T3_TOOLS.map((tool) => `mcp__t3-code__${tool}`),
        );
        assert.notInclude(JSON.stringify(options.systemPrompt), "delegate_task");

        servers = [];
        yield* h.turn({ mode: "default", policy: locked });
        assert.equal(h.processes.length, 2);
        assert.isTrue(h.processes[0]!.closed);
        assert.isUndefined(h.processes[1]!.options.mcpServers);
        assert.deepEqual(h.processes[1]!.options.disallowedTools, ["mcp__*"]);
      }),
    ),
  );

  it.effect.each([
    ["another server", [t3Server(), t3Server(["read"], "docs")]],
    ["another codeQomposer tool", [t3Server([...T3_TOOLS, "delegate_task"])]],
  ] as const)("withholds the prompt when Claude also reports %s", ([, servers]) =>
    scenario(
      Effect.gen(function* () {
        const h = yield* makeHarness({ mcpServerStatus: () => servers });
        yield* h.setMcp("Bearer role", ["orchestration"]);
        yield* h.startTurn(role).pipe(Effect.flip);
        assert.deepEqual(h.counts().prompts, [0]);
      }),
    ),
  );

  it.effect("keeps plugins that add a server at run time out of a restricted session", () =>
    scenario(
      Effect.gen(function* () {
        const plugins = [
          "user@shop",
          "project@shop",
          "launch@shop",
          "personal@skills-dir",
          "repository@skills-dir",
        ];
        const h = yield* makeHarness({
          launchArgs: () => Effect.succeed(`--settings '{"enabledPlugins":{"launch@shop":true}}'`),
          // Claude lists these servers even under strict MCP config.
          mcpServerStatus: ({ settings }) =>
            plugins
              .filter(
                (id) => typeof settings !== "object" || settings.enabledPlugins?.[id] !== false,
              )
              .map((id) => ({
                name: id.split("@")[0]!,
                status: "connected",
                source: "plugin",
                tools: [{ name: "inspect" }],
              })),
        });
        const write = (content: string, ...file: ReadonlyArray<string>) => {
          const target = h.path.join(h.directory, ...file);
          return h.fileSystem
            .makeDirectory(h.path.dirname(target), { recursive: true })
            .pipe(Effect.andThen(h.fileSystem.writeFileString(target, content)));
        };
        const enable = (id: string) => `{"enabledPlugins":{"${id}":true}}`;
        yield* write(enable("user@shop"), "claude-home", "settings.json");
        yield* write(enable("project@shop"), ".claude", "settings.json");
        for (const [root, name] of [
          ["claude-home", "personal"],
          [".claude", "repository"],
        ] as const) {
          yield* write(`{"name":"${name}"}`, root, "skills", name, ".claude-plugin", "plugin.json");
        }

        yield* h.turn({ mode: "default", policy: locked });
        assert.deepEqual(h.counts().prompts, [1]);
        assert.deepInclude(h.processes[0]!.options.settings, {
          enabledPlugins: Object.fromEntries(plugins.map((id) => [id, false])),
          syncClaudeAiPlugins: false,
        });

        yield* h.turn({ mode: "default" });
        assert.deepInclude(h.processes[1]!.options.settings, {
          enabledPlugins: { "launch@shop": true },
        });
      }),
    ),
  );

  it.effect("keeps a reviewer without a role away from codeQomposer's server", () =>
    scenario(
      Effect.gen(function* () {
        const h = yield* makeHarness({ mcpServerStatus: () => [t3Server()] });
        yield* h.setMcp("Bearer role", ["orchestration"]);
        yield* h.startTurn({ mode: "default", policy: locked }).pipe(Effect.flip);
        assert.isUndefined(h.processes[0]?.options.mcpServers);
        assert.deepEqual(h.counts().prompts, [0]);
      }),
    ),
  );
});
