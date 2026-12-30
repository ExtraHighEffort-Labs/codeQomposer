import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { type ClaudeSettings, TextGenerationError } from "@t3tools/contracts";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import { deepMerge } from "@t3tools/shared/Struct";

import { loadProviderModule } from "@t3tools/provider-core/server/lazyAdapter";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import {
  reportTextGenerationActivity,
  reportTextGenerationUsage,
  type TextGenerationUsageReport,
} from "@t3tools/provider-core/server/textGeneration";
import {
  normalizeCliError,
  toJsonSchemaObject,
} from "@t3tools/provider-core/server/textGenerationUtils";
import {
  getModelSelectionBooleanOptionValue,
  getModelSelectionStringOptionValue,
  getProviderOptionDescriptors,
} from "@t3tools/shared/model";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  type ClaudeModelCatalog,
  getClaudeCatalogModelCapabilities,
  normalizeClaudeCatalogEffort,
  resolveClaudeCatalogApiModelId,
  resolveClaudeCatalogEffort,
  resolveClaudeModelSlug,
  scopeClaudeModelCatalog,
} from "../provider/ClaudeModelCatalog.ts";
import {
  hasClaudeManagedMcpConfig,
  makeClaudeEnvironment,
  resolveClaudeHomePath,
} from "../provider/Drivers/ClaudeHome.ts";
import { readClaudeUserSettings } from "../provider/Drivers/ClaudeSkills.ts";
import { readClaudeLaunchArgSettings } from "../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { makeClaudeReviewActivity, parseActivityLine } from "./reviewActivity.ts";

const decodeReviewAuth = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      loggedIn: Schema.Literal(true),
      storedClaudeAiLogin: Schema.Literal(true),
      configDirectory: Schema.String,
      apiProvider: Schema.Literal("firstParty"),
      authMethod: Schema.Literal("claude.ai"),
      subscriptionType: Schema.Literals(["max", "pro"]),
    }),
  ),
);
const CLAUDE_TIMEOUT_MS = 180_000;
/** `--tools` takes bare names; patterns go in the allow list. */
const CLAUDE_INVESTIGATION_TOOLS = "Read,Grep,Glob,Bash";
/** In dontAsk mode every call outside this list, Bash included, is refused; investigationSettings keeps settings from adding to it. */
const CLAUDE_INVESTIGATION_ALLOWED = [
  "Read",
  "Grep",
  "Glob",
  "Bash(git diff:*)",
  "Bash(git log:*)",
  "Bash(git show:*)",
].join(",");
// Denies override allows; block git --output/-o because allowed trailing args can otherwise write anywhere.
const CLAUDE_INVESTIGATION_DENIED = ["Bash(git * --output*)", "Bash(git * -o *)"].join(",");

/**
 * Settings for an investigation, which runs with `--setting-sources ""`: the user's settings file
 * and the launch argument's settings as Claude Code would merge them, keeping from `permissions`
 * only the deny rules. Allow rules, extra directories and a default mode would approve calls
 * beyond the investigation's own list.
 */
function investigationSettings(
  userSettings: Record<string, unknown> | undefined,
  launchArgSettings: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const { permissions: _, ...settings } = deepMerge(userSettings ?? {}, launchArgSettings ?? {});
  const deny = [userSettings, launchArgSettings].flatMap((source) => {
    const permissions = source?.permissions;
    return Predicate.isObject(permissions) && Array.isArray(permissions.deny)
      ? permissions.deny
      : [];
  });
  return deny.length > 0 ? { ...settings, permissions: { deny: [...new Set(deny)] } } : settings;
}

const NO_SESSION_PERSISTENCE = "--no-session-persistence";

/** The one MCP server a preview verification may use; the server itself lists only preview tools. */
const PREVIEW_MCP_SERVER = "t3-code";
/** Nothing here is available (`--tools ""`); naming them again keeps a changed default from allowing one. */
const PREVIEW_DISALLOWED_TOOLS = [
  "Bash",
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  "Task",
].join(",");

/**
 * Arguments that limit a verification to the preview tools. Everything else is refused, not
 * asked about: `dontAsk` denies what is not pre-allowed.
 */
function claudePreviewVerificationArgs(
  previewServer: { readonly endpoint: string; readonly authorizationHeader: string },
  toolNames: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return [
    "--mcp-config",
    JSON.stringify({
      mcpServers: {
        [PREVIEW_MCP_SERVER]: {
          type: "http",
          url: previewServer.endpoint,
          headers: { Authorization: previewServer.authorizationHeader },
        },
      },
    }),
    "--strict-mcp-config",
    // Naming the server would allow every tool on it; each name is pre-allowed so the rest is refused.
    "--allowedTools",
    toolNames.map((name) => `mcp__${PREVIEW_MCP_SERVER}__${name}`).join(","),
    "--disallowedTools",
    PREVIEW_DISALLOWED_TOOLS,
  ];
}

// Replaces Claude Code's coding-session prompt for requests that run with no tools. The request
// itself still carries its editorial rules and the structured output schema.
const TOOL_FREE_HELPER_SYSTEM_PROMPT =
  "You write short text for the codeQomposer app. No tools are available: do not try to use any, and rely only on the text in the request. Answer in the structured output the request specifies.";
const TOOL_FREE_REVIEW_SYSTEM_PROMPT =
  "You review evidence supplied in the request for the codeQomposer app. No tools are available: judge only the evidence given, and answer in the structured output the request specifies.";
const PREVIEW_VERIFICATION_SYSTEM_PROMPT =
  "You check a running web app for the codeQomposer app, using only the preview tools. You cannot run commands or change files. Follow the steps in the request, report what you saw, and answer in the structured output it specifies. Your report is evidence for a person, not a decision.";
const toolFreeSystemPrompt = (operation: string): string | undefined =>
  operation === "verifyCheckWithPreview"
    ? PREVIEW_VERIFICATION_SYSTEM_PROMPT
    : operation === "reviewTaskResult"
      ? TOOL_FREE_REVIEW_SYSTEM_PROMPT
      : operation === "generateThreadTitle" ||
          operation === "generateBranchName" ||
          operation === "generateCommitMessage" ||
          operation === "generatePrContent" ||
          operation === "generateProjectIllustration" ||
          operation === "generateRoleMemory" ||
          operation === "generateTranscriptionPostProcessing"
        ? TOOL_FREE_HELPER_SYSTEM_PROMPT
        : undefined;
// Reports a review's text while it is written; without it, a whole block at a time.
const PARTIAL_MESSAGES = "--include-partial-messages";
// An older Claude Code exits with this on stderr before asking anything; the run retries without it.
const optionRejected = (option: string) => `error: unknown option '${option}'`;
// Only a rejection of images as such marks a model text-only, not a size or count limit.
const IMAGES_UNSUPPORTED =
  /image[^\n]*(?:not support|unsupported)|(?:not support|unsupported)[^\n]*image/i;

const ClaudeOutputEnvelope = Schema.Struct({
  structured_output: Schema.Unknown,
});
const ClaudeOutputMessage = Schema.Struct({
  type: Schema.String,
  structured_output: Schema.optionalKey(Schema.Unknown),
});
const isClaudeOutputEnvelope = Schema.is(ClaudeOutputEnvelope);

const encodeJsonString = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeClaudeOutput = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Union([ClaudeOutputEnvelope, Schema.Array(ClaudeOutputMessage)])),
);

// Only `success` results carry `result`; error subtypes such as
// error_max_structured_output_retries report through `errors` instead.
const ClaudeErrorResult = Schema.Struct({
  is_error: Schema.Literal(true),
  result: Schema.optionalKey(Schema.String),
  errors: Schema.optionalKey(Schema.Array(Schema.String)),
});
const isClaudeErrorResult = Schema.is(ClaudeErrorResult);
const decodeJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const countOf = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const sumOf = (values: ReadonlyArray<number | undefined>) =>
  values.every((value) => value !== undefined)
    ? values.reduce<number>((sum, value) => sum + value!, 0)
    : undefined;

/**
 * Usage from a `claude -p` JSON result. `modelUsage` covers every model call of the request, so it
 * is preferred over `usage`, which covers the main loop only. Unreported counters stay absent.
 */
export function claudeTextGenerationUsage(stdout: string): TextGenerationUsageReport {
  const parsed = Option.getOrUndefined(decodeJsonOption(stdout));
  const result = Array.isArray(parsed)
    ? parsed.findLast((message) => isRecord(message) && message.type === "result")
    : parsed;
  if (!isRecord(result)) return { usageStatus: "unavailable" };
  const internalTurns = countOf(result.num_turns);
  const models = isRecord(result.modelUsage)
    ? Object.entries(result.modelUsage).filter(
        (entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]),
      )
    : [];
  let counts: Omit<TextGenerationUsageReport, "usageStatus" | "internalTurns" | "model">;
  if (models.length > 0) {
    const field = (name: string) => sumOf(models.map(([, usage]) => countOf(usage[name])));
    const cacheContribution = (name: string) =>
      sumOf(models.map(([, usage]) => (usage[name] == null ? 0 : countOf(usage[name]))));
    const cachedInputTokens = field("cacheReadInputTokens");
    const cacheCreationTokens = field("cacheCreationInputTokens");
    const uncached = field("inputTokens");
    const inputTokens = sumOf([
      uncached,
      cacheContribution("cacheReadInputTokens"),
      cacheContribution("cacheCreationInputTokens"),
    ]);
    const outputTokens = field("outputTokens");
    const reasoningTokens = models.every(([, usage]) => usage.thinkingTokens !== undefined)
      ? field("thinkingTokens")
      : undefined;
    counts = {
      ...(inputTokens === undefined ? {} : { inputTokens }),
      ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
      ...(cacheCreationTokens === undefined ? {} : { cacheCreationTokens }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
      ...(reasoningTokens === undefined || outputTokens === undefined
        ? {}
        : { reasoningTokens: Math.min(reasoningTokens, outputTokens) }),
    };
  } else if (isRecord(result.usage)) {
    const usage = result.usage;
    const cachedInputTokens = countOf(usage.cache_read_input_tokens);
    const cacheCreationTokens = countOf(usage.cache_creation_input_tokens);
    // As for turns: an absent or null cache counter adds nothing to the input, stays unreported, and marks total input partial.
    const inputTokens = sumOf([
      countOf(usage.input_tokens),
      usage.cache_read_input_tokens == null ? 0 : cachedInputTokens,
      usage.cache_creation_input_tokens == null ? 0 : cacheCreationTokens,
    ]);
    const outputTokens = countOf(usage.output_tokens);
    counts = {
      ...(inputTokens === undefined ? {} : { inputTokens }),
      ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
      ...(cacheCreationTokens === undefined ? {} : { cacheCreationTokens }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
    };
  } else counts = {};
  const complete =
    counts.inputTokens !== undefined &&
    counts.cachedInputTokens !== undefined &&
    counts.cacheCreationTokens !== undefined &&
    counts.outputTokens !== undefined;
  return {
    usageStatus: complete
      ? result.subtype === "success"
        ? "complete"
        : "partial"
      : Object.keys(counts).length > 0
        ? "partial"
        : "unavailable",
    ...counts,
    ...(internalTurns === undefined ? {} : { internalTurns }),
    ...(models.length === 1 ? { model: models[0]![0] } : {}),
  };
}

// Claude reports JSON errors on stdout; stderr may contain only wrapper notices.
function claudeErrorResult(stdout: string): string | undefined {
  const output = Option.getOrUndefined(decodeJsonOption(stdout));
  const messages: ReadonlyArray<unknown> = Array.isArray(output) ? output : [output];
  return messages
    .filter(isClaudeErrorResult)
    .map((message) =>
      (
        message.result ??
        // error_during_execution mixes CLI telemetry into the list.
        message.errors?.filter((error) => !error.startsWith("[ede_diagnostic]")).join("\n") ??
        ""
      ).trim(),
    )
    .findLast((result) => result.length > 0);
}

export const makeClaudeTextGeneration = Effect.fn("makeClaudeTextGeneration")(function* (
  claudeSettings: ClaudeSettings,
  environment?: NodeJS.ProcessEnv,
  modelCatalog: Effect.Effect<ClaudeModelCatalog> = Effect.succeed(BUNDLED_CLAUDE_MODEL_CATALOG),
  routeModelCatalog: (
    catalog: ClaudeModelCatalog,
    cwd: string,
  ) => Effect.Effect<ClaudeModelCatalog> = Effect.succeed,
) {
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const claudeEnvironment = yield* makeClaudeEnvironment(claudeSettings, environment);
  const scopedModelCatalog = modelCatalog.pipe(
    Effect.map((catalog) => scopeClaudeModelCatalog(catalog, claudeSettings.customModels)),
  );
  // Models that failed with images and then succeeded without them; later runs skip the image attempt.
  const textOnlyModels = new Set<string>();

  const readStreamAsString = <E>(
    operation: string,
    stream: Stream.Stream<Uint8Array, E>,
  ): Effect.Effect<string, TextGenerationError> =>
    stream.pipe(
      Stream.decodeText(),
      Stream.runFold(
        () => "",
        (acc, chunk) => acc + chunk,
      ),
      Effect.mapError((cause) =>
        normalizeCliError("claude", operation, cause, "Failed to collect process output"),
      ),
    );

  /**
   * The output of a review, read line by line so its events are reported as they are printed.
   * Returns the last message, which carries the result; a run that printed none, what it printed.
   */
  const readReviewMessages = <E>(operation: string, stream: Stream.Stream<Uint8Array, E>) =>
    Effect.suspend(() => {
      const activity = makeClaudeReviewActivity();
      return stream.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.map((line) => ({ line, message: parseActivityLine(line) })),
        Stream.tap(({ message }) => reportTextGenerationActivity(activity(message))),
        Stream.runFold(
          () => ({ result: "", other: "" }),
          (acc, { line, message }) => {
            if (!isRecord(message)) return { ...acc, other: acc.other + line + "\n" };
            return message.type === "result" || message.type === undefined
              ? { ...acc, result: line }
              : acc;
          },
        ),
        Effect.map(({ result, other }) => result || other),
        Effect.mapError((cause) =>
          normalizeCliError("claude", operation, cause, "Failed to collect process output"),
        ),
      );
    });

  const encodeJsonForOperation = (
    operation: TextGenerationOperations.Operation,
    value: unknown,
    detail: string,
  ): Effect.Effect<string, TextGenerationError> =>
    encodeJsonString(value).pipe(
      Effect.mapError(
        (cause) =>
          new TextGenerationError({
            operation,
            detail,
            cause,
          }),
      ),
    );

  const readImageBlocks = Effect.fn("readImageBlocks")(function* (
    attachments: TextGenerationOperations.Request<Schema.Top>["attachments"],
  ) {
    const blocks: Array<{
      type: "image";
      source: { type: "base64"; media_type: string; data: string };
    }> = [];
    for (const attachment of attachments ?? []) {
      if (attachment.type !== "image") continue;
      const attachmentPath = resolveAttachmentPath({
        attachmentsDir: serverConfig.attachmentsDir,
        attachment,
      });
      if (!attachmentPath) continue;
      const bytes = yield* fileSystem
        .readFile(attachmentPath)
        .pipe(Effect.orElseSucceed(() => null));
      if (!bytes) continue;
      blocks.push({
        type: "image",
        source: {
          type: "base64",
          media_type: imageMimeTypeFromBytes(bytes) ?? attachment.mimeType,
          data: Buffer.from(bytes).toString("base64"),
        },
      });
    }
    return blocks;
  });

  const verifyReviewHooks = Effect.fn("ClaudeTextGeneration.verifyReviewHooks")(function* (
    workingDirectory: string,
    settingsJson: string,
    flagEnv: Readonly<Record<string, string>> | undefined,
    operation: "reviewTaskResult" | "verifyCheckWithPreview" = "reviewTaskResult",
  ) {
    const noun = operation === "reviewTaskResult" ? "review" : "verification";
    const unknownPolicy = () =>
      new TextGenerationError({
        operation,
        detail: `Could not verify Claude's managed hook policy before starting a ${noun}.`,
      });
    const policy = yield* loadProviderModule(
      () => import("../orchestration-v2/Adapters/ClaudeAdapter.ts"),
    ).pipe(
      Effect.flatMap(({ readClaudeReviewHookPolicy }) =>
        readClaudeReviewHookPolicy(workingDirectory, claudeEnvironment),
      ),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, commandSpawner),
      Effect.provideService(Path.Path, path),
      Effect.mapError(unknownPolicy),
    );
    switch (policy.trim()) {
      case "isolated":
        break;
      case "managed-hooks":
        return yield* new TextGenerationError({
          operation,
          detail: `Claude's managed hooks can run during a ${noun}. The ${noun} was not started.`,
        });
      case "managed-plugin":
        return yield* new TextGenerationError({
          operation,
          detail: `Claude's managed policy enables a plugin whose hooks may run. The ${noun} was not started.`,
        });
      case "dynamic":
        return yield* new TextGenerationError({
          operation,
          detail: `Claude can load additional managed hook policy at startup. The ${noun} was not started.`,
        });
      default:
        return yield* unknownPolicy();
    }
    // Server-delivered policy can arrive after the SDK reads its cache. Only a known
    // personal login without a remote-policy credential establishes isolation ahead of launch.
    const unverifiableRoute = () =>
      new TextGenerationError({
        operation,
        detail: `Cannot verify isolation from server-managed hooks for this Claude login before starting a ${noun}.`,
      });
    if (
      claudeEnvironment.CLAUDE_CODE_OAUTH_TOKEN ||
      flagEnv?.CLAUDE_CODE_OAUTH_TOKEN ||
      claudeEnvironment.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR ||
      flagEnv?.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR ||
      claudeEnvironment.ANTHROPIC_PROFILE ||
      flagEnv?.ANTHROPIC_PROFILE
    )
      return yield* unverifiableRoute();
    const status = yield* resolveSpawnCommand(
      claudeSettings.binaryPath || "claude",
      ["--setting-sources", "", "--settings", settingsJson, "auth", "status", "--json"],
      { env: claudeEnvironment },
    );
    const result = yield* spawnAndCollect(
      status.command,
      ChildProcess.make(status.command, status.args, {
        cwd: workingDirectory,
        env: claudeEnvironment,
        shell: status.shell,
        stdin: "ignore",
      }),
    ).pipe(
      Effect.scoped,
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, commandSpawner),
      Effect.timeout("10 seconds"),
      Effect.mapError(unverifiableRoute),
    );
    const auth = Option.getOrUndefined(decodeReviewAuth(result.stdout));
    const home = yield* resolveClaudeHomePath(claudeSettings, claudeEnvironment).pipe(
      Effect.provideService(Path.Path, path),
    );
    if (result.code !== 0 || !auth || path.relative(home, auth.configDirectory) !== "")
      return yield* unverifiableRoute();
  });

  const runClaudeJson = Effect.fn("runClaudeJson")(function* <S extends Schema.Top>({
    operation,
    cwd,
    prompt,
    outputSchema: outputSchemaJson,
    requestedSchema,
    modelSelection,
    investigate,
    attachments,
    previewServer,
    previewToolNames,
    timeoutMs,
  }: TextGenerationOperations.Request<S>): Effect.fn.Return<
    S["Type"],
    TextGenerationError,
    S["DecodingServices"] | Scope.Scope
  > {
    // One fixed folder: Claude Code keeps a ~/.claude/projects entry for every cwd it runs in.
    const titleDirectory = path.join(serverConfig.providerStatusCacheDir, "claude-title");
    const workingDirectory =
      operation === "generateThreadTitle"
        ? yield* fileSystem.makeDirectory(titleDirectory, { recursive: true }).pipe(
            Effect.as(titleDirectory),
            Effect.mapError((cause) =>
              normalizeCliError("claude", operation, cause, "Failed to create title directory"),
            ),
          )
        : cwd;
    const catalog = yield* routeModelCatalog(yield* scopedModelCatalog, workingDirectory);
    const resolvedModelSelection = {
      ...modelSelection,
      model: resolveClaudeModelSlug(catalog, modelSelection.model),
    };
    const jsonSchemaStr = yield* encodeJsonForOperation(
      operation,
      toJsonSchemaObject(requestedSchema ?? outputSchemaJson),
      "Failed to encode structured output schema.",
    );
    const systemPrompt = investigate ? undefined : toolFreeSystemPrompt(operation);
    const caps = getClaudeCatalogModelCapabilities(catalog, resolvedModelSelection.model);
    const descriptors = getProviderOptionDescriptors({
      caps,
      selections: resolvedModelSelection.options,
    });
    const findDescriptor = (id: string) => descriptors.find((descriptor) => descriptor.id === id);
    const rawEffortSelection = getModelSelectionStringOptionValue(resolvedModelSelection, "effort");
    const resolvedEffort = resolveClaudeCatalogEffort(
      catalog,
      resolvedModelSelection.model,
      rawEffortSelection,
    );
    const cliEffort = normalizeClaudeCatalogEffort(
      catalog,
      resolvedEffort,
      resolvedModelSelection.model,
    );
    const ultracode = findDescriptor("ultracode")?.currentValue;
    const thinkingDescriptor = findDescriptor("thinking");
    const fastModeDescriptor = findDescriptor("fastMode");
    // Only a chosen value; otherwise Claude Code's own default applies, as in chat turns.
    const thinking =
      thinkingDescriptor?.type === "boolean"
        ? getModelSelectionBooleanOptionValue(resolvedModelSelection, "thinking")
        : undefined;
    const fastMode =
      fastModeDescriptor?.type === "boolean" ? fastModeDescriptor.currentValue : undefined;
    const launchArgSettings = yield* readClaudeLaunchArgSettings({
      settings: claudeSettings,
      // The investigated checkout holds the change under review, not the user's files.
      cwd: investigate?.projectCwd ?? cwd,
      fileSystem,
      path,
    }).pipe(
      Effect.mapError(
        (cause) => new TextGenerationError({ operation, detail: cause.message, cause }),
      ),
    );
    const settings = {
      ...(investigate
        ? investigationSettings(
            yield* readClaudeUserSettings(claudeSettings, workingDirectory, claudeEnvironment).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
            ),
            launchArgSettings,
          )
        : launchArgSettings),
      disableAllHooks: true,
      ...(typeof thinking === "boolean" ? { alwaysThinkingEnabled: thinking } : {}),
      ...(fastMode ? { fastMode: true } : {}),
      ...(typeof ultracode === "boolean" ? { ultracode } : {}),
    };
    const settingsJson = yield* encodeJsonForOperation(
      operation,
      settings,
      "Failed to encode Claude CLI settings.",
    );
    // The user's settings can hold credentials; a file keeps them out of the process list.
    const settingsArgument = investigate
      ? yield* fileSystem
          .makeTempFileScoped({ prefix: "t3code-claude-settings-", suffix: ".json" })
          .pipe(
            Effect.tap((filePath) => fileSystem.writeFileString(filePath, settingsJson)),
            Effect.mapError((cause) =>
              normalizeCliError("claude", operation, cause, "Failed to write Claude CLI settings"),
            ),
          )
      : settingsJson;

    // `claude -p` accepts images only as content blocks of a stream-json user message.
    const apiModelId = resolveClaudeCatalogApiModelId(catalog, resolvedModelSelection);
    const imageBlocks = textOnlyModels.has(apiModelId) ? [] : yield* readImageBlocks(attachments);
    const imageStdin =
      imageBlocks.length > 0
        ? `${yield* encodeJsonForOperation(
            operation,
            {
              type: "user",
              message: { role: "user", content: [{ type: "text", text: prompt }, ...imageBlocks] },
            },
            "Failed to encode Claude CLI input.",
          )}\n`
        : undefined;

    const review = operation === "reviewTaskResult";
    const verification = operation === "verifyCheckWithPreview";
    const runClaudeCommand = Effect.fn("runClaudeJson.runClaudeCommand")(function* (
      refused: ReadonlyArray<string>,
      withImages: boolean,
    ) {
      const streamJson = withImages && imageStdin !== undefined;
      const stdin = streamJson ? imageStdin : prompt;
      const managedMcpConfig = yield* hasClaudeManagedMcpConfig();
      if ((review || verification) && managedMcpConfig) {
        return yield* new TextGenerationError({
          operation,
          detail: `Managed MCP configuration prevents an isolated Claude ${review ? "review" : "verification"}.`,
        });
      }
      if (review || verification)
        yield* verifyReviewHooks(
          workingDirectory,
          settingsJson,
          launchArgSettings?.env,
          verification ? "verifyCheckWithPreview" : "reviewTaskResult",
        );
      if (verification && (previewServer === undefined || !previewToolNames?.length))
        return yield* new TextGenerationError({
          operation,
          detail: "A preview verification needs the preview server and its tool names.",
        });

      const spawnCommand = yield* resolveSpawnCommand(
        claudeSettings.binaryPath || "claude",
        [
          "-p",
          ...(streamJson
            ? ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]
            : review
              ? [
                  "--output-format",
                  "stream-json",
                  "--verbose",
                  ...(refused.includes(PARTIAL_MESSAGES) ? [] : [PARTIAL_MESSAGES]),
                ]
              : ["--output-format", "json"]),
          "--json-schema",
          jsonSchemaStr,
          ...(systemPrompt === undefined ? [] : ["--system-prompt", systemPrompt]),
          "--model",
          apiModelId,
          ...(cliEffort ? ["--effort", cliEffort] : []),
          "--settings",
          settingsArgument,
          ...(investigate
            ? [
                "--tools",
                CLAUDE_INVESTIGATION_TOOLS,
                "--allowedTools",
                CLAUDE_INVESTIGATION_ALLOWED,
                "--disallowedTools",
                CLAUDE_INVESTIGATION_DENIED,
              ]
            : ["--tools", ""]),
          ...(verification && previewServer !== undefined && previewToolNames
            ? claudePreviewVerificationArgs(previewServer, previewToolNames)
            : []),
          ...(review || verification || investigate ? ["--setting-sources", ""] : []),
          "--disable-slash-commands",
          ...(refused.includes(NO_SESSION_PERSISTENCE) ? [] : [NO_SESSION_PERSISTENCE]),
          // managed-mcp.json already isolates servers and makes Claude reject this flag.
          ...(managedMcpConfig || verification ? [] : ["--strict-mcp-config"]),
          "--permission-mode",
          "dontAsk",
        ],
        { env: claudeEnvironment },
      );
      const command = ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env: claudeEnvironment,
        cwd: workingDirectory,
        shell: spawnCommand.shell,
        stdin: {
          stream: Stream.encodeText(Stream.make(stdin)),
        },
        forceKillAfter: "1 second",
      });

      const child = yield* commandSpawner
        .spawn(command)
        .pipe(
          Effect.mapError((cause) =>
            normalizeCliError("claude", operation, cause, "Failed to spawn Claude CLI process"),
          ),
        );

      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          (review && !streamJson ? readReviewMessages : readStreamAsString)(
            operation,
            child.stdout,
          ),
          readStreamAsString(operation, child.stderr),
          child.exitCode.pipe(
            Effect.mapError((cause) =>
              normalizeCliError("claude", operation, cause, "Failed to read Claude CLI exit code"),
            ),
          ),
        ],
        { concurrency: "unbounded" },
      );

      // stream-json prints one message per line and ends with the result message.
      return {
        stdout: streamJson ? (stdout.trim().split("\n").at(-1) ?? "") : stdout,
        stderr,
        exitCode,
      };
    });

    const runClaudeAttempt = (
      withImages: boolean,
      refused: ReadonlyArray<string> = [],
    ): ReturnType<typeof runClaudeCommand> =>
      runClaudeCommand(refused, withImages).pipe(
        Effect.flatMap((result) => {
          const option =
            result.exitCode === 0
              ? undefined
              : [NO_SESSION_PERSISTENCE, PARTIAL_MESSAGES].find(
                  (flag) => !refused.includes(flag) && result.stderr.includes(optionRejected(flag)),
                );
          return option === undefined
            ? Effect.succeed(result)
            : runClaudeAttempt(withImages, [...refused, option]);
        }),
      );

    const rawStdout = yield* runClaudeAttempt(true).pipe(
      // Text-only models (custom models behind Anthropic-compatible endpoints) reject image blocks.
      Effect.filterOrElse(
        (result) => result.exitCode === 0 || imageStdin === undefined,
        (imageResult) =>
          runClaudeAttempt(false).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                const imageFailure = `${imageResult.stdout}\n${imageResult.stderr}`;
                if (result.exitCode === 0 && IMAGES_UNSUPPORTED.test(imageFailure)) {
                  textOnlyModels.add(apiModelId);
                }
              }),
            ),
          ),
      ),
      Effect.flatMap(({ stdout, stderr, exitCode }) => {
        if (exitCode === 0) return Effect.succeed(stdout);
        const stderrDetail = stderr.trim();
        const stdoutDetail = stdout.trim();
        const detail =
          claudeErrorResult(stdoutDetail) ??
          (stderrDetail.length > 0 ? stderrDetail : stdoutDetail);
        // An error result can still report what the request used.
        return reportTextGenerationUsage(claudeTextGenerationUsage(stdout)).pipe(
          Effect.andThen(
            Effect.fail(
              new TextGenerationError({
                operation,
                detail:
                  detail.length > 0
                    ? `Claude CLI command failed: ${detail}`
                    : `Claude CLI command failed with code ${exitCode}.`,
              }),
            ),
          ),
        );
      }),
      Effect.scoped,
      Effect.timeoutOption(investigate?.timeoutMs ?? timeoutMs ?? CLAUDE_TIMEOUT_MS),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new TextGenerationError({ operation, detail: "Claude CLI request timed out." }),
            ),
          onSome: (value) => Effect.succeed(value),
        }),
      ),
    );

    yield* reportTextGenerationUsage(claudeTextGenerationUsage(rawStdout));
    const output = yield* decodeClaudeOutput(rawStdout).pipe(
      Effect.catchTags({
        SchemaError: (cause) =>
          Effect.fail(
            new TextGenerationError({
              operation,
              detail: "Claude CLI returned unexpected output format.",
              cause,
            }),
          ),
      }),
    );
    const envelope = isClaudeOutputEnvelope(output)
      ? output
      : output.findLast((message) => message.type === "result");

    const decodeOutput = Schema.decodeEffect(outputSchemaJson);
    return yield* decodeOutput(envelope?.structured_output).pipe(
      Effect.catchTags({
        SchemaError: (cause) =>
          Effect.fail(
            new TextGenerationError({
              operation,
              detail: "Claude returned invalid structured output.",
              cause,
            }),
          ),
      }),
    );
  });

  const runner: TextGenerationOperations.Runner = (request) =>
    Effect.scoped(runClaudeJson(request));
  return {
    ...TextGenerationOperations.fromRunner("ClaudeTextGeneration", runner, {
      enforcesOutputSchema: true,
    }),
    reviewTaskResult: TextGenerationOperations.evidenceReviewer(runner),
    verifyCheckWithPreview: TextGenerationOperations.previewVerifier(runner),
  };
});
