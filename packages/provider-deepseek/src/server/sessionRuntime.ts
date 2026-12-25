import type { ModelSelection } from "@t3tools/contracts";
import type { AcpAdapterRuntimeInput } from "@t3tools/provider-acp/server/adapter";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { readCustomModelEntries } from "@t3tools/shared/model";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";

import type { BilledRoute, HarnessBilling } from "./billedRoute.ts";
import { billingRefusal, BILLING_MESSAGES, deepSeekBilling } from "./billing.ts";
import { acquireHarness, type DeepSeekInstance, makeAuthStatus } from "./connection.ts";
import { harnessEnvironment, harnessSpawn } from "./environment.ts";
import { isTextOnlyModel, MODEL_OPTION_ID } from "./models.ts";
import {
  type HarnessPreset,
  isPreset,
  isPresetWithin,
  narrowPreset,
  PERMISSIONS_OPTION_ID,
  presetCeiling,
  selectedPreset,
} from "./permissions.ts";

type Runtime = AcpSessionRuntime.AcpSessionRuntime["Service"];
type RuntimeError = EffectAcpErrors.AcpError;

const invalidParams = (message: string) =>
  new EffectAcpErrors.AcpRequestError({ code: -32602, errorMessage: message });

const currentValue = (
  options: Effect.Success<Runtime["getConfigOptions"]>,
  id: string,
): string | boolean | undefined => options.find((option) => option.id === id)?.currentValue;

/** Whether the turn being started answers a message that a person wrote. Its prompt reads it. */
export const SentByPerson = Context.Reference<boolean>("t3/provider-deepseek/SentByPerson", {
  defaultValue: () => false,
});

/** What a conversation remembers while its processes come and go. */
export interface ConversationMemory {
  /** The change its user was told about, which sending again agrees to: the account, or a sign-out. */
  toldChange?: string | undefined;
  /** Folders whose missing permission was explained. */
  readonly toldFolders: Set<string>;
}

export interface DeepSeekRuntimeGuards {
  readonly allowApiKeyBilling: boolean;
  readonly environmentApiKey: boolean;
  readonly billing: HarnessBilling;
  readonly memory: ConversationMemory;
  readonly policy: ProviderAdapterRuntimePolicy;
}

/**
 * Checks who pays before a conversation is opened, reopened or copied, and again before each
 * prompt. A prompt also needs the preset the access mode promises and a model that reads pictures.
 */
export const guardRuntime = Effect.fn("DeepSeekHarness.guardRuntime")(function* (
  runtime: Runtime,
  guards: DeepSeekRuntimeGuards,
) {
  const authStatus = yield* makeAuthStatus;
  const billingOf = (status: Parameters<typeof deepSeekBilling>[0]) =>
    deepSeekBilling(status, guards);
  // The next message on the account records it again, and is not sent if that fails.
  const noticeAccount = guards.billing.useAccount.pipe(Effect.ignore({ log: true }));
  yield* runtime.handleAuthStatusUpdate((status) =>
    authStatus
      .onUpdate(status)
      .pipe(Effect.andThen(billingOf(status).route === "account" ? noticeAccount : Effect.void)),
  );
  const readBilling = authStatus.read(runtime.authStatus).pipe(Effect.map(billingOf));
  let openedWith: BilledRoute | undefined;
  // Written with the next prompt: writing starts Harness and saves the conversation, and one that
  // is only opened should do neither.
  let wantedPreset: HarnessPreset | undefined;
  let chosenPreset: HarnessPreset | undefined;

  const checkBilling = Effect.fn("DeepSeekHarness.checkBilling")(function* () {
    const initialized = yield* runtime.initialize();
    if (initialized.agentCapabilities?.auth?.status == null) {
      if (guards.allowApiKeyBilling || (yield* guards.billing.isAccountOnly)) return;
      return yield* billingRefusal(BILLING_MESSAGES.oldAdapter);
    }
    const billing = yield* readBilling;
    if (billing.route === "none") return yield* billingRefusal(BILLING_MESSAGES[billing.reason]);
    if (billing.route === "account") yield* noticeAccount;
    openedWith = billing.route;
  });

  const unconfirmed = () => billingRefusal(BILLING_MESSAGES.unknown);
  const admitRoute = Effect.fn("DeepSeekHarness.admitRoute")(function* () {
    // Only an ACP v1 adapter leaves this open, and it was checked when the conversation opened.
    if (openedWith === undefined) return;
    const status = yield* authStatus.latest;
    const known = status === undefined ? undefined : billingOf(status);
    const billing =
      known === undefined || (known.route === "none" && known.reason === "unknown")
        ? yield* readBilling.pipe(Effect.mapError(unconfirmed))
        : known;
    if (billing.route === "none") return yield* billingRefusal(BILLING_MESSAGES[billing.reason]);
    const { route } = billing;
    const { lastRoute, useAccount, useKey, signOutId, requireAccount } = guards.billing;
    const moved = route !== openedWith || (route === "apiKey" && (yield* lastRoute) === "account");
    if (moved) {
      if (route === "apiKey" && !(yield* SentByPerson)) {
        return yield* billingRefusal(BILLING_MESSAGES.keyNeedsPerson);
      }
      const change =
        route === "apiKey" ? yield* signOutId.pipe(Effect.mapError(unconfirmed)) : route;
      if (guards.memory.toldChange !== change) {
        guards.memory.toldChange = change;
        return yield* billingRefusal(
          route === "apiKey" ? BILLING_MESSAGES.changedToKey : BILLING_MESSAGES.changed,
        );
      }
    }
    if (route === "account" && !guards.allowApiKeyBilling) {
      yield* requireAccount.pipe(Effect.mapError(unconfirmed));
    }
    yield* (route === "account" ? useAccount : useKey).pipe(Effect.mapError(unconfirmed));
    openedWith = route;
    guards.memory.toldChange = undefined;
  });

  const checkPrompt = Effect.fn("DeepSeekHarness.checkPrompt")(function* (
    payload: Parameters<Runtime["prompt"]>[0],
  ) {
    yield* admitRoute();
    let options = yield* runtime.getConfigOptions;
    let preset = currentValue(options, PERMISSIONS_OPTION_ID);
    if (wantedPreset !== undefined && preset !== wantedPreset) {
      yield* runtime.setConfigOption(PERMISSIONS_OPTION_ID, wantedPreset);
      options = yield* runtime.getConfigOptions;
      preset = currentValue(options, PERMISSIONS_OPTION_ID);
    }
    // An ACP v1 adapter has no presets. Its approvals still reach the app.
    if (preset !== undefined && !isPresetWithin(preset, presetCeiling(guards.policy))) {
      return yield* invalidParams(
        "Your Harness profile does not offer the permissions this access mode needs, so nothing was sent. Choose Full access, or restore Harness's own permission presets.",
      );
    }
    const model = currentValue(options, MODEL_OPTION_ID);
    if (
      typeof model === "string" &&
      isTextOnlyModel(model) &&
      payload.prompt.some((block) => block.type === "image")
    ) {
      return yield* invalidParams(
        "DeepSeek V4 Pro reads text only, so the image was not sent. Choose DeepSeek V4.1 Flash, or remove the image.",
      );
    }
  });

  const checked = <A>(open: Effect.Effect<A, RuntimeError>) =>
    checkBilling().pipe(
      Effect.andThen(open),
      Effect.tap(() =>
        Effect.sync(() => {
          wantedPreset = undefined;
        }),
      ),
    );
  const setPreset = Effect.fn("DeepSeekHarness.setPreset")(function* (
    preset: HarnessPreset,
    now: boolean,
  ) {
    wantedPreset = preset;
    return now
      ? yield* runtime.setConfigOption(PERMISSIONS_OPTION_ID, preset)
      : { configOptions: yield* runtime.getConfigOptions };
  });
  /**
   * Takes the user's "Harness permissions" choice. The shared adapter then writes the access
   * mode's preset, but only where it differs from the one in use, so narrowing starts here.
   */
  const choosePreset = Effect.fn("DeepSeekHarness.choosePreset")(function* (
    selection: ModelSelection,
  ) {
    chosenPreset = selectedPreset(selection);
    const current = currentValue(yield* runtime.getConfigOptions, PERMISSIONS_OPTION_ID);
    if (isPreset(current)) yield* setPreset(narrowPreset(current, chosenPreset), false);
  });
  const guarded: Runtime = {
    ...runtime,
    start: () => checked(runtime.start()),
    newSession: (options) => checked(runtime.newSession(options)),
    loadSession: (...input) => checked(runtime.loadSession(...input)),
    resumeSession: (...input) => checked(runtime.resumeSession(...input)),
    forkSession: (...input) => checked(runtime.forkSession(...input)),
    prompt: (payload, options) =>
      checkPrompt(payload).pipe(Effect.andThen(runtime.prompt(payload, options))),
    setConfigOption: (id, value, options) =>
      id === PERMISSIONS_OPTION_ID && typeof value === "string"
        ? setPreset(
            narrowPreset(value as HarnessPreset, chosenPreset),
            options?.resendCurrentValue === true,
          )
        : runtime.setConfigOption(id, value, options),
  };
  /** Why Harness may have dropped a turn nobody stopped: it signs out by itself when DeepSeek rejects the account. */
  const signedOutMessage = readBilling.pipe(
    Effect.map((billing) => {
      const signedOut =
        billing.route === "none"
          ? billing.reason !== "unknown"
          : billing.route === "apiKey" && openedWith === "account";
      return signedOut ? BILLING_MESSAGES.signedOut : undefined;
    }),
    Effect.orElseSucceed(() => undefined),
  );
  return { runtime: guarded, choosePreset, signedOutMessage };
});

export type DeepSeekGuardedRuntime = Effect.Success<ReturnType<typeof guardRuntime>>;

export const makeDeepSeekSessionRuntime = Effect.fn("DeepSeekHarness.makeSessionRuntime")(
  function* (
    instance: DeepSeekInstance,
    input: AcpAdapterRuntimeInput,
  ): Effect.fn.Return<
    Runtime,
    RuntimeError,
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path | Scope.Scope
  > {
    const { runtimePolicy: _policy, processEnvironment, ...runtimeInput } = input;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    // Held until this conversation's process ends, so an update never replaces files in use.
    const installation = yield* acquireHarness(instance).pipe(
      Effect.mapError(
        (cause) =>
          new EffectAcpErrors.AcpRequestError({ code: -32603, errorMessage: cause.detail, cause }),
      ),
    );
    return yield* AcpSessionRuntime.make({
      ...runtimeInput,
      clientCapabilities: {
        ...runtimeInput.clientCapabilities,
        plan: {},
        session: { ...runtimeInput.clientCapabilities?.session, notices: {} },
      },
      spawn: harnessSpawn({
        installation,
        path,
        platform,
        cwd: input.cwd,
        environment: harnessEnvironment({
          environment: { ...instance.environment, ...processEnvironment },
          platform,
          path,
          installation,
          home: instance.home,
          allowApiKeyBilling: instance.settings.allowApiKeyBilling,
        }),
      }),
      // A chat never starts a sign-in by itself. The user does, from the provider's own button.
      authenticateOnAuthRequired: false,
      customModels: readCustomModelEntries(instance.settings.customModels).map(
        (entry) => entry.slug,
      ),
    });
  },
);
