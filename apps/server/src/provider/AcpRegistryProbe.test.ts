// oxlint-disable effecttsgo/node-builtin-import -- resolves fixture agent script paths from import.meta.url at module load
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { ProviderInstanceId } from "@t3tools/contracts";
import { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Schema from "effect/Schema";
import * as EffectAcpErrors from "effect-acp/errors";

import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  acpRegistryProbeFailure,
  acpRegistryProbeResult,
  listAcpRegistrySessions,
  logoutAcpRegistry,
  makeAcpRegistryTextGeneration,
  normalizeAcpRegistryAuthMethods,
  normalizeAcpRegistryCommands,
  probeAcpRegistryConfiguration,
} from "@t3tools/provider-acp-registry/testing";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";

const instanceId = ProviderInstanceId.make("acpRegistry_codex");
const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const mockAgentPath = NodePath.join(__dirname, "../../scripts/acp-mock-agent.ts");
const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
const localMockSettings = decodeSettings({
  source: "local",
  commandPath: process.execPath,
  commandArgs: [mockAgentPath],
});
const layerCatalog = AcpRegistrySupport.layerFromHost.pipe(
  Layer.provide(TestProviderHost.layer()),
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(NodeCrypto.layer),
);

describe("ACP Registry probe", () => {
  it("returns advertised auth methods and de-duplicated models", () => {
    const result = acpRegistryProbeResult(instanceId, {
      sessionId: "probe-session",
      initializeResult: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          auth: { logout: {} },
          sessionCapabilities: { list: {}, resume: {} },
        },
        authMethods: [
          { id: "chatgpt", name: "ChatGPT" },
          {
            id: "api-key",
            name: "API key",
            type: "env_var",
            vars: [{ name: "OPENAI_API_KEY", label: "OpenAI API key" }],
          },
          { id: "login", name: "Terminal login", type: "terminal" },
        ],
      },
      sessionSetupResult: {
        sessionId: "probe-session",
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: "gpt-5.4",
            options: [
              { value: "gpt-5.4", name: "GPT-5.4" },
              { value: "gpt-5.4", name: "Duplicate" },
            ],
          },
          {
            id: "effort",
            name: "Effort",
            category: "thought_level",
            type: "select",
            currentValue: "high",
            options: [{ value: "high", name: "High" }],
          },
          {
            id: "mode",
            name: "Mode",
            category: "mode",
            type: "select",
            currentValue: "ask",
            options: [{ value: "ask", name: "Ask" }],
          },
        ],
      },
      modelConfigId: "model",
    } satisfies AcpSessionRuntime.AcpSessionRuntimeStartResult);

    expect(result).toEqual({
      instanceId,
      ready: true,
      icon: null,
      authMethods: [
        { id: "chatgpt", name: "ChatGPT", description: null, type: "agent" },
        {
          id: "api-key",
          name: "API key",
          description: null,
          type: "env_var",
          envVarNames: ["OPENAI_API_KEY"],
        },
        { id: "login", name: "Terminal login", description: null, type: "terminal" },
      ],
      models: [{ id: "gpt-5.4", name: "GPT-5.4", description: null }],
      currentModelId: "gpt-5.4",
      configOptions: [
        {
          id: "effort",
          label: "Effort",
          type: "select",
          options: [{ id: "high", label: "High" }],
          currentValue: "high",
          role: "reasoning",
        },
        {
          id: "mode",
          label: "Mode",
          type: "select",
          options: [{ id: "ask", label: "Ask" }],
          currentValue: "ask",
          role: "mode",
        },
      ],
      modelOptionIds: ["effort"],
      sessionManagement: {
        canList: true,
        canLoad: true,
        canResume: true,
        canLogout: true,
        canDelete: false,
        canConfigureProviders: false,
      },
    });
  });

  it("composes runnable terminal auth commands from the resolved spawn recipe", () => {
    const methods = normalizeAcpRegistryAuthMethods(
      [
        {
          id: "login",
          name: "Terminal login",
          type: "terminal",
          args: ["auth", "log in"],
          env: { FORCE_TTY: "1" },
        },
      ],
      { command: "/opt/agents/devin", args: ["--acp"] },
    );

    expect(methods).toEqual([
      {
        id: "login",
        name: "Terminal login",
        description: null,
        type: "terminal",
        command: "FORCE_TTY=1 /opt/agents/devin --acp auth 'log in'",
      },
    ]);
  });

  it("preserves grouped model values and advertises reasoning choices", () => {
    const codexModel = '["codex","gpt-6.1-sol"]';
    const goModel = '["opencode-go","deepseek-v4.1-flash"]';
    const result = acpRegistryProbeResult(instanceId, {
      sessionId: "probe-session",
      initializeResult: { protocolVersion: 1 },
      sessionSetupResult: {
        sessionId: "probe-session",
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: goModel,
            options: [
              {
                groupId: "codex",
                name: "Codex",
                options: [{ value: codexModel, name: "GPT-6.1 Sol" }],
              },
              {
                groupId: "opencode-go",
                name: "OpenCode Go",
                options: [{ value: goModel, name: "DeepSeek V4.1 Flash" }],
              },
            ],
          },
          {
            id: "reasoning",
            name: "Reasoning",
            category: "thought_level",
            type: "select",
            currentValue: "high",
            options: [
              {
                groupId: "effort",
                name: "Effort",
                options: [
                  { value: "medium", name: "Medium" },
                  { value: "high", name: "High" },
                ],
              },
            ],
          },
        ],
      },
      modelConfigId: "model",
    } satisfies AcpSessionRuntime.AcpSessionRuntimeStartResult);

    expect(result.models).toEqual([
      { id: codexModel, name: "GPT-6.1 Sol", description: null },
      { id: goModel, name: "DeepSeek V4.1 Flash", description: null },
    ]);
    expect(result.currentModelId).toBe(goModel);
    expect(result.configOptions).toEqual([
      {
        id: "reasoning",
        label: "Reasoning",
        type: "select",
        currentValue: "high",
        options: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
        ],
        role: "reasoning",
      },
    ]);
  });

  it("keeps every model a large catalog advertises", () => {
    const options = Array.from({ length: 435 }, (_, index) => ({
      value: `kilo/model-${index}`,
      name: `Model ${index}`,
    }));
    const result = acpRegistryProbeResult(instanceId, {
      sessionId: "probe-session",
      initializeResult: { protocolVersion: 1 },
      sessionSetupResult: {
        sessionId: "probe-session",
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: "kilo/model-0",
            options,
          },
        ],
      },
      modelConfigId: "model",
    } satisfies AcpSessionRuntime.AcpSessionRuntimeStartResult);

    expect(result.models.map((model) => model.id)).toEqual(options.map((option) => option.value));
  });

  it("routes dollar-prefixed and Devin skill-category ACP commands to the provider skill menu", () => {
    expect(
      normalizeAcpRegistryCommands([
        { name: "$workspace-skill", description: "Run the workspace skill" },
        { name: "$WORKSPACE-SKILL", description: "duplicate" },
        { name: "$", description: "empty" },
        { name: "review", description: "Review changes" },
        {
          name: "full-send",
          description: "Ship it",
          _meta: { "cognition.ai/icon": "zap", "cognition.ai/category": "Skills" },
        },
        {
          name: "plan",
          description: "Plan first",
          input: { type: "text", hint: "[prompt]" },
          _meta: { "cognition.ai/icon": "file-text", "cognition.ai/category": "Session" },
        },
      ]),
    ).toEqual({
      slashCommands: [
        { name: "review", description: "Review changes" },
        { name: "plan", description: "Plan first", input: { hint: "[prompt]" } },
      ],
      skills: [
        {
          name: "workspace-skill",
          description: "Run the workspace skill",
          path: "acp://skill/workspace-skill",
          scope: "agent",
          enabled: true,
        },
        {
          name: "full-send",
          description: "Ship it",
          path: "acp://skill/full-send",
          scope: "agent",
          enabled: true,
        },
      ],
    });
  });

  it.effect("preserves edge whitespace in native session directory paths", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "acp-session-path-" });
      const cwd = NodePath.join(directory, "project ");
      yield* fs.makeDirectory(cwd);
      const input = {
        instanceId,
        settings: localMockSettings,
        cwd,
        environment: {
          ...process.env,
          T3_ACP_SESSION_LIFECYCLE: "1",
          T3_ACP_AUTH_METHOD_ID: "mock-login",
          T3_ACP_LIST_ADDITIONAL_DIRECTORY: "/tmp/extra ",
        },
      };
      const listed = yield* listAcpRegistrySessions(input);
      expect(listed).toMatchObject({
        canLoad: true,
        canResume: true,
        nextCursor: null,
        sessions: [
          {
            sessionId: "mock-session-1",
            cwd,
            additionalDirectories: ["/tmp/extra "],
            importedThreadId: null,
          },
        ],
      });
      yield* logoutAcpRegistry(input);
    }).pipe(Effect.provide(layerCatalog)),
  );

  it.live(
    "deletes its health-probe session when deletion is advertised even if deletion fails",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "acp-probe-delete-" });
        const requestLogPath = NodePath.join(directory, "requests.ndjson");

        const result = yield* probeAcpRegistryConfiguration({
          instanceId,
          settings: localMockSettings,
          cwd: process.cwd(),
          environment: {
            ...process.env,
            T3_ACP_V2_MANAGEMENT: "1",
            T3_ACP_REQUEST_LOG_PATH: requestLogPath,
            T3_ACP_FAIL_DELETE_SESSION: "1",
          },
        });
        expect(result.probe.ready).toBe(true);
        expect(result.probe.sessionManagement.canDelete).toBe(true);

        const requests = (yield* fs.readFileString(requestLogPath))
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => JSON.parse(line));
        expect(requests.filter((request) => request.method === "session/delete")).toEqual([
          expect.objectContaining({ params: { sessionId: "mock-session-1" } }),
        ]);
      }).pipe(Effect.scoped, Effect.provide(layerCatalog)),
  );

  it.live.each([
    { model: "default", env: {}, options: [], writes: [] },
    { model: "composer-2", env: {}, options: [], writes: [["model", "composer-2"]] },
    {
      model: "gemini-test-high",
      env: { T3_ACP_ANTIGRAVITY: "1", T3_ACP_ANTIGRAVITY_THOUGHT_LEVEL: "1" },
      // A saved level is sent; a saved mode never loosens a hidden session.
      options: [
        { id: "thought_level", value: "low" },
        { id: "mode", value: "yolo" },
      ],
      writes: [
        ["model", "gemini-test-high"],
        ["thought_level", "low"],
      ],
    },
  ])("generates text and deletes its session with $model", ({ model, env, options, writes }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "acp-title-" });
      const requestLogPath = NodePath.join(directory, "requests.ndjson");
      const textGeneration = yield* makeAcpRegistryTextGeneration({
        instanceId,
        settings: localMockSettings,
        environment: {
          ...process.env,
          T3_ACP_SESSION_LIFECYCLE: "1",
          T3_ACP_V2_MANAGEMENT: "1",
          T3_ACP_REQUEST_LOG_PATH: requestLogPath,
          T3_ACP_PROMPT_RESPONSE_TEXT: '{"title":"Migrate Sessions to Postgres"}',
          ...env,
        },
      });

      const result = yield* textGeneration.generateThreadTitle({
        cwd: process.cwd(),
        message: "Move session storage from Redis to Postgres",
        modelSelection: { instanceId, model, options },
      });

      expect(result.title).toBe("Migrate Sessions to Postgres");
      const brokenTextGeneration = yield* makeAcpRegistryTextGeneration({
        instanceId,
        settings: decodeSettings({ source: "local", commandPath: "/nonexistent/acp-mock-agent" }),
        environment: process.env,
      });
      const failure = yield* brokenTextGeneration
        .generateThreadTitle({
          cwd: process.cwd(),
          message: "Generate a title",
          modelSelection: { instanceId, model: "default" },
        })
        .pipe(Effect.result);
      expect(failure).toMatchObject({
        _tag: "Failure",
        failure: { detail: "The ACP text generation request failed." },
      });
      const requests = (yield* fs.readFileString(requestLogPath))
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line));
      expect(
        requests
          .filter((request) => request.method === "session/set_config_option")
          .map((request) => [request.params.configId, request.params.value]),
      ).toEqual(writes);
      expect(requests.filter((request) => request.method === "session/set_model")).toHaveLength(0);
      expect(requests.filter((request) => request.method === "session/delete")).toEqual([
        expect.objectContaining({ params: { sessionId: "mock-session-1" } }),
      ]);
    }).pipe(Effect.scoped, Effect.provide(layerCatalog)),
  );

  it.live("times only the agent's answer, not its startup, against a response timeout", () =>
    Effect.gen(function* () {
      const generateBranchName = (env: Record<string, string>) =>
        makeAcpRegistryTextGeneration({
          instanceId,
          settings: localMockSettings,
          environment: {
            ...process.env,
            T3_ACP_SESSION_LIFECYCLE: "1",
            T3_ACP_V2_MANAGEMENT: "1",
            T3_ACP_PROMPT_RESPONSE_TEXT: '{"branch":"add-contributing-guide"}',
            ...env,
          },
        }).pipe(
          Effect.flatMap((textGeneration) =>
            textGeneration.generateBranchName({
              cwd: process.cwd(),
              message: "Add a CONTRIBUTING.md that explains how to run the tests",
              modelSelection: { instanceId, model: "default" },
              responseTimeout: "300 millis",
            }),
          ),
        );

      const slowStartup = yield* generateBranchName({ T3_ACP_INITIALIZE_DELAY_MS: "500" });
      expect(slowStartup.branch).toBe("add-contributing-guide");

      const slowAnswer = yield* generateBranchName({ T3_ACP_HANG_PROMPT_FOREVER: "1" }).pipe(
        Effect.result,
      );
      expect(slowAnswer).toMatchObject({
        _tag: "Failure",
        failure: { detail: "Timed out after 300 millis." },
      });
    }).pipe(Effect.scoped, Effect.provide(layerCatalog)),
  );

  it("distinguishes authentication failures from generic probe failures", () => {
    const cause = new EffectAcpErrors.AcpRequestError({
      code: -32000,
      errorMessage: "login required",
    });
    const authFailure = acpRegistryProbeFailure(cause, {
      agentName: "Grok",
      authMethods: normalizeAcpRegistryAuthMethods([
        { id: "grok-login", name: "Log in with Grok" },
      ]),
    });
    expect(authFailure.reason).toBe("authentication_failed");
    expect(authFailure.message).toBe("Grok is not signed in. login required");
    expect(authFailure.cause).toBe(cause);
    expect(authFailure.authMethods).toEqual([
      {
        id: "grok-login",
        name: "Log in with Grok",
        description: null,
        type: "agent",
      },
    ]);
    expect(
      acpRegistryProbeFailure(
        new EffectAcpErrors.AcpTransportError({
          detail: "Authentication required",
          cause: "credentials missing",
        }),
      ).reason,
    ).toBe("authentication_failed");
    const genericCause = new EffectAcpErrors.AcpTransportError({
      detail: "connection closed",
      cause: "closed",
    });
    const genericFailure = acpRegistryProbeFailure(genericCause);
    expect(genericFailure.reason).toBe("probe_failed");
    expect(genericFailure.message).toBe(
      "The agent could not start. The connection to the agent closed before it answered.",
    );
    expect(genericFailure.cause).toBe(genericCause);
    expect(
      acpRegistryProbeFailure(
        new EffectAcpErrors.AcpTransportError({
          detail: "Failed while logging request",
          cause: "logging failed",
        }),
      ).reason,
    ).toBe("probe_failed");
  });

  const copilotTokenFailure =
    "Failed to start ACP server: Error: the Copilot SDK reported a failure: RPC error -32603: Request acp.serve failed with message: Request managedSettings.resolve failed with message: GitHub credential authority error: GitHub CLI could not provide a token for the selected account (-32603)\n";

  // Captured from Node 26 with --stack-trace-limit=3; only the agent's folder is renamed.
  const crashes = {
    portInUse: String.raw`node:events:505
    throw er; // Unhandled 'error' event
    ^

Error: listen EADDRINUSE: address already in use :::50856
    at Server.setupListenHandle [as _listen2] (node:net:2390:16)
    at listenInCluster (node:net:2499:12)
    at Server.listen (node:net:2624:7)
Emitted 'error' event on Server instance at:
    at emitErrorNT (node:net:2478:8)
    at process.processTicksAndRejections (node:internal/process/task_queues:90:21) {
  code: 'EADDRINUSE',
  errno: -4091,
  syscall: 'listen',
  address: '::',
  port: 50856
}

Node.js v26.13.1
`,
    missingSettings: String.raw`node:fs:624
    return binding.readFileUtf8(path, stringToFlags(options.flag));
                   ^

Error: ENOENT: no such file or directory, open 'C:\agent\login\settings.json'
    at Object.readFileSync (node:fs:624:20)
    at Object.<anonymous> (C:\agent\config.cjs:1:20)
    at Module._compile (node:internal/modules/cjs/loader:1968:14) {
  errno: -4058,
  code: 'ENOENT',
  syscall: 'open',
  path: 'C:\\agent\\login\\settings.json'
}

Node.js v26.13.1
`,
    missingFile: String.raw`node:internal/modules/cjs/loader:1607
  throw err;
  ^

Error: Cannot find module './dist/login.js'
Require stack:
- C:\agent\missing.cjs
    at Module._resolveFilename (node:internal/modules/cjs/loader:1603:15)
    at wrapResolveFilename (node:internal/modules/cjs/loader:1145:27)
    at defaultResolveImplForCJSLoading (node:internal/modules/cjs/loader:1169:10) {
  code: 'MODULE_NOT_FOUND',
  requireStack: [
    'C:\\agent\\missing.cjs'
  ]
}

Node.js v26.13.1
`,
    missingPackage: String.raw`node:internal/modules/package_json_reader:343
  throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null);
        ^

Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@aws-sdk/credential-provider-node' imported from C:\agent\missingpkg.mjs
    at Object.getPackageJSONURL (node:internal/modules/package_json_reader:343:9)
    at packageResolve (node:internal/modules/esm/resolve:751:25)
    at moduleResolve (node:internal/modules/esm/resolve:840:18) {
  code: 'ERR_MODULE_NOT_FOUND'
}

Node.js v26.13.1
`,
    unreachable: String.raw`node:internal/modules/run_main:111
    triggerUncaughtException(
    ^

[TypeError: fetch failed] {
  [cause]: Error: bad port
      at makeNetworkError (node:internal/deps/undici/undici:13157:35)
      at mainFetch (node:internal/deps/undici/undici:14549:22)
      at fetching (node:internal/deps/undici/undici:14536:7)
}

Node.js v26.13.1
`,
    signedOut: String.raw`file:///C:/agent/notsigned.mjs:1
const error = new Error("Not logged in. Run 'agent login' first.");
              ^

Error: Not logged in. Run 'agent login' first.
    at file:///C:/agent/notsigned.mjs:1:15
    at ModuleJob.run (node:internal/modules/esm/module_job:569:25)
    at async node:internal/modules/esm/loader:650:26 {
  code: 'E_AUTH'
}

Node.js v26.13.1
`,
    portsInUse: String.raw`No free port: [
  Error: listen EADDRINUSE: address already in use :::50856
      at Server.setupListenHandle [as _listen2] (node:net:2390:16)
      at listenInCluster (node:net:2499:12)
      at Server.listen (node:net:2624:7) {
    code: 'EADDRINUSE',
    errno: -4091,
    syscall: 'listen',
    address: '::',
    port: 50856
  },
  Error: listen EADDRINUSE: address already in use :::50857
      at Server.setupListenHandle [as _listen2] (node:net:2390:16)
      at listenInCluster (node:net:2499:12)
      at Server.listen (node:net:2624:7) {
    code: 'EADDRINUSE',
    errno: -4091,
    syscall: 'listen',
    address: '::',
    port: 50857
  }
]
`,
  };
  // A one-line bundle fills the kept output, which cuts off the file name printed above it.
  const bundled = `function(login){return authenticate(login)};${"x".repeat(600)}
${" ".repeat(80)}^

Error: port is taken
    at Object.<anonymous> (C:\\agent\\bundle.cjs:1:80)

Node.js v26.13.1
`;
  const traceback = `Traceback (most recent call last):
  File "/opt/agent/login.py", line 3, in login
    authenticate(settings["port"])
                 ~~~~~~~~^^^^^^^^
KeyError: 'port'
`;
  const exited = (stderr: string) => new EffectAcpErrors.AcpProcessExitedError({ code: 1, stderr });
  const refused = (data: unknown) =>
    new EffectAcpErrors.AcpRequestError({ code: -32603, errorMessage: "Internal error", data });

  it.each([
    [
      "names the GitHub CLI command when Copilot finds no token under its account",
      exited(copilotTokenFailure),
      "authentication_failed",
      "The agent is not signed in. Copilot uses the GitHub CLI's sign-in, but the GitHub CLI has no sign-in saved for the account Copilot asked for. This happens after a GitHub username change. Run `gh auth login` on the computer that runs Copilot, then try again.",
    ],
    [
      "keeps only the innermost reason of nested request errors",
      exited(
        copilotTokenFailure.replace(
          "GitHub CLI could not provide a token",
          "The token was refused",
        ),
      ),
      "authentication_failed",
      "The agent is not signed in. The agent stopped with exit code 1. GitHub credential authority error: The token was refused for the selected account",
    ],
    [
      "does not read a sign-in problem into start-up notices and stack frames",
      exited(`Loaded cached credentials.\n${crashes.portInUse}`),
      "probe_failed",
      "The agent could not start. The agent stopped with exit code 1. Error: listen EADDRINUSE: address already in use :::50856",
    ],
    [
      "does not read a sign-in problem into the folder of a file",
      exited(crashes.missingSettings),
      "probe_failed",
      String.raw`The agent could not start. The agent stopped with exit code 1. Error: ENOENT: no such file or directory, open 'C:\agent\login\settings.json'`,
    ],
    [
      "calls a missing file an incomplete installation",
      exited(crashes.missingFile),
      "probe_failed",
      "The agent could not start. The agent stopped with exit code 1. Its installation is incomplete. Reinstall it, then try again. Error: Cannot find module './dist/login.js'",
    ],
    [
      "calls a missing package an incomplete installation",
      exited(crashes.missingPackage),
      "probe_failed",
      String.raw`The agent could not start. The agent stopped with exit code 1. Its installation is incomplete. Reinstall it, then try again. Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@aws-sdk/credential-provider-node' imported from C:\agent\missingpkg.mjs`,
    ],
    [
      "keeps the cause of a failed request",
      exited(crashes.unreachable),
      "probe_failed",
      "The agent could not start. The agent stopped with exit code 1. TypeError: fetch failed caused by Error: bad port",
    ],
    [
      "keeps what an agent logs under a tag",
      exited(
        "[agent] {\n  error: 'Not logged in. Run agent login first.',\n  hint: 'see docs'\n}\n",
      ),
      "authentication_failed",
      "The agent is not signed in. The agent stopped with exit code 1. [agent] { error: 'Not logged in. Run agent login first.', hint: 'see docs' }",
    ],
    [
      "keeps an error and the last of a long list of causes",
      exited(
        "Error: Failed to start agent\n\nCaused by:\n    0: Could not create session\n    1: error sending request\n    2: client error (Connect)\n    3: dns error: No such host is known.\n",
      ),
      "probe_failed",
      "The agent could not start. The agent stopped with exit code 1. Error: Failed to start agent … 0: Could not create session 1: error sending request 2: client error (Connect) 3: dns error: No such host is known.",
    ],
    [
      "keeps the first of several errors printed as a list",
      exited(crashes.portsInUse),
      "probe_failed",
      "The agent could not start. The agent stopped with exit code 1. No free port: [ Error: listen EADDRINUSE: address already in use :::50856",
    ],
    [
      "keeps what an agent prints after an error's properties",
      exited(
        crashes.missingSettings
          .slice(crashes.missingSettings.indexOf("Error: ENOENT"))
          .replace("\n}\n", "\n} Run setup first.\n"),
      ),
      "probe_failed",
      String.raw`The agent could not start. The agent stopped with exit code 1. Error: ENOENT: no such file or directory, open 'C:\agent\login\settings.json' Run setup first.`,
    ],
    [
      "does not read a sign-in problem into the code of a bundled agent",
      exited(bundled),
      "probe_failed",
      "The agent could not start. The agent stopped with exit code 1. Error: port is taken",
    ],
    [
      "does not read a sign-in problem into a Python traceback",
      exited(traceback),
      "probe_failed",
      "The agent could not start. The agent stopped with exit code 1. KeyError: 'port'",
    ],
    [
      "still recognizes a crash over a missing sign-in",
      exited(crashes.signedOut),
      "authentication_failed",
      "The agent is not signed in. The agent stopped with exit code 1. Error: Not logged in. Run 'agent login' first.",
    ],
    [
      "does not call a missing program signed out because of its path",
      new EffectAcpErrors.AcpSpawnError({ command: "/opt/login/agent", cause: "missing" }),
      "probe_failed",
      'The agent could not start. The command "agent" could not be started.',
    ],
    [
      "gives the reason an agent puts behind a generic refusal",
      refused({ details: "Your account is not eligible for this model." }),
      "probe_failed",
      "The agent could not start a session. Your account is not eligible for this model.",
    ],
    [
      "calls a missing file behind a generic refusal an incomplete installation",
      refused({
        details: "Cannot find module './dist/login.js'\nRequire stack:\n- /opt/agent/index.js",
      }),
      "probe_failed",
      "The agent could not start a session. Its installation is incomplete. Reinstall it, then try again. Cannot find module './dist/login.js'",
    ],
    [
      "does not read a sign-in problem into the stack frames behind a generic refusal",
      refused({
        details: "TypeError: x is not a function\n    at login (/opt/agent/login.js:1:2)",
      }),
      "probe_failed",
      "The agent could not start a session. TypeError: x is not a function",
    ],
    [
      "recognizes a missing sign-in behind a generic refusal",
      refused("Please log in again."),
      "authentication_failed",
      "The agent is not signed in. Please log in again.",
    ],
  ])("%s", (_name, error, reason, message) => {
    const failure = acpRegistryProbeFailure(error);
    expect({ reason: failure.reason, message: failure.message }).toEqual({ reason, message });
  });
});
