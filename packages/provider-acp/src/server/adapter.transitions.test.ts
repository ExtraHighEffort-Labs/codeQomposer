import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import type * as EffectAcpSchema from "effect-acp/compat";

import * as AdapterHarness from "../../../provider-testing/src/adapterHarness.ts";
import {
  defaultAcpInitializeResult,
  type FakeAcpRuntimeController,
  type FakeAcpRuntimeOptions,
  makeFakeAcpRuntime,
} from "../testing.ts";
import { type AcpAdapterFlavor, AcpProviderCapabilities, makeAcpAdapter } from "./adapter.ts";

const layerTest = AdapterHarness.testLayer();
const INSTANCE = ProviderInstanceId.make("acp-transitions");

/** An agent whose prompt runs until `finish` or a cancel ends it. */
const makeAgent = Effect.fn("makeAgent")(function* (
  runtime: FakeAcpRuntimeOptions,
  flavor: Partial<AcpAdapterFlavor> = {},
) {
  const controllers: Array<FakeAcpRuntimeController> = [];
  const running = yield* Queue.unbounded<Deferred.Deferred<EffectAcpSchema.PromptResponse>>();
  const settle = (stopReason: "end_turn" | "cancelled") =>
    Queue.take(running).pipe(
      Effect.flatMap((prompt) => Deferred.succeed(prompt, { stopReason })),
      Effect.asVoid,
    );
  const adapter = yield* makeAcpAdapter({
    instanceId: INSTANCE,
    selfInvocation: { command: "t3", entrypoint: undefined },
    flavor: {
      driver: ProviderDriverKind.make("acp-transitions"),
      capabilities: AcpProviderCapabilities,
      ...flavor,
      makeRuntime: (input) =>
        Effect.gen(function* () {
          const fake = yield* makeFakeAcpRuntime({
            sessionId: `session-${controllers.length + 1}`,
            onPrompt: Effect.fnUntraced(function* () {
              const prompt = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
              yield* Queue.offer(running, prompt);
              return yield* Deferred.await(prompt);
            }),
            onCancel: () => settle("cancelled"),
            ...runtime,
          });
          controllers.push(fake.controller);
          return fake.attach(input);
        }),
    },
  });
  const open = Effect.fn("open")(function* (
    name: string,
    options: AdapterHarness.OpenHarnessOptions = {},
  ) {
    const harness = yield* AdapterHarness.open(adapter, {
      threadId: ThreadId.make(name),
      providerSessionId: ProviderSessionId.make(`provider-${name}`),
      modelSelection: { instanceId: INSTANCE, model: "default" },
      ...options,
    });
    return { harness, thread: yield* harness.ensureThread(), controller: controllers.at(-1)! };
  });
  return { open, finish: settle("end_turn") };
});

describe("AcpAdapter after an agent leaves plan mode itself", () => {
  const modeOption = (currentValue: string): EffectAcpSchema.SessionConfigOption => ({
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue,
    options: ["ask", "yolo", "plan"].map((value) => ({ value, name: value })),
  });
  /** A plan turn whose agent went on in its own skip-approval mode. */
  const leavePlan = Effect.fn("leavePlan")(function* (
    runtimeMode: RuntimeMode,
    runtime: FakeAcpRuntimeOptions = {},
  ) {
    const agent = yield* makeAgent({ configOptions: [modeOption("ask")], ...runtime });
    const opened = yield* agent.open("plan", { runtimeMode, interactionMode: "plan" });
    const turn = yield* opened.thread.startTurn("Plan it");
    yield* opened.controller.emitSessionUpdate({
      sessionUpdate: "config_option_update",
      configOptions: [modeOption("yolo")],
    });
    yield* opened.harness.awaitEventOf("thread_interaction_mode.updated");
    yield* TestClock.adjust("1 second");
    /** How often the mode from before the plan was put back. */
    const restores = () =>
      opened.controller.configWrites().filter(({ value }) => value === "ask").length;
    const continueInDefault = opened.thread.startTurn("Go on", {
      runtimePolicy: { interactionMode: "default" },
    });
    return { ...opened, agent, turn, restores, continueInDefault };
  });

  it.effect("delivers approvals and Stop while the agent leaves the mode change unanswered", () =>
    Effect.gen(function* () {
      let answers = false;
      const { controller, turn, restores, continueInDefault } = yield* leavePlan(
        "approval-required",
        {
          onSetConfigOption: (_id, value) =>
            value === "ask" && !answers
              ? Effect.never
              : Effect.succeed({ configOptions: [modeOption(String(value))] }),
        },
      );
      assert.equal(restores(), 1);

      const permission = yield* controller
        .requestPermission({
          sessionId: controller.sessionId,
          toolCall: { toolCallId: "run", title: "npm test", kind: "execute" },
          options: [{ optionId: "allow-once", name: "Allow", kind: "allow_once" }],
        })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      const request = yield* turn.awaitRequest();
      const approval = yield* turn
        .respond({ requestId: request.id, decision: "accept" })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* TestClock.adjust("1 second");
      assert.isDefined(approval.pollUnsafe(), "the approval waits for the agent");
      assert.deepEqual((yield* Fiber.join(permission)).outcome, {
        outcome: "selected",
        optionId: "allow-once",
      });

      const stop = yield* turn.interrupt().pipe(Effect.forkScoped({ startImmediately: true }));
      yield* TestClock.adjust("1 second");
      assert.isDefined(stop.pollUnsafe(), "Stop waits for the agent");
      assert.equal((yield* turn.awaitTerminal()).status, "interrupted");

      answers = true;
      yield* continueInDefault;
      assert.isAbove(restores(), 1);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("puts the earlier mode back on the next Default turn of a full-access thread", () =>
    Effect.gen(function* () {
      const { agent, turn, restores, continueInDefault } = yield* leavePlan("full-access");
      assert.equal(restores(), 0);
      yield* agent.finish;
      yield* turn.awaitTerminal();
      yield* continueInDefault;
      assert.equal(restores(), 1);
    }).pipe(Effect.provide(layerTest)),
  );
});

describe("AcpAdapter steering a turn that is stopped before its message started", () => {
  it.effect.each([true, false])(
    "never sends the follow-up (restart: %s)",
    (requestRuntimeRestart) =>
      Effect.gen(function* () {
        const sent: Array<string> = [];
        const agent = yield* makeAgent(
          {},
          {
            capabilities: {
              ...AcpProviderCapabilities,
              turns: { ...AcpProviderCapabilities.turns, supportsActiveSteering: true },
            },
            cancelAfterPromptStarts: { isStart: () => false, bound: "15 seconds" },
            steering: {
              send: (_runtime, _sessionId, text) =>
                Effect.sync(() => {
                  sent.push(text);
                  return undefined;
                }),
            },
          },
        );
        const { thread } = yield* agent.open("steer");
        const turn = yield* thread.startTurn("One");
        const steer = yield* turn.steer("Two").pipe(Effect.forkScoped({ startImmediately: true }));
        const stop = yield* turn
          .interrupt({ requestRuntimeRestart })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* TestClock.adjust("40 seconds");
        assert.isTrue(Exit.isFailure(yield* Fiber.await(steer)));
        yield* Fiber.await(stop);
        assert.deepEqual(sent, []);
      }).pipe(Effect.provide(layerTest)),
  );
});

describe("AcpAdapter forking a conversation that is open elsewhere", () => {
  it.effect("gives the source back when the agent never answers the fork", () =>
    Effect.gen(function* () {
      const agent = yield* makeAgent(
        {
          initializeResult: defaultAcpInitializeResult({
            agentCapabilities: {
              loadSession: true,
              sessionCapabilities: { resume: {}, close: {}, fork: {} },
            },
          }),
          onRequest: () => Effect.never,
        },
        { sessionFork: {} },
      );
      const source = yield* agent.open("source");
      const turn = yield* source.thread.startTurn("One");
      yield* agent.finish;
      yield* turn.awaitTerminal();

      const target = yield* agent.open("target");
      const fork = yield* target.harness.session
        .forkThread({
          sourceProviderThread: source.thread.currentProviderThread(),
          targetThreadId: ThreadId.make("target"),
        })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      const next = yield* source.thread
        .startTurn("Two")
        .pipe(Effect.forkScoped({ startImmediately: true }));
      assert.lengthOf(source.controller.requests(), 1);
      yield* TestClock.adjust("15 seconds");
      const forked = fork.pollUnsafe();
      assert.isTrue(forked !== undefined && Exit.isFailure(forked), "the fork never gives up");
      assert.isDefined(next.pollUnsafe(), "the source cannot start its next turn");
    }).pipe(Effect.provide(layerTest)),
  );
});
