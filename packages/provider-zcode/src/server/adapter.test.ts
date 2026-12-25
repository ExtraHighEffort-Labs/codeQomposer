import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import {
  defaultAcpInitializeResult,
  type FakeAcpRuntimeOptions,
  makeFakeAcpRuntime,
} from "@t3tools/provider-acp/testing";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as EffectAcpErrors from "effect-acp/errors";

import { withZCodeSessionRules } from "./acpSupport.ts";
import { makeZCodeAdapter } from "./adapter.ts";

const INSTANCE = ProviderInstanceId.make("zcode");
const RESETS_AT = "2030-01-01T00:00:00.000Z";
const permissions = {
  id: "permissions",
  name: "Permissions",
  type: "select" as const,
  currentValue: "build",
  options: ["build", "edit", "guarded", "yolo"].map((value) => ({ value, name: value })),
};

const PLAN = { interactionMode: "plan" } as const;
const DEFAULT = { interactionMode: "default" } as const;
const SUPERVISED = { runtimeMode: "approval-required" } as const;
const FULL_ACCESS = { runtimeMode: "full-access" } as const;

/** ZCode's own rules for Plan, with every write and message in the order they reach it. */
const makeZCodeAccess = (start: { readonly permissions: string; readonly mode: string }) => {
  const state = { ...start };
  const log: Array<string> = [];
  const mode = { id: "mode", name: "Mode", type: "select" as const, category: "mode" as const };
  const configOptions = () => [
    { ...permissions, currentValue: state.permissions },
    {
      ...mode,
      currentValue: state.mode,
      options: ["default", "plan"].map((value) => ({ value, name: value })),
    },
  ];
  const options: FakeAcpRuntimeOptions = {
    configOptions: configOptions(),
    onSetConfigOption: (id, value) =>
      Effect.suspend(() => {
        const changed = id === "mode" ? "mode" : "permissions";
        // The runtime writes only what differs.
        if (state[changed] === value) return Effect.succeed({ configOptions: configOptions() });
        log.push(`${id}=${value}`);
        if (changed === "permissions" && state.mode === "plan") {
          return Effect.fail(
            new EffectAcpErrors.AcpRequestError({
              code: -32602,
              errorMessage: "Leave Plan mode before changing ZCode permissions.",
            }),
          );
        }
        state[changed] = String(value);
        return Effect.succeed({ configOptions: configOptions() });
      }),
    onPrompt: (_payload, _options, controller) =>
      Effect.gen(function* () {
        log.push(`message in ${state.permissions}, ${state.mode}`);
        yield* controller.emitSessionUpdate({
          sessionUpdate: "user_message",
          messageId: `message-${log.length}`,
          content: [{ type: "text", text: "Hello" }],
        });
        yield* controller.emitSessionUpdate({
          sessionUpdate: "state_update",
          state: "idle",
          stopReason: "end_turn",
        });
        return { stopReason: "end_turn" as const };
      }),
  };
  return { log, options };
};

const open = Effect.fn("test.open")(function* (
  options: FakeAcpRuntimeOptions = {},
  policy: Partial<Parameters<typeof AdapterHarness.open>[1]> = {},
) {
  const fake = yield* makeFakeAcpRuntime({
    initializeResult: defaultAcpInitializeResult({
      protocolVersion: 2,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { fork: {}, resume: {}, close: {} },
      },
    }),
    configOptions: [permissions],
    ...options,
  });
  const adapter = yield* makeZCodeAdapter({
    instanceId: INSTANCE,
    selfInvocation: yield* resolveSelfInvocation(),
    acquireLaunch: Effect.die("The test attaches its own runtime"),
    planResetsAt: () => RESETS_AT,
    continuationRequests: { offer: () => Effect.void },
    makeRuntime: (input) => Effect.succeed(withZCodeSessionRules(fake.attach(input), INSTANCE)),
  });
  const harness = yield* AdapterHarness.open(adapter, {
    model: "default",
    runtimeMode: "full-access",
    ...policy,
  });
  return { harness, controller: fake.controller };
});

describe("the ZCode adapter", () => {
  // ZCode's fork puts the project's files back and drops the last reply.
  it.effect("never lets ZCode fork a conversation, though ZCode offers it", () =>
    Effect.gen(function* () {
      const { harness } = yield* open();
      assert.deepInclude(harness.capabilities.threads, {
        canForkThread: false,
        canForkFromTurn: false,
      });
    }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );

  // Full access writes an option, and with it ZCode asks Z.ai about the plan.
  it.effect("opens with a used-up plan, then says so and never sends the message", () =>
    Effect.gen(function* () {
      const { harness, controller } = yield* open({
        onSetConfigOption: () =>
          Effect.fail(
            new EffectAcpErrors.AcpRequestError({
              code: -32603,
              errorMessage: "Internal error",
              data: {
                details: "Z.ai Coding Plan usage limit reached. Wait for the plan to reset.",
              },
            }),
          ),
      });
      const thread = yield* harness.ensureThread();
      const { terminal } = yield* thread.turn("Hello");
      assert.equal(terminal.status, "failed");
      assert.deepInclude(terminal.failure, { class: "usage_limit", resetAt: RESETS_AT });
      assert.deepEqual(controller.prompts(), []);
    }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );

  // ZCode refuses new permissions while Plan is on, and a chat stuck there could not be confined.
  it.effect.each([
    [
      "Plan to Plan with more access",
      { ...PLAN, ...SUPERVISED },
      { ...PLAN, ...FULL_ACCESS },
      ["mode=default", "permissions=yolo", "mode=plan", "message in yolo, plan"],
    ],
    [
      "Plan to Default with less access",
      { ...PLAN, ...FULL_ACCESS },
      { ...DEFAULT, ...SUPERVISED },
      ["mode=default", "permissions=build", "message in build, default"],
    ],
  ] as const)("changes the access from %s before the next message", ([, first, next, expected]) =>
    Effect.gen(function* () {
      const { log, options } = makeZCodeAccess({ permissions: "build", mode: "default" });
      const { harness } = yield* open(options, first);
      const thread = yield* harness.ensureThread();
      assert.equal((yield* thread.turn("Think.")).terminal.status, "completed");
      log.length = 0;
      const { terminal } = yield* thread.turn("Again.", { runtimePolicy: next });
      assert.equal(terminal.status, "completed");
      assert.deepEqual(log, [...expected]);
    }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );

  // ZCode saves Plan with the conversation, and a new process has no earlier mode to go back to.
  it.effect("leaves the Plan of an earlier process when a chat reopens on Default", () =>
    Effect.gen(function* () {
      const { log, options } = makeZCodeAccess({ permissions: "build", mode: "plan" });
      const { harness } = yield* open(options, { ...DEFAULT, ...SUPERVISED });
      const thread = yield* harness.ensureThread();
      yield* thread.turn("Implement it.");
      assert.deepEqual(log, ["mode=default", "message in build, default"]);
    }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );

  it.effect.each([true, false])(
    "never sends a message that was stopped while an option waited (restart: %s)",
    (requestRuntimeRestart) =>
      Effect.gen(function* () {
        const writing = yield* Deferred.make<void>();
        const online = yield* Deferred.make<void>();
        const written = yield* Deferred.make<void>();
        let writes = 0;
        const { harness, controller } = yield* open({
          onSetConfigOption: () =>
            Effect.gen(function* () {
              if (++writes === 1) {
                return yield* new EffectAcpErrors.AcpRequestError({
                  code: -32603,
                  errorMessage: "Could not verify the Z.ai Coding Plan quota. Retry when online.",
                });
              }
              yield* Deferred.succeed(writing, undefined);
              yield* Deferred.await(online);
              yield* Deferred.succeed(written, undefined);
              return { configOptions: [{ ...permissions, currentValue: "yolo" }] };
            }),
        });
        const thread = yield* harness.ensureThread();
        const turn = yield* thread.startTurn("Delete everything.");
        yield* Deferred.await(writing);
        const stop = yield* turn
          .interrupt({ requestRuntimeRestart })
          .pipe(Effect.forkChild({ startImmediately: true }));
        // Less than Stop holds a cancel for a message that ZCode has.
        yield* TestClock.adjust("3 seconds");
        yield* Fiber.join(stop);
        assert.equal((yield* turn.awaitTerminal()).status, "interrupted");
        yield* Deferred.succeed(online, undefined);
        yield* Deferred.await(written);
        yield* TestClock.adjust("30 seconds");
        assert.deepEqual(controller.prompts(), []);
      }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );
});
