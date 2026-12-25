import { assert, describe, it } from "@effect/vitest";
import { type ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import { defaultAcpInitializeResult, makeFakeAcpRuntime } from "@t3tools/provider-acp/testing";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import type { AuthStatusResponse, SessionConfigOption } from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";

import type { BilledRoute } from "./billedRoute.ts";
import { BILLING_MESSAGES } from "./billing.ts";
import { FLASH_MODEL, MODEL_OPTION_ID, PRO_MODEL } from "./models.ts";
import { type HarnessPreset, PERMISSIONS_OPTION_ID } from "./permissions.ts";
import { type ConversationMemory, guardRuntime, SentByPerson } from "./sessionRuntime.ts";

const signedInWith = (label: string): AuthStatusResponse => ({
  state: "authenticated",
  accounts: [{ label, active: true }],
});
const ACCOUNT = signedInWith("DeepSeek account");
const KEY = signedInWith("DeepSeek API key");
const SIGNED_OUT: AuthStatusResponse = { state: "unauthenticated", accounts: [] };

const select = (id: string, currentValue: string, values: ReadonlyArray<string>) =>
  ({
    type: "select",
    id,
    name: id,
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  }) satisfies SessionConfigOption;

/** What a Harness home keeps between processes, and what was written there. */
const makeHome = (accountOnly = false) => ({
  billed: undefined as BilledRoute | undefined,
  signOut: undefined as number | undefined,
  signOuts: 0,
  accountOnly,
  writable: true,
});

const setUp = Effect.fn("test.setUp")(function* (
  input: {
    readonly status?: AuthStatusResponse;
    readonly reportsStatus?: boolean;
    readonly allowApiKeyBilling?: boolean;
    readonly home?: ReturnType<typeof makeHome>;
    readonly memory?: ConversationMemory;
    readonly runtimeMode?: ProviderAdapterRuntimePolicy["runtimeMode"];
    readonly model?: string;
  } = {},
) {
  const presets = ["default", "read-only", "workspace-write", "danger-full-access"];
  const fake = yield* makeFakeAcpRuntime({
    initializeResult: defaultAcpInitializeResult(
      input.reportsStatus === false
        ? {}
        : { protocolVersion: 2, agentCapabilities: { auth: { status: {} } } },
    ),
    configOptions: [
      select(MODEL_OPTION_ID, input.model ?? FLASH_MODEL, [FLASH_MODEL, PRO_MODEL]),
      select(PERMISSIONS_OPTION_ID, "default", presets),
    ],
  });
  const home = input.home ?? makeHome();
  const writeHome = (write: () => void) =>
    Effect.suspend(() =>
      home.writable
        ? Effect.sync(write)
        : Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "writeFile",
            }),
          ),
    );
  let status = input.status ?? ACCOUNT;
  let answers = true;
  let push: (next: AuthStatusResponse) => Effect.Effect<void, EffectAcpErrors.AcpError> = () =>
    Effect.void;
  const guard = yield* guardRuntime(
    {
      ...fake.runtime,
      authStatus: Effect.suspend(() =>
        answers
          ? Effect.succeed(status)
          : Effect.fail(new EffectAcpErrors.AcpRequestError({ code: -32603, errorMessage: "" })),
      ),
      handleAuthStatusUpdate: (handler) =>
        Effect.sync(() => {
          push = handler;
        }),
    },
    {
      allowApiKeyBilling: input.allowApiKeyBilling ?? false,
      environmentApiKey: false,
      billing: {
        lastRoute: Effect.sync(() => home.billed),
        useAccount: writeHome(() => {
          home.billed = "account";
          home.signOut = undefined;
        }),
        useKey: writeHome(() => {
          home.billed = "apiKey";
        }),
        signOutId: writeHome(() => {
          home.signOut ??= ++home.signOuts;
        }).pipe(Effect.andThen(Effect.sync(() => String(home.signOut)))),
        isAccountOnly: Effect.sync(() => home.accountOnly),
        requireAccount: writeHome(() => {
          home.accountOnly = true;
        }),
      },
      memory: input.memory ?? { toldFolders: new Set() },
      policy: {
        runtimeMode: input.runtimeMode ?? "approval-required",
        interactionMode: "default",
        cwd: null,
      },
    },
  );
  return {
    ...guard,
    prompts: fake.controller.prompts,
    presets: () => fake.controller.configWrites().map(({ value }) => value),
    signIn: (next: AuthStatusResponse) =>
      Effect.suspend(() => {
        status = next;
        return push(next);
      }),
    stopAnswering: Effect.sync(() => {
      answers = false;
    }),
  };
});

const TEXT = { prompt: [{ type: "text", text: "hello" }] } as const;
const IMAGE = { prompt: [{ type: "image", mimeType: "image/png", data: "AA==" }] } as const;
const byPerson = Effect.provideService(SentByPerson, true);
const messageOf = <A, R>(effect: Effect.Effect<A, EffectAcpErrors.AcpError, R>) =>
  Effect.flip(effect).pipe(
    Effect.map((error) => ("errorMessage" in error ? error.errorMessage : error.message)),
  );

describe("guardRuntime billing", () => {
  it.effect("opens nothing when the account is missing, on every way in", () =>
    Effect.gen(function* () {
      const { runtime } = yield* setUp({ status: SIGNED_OUT });
      for (const open of [
        runtime.start(),
        runtime.newSession(),
        runtime.loadSession("known"),
        runtime.resumeSession("known"),
        runtime.forkSession("known"),
      ]) {
        assert.equal(yield* messageOf(open), BILLING_MESSAGES.signedOut);
      }
    }),
  );

  it.effect("sends nothing after a sign-out", () =>
    Effect.gen(function* () {
      const { runtime, signIn, prompts } = yield* setUp();
      yield* runtime.start();
      yield* signIn(SIGNED_OUT);
      assert.equal(yield* messageOf(runtime.prompt(TEXT)), BILLING_MESSAGES.signedOut);
      assert.isEmpty(prompts());
    }),
  );

  it.effect("never moves an account conversation to a key that is not allowed", () =>
    Effect.gen(function* () {
      const { runtime, signIn, prompts } = yield* setUp();
      yield* runtime.start();
      yield* signIn(KEY);
      for (const _attempt of [1, 2]) {
        assert.equal(yield* messageOf(runtime.prompt(TEXT)), BILLING_MESSAGES.keyFound);
      }
      assert.isEmpty(prompts());
    }),
  );

  it.effect("asks for the message again before an allowed key takes over", () =>
    Effect.gen(function* () {
      const { runtime, signIn, prompts } = yield* setUp({
        allowApiKeyBilling: true,
        runtimeMode: "full-access",
      });
      yield* runtime.start();
      yield* signIn(KEY);
      assert.equal(
        yield* messageOf(runtime.prompt(TEXT).pipe(byPerson)),
        BILLING_MESSAGES.changedToKey,
      );
      assert.isEmpty(prompts());
      yield* runtime.prompt(TEXT).pipe(byPerson);
      assert.equal(prompts().length, 1);
    }),
  );

  it.effect("lets only a person agree to a key that takes over", () =>
    Effect.gen(function* () {
      const home = makeHome();
      const { runtime, signIn, prompts } = yield* setUp({
        home,
        allowApiKeyBilling: true,
        runtimeMode: "full-access",
      });
      yield* runtime.start();
      yield* signIn(KEY);
      const refuse = Effect.gen(function* () {
        for (const _attempt of [1, 2]) {
          assert.equal(yield* messageOf(runtime.prompt(TEXT)), BILLING_MESSAGES.keyNeedsPerson);
        }
      });
      yield* refuse;
      assert.equal(
        yield* messageOf(runtime.prompt(TEXT).pipe(byPerson)),
        BILLING_MESSAGES.changedToKey,
      );
      yield* refuse;
      assert.isEmpty(prompts());
      assert.equal(home.billed, "account");
      yield* runtime.prompt(TEXT).pipe(byPerson);
      yield* runtime.prompt(TEXT);
      assert.equal(prompts().length, 2);
    }),
  );

  it.effect.each(["opens a conversation", "is reported to an open one"])(
    "asks again about a key after the account came back and $0",
    (seen) =>
      Effect.gen(function* () {
        const home = makeHome();
        const options = { home, allowApiKeyBilling: true, runtimeMode: "full-access" } as const;
        const memory: ConversationMemory = { toldFolders: new Set() };
        const first = yield* setUp({ ...options, memory });
        yield* first.runtime.start();
        yield* first.signIn(KEY);
        const ask = messageOf(first.runtime.prompt(TEXT).pipe(byPerson));
        assert.equal(yield* ask, BILLING_MESSAGES.changedToKey);

        if (seen === "opens a conversation") yield* (yield* setUp(options)).runtime.start();
        else yield* first.signIn(ACCOUNT);

        const later = yield* setUp({ ...options, memory, status: KEY });
        yield* later.runtime.start();
        const again = later.runtime.prompt(TEXT).pipe(byPerson);
        assert.equal(yield* messageOf(again), BILLING_MESSAGES.changedToKey);
        assert.isEmpty(later.prompts());
        yield* again;
        assert.equal(later.prompts().length, 1);
      }),
  );

  it.effect("remembers across a restart that the account paid last", () =>
    Effect.gen(function* () {
      const home = makeHome();
      const options = { home, allowApiKeyBilling: true, runtimeMode: "full-access" } as const;
      const before = yield* setUp(options);
      yield* before.runtime.start();
      yield* before.runtime.prompt(TEXT);

      const after = yield* setUp({ ...options, status: KEY });
      yield* after.runtime.start();
      assert.equal(
        yield* messageOf(after.runtime.prompt(TEXT).pipe(byPerson)),
        BILLING_MESSAGES.changedToKey,
      );
      assert.equal(home.billed, "account");
      yield* after.runtime.prompt(TEXT).pipe(byPerson);
      assert.equal(after.prompts().length, 1);

      const later = yield* setUp({ ...options, status: KEY });
      yield* later.runtime.start();
      yield* later.runtime.prompt(TEXT);
      assert.equal(later.prompts().length, 1);
    }),
  );

  it.effect("sends nothing while the adapter cannot say who pays", () =>
    Effect.gen(function* () {
      const { runtime, signIn, stopAnswering, prompts } = yield* setUp({
        runtimeMode: "full-access",
      });
      yield* runtime.start();
      yield* signIn({ state: "unknown" });
      const waiting = yield* Effect.forkChild(messageOf(runtime.prompt(TEXT)));
      yield* TestClock.adjust("30 seconds");
      assert.equal(yield* Fiber.join(waiting), BILLING_MESSAGES.unknown);
      yield* stopAnswering;
      assert.equal(yield* messageOf(runtime.forkSession("known")), "");
      assert.equal(yield* messageOf(runtime.prompt(TEXT)), BILLING_MESSAGES.unknown);
      assert.isEmpty(prompts());
    }),
  );

  it.effect("makes Harness refuse keys before the first message on the account", () =>
    Effect.gen(function* () {
      const home = makeHome();
      const { runtime, prompts } = yield* setUp({ home, runtimeMode: "full-access" });
      yield* runtime.start();
      assert.isFalse(home.accountOnly);
      home.writable = false;
      assert.equal(yield* messageOf(runtime.prompt(TEXT)), BILLING_MESSAGES.unknown);
      assert.isEmpty(prompts());
      home.writable = true;
      yield* runtime.prompt(TEXT);
      assert.isTrue(home.accountOnly);
    }),
  );

  it.effect("trusts an older adapter only where Harness itself refuses keys", () =>
    Effect.gen(function* () {
      const old = yield* setUp({ reportsStatus: false });
      assert.equal(yield* messageOf(old.runtime.start()), BILLING_MESSAGES.oldAdapter);
      const accountOnly = yield* setUp({ reportsStatus: false, home: makeHome(true) });
      yield* accountOnly.runtime.start();
    }),
  );
});

describe("guardRuntime prompts", () => {
  const selection = (preset: HarnessPreset): ModelSelection => ({
    instanceId: ProviderInstanceId.make("deepseek"),
    model: "default",
    options: [{ id: PERMISSIONS_OPTION_ID, value: preset }],
  });
  const cases: ReadonlyArray<{
    readonly mode: ProviderAdapterRuntimePolicy["runtimeMode"];
    readonly allowed: HarnessPreset;
    readonly chosen: HarnessPreset;
    readonly written: HarnessPreset;
  }> = [
    {
      mode: "approval-required",
      allowed: "read-only",
      chosen: "danger-full-access",
      written: "read-only",
    },
    {
      mode: "auto-accept-edits",
      allowed: "workspace-write",
      chosen: "default",
      written: "workspace-write",
    },
    {
      mode: "full-access",
      allowed: "danger-full-access",
      chosen: "read-only",
      written: "read-only",
    },
  ];
  it.effect.each(cases)("$mode with $chosen chosen runs $written", (example) =>
    Effect.gen(function* () {
      const { runtime, choosePreset, presets } = yield* setUp({ runtimeMode: example.mode });
      yield* runtime.start();
      yield* choosePreset(selection(example.chosen));
      yield* runtime.setConfigOption(PERMISSIONS_OPTION_ID, example.allowed);
      assert.isEmpty(presets());
      yield* runtime.prompt(TEXT);
      assert.deepEqual(presets(), [example.written]);
    }),
  );

  it.effect("sends nothing when Harness cannot be held to the access mode", () =>
    Effect.gen(function* () {
      const { runtime, prompts } = yield* setUp();
      yield* runtime.start();
      assert.match(yield* messageOf(runtime.prompt(TEXT)), /permissions this access mode needs/u);
      assert.isEmpty(prompts());
    }),
  );

  it.effect("sends pictures to Flash and refuses them for Pro", () =>
    Effect.gen(function* () {
      const flash = yield* setUp({ runtimeMode: "full-access" });
      yield* flash.runtime.start();
      yield* flash.runtime.prompt(IMAGE);
      assert.equal(flash.prompts().length, 1);
      const pro = yield* setUp({ runtimeMode: "full-access", model: PRO_MODEL });
      yield* pro.runtime.start();
      assert.match(yield* messageOf(pro.runtime.prompt(IMAGE)), /reads text only/u);
      assert.isEmpty(pro.prompts());
    }),
  );
});
