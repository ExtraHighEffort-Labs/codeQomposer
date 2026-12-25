import { assert, describe, it } from "@effect/vitest";
import {
  type OrchestrationV2ProviderThread,
  type RuntimeMode,
  canStopNativeSubagent,
  canStopTurnItem,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import {
  AcpProviderCapabilities,
  type AcpAdapterFlavor,
  type AcpSteerReceipt,
  acpSteerRefused,
  makeAcpAdapter,
} from "@t3tools/provider-acp/server/adapter";
import { extractAcpSubagentSessionEvent } from "@t3tools/provider-acp/server/subagentSessions";
import {
  acpRequestError,
  defaultAcpInitializeResult,
  makeFakeAcpRuntime,
  type FakeAcpRuntimeController,
  type FakeAcpRuntimeOptions,
} from "@t3tools/provider-acp/testing";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import type * as EffectAcpSchema from "effect-acp/compat";

const layerTest = AdapterHarness.testLayer();
const INSTANCE = ProviderInstanceId.make("acp-v2-test");

const v2Init = (
  sessionCapabilities: NonNullable<
    EffectAcpSchema.InitializeResponse["agentCapabilities"]
  >["sessionCapabilities"] = {},
) =>
  defaultAcpInitializeResult({
    protocolVersion: 2,
    agentCapabilities: {
      loadSession: true,
      sessionCapabilities: { resume: {}, close: {}, ...sessionCapabilities },
    },
  });

const userMessage = (messageId: string, text: string): EffectAcpSchema.SessionUpdate => ({
  sessionUpdate: "user_message",
  messageId,
  content: [{ type: "text", text }],
});
const unknownUpdate = (raw: { readonly sessionUpdate: string; readonly [key: string]: unknown }) =>
  ({
    sessionUpdate: "_t3_unknown",
    originalSessionUpdate: raw.sessionUpdate,
    raw,
  }) satisfies EffectAcpSchema.SessionUpdate;

/** Reads what a test agent reports under its own `_meta` key. */
const vendorMeta = (notification: EffectAcpSchema.SessionNotification) =>
  ("_meta" in notification.update ? notification.update._meta?.agent : undefined) as
    | {
        readonly receipts?: ReadonlyArray<AcpSteerReceipt>;
        readonly usage?: ReturnType<NonNullable<AcpAdapterFlavor["turnUsage"]>>;
      }
    | undefined;

/** An adapter whose agent accepts a prompt with a user message and settles it with `finish`. */
const makeV2Agent = Effect.fn("makeV2Agent")(function* (
  flavor: Partial<AcpAdapterFlavor> = {},
  runtime: FakeAcpRuntimeOptions = {},
  { repeatsMessage = true }: { readonly repeatsMessage?: boolean } = {},
) {
  const controllers: Array<FakeAcpRuntimeController> = [];
  const finished = new Map<FakeAcpRuntimeController, Deferred.Deferred<void>>();
  let accepted = yield* Deferred.make<void>();
  let prompts = 0;
  const adapter = yield* makeAcpAdapter({
    instanceId: INSTANCE,
    selfInvocation: yield* resolveSelfInvocation(),
    continuationRequests: { offer: () => Effect.void },
    flavor: {
      driver: ProviderDriverKind.make("acp-v2-test"),
      capabilities: {
        ...AcpProviderCapabilities,
        turns: { ...AcpProviderCapabilities.turns, supportsActiveSteering: true },
      },
      followAgentWorkState: true,
      ...flavor,
      makeRuntime: (input) =>
        Effect.gen(function* () {
          const fake = yield* makeFakeAcpRuntime({
            sessionId: `session-${controllers.length + 1}`,
            initializeResult: v2Init(),
            onPrompt: Effect.fnUntraced(function* (_payload, options, controller) {
              const messageId = `prompt-${++prompts}`;
              const done = yield* Deferred.make<void>();
              finished.set(controller, done);
              yield* options?.onAccepted?.({ messageId }) ?? Effect.void;
              if (repeatsMessage) {
                yield* controller.emitSessionUpdate(userMessage(messageId, "accepted"));
              }
              yield* Deferred.succeed(accepted, undefined);
              yield* Deferred.await(done);
              return { stopReason: "end_turn" as const };
            }),
            ...runtime,
          });
          controllers.push(fake.controller);
          return fake.attach(input);
        }),
    },
  });
  const open = Effect.fn("open")(function* (
    name: string,
    options: Partial<AdapterHarness.OpenHarnessOptions> = {},
  ) {
    const harness = yield* AdapterHarness.open(adapter, {
      threadId: ThreadId.make(name),
      providerSessionId: ProviderSessionId.make(`provider-${name}`),
      modelSelection: { instanceId: INSTANCE, model: "default" },
      runtimeMode: "full-access",
      ...options,
    });
    return { harness, thread: yield* harness.ensureThread(), controller: controllers.at(-1)! };
  });
  /** Starts a turn and waits until the agent took its prompt. */
  const start = Effect.fn("start")(function* (thread: AdapterHarness.ThreadHandle, text: string) {
    accepted = yield* Deferred.make<void>();
    const turn = yield* thread.startTurn(text);
    yield* Deferred.await(accepted);
    return turn;
  });
  const finish = Effect.fn("finish")(function* (
    controller: FakeAcpRuntimeController,
    idle: Record<string, unknown> = {},
  ) {
    yield* controller.emitSessionUpdate({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "end_turn",
      ...idle,
    });
    yield* Deferred.succeed(finished.get(controller)!, undefined);
  });
  return { open, start, finish };
});

/** Waits until the harness holds what every update so far projected: a notice comes out last. */
const makeSync = ({
  harness,
  controller,
}: {
  readonly harness: AdapterHarness.AdapterHarness;
  readonly controller: FakeAcpRuntimeController;
}) => {
  let notices = 0;
  return Effect.fn("sync")(function* () {
    const title = `sync ${++notices}`;
    yield* controller.emitSessionUpdate({ sessionUpdate: "notice", severity: "info", title });
    yield* harness.awaitEventOf("turn_item.updated", ({ turnItem }) => turnItem.title === title);
  });
};

/** Announces a child session and hands it a task. */
const delegate = Effect.fn("delegate")(function* (controller: FakeAcpRuntimeController) {
  yield* controller.emitSessionUpdate(
    unknownUpdate({
      sessionUpdate: "subagent_update",
      sessionId: "child",
      title: "Tester",
      state: { state: "running" },
    }),
  );
  yield* controller.emitSessionUpdate(
    unknownUpdate({
      sessionUpdate: "session_message",
      messageId: "task-1",
      senderSessionId: controller.sessionId,
      recipientSessionId: "child",
      content: [{ type: "text", text: "Test it" }],
    }),
    "child",
  );
});

const steering = (
  answer: () => string | typeof acpSteerRefused,
): NonNullable<AcpAdapterFlavor["steering"]> => ({
  send: () => Effect.sync(answer),
  injectedSteerId: ({ update }) =>
    update.sessionUpdate === "user_message" ? update.messageId : undefined,
  steerReceipts: (notification) => vendorMeta(notification)?.receipts ?? [],
});

describe("AcpAdapter steering an agent that queues messages", () => {
  const openSteered = Effect.fn("openSteered")(function* (
    answer: () => string | typeof acpSteerRefused = () => "steer-1",
  ) {
    const agent = yield* makeV2Agent({ steering: steering(answer) });
    const opened = yield* agent.open("steered");
    const turn = yield* agent.start(opened.thread, "Start");
    const outcomes = () => opened.harness.eventsOf("steer.updated").map((event) => event.status);
    const notices = () =>
      opened.harness.turnItems().filter((item) => item.title === "Steer delivery not confirmed");
    /** Steers and lets the delivery wait run out, so the outcome arrives later as an event. */
    const steerPastWait = Effect.gen(function* () {
      const steer = yield* turn
        .steer("Use tabs")
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(steer);
    });
    return { agent, ...opened, turn, outcomes, notices, steerPastWait };
  });
  const receipts = (state: AcpSteerReceipt["state"]) => ({
    _meta: { agent: { receipts: [{ steerId: "steer-1", state }] } },
  });

  it.effect("confirms a steer the model reads long after it was queued", () =>
    Effect.gen(function* () {
      const steered = yield* openSteered();
      yield* steered.steerPastWait;
      assert.deepEqual(steered.outcomes(), ["pending"]);
      yield* steered.controller.emitSessionUpdate(userMessage("steer-1", "Use tabs"));
      yield* steered.agent.finish(steered.controller, receipts("inserted"));
      assert.equal((yield* steered.turn.awaitTerminal()).status, "completed");
      assert.deepEqual(steered.outcomes(), ["pending", "completed"]);
      assert.isFalse(
        steered.harness.eventsOf("message.updated").some((e) => e.message.role === "user"),
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("leaves a steer the model never read pending, so it starts the next turn", () =>
    Effect.gen(function* () {
      const steered = yield* openSteered();
      yield* steered.steerPastWait;
      yield* steered.agent.finish(steered.controller, receipts("not_inserted"));
      yield* steered.turn.awaitTerminal();
      assert.deepEqual(steered.outcomes(), ["pending"]);
      assert.lengthOf(steered.notices(), 0);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("tells the user about a steer with an unknown outcome instead of resending it", () =>
    Effect.gen(function* () {
      const reported = yield* openSteered();
      yield* reported.steerPastWait;
      yield* reported.agent.finish(reported.controller, receipts("unknown"));
      yield* reported.turn.awaitTerminal();
      assert.deepEqual(reported.outcomes(), ["pending", "cancelled"]);
      assert.lengthOf(reported.notices(), 1);

      const crashed = yield* openSteered();
      yield* crashed.steerPastWait;
      yield* crashed.controller.terminate(acpRequestError({ code: -32603, message: "gone" }));
      assert.equal((yield* crashed.turn.awaitTerminal()).status, "failed");
      assert.deepEqual(crashed.outcomes(), ["pending", "cancelled"]);
      assert.lengthOf(crashed.notices(), 1);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("declines a steer the agent refused or dropped at once", () =>
    Effect.gen(function* () {
      const refused = yield* openSteered(() => acpSteerRefused);
      assert.equal(
        (yield* refused.turn.steer("Use tabs").pipe(Effect.flip))._tag,
        "ProviderAdapterSteerDeclinedError",
      );

      const dropped = yield* openSteered();
      const steer = yield* dropped.turn
        .steer("Use tabs")
        .pipe(Effect.flip, Effect.forkScoped({ startImmediately: true }));
      yield* dropped.agent.finish(dropped.controller, receipts("not_inserted"));
      assert.equal((yield* Fiber.join(steer))._tag, "ProviderAdapterSteerDeclinedError");
      assert.deepEqual(dropped.outcomes(), []);

      const without = yield* makeV2Agent({
        steering: { ...steering(() => "steer-1"), supported: () => false },
      });
      const { harness } = yield* without.open("unsupported");
      assert.isFalse(harness.capabilities.turns.supportsActiveSteering);
    }).pipe(Effect.provide(layerTest)),
  );
});

describe("AcpAdapter turns of an agent that never repeats the user's message", () => {
  it.effect("ends them after the agent goes idle, but not on the idle of earlier work", () =>
    Effect.gen(function* () {
      const agent = yield* makeV2Agent({}, {}, { repeatsMessage: false });
      const { harness, thread, controller } = yield* agent.open("unrepeated");
      const sync = makeSync({ harness, controller });

      const command = yield* agent.start(thread, "/status");
      yield* controller.emitText("All good");
      yield* agent.finish(controller);
      yield* sync();
      yield* TestClock.adjust("3 seconds");
      assert.equal((yield* command.awaitTerminal()).status, "completed");

      const queued = yield* agent.start(thread, "Go on");
      yield* agent.finish(controller);
      yield* sync();
      yield* TestClock.adjust("1 second");
      yield* controller.emitSessionUpdate(userMessage("late", "Go on"));
      yield* TestClock.adjust("1 minute");
      assert.lengthOf(harness.terminals(), 1);
      yield* agent.finish(controller, {
        stopReason: "error",
        error: { code: -32603, message: "Quota used up" },
      });
      assert.deepInclude(yield* queued.awaitTerminal(), { status: "failed" });
    }).pipe(Effect.provide(layerTest)),
  );
});

describe("AcpAdapter when an agent waits for the user", () => {
  it.effect("says so only when no card already asks", () =>
    Effect.gen(function* () {
      const agent = yield* makeV2Agent();
      const { harness, thread, controller } = yield* agent.open("waiting", {
        runtimeMode: "approval-required",
      });
      const sync = makeSync({ harness, controller });
      const turn = yield* agent.start(thread, "Run it");
      const waiting = () =>
        harness
          .turnItems()
          .filter((item) => item.title === "Action required")
          .map((item) => item.status);
      const state = (value: "running" | "requires_action") =>
        controller.emitSessionUpdate({ sessionUpdate: "state_update", state: value });

      const ask = (toolCallId: string) =>
        controller
          .requestPermission({
            sessionId: controller.sessionId,
            toolCall: { toolCallId, title: "npm test", kind: "execute" },
            options: [{ optionId: "allow-once", name: "Allow", kind: "allow_once" }],
          })
          .pipe(Effect.forkScoped({ startImmediately: true }));

      yield* state("requires_action");
      const permission = yield* ask("first");
      const request = yield* turn.awaitRequest();
      yield* TestClock.adjust("1 minute");
      yield* sync();
      assert.deepEqual(waiting(), []);
      yield* turn.respond({ requestId: request.id, decision: "accept" });
      yield* Fiber.join(permission);
      yield* state("running");

      yield* state("requires_action");
      yield* TestClock.adjust("2 seconds");
      yield* sync();
      assert.deepEqual(waiting(), ["waiting"]);
      yield* ask("second");
      yield* sync();
      assert.equal(waiting().at(-1), "completed");
    }).pipe(Effect.provide(layerTest)),
  );
});

describe("AcpAdapter when an agent leaves plan mode itself", () => {
  const modeOption = (currentValue: string): EffectAcpSchema.SessionConfigOption => ({
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue,
    options: ["ask", "yolo", "plan"].map((value) => ({ value, name: value })),
  });
  const openPlanning = Effect.fn("openPlanning")(function* (runtimeMode: RuntimeMode) {
    const agent = yield* makeV2Agent({}, { configOptions: [modeOption("ask")] });
    const opened = yield* agent.open(`plan-${runtimeMode}`, {
      runtimeMode,
      interactionMode: "plan",
    });
    const turn = yield* agent.start(opened.thread, "Plan it");
    const sync = makeSync(opened);
    const modes = () =>
      opened.controller
        .configWrites()
        .filter(({ configId }) => configId === "mode")
        .map(({ value }) => value);
    /** The agent got its plan approved in its own question and went on in `mode`. */
    const leaveFor = (mode: string) =>
      opened.controller
        .emitSessionUpdate({
          sessionUpdate: "config_option_update",
          configOptions: [modeOption(mode)],
        })
        // The adapter answers with its own mode change only after it handled the update.
        .pipe(Effect.andThen(sync()), Effect.andThen(TestClock.adjust("1 second")));
    const end = agent.finish(opened.controller).pipe(Effect.andThen(turn.awaitTerminal()));
    return { ...opened, agent, turn, modes, leaveFor, end };
  });

  it.effect("moves the thread out of Plan at once and puts it back when Plan is picked again", () =>
    Effect.gen(function* () {
      const { harness, thread, agent, modes, leaveFor, end } = yield* openPlanning("full-access");
      assert.deepEqual(modes(), ["plan"]);
      yield* leaveFor("yolo");
      assert.lengthOf(harness.terminals(), 0);
      assert.deepEqual(
        harness
          .eventsOf("thread_interaction_mode.updated")
          .map(({ threadId, from, to }) => ({ threadId, from, to })),
        [{ threadId: thread.threadId, from: "plan", to: "default" }],
      );
      yield* end;
      // A full-access thread keeps the mode the person picked in the agent's own question.
      assert.deepEqual(modes(), ["plan"]);
      yield* agent.start(thread, "Plan something else");
      assert.deepEqual(modes(), ["plan", "plan"]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("puts back the mode from before the plan when the thread limits access", () =>
    Effect.gen(function* () {
      const { modes, leaveFor } = yield* openPlanning("approval-required");
      yield* leaveFor("yolo");
      assert.deepEqual(modes(), ["plan", "ask"]);
    }).pipe(Effect.provide(layerTest)),
  );
});

describe("AcpAdapter edits an agent streams", () => {
  const changes = [{ operation: "modify", path: "/work/a.txt" }] as const;
  const patch = { format: "git_patch", text: "@@ -1 +1 @@\n-old\n+new\n" } as const;
  const chunk = (content: EffectAcpSchema.ToolCallContent): EffectAcpSchema.SessionUpdate => ({
    sessionUpdate: "tool_call_content_chunk",
    toolCallId: "edit",
    content,
  });
  const streamedEdit = [
    {
      sessionUpdate: "tool_call_update",
      toolCallId: "edit",
      title: "Edit",
      kind: "edit",
      status: "in_progress",
    },
    chunk({ type: "content", content: { type: "text", text: "Editing" } }),
    chunk({ type: "diff", changes, patch }),
  ] satisfies ReadonlyArray<EffectAcpSchema.SessionUpdate>;

  it.effect("shows the file and its patch in the chat and in a child session", () =>
    Effect.gen(function* () {
      const agent = yield* makeV2Agent({
        extractSubagentSessionEvent: extractAcpSubagentSessionEvent,
      });
      const { harness, thread, controller } = yield* agent.open("streamed-edit");
      yield* agent.start(thread, "Edit it");
      yield* delegate(controller);
      for (const update of streamedEdit) {
        yield* controller.emitSessionUpdate(update);
        yield* controller.emitSessionUpdate(update, "child");
      }
      yield* makeSync({ harness, controller })();
      const card = harness.turnItems().findLast((item) => item.type === "file_change");
      assert.deepInclude(card, { fileName: "/work/a.txt", changes });
      assert.include(card?.type === "file_change" ? card.diffStr : "", "+new");
      const child = harness.turnItems().findLast((item) => item.type === "dynamic_tool");
      assert.deepEqual(child?.type === "dynamic_tool" ? child.output : undefined, [
        { type: "content", content: { type: "text", text: "Editing" } },
        { type: "diff", changes, patch },
      ]);
    }).pipe(Effect.provide(layerTest)),
  );
});

describe("AcpAdapter usage of an agent that reports it before the turn ends", () => {
  it.effect("counts the last reading, only when the turn's end reports none", () =>
    Effect.gen(function* () {
      const agent = yield* makeV2Agent({ turnUsage: (update) => vendorMeta(update)?.usage });
      const { harness, thread, controller } = yield* agent.open("usage");
      const usage = (inputTokens: number) =>
        controller.emitSessionUpdate({
          sessionUpdate: "usage_update",
          used: inputTokens,
          size: 1000,
          _meta: { agent: { usage: { inputTokens, outputTokens: 5, cachedReadTokens: 10 } } },
        });
      const reportedInput = () => {
        const turnUsage = harness.providerTurns().at(-1)?.turnTokenUsage;
        return turnUsage?.usageStatus === "unavailable" ? undefined : turnUsage;
      };

      const first = yield* agent.start(thread, "One");
      yield* usage(40);
      yield* usage(70);
      yield* agent.finish(controller);
      yield* first.awaitTerminal();
      assert.deepInclude(reportedInput(), {
        usageStatus: "complete",
        inputTokens: 70,
        cachedInputTokens: 10,
      });
      assert.notProperty(reportedInput(), "reasoningTokens");

      const second = yield* agent.start(thread, "Two");
      yield* agent.finish(controller);
      yield* second.awaitTerminal();
      assert.isUndefined(reportedInput());

      const third = yield* agent.start(thread, "Three");
      yield* usage(40);
      yield* agent.finish(controller, {
        usage: { totalTokens: 12, inputTokens: 11, outputTokens: 1 },
      });
      yield* third.awaitTerminal();
      assert.deepInclude(reportedInput(), { inputTokens: 11, outputTokens: 1 });
    }).pipe(Effect.provide(layerTest)),
  );
});

describe("AcpAdapter forks for agents that fork only an open session", () => {
  const messageFork: Partial<AcpAdapterFlavor> = {
    steering: steering(() => "steer-1"),
    sessionFork: { supported: () => true, resumesCopy: true },
    forkFromTurn: {
      supported: () => true,
      nativeTurnId: ({ update }) =>
        update.sessionUpdate === "user_message" ? update.messageId : undefined,
      acceptedTurnId: ({ messageId }) => messageId,
      keepsLatestTurnId: true,
      forkParams: (messageId) => ({ messageId }),
    },
  };

  it.effect("forks where the source is open, after the turn's last steer", () =>
    Effect.gen(function* () {
      const resumed: Array<string> = [];
      const closed: Array<string | undefined> = [];
      const agent = yield* makeV2Agent(messageFork, {
        onRequest: () => Effect.succeed({ sessionId: "copy", count: 2 }),
        onCloseSession: (sessionId) =>
          Effect.sync(() => void closed.push(sessionId)).pipe(Effect.as({})),
        onResumeSession: (sessionId) =>
          Effect.sync(() => {
            resumed.push(sessionId);
            return {
              sessionId,
              initializeResult: v2Init(),
              sessionSetupResult: {},
              modelConfigId: undefined,
            };
          }),
      });
      const source = yield* agent.open("fork-source");
      assert.isTrue(source.harness.capabilities.threads.canForkFromTurn);
      const steered = yield* agent.start(source.thread, "One");
      const steer = yield* steered
        .steer("More")
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* source.controller.emitSessionUpdate(userMessage("steer-1", "More"));
      yield* Fiber.join(steer);
      yield* agent.finish(source.controller);
      yield* steered.awaitTerminal();
      const second = yield* agent.start(source.thread, "Two");

      const target = yield* agent.open("fork-target");
      const turns = [
        ...new Map(source.harness.providerTurns().map((turn) => [turn.id, turn])).values(),
      ];
      const fork = target.harness.session.forkThread({
        sourceProviderThread: source.thread.currentProviderThread(),
        sourceProviderTurns: turns,
        providerTurnId: turns[0]!.id,
        targetThreadId: ThreadId.make("fork-target"),
      });
      assert.isTrue(Exit.isFailure(yield* Effect.exit(fork)));

      yield* agent.finish(source.controller);
      yield* second.awaitTerminal();
      const forked: OrchestrationV2ProviderThread = yield* fork;
      assert.equal(forked.nativeThreadRef?.nativeId, "copy");
      const [request] = source.controller.requests();
      assert.equal(request?.method, "session/fork");
      assert.deepInclude(request?.payload as Record<string, unknown>, {
        sessionId: "session-1",
        messageId: "steer-1",
      });
      assert.lengthOf(target.controller.requests(), 0);
      assert.deepEqual(resumed, ["copy"]);
      assert.deepEqual(closed, ["copy"]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("reopens a source that is not open anywhere, and releases it afterwards", () =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const result = (sessionId: string) => ({
        sessionId,
        initializeResult: v2Init(),
        sessionSetupResult: {},
        modelConfigId: undefined,
      });
      const agent = yield* makeV2Agent(messageFork, {
        onResumeSession: (sessionId) =>
          Effect.sync(() => {
            calls.push(["resume", sessionId]);
            return result(sessionId);
          }),
        onForkSession: (sessionId, _options, _meta, _controller, request) =>
          Effect.sync(() => {
            calls.push(["fork", sessionId, request]);
            return result("copy");
          }),
        onCloseSession: (sessionId) =>
          Effect.sync(() => {
            calls.push(["close", sessionId]);
            return {};
          }),
      });
      const target = yield* agent.open("reopen-target");
      const thread = target.thread.currentProviderThread();
      yield* target.harness.session.forkThread({
        sourceProviderThread: {
          ...thread,
          nativeThreadRef: { ...thread.nativeThreadRef!, nativeId: "saved" },
        },
        targetThreadId: ThreadId.make("reopen-target"),
      });
      assert.deepEqual(calls, [
        ["resume", "saved"],
        ["fork", "saved", { resumesCopy: true }],
        ["close", "saved"],
      ]);
    }).pipe(Effect.provide(layerTest)),
  );
});

describe("AcpAdapter controls an agent advertises", () => {
  it.effect("renames the agent's session, and carries on when the agent refuses", () =>
    Effect.gen(function* () {
      const untitled = yield* (yield* makeV2Agent()).open("untitled");
      assert.isUndefined(untitled.harness.session.applyThreadTitle);

      const agent = yield* makeV2Agent(
        {},
        {
          initializeResult: v2Init({ title: {} }),
          onRequest: () => Effect.fail(acpRequestError({ code: -32602, message: "too long" })),
        },
      );
      const { thread, controller } = yield* agent.open("titled");
      yield* thread.applyTitle("Fix the parser");
      assert.deepEqual(controller.requests(), [
        {
          method: "session/set_title",
          payload: { sessionId: controller.sessionId, title: "Fix the parser" },
        },
      ]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("stops one child session, only when the agent says it can", () =>
    Effect.gen(function* () {
      const agent = yield* makeV2Agent({
        extractSubagentSessionEvent: extractAcpSubagentSessionEvent,
      });
      const { harness, thread, controller } = yield* agent.open("children");
      const turn = yield* agent.start(thread, "Delegate");
      const announce = (capabilities: Record<string, unknown>, state: Record<string, unknown>) =>
        controller.emitSessionUpdate(
          unknownUpdate({
            sessionUpdate: "subagent_update",
            sessionId: "child",
            title: "Reviewer",
            capabilities,
            state,
          }),
        );
      yield* announce({}, { state: "running" });
      yield* controller.emitSessionUpdate(
        unknownUpdate({
          sessionUpdate: "session_message",
          messageId: "task-1",
          senderSessionId: controller.sessionId,
          recipientSessionId: "child",
          content: [{ type: "text", text: "Review it" }],
        }),
        "child",
      );
      const stop = harness.session.stopSubagent!({
        providerThread: thread.currentProviderThread(),
        nativeTaskId: "task-1",
      });
      assert.isTrue(Exit.isFailure(yield* Effect.exit(stop)));
      assert.lengthOf(controller.notifications(), 0);
      const sync = makeSync({ harness, controller });
      const stoppable = () =>
        Effect.map(sync(), () => harness.subagents().map(canStopNativeSubagent));
      assert.deepEqual(yield* stoppable(), [false]);

      yield* announce({ cancel: {} }, { state: "running" });
      assert.deepEqual(yield* stoppable(), [true]);
      yield* announce({}, { state: "running" });
      assert.deepEqual(yield* stoppable(), [false]);
      yield* announce({ cancel: {} }, { state: "running" });
      const stopping = yield* stop.pipe(Effect.forkScoped({ startImmediately: true }));
      assert.deepEqual(controller.notifications(), [
        { method: "session/cancel", payload: { sessionId: "child" } },
      ]);
      yield* announce({}, { state: "idle", stopReason: "cancelled" });
      assert.deepInclude(yield* Fiber.join(stopping), { status: "cancelled" });
      yield* harness.awaitEventOf(
        "subagent.updated",
        ({ subagent }) => subagent.status === "cancelled",
      );
      assert.lengthOf(harness.terminals(), 0);
      yield* agent.finish(controller);
      yield* turn.awaitTerminal();
    }).pipe(Effect.provide(layerTest)),
  );

  const runningCommand = Effect.fn("runningCommand")(function* (
    runtime: FakeAcpRuntimeOptions = {},
  ) {
    const agent = yield* makeV2Agent({}, runtime);
    const opened = yield* agent.open("command");
    const turn = yield* agent.start(opened.thread, "Run it");
    const { controller, harness, thread } = opened;
    const tool = (update: Record<string, unknown>) =>
      controller.emitSessionUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "call",
        ...update,
      });
    yield* tool({
      title: "pwsh npm test",
      kind: "execute",
      rawInput: { command: "npm test" },
      status: "in_progress",
    });
    const sync = makeSync(opened);
    const item = () =>
      Effect.map(sync(), () =>
        harness.turnItems().find((candidate) => candidate.nativeItemRef?.nativeId === "call")!,
      );
    const stop = harness.session.stopToolCall!({
      providerThread: thread.currentProviderThread(),
      nativeItemId: "call",
    });
    return { ...opened, agent, turn, tool, item, stop };
  });

  it.effect("stops one command the agent says it can, shows it stopped, and keeps the turn", () =>
    Effect.gen(function* () {
      const { agent, turn, controller, harness, tool, item, stop } = yield* runningCommand({
        onRequest: () => Effect.succeed({}),
      });
      assert.isFalse(canStopTurnItem(yield* item()));
      assert.isTrue(Exit.isFailure(yield* Effect.exit(stop)));
      assert.lengthOf(controller.requests(), 0);

      yield* tool({ capabilities: { cancel: {} } });
      assert.isTrue(canStopTurnItem(yield* item()));
      yield* tool({ capabilities: null });
      assert.isFalse(canStopTurnItem(yield* item()));
      yield* tool({ capabilities: { cancel: {} } });

      yield* stop;
      assert.deepEqual(controller.requests(), [
        {
          method: "tool_call/cancel",
          payload: { sessionId: controller.sessionId, toolCallId: "call" },
        },
      ]);
      yield* tool({ status: "cancelled", capabilities: null });
      assert.deepInclude(yield* item(), { type: "command_execution", status: "interrupted" });
      assert.isFalse(canStopTurnItem(yield* item()));
      assert.isTrue(Exit.isFailure(yield* Effect.exit(stop)));

      assert.lengthOf(harness.terminals(), 0);
      yield* agent.finish(controller);
      assert.equal((yield* turn.awaitTerminal()).status, "completed");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("stops a command through its terminal when only that can be cancelled", () =>
    Effect.gen(function* () {
      const { controller, tool, item, stop } = yield* runningCommand({
        onRequest: () => Effect.succeed({}),
      });
      const terminal = (update: Record<string, unknown>) =>
        controller.emitSessionUpdate({
          sessionUpdate: "terminal_update",
          terminalId: "shell",
          ...update,
        });
      yield* tool({ content: [{ type: "terminal", terminalId: "shell" }] });
      yield* terminal({ capabilities: { cancel: {} } });
      assert.isTrue(canStopTurnItem(yield* item()));
      yield* stop;
      assert.deepEqual(controller.requests(), [
        {
          method: "terminal/cancel",
          payload: { sessionId: controller.sessionId, terminalId: "shell" },
        },
      ]);
      yield* terminal({ exitStatus: {}, capabilities: null });
      assert.isFalse(canStopTurnItem(yield* item()));
      // This agent has no word for a stopped command, so its failure is the stop the person asked for.
      yield* tool({ status: "failed" });
      assert.equal((yield* item()).status, "interrupted");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "keeps a command running, and its later failure a failure, when the agent refuses",
    () =>
      Effect.gen(function* () {
        const { tool, item, stop } = yield* runningCommand({
          onRequest: () => Effect.fail(acpRequestError({ code: -32602, message: "unknown call" })),
        });
        yield* tool({ capabilities: { cancel: {} } });
        assert.isTrue(Exit.isFailure(yield* Effect.exit(stop)));
        assert.isTrue(canStopTurnItem(yield* item()));
        yield* tool({ status: "failed", capabilities: null });
        assert.equal((yield* item()).status, "failed");
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("stops a command inside a child session in that session", () =>
    Effect.gen(function* () {
      const agent = yield* makeV2Agent(
        { extractSubagentSessionEvent: extractAcpSubagentSessionEvent },
        { onRequest: () => Effect.succeed({}) },
      );
      const { harness, thread, controller } = yield* agent.open("child-command");
      yield* agent.start(thread, "Delegate");
      yield* delegate(controller);
      const tool = (update: Record<string, unknown>) =>
        controller.emitSessionUpdate(
          { sessionUpdate: "tool_call_update", toolCallId: "call", ...update },
          "child",
        );
      yield* tool({ title: "npm test", kind: "execute", status: "in_progress" });
      const sync = makeSync({ harness, controller });
      const item = () =>
        Effect.map(sync(), () =>
          harness.turnItems().find((candidate) => candidate.type === "dynamic_tool")!,
        );
      assert.isFalse(canStopTurnItem(yield* item()));
      yield* tool({ capabilities: { cancel: {} } });
      assert.isTrue(canStopTurnItem(yield* item()));
      const command = yield* item();
      const child = harness
        .eventsOf("provider_thread.updated")
        .find((event) => event.providerThread.id === command.providerThreadId)!.providerThread;
      yield* harness.session.stopToolCall!({
        providerThread: child,
        nativeItemId: command.nativeItemRef!.nativeId!,
      });
      assert.deepEqual(controller.requests(), [
        { method: "tool_call/cancel", payload: { sessionId: "child", toolCallId: "call" } },
      ]);
      yield* tool({ capabilities: null });
      assert.isFalse(canStopTurnItem(yield* item()));

      // The terminal alone can offer the stop, and withdraw it, without a word on the call itself.
      const terminal = (capabilities: Record<string, unknown> | null) =>
        controller.emitSessionUpdate(
          { sessionUpdate: "terminal_update", terminalId: "shell", capabilities },
          "child",
        );
      yield* tool({ content: [{ type: "terminal", terminalId: "shell" }] });
      yield* terminal({ cancel: {} });
      assert.isTrue(canStopTurnItem(yield* item()));
      yield* terminal(null);
      assert.isFalse(canStopTurnItem(yield* item()));
      yield* tool({ status: "failed" });
      assert.equal((yield* item()).status, "interrupted");
    }).pipe(Effect.provide(layerTest)),
  );
});
