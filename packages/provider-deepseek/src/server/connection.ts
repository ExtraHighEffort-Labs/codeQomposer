import type { AcpConnectionOptions } from "@t3tools/provider-acp/server/connection";
import { loadProviderModule } from "@t3tools/provider-core/server/lazyAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { AuthStatusResponse } from "effect-acp/compat";
import type * as EffectAcpErrors from "effect-acp/errors";

import type { DeepSeekHarnessSettings } from "../settings.ts";
import { harnessEnvironment, harnessSpawn } from "./environment.ts";
import type { DeepSeekHarnessInstallation } from "./installation.ts";

/** What every part of one provider instance needs to start the adapter. */
export interface DeepSeekInstance {
  readonly settings: DeepSeekHarnessSettings;
  /** The server's environment with the instance's own variables. */
  readonly environment: NodeJS.ProcessEnv;
  readonly home: string;
  /** For connections that belong to no project. */
  readonly cwd: string;
  readonly installation: DeepSeekHarnessInstallation["Service"];
}

/** Keeps the installed versions on disk until the scope closes. */
export const acquireHarness = (instance: DeepSeekInstance) =>
  instance.installation
    .overridesFor(instance.settings)
    .pipe(Effect.flatMap(instance.installation.acquire));

/** Starts the adapter for account and conversation management. Never opens a conversation. */
export const openHarnessConnection = Effect.fn("DeepSeekHarness.openConnection")(function* (
  instance: DeepSeekInstance,
  options: Omit<AcpConnectionOptions, "spawn" | "cwd"> & { readonly forSignIn?: boolean },
) {
  const { forSignIn, ...connectionOptions } = options;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const installation = yield* acquireHarness(instance);
  const { openAcpConnection } = yield* loadProviderModule(
    () => import("@t3tools/provider-acp/server/connection"),
  );
  return yield* openAcpConnection({
    ...connectionOptions,
    cwd: instance.cwd,
    spawn: harnessSpawn({
      installation,
      path,
      platform,
      cwd: instance.cwd,
      environment: harnessEnvironment({
        environment: instance.environment,
        platform,
        path,
        installation,
        home: instance.home,
        allowApiKeyBilling: instance.settings.allowApiKeyBilling,
        ...(forSignIn === undefined ? {} : { forSignIn }),
      }),
    }),
  });
});

const AUTH_STATUS_WAIT = "30 seconds";

/**
 * The account an adapter reports. A slow check first answers "unknown" and follows up with a
 * notification, and later ones arrive whenever another app signs in or out.
 */
export const makeAuthStatus = Effect.gen(function* () {
  const latest = yield* SubscriptionRef.make<AuthStatusResponse | undefined>(undefined);
  const read = Effect.fn("DeepSeekHarness.readAuthStatus")(function* (
    request: Effect.Effect<AuthStatusResponse, EffectAcpErrors.AcpError>,
  ) {
    yield* SubscriptionRef.set(latest, undefined);
    const answer = yield* request;
    // A notification that overtook the answer is newer than it.
    if (answer.state !== "unknown") {
      return yield* SubscriptionRef.updateAndGet(latest, (current) => current ?? answer).pipe(
        Effect.map((current) => current ?? answer),
      );
    }
    const settled = yield* SubscriptionRef.changes(latest).pipe(
      Stream.filter((status) => status !== undefined && status.state !== "unknown"),
      Stream.runHead,
      Effect.timeoutOption(AUTH_STATUS_WAIT),
    );
    return Option.getOrUndefined(Option.flatten(settled)) ?? answer;
  });
  return {
    onUpdate: (status: AuthStatusResponse) => SubscriptionRef.set(latest, status),
    latest: SubscriptionRef.get(latest),
    read,
  };
});
