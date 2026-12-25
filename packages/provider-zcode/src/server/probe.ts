import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  DEFAULT_TIMEOUT_MS,
  resolveProviderProbeTimeoutMs,
} from "@t3tools/provider-core/server/snapshotProbe";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as EffectAcpSchema from "effect-acp/compat";

import { ZCODE_PROBE_CLIENT_NAME } from "./constants.ts";
import { zcodeProbeEnvironment, zcodeSpawn } from "./launch.ts";

/** What a conversation would start with. */
export interface ZCodeCatalog {
  readonly initializeResult: EffectAcpSchema.InitializeResponse;
  readonly configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>;
  readonly commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>;
}

/**
 * Asks the adapter for its models, options and commands. Under this client name it answers from
 * local files: no ZCode process, no network, no saved conversation and no use of the plan. Never
 * set an option here, since even one starts ZCode and reads the plan allowance.
 */
export const probeZCodeCatalog = Effect.fn("ZCode.probeCatalog")(
  function* (input: {
    readonly executable: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly cwd: string;
  }) {
    const runtime = yield* AcpSessionRuntime.make({
      spawn: zcodeSpawn({ ...input, environment: zcodeProbeEnvironment(input.environment) }),
      cwd: input.cwd,
      clientCapabilities: {},
      clientInfo: { name: ZCODE_PROBE_CLIENT_NAME, version: "0.0.0" },
      authenticateOnAuthRequired: false,
    });
    const commands = yield* Deferred.make<ReadonlyArray<EffectAcpSchema.AvailableCommand>>();
    yield* runtime.handleSessionUpdate(({ update }) =>
      update.sessionUpdate === "available_commands_update"
        ? Deferred.succeed(commands, update.availableCommands).pipe(Effect.asVoid)
        : Effect.void,
    );
    const started = yield* runtime.start();
    return {
      initializeResult: started.initializeResult,
      configOptions: yield* runtime.getConfigOptions,
      // Sent before the answer on ACP v2, and right after it on v1.
      commands: yield* Deferred.await(commands).pipe(
        Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.succeed([]) }),
      ),
    } satisfies ZCodeCatalog;
  },
  Effect.scoped,
  (effect, input) =>
    effect.pipe(
      Effect.timeout(
        resolveProviderProbeTimeoutMs("zcode", DEFAULT_TIMEOUT_MS * 5, input.environment),
      ),
    ),
);
