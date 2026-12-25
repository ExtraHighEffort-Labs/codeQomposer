import { ProviderSetupError, type ProviderInstanceId } from "@t3tools/contracts";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { deepSeekBilling, isAcpRequestError } from "./billing.ts";
import { deliverCallback, validateCallback } from "./callback.ts";
import { type DeepSeekInstance, makeAuthStatus, openHarnessConnection } from "./connection.ts";
import { DEEPSEEK_HARNESS_NAME } from "./constants.ts";

const ACCOUNT_METHOD_ID = "deepseek-account";
// Harness gives its own sign-in page ten minutes.
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const SIGN_OUT_TIMEOUT = "1 minute";

const SIGNED_OUT =
  "Signed out. Other apps on this computer that use the same Harness home are signed out too.";

const isSetupError = Schema.is(ProviderSetupError);

// The adapter's own texts for these outcomes. Anything else stays in the server log.
const SIGN_IN_FAILURES: Readonly<Record<string, string>> = {
  "Sign-in was cancelled.": "Sign-in was cancelled. Start again when you are ready.",
  "The sign-in page expired. Try again.": "The sign-in page expired. Start sign-in again.",
  "Another sign-in or sign-out is still running.":
    "Another sign-in or sign-out is still running. Wait a moment, then try again.",
};

export const makeDeepSeekHarnessAuth = Effect.fn("makeDeepSeekHarnessAuth")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly instance: DeepSeekInstance;
  /** Names the real Harness home, so every instance on it shares one sign-in. */
  readonly homeKey: string;
  /** Ends every agreement to use a paid key while the account was signed out. */
  readonly onSignedIn: Effect.Effect<void>;
  readonly onChanged: Effect.Effect<void>;
}) {
  const { instance, instanceId } = options;
  const services = yield* Effect.context<
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >();
  const failure = (operation: string, detail: string, cause?: unknown) =>
    new ProviderSetupError({
      instanceId,
      operation,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });
  const toSetupError =
    (operation: string, detail: string) => (cause: { readonly _tag: string }) => {
      if (isSetupError(cause)) return cause;
      if (cause._tag === "ProviderInstallationError" && "detail" in cause) {
        return failure(operation, String(cause.detail), cause);
      }
      return failure(
        operation,
        (isAcpRequestError(cause) ? SIGN_IN_FAILURES[cause.errorMessage] : undefined) ?? detail,
        cause,
      );
    };

  const authenticate = Effect.fn("DeepSeekHarness.signIn")(
    function* (methodId: string, context: ProviderAuthFlow.ProviderAuthFlowContext) {
      const authStatus = yield* makeAuthStatus;
      const delivered = yield* Deferred.make<void>();
      const connection = yield* openHarnessConnection(instance, {
        forSignIn: true,
        onAuthStatus: authStatus.onUpdate,
        onSignInPage: (page) =>
          context
            .setInteraction(
              {
                type: "browser",
                id: page.id,
                url: page.url,
                requiresConsent: false,
                // The last page is on this computer, which a browser elsewhere cannot reach.
                acceptsCallback: context.callbackMode !== "server",
                callbackKind: "url",
              },
              undefined,
              (address) =>
                validateCallback(instanceId, page.url, address).pipe(
                  Effect.flatMap((callback) => deliverCallback(instanceId, callback)),
                  Effect.andThen(Deferred.succeed(delivered, undefined)),
                  Effect.asVoid,
                ),
            )
            .pipe(Effect.as(true)),
        onSignInPageDone: () => context.verifying,
      });
      yield* Deferred.await(delivered).pipe(Effect.andThen(context.verifying), Effect.forkScoped);
      yield* connection.login(methodId);
      yield* context.verifying;
      const billing = deepSeekBilling(yield* authStatus.read(connection.authStatus), {
        allowApiKeyBilling: false,
        environmentApiKey: false,
      });
      if (billing.route !== "account") {
        return yield* failure(
          "start",
          "DeepSeek finished signing in, but the account is not active. Try again.",
        );
      }
      yield* options.onSignedIn;
    },
    Effect.scoped,
    Effect.mapError(
      toSetupError(
        "start",
        `${DEEPSEEK_HARNESS_NAME} could not complete the sign-in. Check your internet connection, then try again.`,
      ),
    ),
    Effect.tap(() => options.onChanged),
    Effect.provide(services),
  );

  const logout = Effect.gen(function* () {
    const connection = yield* openHarnessConnection(instance, {
      forSignIn: true,
      // The adapter offers sign-out only to an app that could also show the sign-in page.
      onSignInPage: () => Effect.succeed(false),
    });
    yield* connection.logout;
    return SIGNED_OUT;
  }).pipe(
    Effect.scoped,
    Effect.timeout(SIGN_OUT_TIMEOUT),
    Effect.mapError(
      toSetupError(
        "logout",
        `${DEEPSEEK_HARNESS_NAME} could not sign out. Check your internet connection, then try again.`,
      ),
    ),
    Effect.tap(() => options.onChanged),
    Effect.provide(services),
    Effect.withSpan("DeepSeekHarness.signOut"),
  );

  return yield* ProviderAuthFlow.make({
    instanceId,
    credentialBinding: { owner: "provider", key: `deepseek-harness:${options.homeKey}` },
    methods: Effect.succeed([
      {
        id: ACCOUNT_METHOD_ID,
        name: "Sign in with DeepSeek",
        description:
          "Opens DeepSeek in your browser. Harness keeps the sign-in for every app that uses it on this computer.",
        type: "agent",
      },
    ]),
    defaultMethodId: ACCOUNT_METHOD_ID,
    authenticate,
    logout,
    timeoutMs: SIGN_IN_TIMEOUT_MS,
  });
});
