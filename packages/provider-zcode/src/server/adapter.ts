import type { ProviderInstanceId, ProviderTurnId } from "@t3tools/contracts";
import {
  type AcpAdapterFlavor,
  type AcpAdapterOptions,
  type AcpAdapterRuntimeInput,
  makeAcpAdapter,
} from "@t3tools/provider-acp/server/adapter";
import type { AcpSessionRuntime } from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import { extractAcpSubagentSessionEvent } from "@t3tools/provider-acp/server/subagentSessions";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { resolveSelfInvocation, type SelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpErrors from "effect-acp/errors";

import {
  ignoreZCodeUpdate,
  makeZCodeAcpRuntime,
  isZCodeTurnStart,
  makeZCodeSteering,
  normalizeZCodeUpdate,
  stopUnsentZCodeMessage,
  zcodeApprovalOptions,
  zcodeApprovalPresentation,
  zcodePermissionDisposition,
  zcodeSessionConfigForPolicy,
} from "./acpSupport.ts";
import {
  ZCODE_DISPLAY_NAME,
  ZCODE_DRIVER_KIND,
  ZCODE_MODE_CONFIG_ID,
  ZCODE_PERMISSIONS_CONFIG_ID,
  ZCodeProviderCapabilities,
} from "./constants.ts";
import { zcodePromptFailure, zcodeRequiresSignIn } from "./failure.ts";

/** ZCode takes a few seconds to start with the first message of a chat. */
const PROMPT_START_BOUND = "15 seconds";

interface ZCodeAdapterOptions {
  readonly instanceId: ProviderInstanceId;
  readonly selfInvocation: SelfInvocation;
  /**
   * The program to run and its environment, held for the session: an update must not remove files
   * that a conversation still uses. Fails when ZCode is not installed or not signed in.
   */
  readonly acquireLaunch: Effect.Effect<
    { readonly executable: string; readonly environment: NodeJS.ProcessEnv },
    EffectAcpErrors.AcpError,
    Scope.Scope
  >;
  /** When the used-up plan window starts over, if it was read. */
  readonly planResetsAt?: () => string | undefined;
  readonly continuationRequests?: AcpAdapterOptions["continuationRequests"];
  readonly nativeLogging?: AcpAdapterOptions["nativeLogging"];
  readonly testHooks?: AcpAdapterOptions["testHooks"];
  readonly makeRuntime?: AcpAdapterFlavor["makeRuntime"];
  readonly assertComplete?: AcpAdapterFlavor["assertComplete"];
}

type Session = ProviderAdapter.ProviderAdapterSessionRuntime;

/**
 * The shared adapter holds a cancel until ZCode starts the message. One that still waits to go out
 * would be sent and run meanwhile, so Stop ends it first. A late Stop for an earlier turn must not.
 */
const withStopForUnsentMessage = (
  session: Session,
  stopUnsent: (sessionId: string) => Effect.Effect<void>,
): Session => {
  let newestTurn: ProviderTurnId | undefined;
  return {
    ...session,
    get providerSession() {
      return session.providerSession;
    },
    events: Stream.tap(session.events, (event) =>
      Effect.sync(() => {
        if (event.type === "provider_turn.updated" && event.providerTurn.status === "running") {
          newestTurn = event.providerTurn.id;
        }
      }),
    ),
    startTurn: (input) =>
      Effect.andThen(
        Effect.sync(() => {
          newestTurn = undefined;
        }),
        session.startTurn(input),
      ),
    interruptTurn: (input) =>
      Effect.suspend(() => {
        const sessionId = input.providerThread.nativeThreadRef?.nativeId;
        return input.providerTurnId === newestTurn && sessionId != null
          ? stopUnsent(sessionId)
          : Effect.void;
      }).pipe(Effect.andThen(session.interruptTurn(input))),
  };
};

export const makeZCodeAdapter = Effect.fn("makeZCodeAdapter")(function* (
  options: ZCodeAdapterOptions,
) {
  const startRuntime: AcpAdapterFlavor["makeRuntime"] =
    options.makeRuntime ??
    Effect.fn("ZCodeAdapter.makeRuntime")(function* (input: AcpAdapterRuntimeInput) {
      const { executable, environment } = yield* options.acquireLaunch;
      return yield* makeZCodeAcpRuntime({
        ...input,
        instanceId: options.instanceId,
        executable,
        environment,
      });
    });
  const runtimes = new Set<AcpSessionRuntime["Service"]>();
  const flavor: AcpAdapterFlavor = {
    driver: ZCODE_DRIVER_KIND,
    runtimeHarness: ZCODE_DISPLAY_NAME,
    capabilities: ZCodeProviderCapabilities,
    makeRuntime: (input) =>
      Effect.tap(startRuntime(input), (runtime) =>
        Effect.acquireRelease(
          Effect.sync(() => runtimes.add(runtime)),
          () => Effect.sync(() => runtimes.delete(runtime)),
        ),
      ),
    promptFailure: (cause) => zcodePromptFailure(cause, options.planResetsAt?.()),
    requiresSignIn: zcodeRequiresSignIn,
    // These take effect only when the adapter answers with ACP v2.
    followAgentWorkState: true,
    extractSubagentSessionEvent: extractAcpSubagentSessionEvent,
    // ZCode's own fork puts workspace files back to an earlier state and leaves out the last reply.
    sessionFork: { supported: () => false },
    steering: makeZCodeSteering(),
    // A steer that overtakes its own message starts a turn, and the message then waits behind it.
    cancelAfterPromptStarts: {
      isStart: isZCodeTurnStart,
      bound: PROMPT_START_BOUND,
    },
    compactViaAdvertisedCommand: true,
    ignoreSessionUpdate: ignoreZCodeUpdate,
    normalizeSessionUpdate: normalizeZCodeUpdate,
    // The policy writes these two, so an old saved choice must not widen what the mode allows.
    ownedModelOptionIds: [ZCODE_PERMISSIONS_CONFIG_ID, ZCODE_MODE_CONFIG_ID],
    sessionConfigForPolicy: zcodeSessionConfigForPolicy,
    permissionDisposition: zcodePermissionDisposition,
    approvalOptions: zcodeApprovalOptions,
    approvalPresentation: zcodeApprovalPresentation,
    // Worker agents and background commands live in the adapter's process.
    backgroundTasksEndWithProcess: true,
    ...(options.assertComplete === undefined ? {} : { assertComplete: options.assertComplete }),
  };

  const adapter = yield* makeAcpAdapter({
    instanceId: options.instanceId,
    flavor,
    selfInvocation: options.selfInvocation,
    ...(options.continuationRequests === undefined
      ? {}
      : { continuationRequests: options.continuationRequests }),
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
    ...(options.testHooks === undefined ? {} : { testHooks: options.testHooks }),
  });
  const stopUnsent = (sessionId: string) =>
    Effect.forEach(runtimes, (runtime) => stopUnsentZCodeMessage(runtime, sessionId), {
      discard: true,
    });
  return ProviderAdapter.ProviderAdapter.of({
    ...adapter,
    openSession: Effect.fn("ZCodeAdapter.openSession")(function* (input) {
      return withStopForUnsentMessage(yield* adapter.openSession(input), stopUnsent);
    }),
  });
});

export type ZCodeAdapterEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

/** The adapter as the server runs it, with its logging and its queue for work ZCode starts itself. */
export const makeHostedZCodeAdapter = Effect.fn("makeHostedZCodeAdapter")(function* (
  options: Pick<ZCodeAdapterOptions, "instanceId" | "acquireLaunch" | "planResetsAt">,
) {
  const loggers = yield* ProviderEventLoggers.ProviderEventLoggers;
  const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
  return yield* makeZCodeAdapter({
    ...options,
    selfInvocation: yield* resolveSelfInvocation(),
    continuationRequests: yield* ProviderContinuationRequests.ProviderContinuationRequests,
    nativeLogging: (threadId) =>
      makeNativeLogger({
        nativeEventLogger: loggers.native,
        provider: ZCODE_DRIVER_KIND,
        threadId,
      }),
  });
});
