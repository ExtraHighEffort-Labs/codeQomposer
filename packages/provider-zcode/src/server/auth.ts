import {
  type ProviderAuthMethod,
  ProviderSetupError,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { ZCodeCheck } from "./doctor.ts";
import { zcodeEnvironment } from "./launch.ts";

export const ZCODE_SIGN_IN_METHOD: ProviderAuthMethod = {
  id: "zcode-desktop",
  name: "Sign in with ZCode Desktop",
  description:
    "Opens ZCode Desktop on the computer that runs codeQomposer, where you sign in to Z.ai and choose Individual Coding Plan. API keys are not used. Z.ai lists ZCode as a supported tool, but has not confirmed that this covers using it from other editors.",
  type: "agent",
};

const WAITING_MESSAGE =
  "Sign in to Z.ai in ZCode Desktop and choose Individual Coding Plan. This continues by itself.";
const SIGN_IN_TIMEOUT = "10 minutes";
/** The flow's own limit has no advice to give, so it only backs up the one above. */
const FLOW_TIMEOUT_MS = 10 * 60_000 + 15_000;
/** Each look starts the adapter for about half a second. */
const POLL_INTERVAL = "4 seconds";

/** Opens the app and leaves it to the user: it keeps running when codeQomposer stops. */
export const launchZCodeDesktop = Effect.fn("ZCode.launchDesktop")(function* (
  executable: string,
  environment: NodeJS.ProcessEnv,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // codeQomposer's own desktop app runs its server with this one set, and ZCode Desktop would then
  // start as a plain Node.js process instead of opening its window.
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = zcodeEnvironment(environment);
  yield* spawner
    .spawn(
      ChildProcess.make(executable, [], {
        env,
        extendEnv: false,
        shell: false,
        detached: true,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }),
    )
    .pipe(
      Effect.flatMap((handle) => handle.unref),
      Effect.asVoid,
      Effect.scoped,
    );
});

interface ZCodeAuthOptions {
  readonly instanceId: ProviderInstanceId;
  /** Whose ZCode Desktop it is. Instances with the same key share the sign-in. */
  readonly credentialKey: string;
  /** The local sign-in check. It never contacts Z.ai. */
  readonly check: Effect.Effect<ZCodeCheck>;
  /** Only ever run because the user asked to sign in. */
  readonly openDesktop: Effect.Effect<void, ProviderSetupError>;
  /** Whether the app shows this provider as signed in. */
  readonly shownSignedIn: Effect.Effect<boolean>;
  /** Looks at the provider again and says whether it is signed in now. */
  readonly refresh: Effect.Effect<{ readonly signedIn: boolean; readonly message?: string }>;
  readonly pollInterval?: Duration.Input;
  readonly timeout?: Duration.Input;
}

/**
 * ZCode Desktop owns the account, so signing in means opening it and waiting until its sign-in
 * shows up on disk. codeQomposer never sees the account, a token or a key.
 */
export const makeZCodeAuth = Effect.fn("makeZCodeAuth")(function* (options: ZCodeAuthOptions) {
  const { instanceId } = options;
  const setupError = (operation: string, detail: string) =>
    new ProviderSetupError({ instanceId, operation, detail });
  const isSignedIn = Effect.map(options.check, (check) => check.type === "signedIn");

  const requireSignIn = options.check.pipe(
    Effect.flatMap((check) => {
      switch (check.type) {
        case "signedIn":
          return Effect.succeed(true);
        case "signedOut":
          return Effect.succeed(false);
        case "notInstalled":
          return Effect.fail(
            setupError("start", "ZCode is not installed yet. Install it first, then sign in."),
          );
        case "failed":
          return Effect.fail(setupError("start", check.message));
      }
    }),
  );

  const signOut = setupError(
    "logout",
    "This sign-in belongs to ZCode Desktop. Open ZCode Desktop and sign out there.",
  );
  const requireAccount = options.refresh.pipe(
    Effect.flatMap((provider) =>
      provider.signedIn
        ? Effect.void
        : Effect.fail(
            setupError(
              "start",
              provider.message ?? "ZCode Desktop is signed in, but ZCode did not start. Try again.",
            ),
          ),
    ),
  );
  const flow = yield* ProviderAuthFlow.make({
    instanceId,
    credentialBinding: { owner: "provider", key: options.credentialKey },
    methods: Effect.succeed([ZCODE_SIGN_IN_METHOD]),
    timeoutMs: FLOW_TIMEOUT_MS,
    logout: Effect.fail(signOut),
    authenticate: Effect.fn("ZCodeAuth.authenticate")(function* (_methodId, context) {
      if (!(yield* requireSignIn)) {
        yield* options.openDesktop;
        yield* context.waiting(WAITING_MESSAGE);
        yield* isSignedIn.pipe(
          Effect.repeat({
            until: (signedIn) => signedIn,
            schedule: Schedule.spaced(options.pollInterval ?? POLL_INTERVAL),
          }),
          Effect.timeoutOrElse({
            duration: options.timeout ?? SIGN_IN_TIMEOUT,
            orElse: () =>
              Effect.fail(
                setupError(
                  "start",
                  "No sign-in arrived in 10 minutes. In ZCode Desktop, check that you are signed in to Z.ai with your account and that Individual Coding Plan is selected, not an API key. Then sign in again here.",
                ),
              ),
          }),
        );
      }
      yield* context.verifying;
      yield* requireAccount;
    }),
  });

  return {
    ...flow,
    // The flow stops every conversation as it starts, so it runs only when there is no sign-in.
    start: Effect.fn("ZCodeAuth.start")(function* (owner, ...rest) {
      if (!(yield* requireSignIn)) return yield* flow.start(owner, ...rest);
      if (yield* options.shownSignedIn) {
        return yield* setupError(
          "start",
          "ZCode is already signed in. To use another account, change it in ZCode Desktop.",
        );
      }
      // Signed in over there since the last look.
      yield* requireAccount;
      const state = yield* flow
        .subscribe(owner)
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      return { ...state, phase: "succeeded" as const, message: null };
    }),
    // Refused before any conversation is stopped.
    logout: () => Effect.fail(signOut),
  } satisfies ProviderAuthController;
});
