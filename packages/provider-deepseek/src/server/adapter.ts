import type { ModelSelection, OrchestrationV2ProviderThread } from "@t3tools/contracts";
import {
  type AcpAdapterFlavor,
  type AcpAdapterRuntimeInput,
  acpSteerRefused,
  makeAcpAdapter,
} from "@t3tools/provider-acp/server/adapter";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import { extractAcpSubagentSessionEvent } from "@t3tools/provider-acp/server/subagentSessions";
import {
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
  ProviderAdapterDriverCreateError,
} from "@t3tools/provider-core/server/adapterDriver";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { AgentScopeThreadId } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation, type SelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { identity } from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";

import type { DeepSeekHarnessSettings } from "../settings.ts";
import { makeHarnessBilling } from "./billedRoute.ts";
import {
  AUTH_REQUIRED,
  isAcpRequestError,
  isAdapterSignInError,
  isSignInError,
} from "./billing.ts";
import type { DeepSeekInstance } from "./connection.ts";
import { DEEPSEEK_HARNESS_PROVIDER, DeepSeekHarnessCapabilities } from "./constants.ts";
import { hasEnvironmentApiKey, windowsTempFolder } from "./environment.ts";
import {
  DEFAULT_MODE,
  DEFAULT_MODEL_SLUG,
  FLASH_MODEL,
  MODE_OPTION_ID,
  MODEL_OPTION_ID,
} from "./models.ts";
import {
  answerableOptions,
  harnessPermissionDisposition,
  nameFilesOnce,
  PERMISSIONS_OPTION_ID,
  presetForPolicy,
} from "./permissions.ts";
import {
  decodeSteerAnswer,
  forksFromMessage,
  HARNESS_COMMANDS,
  isRetryNotice,
  isShownByApp,
  speaksV2,
  steerReceipts,
  takesSteering,
  turnUsage,
  withoutUnreadSteerError,
} from "./protocol.ts";
import { makeRefusedSandboxFolder, sandboxNotice } from "./sandboxNotice.ts";
import {
  type ConversationMemory,
  type DeepSeekGuardedRuntime,
  type DeepSeekRuntimeGuards,
  guardRuntime,
  makeDeepSeekSessionRuntime,
  SentByPerson,
} from "./sessionRuntime.ts";

type Runtime = AcpSessionRuntime.AcpSessionRuntime["Service"];
type AcpAdapterOptions = Parameters<typeof makeAcpAdapter>[0];
type ConfigOptions = ReadonlyArray<EffectAcpSchema.SessionConfigOption>;

const STEERING_METHOD = "_session/steering";
const MAX_STEER_BYTES = 64 * 1024;

const steering: NonNullable<AcpAdapterFlavor["steering"]> = {
  supported: takesSteering,
  send: Effect.fn("DeepSeekHarness.steer")(function* (runtime, sessionId, text) {
    if (text.trim() === "" || new TextEncoder().encode(text).length > MAX_STEER_BYTES) {
      return acpSteerRefused;
    }
    const answer = yield* runtime
      .request(STEERING_METHOD, { sessionId, prompt: [{ type: "text", text }] })
      .pipe(
        // -32600: this turn already holds as many messages as Harness takes.
        Effect.catchTags({
          AcpRequestError: (error) =>
            error.code === -32600
              ? Effect.succeed({ outcome: "promptRequired" })
              : Effect.fail(error),
        }),
      );
    const decoded = Option.getOrUndefined(decodeSteerAnswer(answer));
    if (decoded === undefined) {
      return yield* new EffectAcpErrors.AcpRequestError({
        code: -32603,
        errorMessage: "DeepSeek Harness did not confirm the message.",
        method: STEERING_METHOD,
      });
    }
    return decoded.outcome === "queued" ? decoded.messageId : acpSteerRefused;
  }),
  injectedSteerId: ({ update }) =>
    update.sessionUpdate === "user_message" && update.messageId.startsWith("steer-")
      ? update.messageId
      : undefined,
  steerReceipts,
};

/** Harness copies the dialogue up to and including the reply to the message it is given. */
const forkFromTurn: NonNullable<AcpAdapterFlavor["forkFromTurn"]> = {
  supported: forksFromMessage,
  nativeTurnId: ({ update }) =>
    update.sessionUpdate === "user_message" ? update.messageId : undefined,
  acceptedTurnId: (accepted) => accepted.messageId,
  keepsLatestTurnId: true,
  forkParams: (messageId) => ({ messageId }),
};

// The adapter reports these with one general code, so its fixed English text is all there is.
const USAGE_LIMITS: Readonly<Record<string, string>> = {
  "DeepSeek reported insufficient balance or quota.":
    "DeepSeek reports that this account has no balance or quota left. Check your DeepSeek account, then try again.",
  "DeepSeek rate limit reached.":
    "DeepSeek's rate limit was reached. Wait a moment, then try again.",
};
// The adapter checks once more right before it sends, and names settings that users never see.
const SIGN_IN_CHANGES: ReadonlyArray<readonly [said: string, message: string]> = [
  [
    "The DeepSeek account is signed out.",
    "Your DeepSeek account is signed out, so this message was not sent. Sign in again, then send it again.",
  ],
  [
    "Harness credentials changed.",
    "The DeepSeek sign-in just changed, so this message was not sent. Send it again.",
  ],
];
const isRetryable = (data: unknown) =>
  typeof data === "object" && data !== null && "retryable" in data && data.retryable === true;

function deepSeekPromptFailure(cause: unknown) {
  if (!isAcpRequestError(cause)) return makeProviderFailure({ cause, class: "provider_error" });
  const code = String(cause.code);
  const usageLimit = USAGE_LIMITS[cause.errorMessage];
  if (usageLimit !== undefined) {
    return makeProviderFailure({ cause, code, message: usageLimit, class: "usage_limit" });
  }
  if (isSignInError(cause)) {
    return makeProviderFailure({
      cause,
      code,
      message:
        SIGN_IN_CHANGES.find(([said]) => cause.errorMessage.includes(said))?.[1] ??
        cause.errorMessage,
      class: "permission_error",
    });
  }
  if (cause.code === -32600 && isRetryable(cause.data)) {
    return makeProviderFailure({
      cause,
      code,
      message:
        "DeepSeek Harness has too many messages waiting, so this one was not sent. Wait for a turn to finish, then send it again.",
      class: "provider_error",
    });
  }
  return makeProviderFailure({
    cause,
    code,
    message: cause.errorMessage,
    class: cause.code === -32602 ? "validation_error" : "provider_error",
  });
}

const OPEN_ELSEWHERE = "Session is already open in another connection.";

/**
 * Harness lets one app write to a conversation at a time. The app would take any other failure to
 * reopen one as a lost conversation and continue in a new session, without the original.
 */
function threadInUse(
  error: ProviderAdapter.ProviderAdapterError,
  providerThreadId: OrchestrationV2ProviderThread["id"],
): ProviderAdapter.ProviderAdapterThreadInUseError | undefined {
  const cause = "cause" in error ? error.cause : undefined;
  return isAcpRequestError(cause) &&
    cause.code === -32600 &&
    cause.errorMessage.includes(OPEN_ELSEWHERE)
    ? new ProviderAdapter.ProviderAdapterThreadInUseError({
        driver: DEEPSEEK_HARNESS_PROVIDER,
        providerThreadId,
        detail:
          "This conversation is open in another app that uses DeepSeek Harness, so nothing was sent. Close it there, then send your message again.",
        // A request error in here would read as a failed reload, which starts a new session.
        cause: cause.errorMessage,
      })
    : undefined;
}

const adaptSession = (
  session: ProviderAdapter.ProviderAdapterSessionRuntime,
): ProviderAdapter.ProviderAdapterSessionRuntime => ({
  ...session,
  get providerSession() {
    return session.providerSession;
  },
  ...(session.compactThread === undefined
    ? {}
    : {
        compactThread: (input) =>
          session.compactThread!(input).pipe(
            Effect.provideService(SentByPerson, input.sentByPerson === true),
          ),
      }),
  resumeThread: (input) =>
    session
      .resumeThread(input)
      .pipe(Effect.mapError((error) => threadInUse(error, input.providerThread.id) ?? error)),
  // A conversation whose process ended is reopened by its next turn.
  startTurn: (input) =>
    session.startTurn(input).pipe(
      Effect.mapError((error) => {
        const cause = threadInUse(error, input.providerThread.id);
        return cause === undefined
          ? error
          : new ProviderAdapter.ProviderAdapterTurnStartError({
              driver: DEEPSEEK_HARNESS_PROVIDER,
              threadId: input.threadId,
              providerThreadId: input.providerThread.id,
              runId: input.runId,
              cause,
              refusedBeforePrompt: true,
            });
      }),
      Effect.provideService(SentByPerson, input.sentByPerson === true),
    ),
});

const RETRY_FAILURE = makeProviderFailure({
  message: "The connection to DeepSeek was interrupted. DeepSeek Harness is trying again.",
  class: "transport_error",
});

/** Writes the thread's model. Harness knows further ids only while it runs, so it starts first. */
const applyModel = Effect.fn("DeepSeekHarness.applyModel")(function* (
  runtime: Runtime,
  selection: ModelSelection,
  defaultModel: Effect.Effect<string>,
) {
  const requested = selection.model.trim();
  const model =
    requested === "" || requested === DEFAULT_MODEL_SLUG ? yield* defaultModel : requested;
  const find = (options: ConfigOptions) => options.find((option) => option.id === MODEL_OPTION_ID);
  const option = find(yield* runtime.getConfigOptions);
  if (option?.type !== "select") return undefined;
  if (option.currentValue === model) return model;
  const lists = (candidate: typeof option) =>
    candidate.options.some((entry) =>
      "value" in entry
        ? entry.value === model
        : entry.options.some((choice) => choice.value === model),
    );
  if (!lists(option)) {
    // Writing the narrowest preset, which any access mode allows, starts Harness at once.
    yield* runtime.setConfigOption(PERMISSIONS_OPTION_ID, "read-only", {
      resendCurrentValue: true,
    });
  }
  yield* runtime.setConfigOption(MODEL_OPTION_ID, model, { allowUnlistedValue: true });
  return model;
});

/** The signed-in user the way Windows names one, for a command the user runs. */
const windowsAccount = Effect.gen(function* () {
  const domain = (yield* HostProcess.Environment)["USERDOMAIN"];
  const user = (yield* HostProcess.Username) ?? "your-account-name";
  return domain ? `${domain}\\${user}` : user;
});

export interface DeepSeekHarnessAdapterOptions {
  readonly instanceId: AcpAdapterOptions["instanceId"];
  readonly guards: Omit<DeepSeekRuntimeGuards, "memory" | "policy">;
  readonly makeRuntime: AcpAdapterFlavor["makeRuntime"];
  /** What the adapter process inherits, apart from a conversation's own variables. */
  readonly environment: NodeJS.ProcessEnv;
  readonly selfInvocation: SelfInvocation;
  readonly continuationRequests: NonNullable<AcpAdapterOptions["continuationRequests"]>;
  readonly nativeLogging?: AcpAdapterOptions["nativeLogging"];
  /** Harness's id for the "default" model. */
  readonly defaultModel?: Effect.Effect<string>;
  /** Takes the models of a running conversation, which can be more than a check finds. */
  readonly onModels?: (
    models: ReadonlyArray<{ readonly value: string; readonly name: string }>,
  ) => Effect.Effect<void>;
  readonly assertComplete?: Effect.Effect<void, EffectAcpErrors.AcpError>;
  readonly testHooks?: AcpAdapterOptions["testHooks"];
}

export const makeDeepSeekHarnessAdapter = Effect.fn("makeDeepSeekHarnessAdapter")(function* (
  options: DeepSeekHarnessAdapterOptions,
) {
  const reportRetry = new WeakMap<Runtime, (sessionId: string) => Effect.Effect<void>>();
  const choosePreset = new WeakMap<Runtime, DeepSeekGuardedRuntime["choosePreset"]>();
  const memories = new Map<string, ConversationMemory>();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const account = yield* windowsAccount;

  const makeRuntime = Effect.fn("DeepSeekHarness.makeRuntime")(function* (
    input: AcpAdapterRuntimeInput,
  ) {
    const scope = yield* Effect.scope;
    const threadId = yield* AgentScopeThreadId;
    const memory = (threadId === undefined ? undefined : memories.get(threadId)) ?? {
      toldFolders: new Set<string>(),
    };
    if (threadId !== undefined) memories.set(threadId, memory);
    const guard = yield* guardRuntime(yield* options.makeRuntime(input), {
      ...options.guards,
      memory,
      policy: input.runtimePolicy,
    });
    const guarded = guard.runtime;
    // Harness names the real folder where the conversation's own path is a link.
    const realFolder = yield* fs.realPath(input.cwd).pipe(Effect.orElseSucceed(() => input.cwd));
    const temp = windowsTempFolder({ ...options.environment, ...input.processEnvironment });
    const refusedSandboxFolder = makeRefusedSandboxFolder({
      workspace: [input.cwd, realFolder],
      temp: temp === undefined ? [] : [temp],
    });
    let deliver: Parameters<Runtime["handleSessionUpdate"]>[0] = () => Effect.void;
    // The answer that opens a session lists its commands, but the app only reads an update.
    const announcing = (
      open: Effect.Effect<AcpSessionRuntime.AcpSessionRuntimeStartResult, EffectAcpErrors.AcpError>,
    ) =>
      open.pipe(
        Effect.tap((started) => {
          activeSessionId = started.sessionId;
          return speaksV2(started.initializeResult)
            ? deliver({
                sessionId: started.sessionId,
                update: {
                  sessionUpdate: "available_commands_update",
                  availableCommands: [...HARNESS_COMMANDS],
                },
              })
            : Effect.void;
        }),
      );
    let stopped = false;
    let activeSessionId: string | undefined;
    /** Harness reports a turn as cancelled when DeepSeek rejects the account in the middle of it. */
    const explainCancelledTurn = Effect.fn("DeepSeekHarness.explainCancelledTurn")(function* (
      notification: EffectAcpSchema.SessionNotification,
      update: Extract<
        EffectAcpSchema.SessionNotification["update"],
        { readonly sessionUpdate: "state_update"; readonly state: "idle" }
      >,
      handler: typeof deliver,
    ) {
      const message = yield* guard.signedOutMessage;
      yield* handler(
        message === undefined
          ? notification
          : {
              ...notification,
              update: { ...update, stopReason: "error", error: { code: AUTH_REQUIRED, message } },
            },
      );
    });
    /** Harness's own text names no choice the app offers, so the first failure in a folder does. */
    const explainSandbox = Effect.fnUntraced(function* (
      notification: EffectAcpSchema.SessionNotification,
    ) {
      const folder = refusedSandboxFolder(notification);
      // Before the conversation is open, its history is replayed.
      if (activeSessionId === undefined) return;
      if (folder === undefined || memory.toldFolders.has(folder)) return;
      memory.toldFolders.add(folder);
      yield* deliver(sandboxNotice(activeSessionId, folder, account));
    });
    const runtime: Runtime = {
      ...guarded,
      handleRequestPermission: (handler) =>
        guarded.handleRequestPermission((request, context) =>
          handler(nameFilesOnce(request, input.cwd, path), context),
        ),
      start: () => announcing(guarded.start()),
      newSession: (activation) => announcing(guarded.newSession(activation)),
      loadSession: (...session) => announcing(guarded.loadSession(...session)),
      resumeSession: (...session) => announcing(guarded.resumeSession(...session)),
      forkSession: (...session) => announcing(guarded.forkSession(...session)),
      handleSessionUpdate: (handler) => {
        deliver = handler;
        return guarded.handleSessionUpdate((notification) => {
          const { sessionId, update } = notification;
          if (isRetryNotice(notification)) {
            return reportRetry.get(runtime)?.(sessionId) ?? handler(notification);
          }
          return !stopped &&
            sessionId === activeSessionId &&
            update.sessionUpdate === "state_update" &&
            update.state === "idle" &&
            update.stopReason === "cancelled"
            ? // The question about the account is only answered once this handler returns.
              explainCancelledTurn(notification, update, handler).pipe(
                Effect.ignore({ log: true }),
                Effect.forkIn(scope),
                Effect.asVoid,
              )
            : handler(notification).pipe(Effect.andThen(explainSandbox(notification)));
        });
      },
      prompt: (payload, promptOptions) =>
        Effect.suspend(() => {
          stopped = false;
          return guarded.prompt(payload, promptOptions);
        }),
      cancel: Effect.suspend(() => {
        stopped = true;
        return guarded.cancel;
      }),
    };
    choosePreset.set(runtime, guard.choosePreset);
    return runtime;
  });

  const flavor: AcpAdapterFlavor = {
    driver: DEEPSEEK_HARNESS_PROVIDER,
    runtimeHarness: "DeepSeek",
    capabilities: DeepSeekHarnessCapabilities,
    makeRuntime,
    deferMcpTools: "proxy",
    // Settles a turn when Harness reports idle, after its teammates have reported back.
    followAgentWorkState: true,
    // Harness ends its background commands together with the adapter process.
    backgroundTasksEndWithProcess: true,
    requiresSignIn: isSignInError,
    promptFailure: deepSeekPromptFailure,
    // A new process starts on the current sign-in.
    restartRuntimeAfterPromptError: isAdapterSignInError,
    applyModelSelection: ({ runtime, modelSelection }) =>
      (choosePreset.get(runtime)?.(modelSelection) ?? Effect.void).pipe(
        Effect.andThen(
          applyModel(runtime, modelSelection, options.defaultModel ?? Effect.succeed(FLASH_MODEL)),
        ),
      ),
    ownedModelOptionIds: [PERMISSIONS_OPTION_ID],
    sessionConfigForPolicy: (policy) => [
      { id: PERMISSIONS_OPTION_ID, value: presetForPolicy(policy) },
      // Harness saves plan mode with the conversation. The shared adapter turns it on again after
      // this for a plan turn, so what it returns to is never a saved plan mode.
      { id: MODE_OPTION_ID, value: DEFAULT_MODE },
    ],
    permissionDisposition: harnessPermissionDisposition,
    answerablePermissionOptions: answerableOptions,
    compactViaAdvertisedCommand: true,
    steering,
    forkFromTurn,
    sessionFork: { supported: forksFromMessage, resumesCopy: true },
    turnUsage,
    extractSubagentSessionEvent: extractAcpSubagentSessionEvent,
    ignoreSessionUpdate: isShownByApp,
    normalizeSessionUpdate: withoutUnreadSteerError,
    registerExtensions: ({ runtime, reportProviderRetry }) =>
      Effect.sync(() => {
        reportRetry.set(runtime, (sessionId) =>
          reportProviderRetry({ sessionId, failure: RETRY_FAILURE }),
        );
      }),
    onSessionConfigurationUpdate: (configOptions) => {
      const option = configOptions.find((entry) => entry.id === MODEL_OPTION_ID);
      return option?.type === "select"
        ? (options.onModels?.(
            option.options.flatMap((entry) => ("value" in entry ? [entry] : entry.options)),
          ) ?? Effect.void)
        : Effect.void;
    },
    ...(options.assertComplete === undefined ? {} : { assertComplete: options.assertComplete }),
  };
  const adapter = yield* makeAcpAdapter({
    instanceId: options.instanceId,
    flavor,
    selfInvocation: options.selfInvocation,
    continuationRequests: options.continuationRequests,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
    ...(options.testHooks === undefined ? {} : { testHooks: options.testHooks }),
  });
  return ProviderAdapter.ProviderAdapter.of({
    ...adapter,
    openSession: Effect.fn("DeepSeekHarness.openSession")(function* (input) {
      return adaptSession(yield* adapter.openSession(input));
    }),
  });
});

export type DeepSeekHarnessAdapterDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost
  | SecureRandom.SecureRandom;

export const makeDeepSeekHarnessAdapterDriver = (
  instance: DeepSeekInstance,
  options: Pick<DeepSeekHarnessAdapterOptions, "defaultModel" | "onModels"> & {
    /** Refuses to start while the sign-in changes, and ends the process when it does. */
    readonly withAccess?: ProviderAuthController["withAccess"];
  },
): ProviderAdapterDriver<DeepSeekHarnessSettings, DeepSeekHarnessAdapterDriverEnv> => ({
  create: Effect.fn("DeepSeekHarnessAdapterDriver.create")(
    function* (input: ProviderAdapterDriverCreateInput<DeepSeekHarnessSettings>) {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const loggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      const { withAccess, ...adapterOptions } = options;
      return yield* makeDeepSeekHarnessAdapter({
        ...adapterOptions,
        instanceId: input.instanceId,
        environment: instance.environment,
        selfInvocation: yield* resolveSelfInvocation(),
        continuationRequests: yield* ProviderContinuationRequests.ProviderContinuationRequests,
        guards: {
          allowApiKeyBilling: instance.settings.allowApiKeyBilling,
          environmentApiKey: hasEnvironmentApiKey(instance.environment, platform),
          billing: yield* makeHarnessBilling(instance.home),
        },
        makeRuntime: (runtimeInput) =>
          (withAccess ?? identity)(makeDeepSeekSessionRuntime(instance, runtimeInput)).pipe(
            Effect.mapError((error) =>
              error._tag === "ProviderSetupError"
                ? new EffectAcpErrors.AcpRequestError({
                    code: -32603,
                    errorMessage: error.detail,
                  })
                : error,
            ),
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          ),
        nativeLogging: (threadId) =>
          makeNativeLogger({
            nativeEventLogger: loggers.native,
            provider: DEEPSEEK_HARNESS_PROVIDER,
            threadId,
          }),
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: DEEPSEEK_HARNESS_PROVIDER,
              instanceId: input.instanceId,
              detail: "Failed to create the DeepSeek Harness adapter.",
              cause,
            }),
        ),
      ),
  ),
});
