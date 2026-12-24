import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  ClaudeSettings,
  ProviderInstanceId,
  TextGenerationError,
  DEFAULT_SPEECH_POST_PROCESSING_PROMPT,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelSelection } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import {
  SYNTHETIC_CLAUDE_CAPABLE_MODEL,
  SYNTHETIC_CLAUDE_MODEL_CATALOG,
  SYNTHETIC_CLAUDE_STANDARD_MODEL,
} from "../provider/ClaudeModelCatalog.testFixtures.ts";
import * as TextGeneration from "./TextGeneration.ts";
import { sanitizeThreadTitle } from "@t3tools/provider-core/server/textGenerationUtils";
import {
  TextGenerationActivitySink,
  TextGenerationUsageSink,
  type TextGenerationActivity,
  type TextGenerationUsageReport,
} from "@t3tools/provider-core/server/textGeneration";
import { makeClaudeTextGeneration } from "./ClaudeTextGeneration.ts";
import { buildTranscriptionPostProcessingPrompt } from "./TranscriptionPostProcessing.ts";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

const layerClaudeTextGenerationTest = ServerConfig.ServerConfig.layerTest(process.cwd(), {
  prefix: "t3code-claude-text-generation-test-",
}).pipe(Layer.provideMerge(NodeServices.layer));

// The stub behaviour lives in Node so the same implementation runs on Windows,
// where a shebang file is not executable and would fall through to the real
// Claude CLI on PATH; `writeFakeCli` picks the launcher shape per host.
function makeFakeClaudeBinary(dir: string) {
  return Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const platform = yield* HostProcess.Platform;
    const binDir = path.join(dir, "bin");
    const fixturePath = yield* path.fromFileUrl(
      new URL("./testing/ClaudeTextGeneration.fixture.mjs", import.meta.url),
    );
    const source = yield* fs.readFileString(fixturePath);
    writeFakeCli({
      directory: binDir,
      name: "claude",
      platform,
      source,
    });
    return binDir;
  });
}

function withFakeClaudeEnv<A, E, R>(
  input: {
    output: string;
    rejectsNoSessionPersistence?: boolean;
    rejectsPartialMessages?: boolean;
    lifecyclePort?: number;

    exitCode?: number;
    stderr?: string;
    argsMustContain?: string;
    expectedTools?: string;
    reviewIds?: readonly string[];
    policyCache?: string;
    expectSession?: boolean;
    authMetadata?: string;
    argsMustNotContain?: string;
    stdinMustContain?: string;
    stdinMustNotContain?: string;
    imageRejection?: string;
    imageAttemptLog?: string;
    configDirMustBe?: string;
    cwdMustNotBe?: string;
    settingsLog?: string;
    claudeConfig?: Partial<ClaudeSettings>;
    captureTo?: string;
  },
  effectFn: (textGeneration: TextGeneration.TextGeneration["Service"]) => Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-claude-text-" });
    const binDir = yield* makeFakeClaudeBinary(tempDir);
    const pathDelimiter = (yield* HostProcess.isWindows) ? ";" : ":";
    const hostEnv = yield* HostProcess.Environment;
    const sessionMarker = path.join(tempDir, "print-session");
    if (input.policyCache !== undefined)
      yield* fs.writeFileString(path.join(tempDir, "remote-settings.json"), input.policyCache);
    const fakeClaudeEnv: Record<string, string | undefined> = {
      T3_FAKE_CLAUDE_OUTPUT: input.output,
      T3_FAKE_CLAUDE_SESSION_MARKER: sessionMarker,
      T3_FAKE_CLAUDE_AUTH_METADATA: input.authMetadata?.replace(
        "FIXTURE_DIR",
        JSON.stringify(tempDir).slice(1, -1),
      ),
      T3_FAKE_CLAUDE_REJECTS_NO_SESSION_PERSISTENCE: input.rejectsNoSessionPersistence
        ? "1"
        : undefined,
      T3_FAKE_CLAUDE_REJECTS_PARTIAL_MESSAGES: input.rejectsPartialMessages ? "1" : undefined,

      T3_FAKE_CLAUDE_EXIT_CODE: input.exitCode === undefined ? undefined : String(input.exitCode),
      T3_FAKE_CLAUDE_STDERR: input.stderr,
      T3_FAKE_CLAUDE_EXPECTED_TOOLS: input.expectedTools,
      T3_FAKE_CLAUDE_REVIEW_IDS: input.reviewIds ? JSON.stringify(input.reviewIds) : undefined,
      T3_FAKE_CLAUDE_ARGS_MUST_CONTAIN: input.argsMustContain,
      T3_FAKE_CLAUDE_ARGS_MUST_NOT_CONTAIN: input.argsMustNotContain,
      T3_FAKE_CLAUDE_STDIN_MUST_CONTAIN: input.stdinMustContain,
      T3_FAKE_CLAUDE_STDIN_MUST_NOT_CONTAIN: input.stdinMustNotContain,
      T3_FAKE_CLAUDE_IMAGE_REJECTION: input.imageRejection,
      T3_FAKE_CLAUDE_IMAGE_ATTEMPT_LOG: input.imageAttemptLog,
      T3_FAKE_CLAUDE_CWD_MUST_NOT_BE: input.cwdMustNotBe,
      T3_FAKE_CLAUDE_SETTINGS_LOG: input.settingsLog,
      T3_FAKE_CLAUDE_CONFIG_DIR_MUST_BE: input.configDirMustBe,
      T3_FAKE_CLAUDE_CAPTURE: input.captureTo,
    };
    const environment: NodeJS.ProcessEnv = {
      ...Object.fromEntries(
        Object.entries(hostEnv).filter(([name]) => !name.startsWith("T3_FAKE_CLAUDE_")),
      ),
      ...Object.fromEntries(
        Object.entries(fakeClaudeEnv).filter(([, value]) => value !== undefined),
      ),
      PATH: `${binDir}${pathDelimiter}${hostEnv.PATH ?? ""}`,
    };

    const config = decodeClaudeSettings({ homePath: tempDir, ...input.claudeConfig });
    const textGeneration = yield* makeClaudeTextGeneration(
      config,
      environment,
      Effect.succeed(SYNTHETIC_CLAUDE_MODEL_CATALOG),
    );
    const result = yield* effectFn(textGeneration);
    if (input.expectSession !== undefined)
      expect(yield* fs.exists(sessionMarker)).toBe(input.expectSession);
    return result;
  }).pipe(Effect.scoped);
}

const reviewGuideInput = {
  number: 12,
  title: "Review a change",
  description: "",
  baseBranch: "main",
  baseCommit: "base",
  settledReview: "",
  modelSelection: createModelSelection(
    ProviderInstanceId.make("claudeAgent"),
    SYNTHETIC_CLAUDE_CAPABLE_MODEL,
  ),
};

it.layer(layerClaudeTextGenerationTest)("ClaudeTextGeneration", (it) => {
  it.effect("reviews supplied evidence with no tools", () =>
    withFakeClaudeEnv(
      {
        output: JSON.stringify({
          structured_output: { findings: [], unverified: ["No browser recording."] },
        }),
        expectedTools: "",
        reviewIds: [],
        argsMustContain: "--permission-mode dontAsk",
      },
      (service) =>
        service.reviewTaskResult!({
          modelSelection: createModelSelection(
            ProviderInstanceId.make("claudeAgent"),
            SYNTHETIC_CLAUDE_CAPABLE_MODEL,
          ),
          cwd: process.cwd(),
          prompt: "Review supplied evidence",
        }),
    ),
  );
  it.effect("verifies in the preview with only its tools, refusing everything else", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-claude-verify-" });
      const capture = path.join(dir, "capture.json");
      const assessment = yield* withFakeClaudeEnv(
        {
          output: JSON.stringify({
            structured_output: {
              verdict: "looks_ok",
              summary: "The list shows the new item.",
              steps: [{ text: "Add an item", outcome: "It appeared." }],
            },
          }),
          expectedTools: "",
          argsMustContain: "--permission-mode dontAsk",
          captureTo: capture,
        },
        (service) =>
          service.verifyCheckWithPreview!({
            modelSelection: createModelSelection(
              ProviderInstanceId.make("claudeAgent"),
              SYNTHETIC_CLAUDE_CAPABLE_MODEL,
            ),
            cwd: process.cwd(),
            prompt: "Check the to-do list",
            previewServer: {
              endpoint: "http://127.0.0.1:1/mcp",
              authorizationHeader: "Bearer secret",
            },
            toolNames: ["preview_status", "preview_open"],
            timeoutMs: 60_000,
          }),
      );
      expect(assessment.verdict).toBe("looks_ok");
      const { argv, stdin } = JSON.parse(yield* fs.readFileString(capture)) as {
        argv: string[];
        stdin: string;
      };
      const after = (flag: string) => argv[argv.indexOf(flag) + 1];
      // No built-in tool exists, the one MCP server is the preview's, and the rest is refused.
      expect(after("--tools")).toBe("");
      expect(after("--allowedTools")?.split(",")).toEqual(
        ["preview_status", "preview_open"].map((name) => `mcp__t3-code__${name}`),
      );
      expect(after("--disallowedTools")?.split(",")).toEqual([
        "Bash",
        "Edit",
        "Write",
        "MultiEdit",
        "NotebookEdit",
        "WebFetch",
        "WebSearch",
        "Task",
      ]);
      expect(argv.filter((arg) => arg === "--strict-mcp-config")).toHaveLength(1);
      expect(argv.filter((arg) => arg === "--mcp-config")).toHaveLength(1);
      expect(JSON.parse(after("--mcp-config")!)).toEqual({
        mcpServers: {
          "t3-code": {
            type: "http",
            url: "http://127.0.0.1:1/mcp",
            headers: { Authorization: "Bearer secret" },
          },
        },
      });
      expect(after("--setting-sources")).toBe("");
      expect(after("--permission-mode")).toBe("dontAsk");
      expect(stdin).toContain("Check the to-do list");
    }),
  );
  it.effect.each([
    { version: "a Claude Code that streams text", rejectsPartialMessages: false },
    { version: "an older Claude Code", rejectsPartialMessages: true },
  ])("reports what $version does during a review", ({ rejectsPartialMessages }) =>
    Effect.gen(function* () {
      const reported: TextGenerationActivity[] = [];
      let usage: TextGenerationUsageReport | undefined;
      const output = [
        { type: "system", subtype: "init" },
        {
          type: "assistant",
          message: { id: "msg_1", content: [{ type: "thinking", thinking: "Reading D1." }] },
        },
        {
          type: "assistant",
          message: {
            id: "msg_1",
            content: [{ type: "tool_use", id: "toolu_1", name: "StructuredOutput", input: {} }],
          },
        },
        {
          type: "result",
          subtype: "success",
          is_error: false,
          structured_output: { findings: [], unverified: ["No browser recording."] },
          usage: { input_tokens: 10, output_tokens: 4 },
        },
      ];
      const assessment = yield* withFakeClaudeEnv(
        {
          output: output.map((message) => JSON.stringify(message)).join("\n") + "\n",
          expectedTools: "",
          rejectsPartialMessages,
          argsMustContain: rejectsPartialMessages
            ? "--output-format stream-json --verbose --json-schema"
            : "--output-format stream-json --verbose --include-partial-messages",
        },
        (service) =>
          service.reviewTaskResult!({
            modelSelection: createModelSelection(
              ProviderInstanceId.make("claudeAgent"),
              SYNTHETIC_CLAUDE_CAPABLE_MODEL,
            ),
            cwd: process.cwd(),
            prompt: "Review supplied evidence",
          }).pipe(
            Effect.provideService(TextGenerationActivitySink, {
              report: (activity) => Effect.sync(() => void reported.push(activity)),
            }),
            Effect.provideService(TextGenerationUsageSink, {
              report: (value) => Effect.sync(() => void (usage = value)),
            }),
          ),
      );
      expect(assessment.unverified).toEqual(["No browser recording."]);
      expect(reported.map((activity) => [activity.kind, activity.status, activity.text])).toEqual([
        ["session", "running", undefined],
        ["reasoning", "completed", "Reading D1."],
        ["answer", "completed", undefined],
        ["session", "completed", undefined],
      ]);
      expect(usage).toMatchObject({ usageStatus: "partial", inputTokens: 10, outputTokens: 4 });
    }),
  );
  it.effect.each([
    {
      name: "managed SessionStart hook",
      policy: JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: "fixture-only" }] }] },
      }),
      reason: "managed hooks",
    },
    {
      name: "force-enabled plugin",
      policy: JSON.stringify({ enabledPlugins: { "fixture@offline": true } }),
      reason: "plugin",
    },
    { name: "unreadable policy", policy: "{", reason: "verify" },
    {
      name: "dynamic policy",
      policy: JSON.stringify({ policyHelper: { path: "/fixture/policy" } }),
      reason: "policy",
    },
  ])("rejects task review before a session for $name", ({ policy, reason }) =>
    withFakeClaudeEnv({ output: "{}", policyCache: policy, expectSession: false }, (service) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          service.reviewTaskResult!({
            modelSelection: createModelSelection(
              ProviderInstanceId.make("claudeAgent"),
              SYNTHETIC_CLAUDE_CAPABLE_MODEL,
            ),
            cwd: process.cwd(),
            prompt: "Review.",
          }),
        );
        expect(error.detail).toContain(reason);
      }),
    ),
  );
  it.effect.each([
    {
      name: "managed SessionStart hook",
      policy: JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: "fixture-only" }] }] },
      }),
      reason: "managed hooks",
    },
    {
      name: "force-enabled plugin",
      policy: JSON.stringify({ enabledPlugins: { "fixture@offline": true } }),
      reason: "plugin",
    },
    { name: "unreadable policy", policy: "{", reason: "verify" },
  ])("refuses a preview verification before a session for $name", ({ policy, reason }) =>
    withFakeClaudeEnv({ output: "{}", policyCache: policy, expectSession: false }, (service) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          service.verifyCheckWithPreview!({
            modelSelection: createModelSelection(
              ProviderInstanceId.make("claudeAgent"),
              SYNTHETIC_CLAUDE_CAPABLE_MODEL,
            ),
            cwd: process.cwd(),
            prompt: "Check.",
            previewServer: { endpoint: "http://127.0.0.1:1/mcp", authorizationHeader: "Bearer x" },
            toolNames: ["preview_status"],
            timeoutMs: 60_000,
          }),
        );
        expect(error.detail).toContain(reason);
        expect(error.detail).toContain("verification");
        expect(error.detail).not.toContain("review");
      }),
    ),
  );
  it.effect.each([
    {
      label: "managed-level disable",
      policy: {
        disableAllHooks: true,
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: "fixture-only" }] }] },
        enabledPlugins: { "fixture@offline": true },
      },
    },
    {
      label: "disabled plugin and empty hook list",
      policy: { enabledPlugins: { "fixture@offline": false }, hooks: { SessionStart: [] } },
    },
  ])("permits review with $label", ({ policy }) =>
    withFakeClaudeEnv(
      {
        output: JSON.stringify({ structured_output: { findings: [], unverified: ["No diff"] } }),
        policyCache: JSON.stringify(policy),
        expectSession: true,
      },
      (service) =>
        service.reviewTaskResult!({
          modelSelection: createModelSelection(
            ProviderInstanceId.make("claudeAgent"),
            SYNTHETIC_CLAUDE_CAPABLE_MODEL,
          ),
          cwd: process.cwd(),
          prompt: "Review.",
        }),
    ),
  );
  it.effect.each([
    {
      label: "startup policy fetch",
      auth: JSON.stringify({
        loggedIn: true,
        storedClaudeAiLogin: true,
        apiProvider: "firstParty",
        authMethod: "claude.ai",
        subscriptionType: "enterprise",
        configDirectory: "FIXTURE_DIR",
      }),
    },
    { label: "unknown auth status", auth: "{}" },
  ])("rejects task review before a session for $label", ({ auth }) =>
    withFakeClaudeEnv({ output: "{}", authMetadata: auth, expectSession: false }, (service) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          service.reviewTaskResult!({
            modelSelection: createModelSelection(
              ProviderInstanceId.make("claudeAgent"),
              SYNTHETIC_CLAUDE_CAPABLE_MODEL,
            ),
            cwd: process.cwd(),
            prompt: "Review.",
          }),
        );
        expect(error.detail).toContain("server-managed hooks");
      }),
    ),
  );
  it.effect("preserves ordinary title generation with managed hooks", () =>
    withFakeClaudeEnv(
      {
        output: JSON.stringify({ structured_output: { title: "Routine title" } }),
        expectSession: true,
        policyCache: JSON.stringify({
          hooks: { SessionStart: [{ hooks: [{ type: "command", command: "fixture-only" }] }] },
        }),
      },
      (service) =>
        service.generateThreadTitle({
          cwd: process.cwd(),
          message: "Name this",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("claudeAgent"),
            SYNTHETIC_CLAUDE_CAPABLE_MODEL,
          ),
        }),
    ),
  );

  it.effect("gives a review guide the user's settings without their pre-approved tools", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-claude-guide-" });
      const home = path.join(root, "home");
      yield* fs.makeDirectory(home);
      yield* fs.writeFileString(
        path.join(home, "settings.json"),
        JSON.stringify({
          env: { ENDPOINT: "user", SHARED: "user" },
          permissions: { allow: ["Bash(touch:*)"], deny: ["Read(./private/**)"] },
        }),
      );
      const settingsLog = path.join(root, "settings.json");
      const launchSettings = JSON.stringify({
        env: { SHARED: "launch" },
        permissions: { allow: ["Bash(npm test:*)"], deny: ["Read(./keys/**)"] },
      });
      yield* withFakeClaudeEnv(
        {
          output: JSON.stringify({ structured_output: { stops: [] } }),
          // The CLI loads no settings file of its own.
          argsMustContain: "--setting-sources  --disable-slash-commands",
          argsMustNotContain: "ENDPOINT",
          expectedTools: "Read,Grep,Glob,Bash",
          settingsLog,
          claudeConfig: { homePath: home, launchArgs: `--settings '${launchSettings}'` },
        },
        (textGeneration) =>
          textGeneration.generateReviewGuide({
            ...reviewGuideInput,
            cwd: process.cwd(),
            projectCwd: process.cwd(),
          }),
      );
      expect(JSON.parse(yield* fs.readFileString(settingsLog))).toEqual({
        env: { ENDPOINT: "user", SHARED: "launch" },
        permissions: { deny: ["Read(./private/**)", "Read(./keys/**)"] },
        disableAllHooks: true,
      });
    }),
  );

  it.effect(
    "generates thread titles outside the project with tools, skills, and hooks disabled",
    () =>
      withFakeClaudeEnv(
        {
          output: JSON.stringify({
            structured_output: {
              title:
                '  "Reconnect failures after restart because the session state does not recover"  ',
            },
          }),
          cwdMustNotBe: process.cwd(),
          stdinMustContain: "/call-script",
        },
        (textGeneration) =>
          Effect.gen(function* () {
            const generated = yield* textGeneration.generateThreadTitle({
              cwd: process.cwd(),
              message: "/call-script",
              modelSelection: {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: SYNTHETIC_CLAUDE_STANDARD_MODEL,
              },
            });

            expect(generated.title).toBe(
              sanitizeThreadTitle(
                '"Reconnect failures after restart because the session state does not recover"',
              ),
            );
          }),
      ),
  );

  // With --json-schema enforcing the shape, also asking for a JSON object makes Haiku put
  // a JSON string inside the "transcription" field.
  it.effect("does not ask for a JSON object in voice cleanup when the schema enforces it", () =>
    withFakeClaudeEnv(
      {
        output: JSON.stringify({
          structured_output: { transcription: "Did anything cause this reboot?" },
        }),
        argsMustContain: "--json-schema",
        stdinMustContain: "did anything cause this reboot",
        stdinMustNotContain: "Return only a JSON object",
      },
      (textGeneration) =>
        Effect.gen(function* () {
          const generated = yield* textGeneration.generateTranscriptionPostProcessing({
            cwd: process.cwd(),
            prompt: buildTranscriptionPostProcessingPrompt(
              DEFAULT_SPEECH_POST_PROCESSING_PROMPT,
              "did anything cause this reboot",
              { text: "", selection: { start: 0, end: 0 } },
            ),
            modelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: SYNTHETIC_CLAUDE_STANDARD_MODEL,
            },
          });
          expect(generated.transcription).toBe("Did anything cause this reboot?");
        }),
    ),
  );

  // A rejection of this request's images says nothing about the model.
  it.effect("still generates text when images are rejected", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const logDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-claude-image-log-" });
      const imageAttemptLog = path.join(logDir, "image-attempts.log");
      return yield* withFakeClaudeEnv(
        {
          output: JSON.stringify({ structured_output: { branch: "fix/login-button" } }),
          imageRejection:
            "At least one of the image dimensions exceed max allowed size for many-image requests: 2000 pixels",
          imageAttemptLog,
        },
        (textGeneration) =>
          Effect.gen(function* () {
            const { attachmentsDir } = yield* ServerConfig.ServerConfig;
            const attachmentId = "thread-1-claude-text-only-attachment";
            const imagePath = path.join(attachmentsDir, `${attachmentId}.png`);
            yield* fs.makeDirectory(attachmentsDir, { recursive: true });
            yield* fs.writeFile(imagePath, Buffer.from("hello"));
            const generate = textGeneration.generateBranchName({
              cwd: process.cwd(),
              message: "fix this",
              attachments: [
                {
                  type: "image",
                  id: attachmentId,
                  name: "screen.png",
                  mimeType: "image/png",
                  sizeBytes: 5,
                },
              ],
              modelSelection: {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: SYNTHETIC_CLAUDE_STANDARD_MODEL,
              },
            });

            const [first, second] = yield* Effect.all([generate, generate]).pipe(
              Effect.ensuring(fs.remove(imagePath).pipe(Effect.ignore)),
            );

            expect(first.branch).toBe("fix/login-button");
            expect(second.branch).toBe("fix/login-button");
            const attempts = yield* fs.readFileString(imageAttemptLog);
            expect(attempts.trim().split("\n")).toHaveLength(2);
          }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("runs Claude text generation with the configured CLAUDE_CONFIG_DIR", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const claudeConfigDir = path.join(process.cwd(), ".claude-work-test");
      return yield* withFakeClaudeEnv(
        {
          output: JSON.stringify({
            structured_output: {
              title: "Use Claude home",
            },
          }),
          configDirMustBe: claudeConfigDir,
          claudeConfig: { homePath: claudeConfigDir },
        },
        (textGeneration) =>
          Effect.gen(function* () {
            const generated = yield* textGeneration.generateThreadTitle({
              cwd: process.cwd(),
              message: "thread title",
              modelSelection: {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: SYNTHETIC_CLAUDE_STANDARD_MODEL,
              },
            });

            expect(generated.title).toBe(sanitizeThreadTitle("Use Claude home"));
          }),
      );
    }),
  );

  it.effect("passes --settings from the instance launch args to Claude text generation", () =>
    withFakeClaudeEnv(
      {
        output: JSON.stringify({
          structured_output: {
            title: "Use instance settings",
          },
        }),
        argsMustContain: `"env":{"ANTHROPIC_VERTEX_PROJECT_ID":"vertex-project-a"}`,
        claudeConfig: {
          launchArgs: `--settings '{"env":{"ANTHROPIC_VERTEX_PROJECT_ID":"vertex-project-a"}}'`,
        },
      },
      (textGeneration) =>
        Effect.gen(function* () {
          const generated = yield* textGeneration.generateThreadTitle({
            cwd: process.cwd(),
            message: "thread title",
            modelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: SYNTHETIC_CLAUDE_STANDARD_MODEL,
            },
          });

          expect(generated.title).toBe(sanitizeThreadTitle("Use instance settings"));
        }),
    ),
  );

  it.effect("reads the result from verbose Claude output when generating a title", () =>
    withFakeClaudeEnv(
      {
        output: JSON.stringify([
          { type: "system", subtype: "init" },
          { type: "assistant", message: { content: [] } },
          { type: "user", message: { content: [] } },
          { type: "rate_limit_event" },
          {
            type: "result",
            subtype: "success",
            result: '{"title":"Refresh ev-stg APP ASG Instances"}',
            structured_output: { title: "Refresh ev-stg APP ASG Instances" },
          },
        ]),
      },
      (textGeneration) =>
        Effect.gen(function* () {
          const generated = yield* textGeneration.generateThreadTitle({
            cwd: process.cwd(),
            message: "Refresh ev-stg APP ASG instances",
            modelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: SYNTHETIC_CLAUDE_STANDARD_MODEL,
            },
          });

          expect(generated.title).toBe("Refresh ev-stg APP ASG Instances");
        }),
    ),
  );

  it.effect("reports the stdout error over a stderr notice when the Claude CLI fails", () => {
    const apiError = "API Error: 400 Model blocked by guardrail: 4 endpoints excluded";
    const wrapperNotice = "Using the OpenRouter credential from the global credential file.";
    return withFakeClaudeEnv(
      {
        output: JSON.stringify({ is_error: true, api_error_status: 400, result: apiError }),
        stderr: wrapperNotice,
        exitCode: 1,
      },
      (textGeneration) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(
            textGeneration.generateThreadTitle({
              cwd: process.cwd(),
              message: "Name this thread",
              modelSelection: {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: SYNTHETIC_CLAUDE_STANDARD_MODEL,
              },
            }),
          );

          expect(error.detail).toBe(`Claude CLI command failed: ${apiError}`);
        }),
    );
  });
});

// What a helper sends to Claude, in bytes: every argument plus the prompt on stdin.
const HELPER_REQUEST_SIZE_CLAUDE_MODEL = createModelSelection(
  ProviderInstanceId.make("claudeAgent"),
  SYNTHETIC_CLAUDE_CAPABLE_MODEL,
);
const HELPER_REQUEST_SIZE_MESSAGE =
  "Refactor the authentication middleware so that every route shares one token parser";

const helperRequestSizeCases: Record<
  string,
  (
    textGeneration: TextGeneration.TextGeneration["Service"],
  ) => Effect.Effect<unknown, TextGenerationError>
> = {
  generateThreadTitle: (textGeneration: TextGeneration.TextGeneration["Service"]) =>
    textGeneration.generateThreadTitle({
      cwd: process.cwd(),
      message: HELPER_REQUEST_SIZE_MESSAGE,
      modelSelection: HELPER_REQUEST_SIZE_CLAUDE_MODEL,
    }),
  generateBranchName: (textGeneration: TextGeneration.TextGeneration["Service"]) =>
    textGeneration.generateBranchName({
      cwd: process.cwd(),
      message: HELPER_REQUEST_SIZE_MESSAGE,
      naming: { mode: "semantic", prefix: "t3", instructions: "" },
      modelSelection: HELPER_REQUEST_SIZE_CLAUDE_MODEL,
    }),
  generateCommitMessage: (textGeneration: TextGeneration.TextGeneration["Service"]) =>
    textGeneration.generateCommitMessage({
      cwd: process.cwd(),
      branch: "t3/auth-middleware",
      stagedSummary: "1 file changed, 2 insertions(+)",
      stagedPatch: "diff --git a/src/auth.ts b/src/auth.ts\n+export const parse = () => {};",
      modelSelection: HELPER_REQUEST_SIZE_CLAUDE_MODEL,
    }),
  generatePrContent: (textGeneration: TextGeneration.TextGeneration["Service"]) =>
    textGeneration.generatePrContent({
      cwd: process.cwd(),
      baseBranch: "main",
      headBranch: "t3/auth-middleware",
      commitSummary: "Share one token parser",
      diffSummary: "1 file changed, 2 insertions(+)",
      diffPatch: "diff --git a/src/auth.ts b/src/auth.ts\n+export const parse = () => {};",
      modelSelection: HELPER_REQUEST_SIZE_CLAUDE_MODEL,
    }),
  generateTranscriptionPostProcessing: (textGeneration: TextGeneration.TextGeneration["Service"]) =>
    textGeneration.generateTranscriptionPostProcessing({
      cwd: process.cwd(),
      prompt: "Clean this transcript: refactor the auth middleware",
      modelSelection: HELPER_REQUEST_SIZE_CLAUDE_MODEL,
    }),
};

it.layer(layerClaudeTextGenerationTest)("ClaudeTextGeneration request size", (it) => {
  it.effect("measures the bytes each tool-free helper sends to Claude", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-claude-request-size-" });
      const capture = path.join(dir, "capture.json");
      const sizes: Record<string, number> = {};
      for (const [operation, run] of Object.entries(helperRequestSizeCases)) {
        yield* withFakeClaudeEnv({ output: "{}", captureTo: capture }, (textGeneration) =>
          Effect.exit(run(textGeneration)),
        );
        const sent = JSON.parse(yield* fs.readFileString(capture)) as {
          argv: string[];
          stdin: string;
        };
        expect(sent.argv).toContain("--system-prompt");
        sizes[operation] =
          Buffer.byteLength(sent.argv.join("\u0000"), "utf8") +
          Buffer.byteLength(sent.stdin, "utf8");
      }
      // Before the tool-free system prompt: title 2718, branch 1177, commit 812, PR 1267, transcription 411.
      expect(sizes).toEqual({
        generateBranchName: 1384,
        generateCommitMessage: 1019,
        generatePrContent: 1474,
        generateThreadTitle: 3363,
        generateTranscriptionPostProcessing: 618,
      });
    }),
  );
});
