import { assert, describe, it } from "@effect/vitest";
import { acpSteerRefused } from "@t3tools/provider-acp/server/adapter";
import { makeFakeAcpRuntime } from "@t3tools/provider-acp/testing";
import { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { ProviderInstanceId } from "@t3tools/contracts";
import { knownProviderFailureMessage } from "@t3tools/provider-core/server/failure";
import * as Effect from "effect/Effect";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import {
  makeZCodeSteering,
  normalizeZCodeUpdate,
  withZCodeSessionRules,
  zcodeApprovalPresentation,
  zcodePermissionDisposition,
  zcodeSessionConfigForPolicy,
} from "./acpSupport.ts";

const SESSION = "zcode-session";
const INSTANCE = ProviderInstanceId.make("zcode");
type Policy = Parameters<typeof ProviderAdapterRuntimePolicy.make>[0];
const policyOf = (overrides: Partial<Policy>) =>
  ProviderAdapterRuntimePolicy.make({
    runtimeMode: "approval-required",
    interactionMode: "default",
    cwd: "/work",
    ...overrides,
  });

// As it arrives from the adapter 0.1.4, which names the tool but not its kind.
const writeRequest = {
  sessionId: SESSION,
  toolCall: {
    toolCallId: "tool-1",
    name: "Write",
    kind: "other",
    title: "Write: /work/note.txt",
    rawInput: { file_path: "/work/note.txt" },
    locations: [{ path: "/work/note.txt" }],
  },
  options: [
    { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
    { optionId: "allow_project", kind: "allow_always", name: "Always allow in this project" },
    { optionId: "deny", kind: "reject_once", name: "Deny" },
  ],
} satisfies EffectAcpSchema.RequestPermissionRequest;

describe("ZCode permissions", () => {
  it.each([
    [{ runtimeMode: "approval-required" }, "build", "ask"],
    [{ runtimeMode: "auto-accept-edits" }, "edit", "ask"],
    [{ runtimeMode: "auto" }, "guarded", "ask"],
    [{ runtimeMode: "full-access" }, "yolo", "allow"],
    // An explicit policy confines Full access, so ZCode has to ask before it acts.
    [{ runtimeMode: "full-access", approvalPolicy: "on-request" }, "build", "ask"],
    [{ runtimeMode: "full-access", sandboxPolicy: { type: "readOnly" } }, "build", "deny"],
    [{ runtimeMode: "auto", sandboxPolicy: { type: "readOnly" } }, "build", "deny"],
  ] as const)("%o runs ZCode in %s and answers a question with %s", (overrides, level, answer) => {
    const policy = policyOf(overrides);
    assert.deepEqual(zcodeSessionConfigForPolicy(policy), [
      { id: "permissions", value: level },
      { id: "mode", value: "default" },
    ]);
    assert.equal(zcodePermissionDisposition(policy, writeRequest), answer);
  });

  it("never picks an approval for the whole project by itself", () => {
    const lastingOnly = { ...writeRequest, options: writeRequest.options.slice(1) };
    assert.equal(
      zcodePermissionDisposition(policyOf({ runtimeMode: "full-access" }), lastingOnly),
      "ask",
    );
  });

  it("shows a file change as one, though ZCode does not say what kind of tool it is", () => {
    assert.deepEqual(zcodeApprovalPresentation(writeRequest), { requestKind: "file-change" });
    assert.isUndefined(
      zcodeApprovalPresentation({
        ...writeRequest,
        toolCall: { ...writeRequest.toolCall, name: "Bash" },
      }),
    );
  });
});

describe("ZCode updates", () => {
  const normalized = (update: EffectAcpSchema.SessionUpdate) =>
    normalizeZCodeUpdate({ sessionId: SESSION, update }).update;
  const thought = (messageId: string, text: string) =>
    ({
      sessionUpdate: "agent_thought_chunk",
      messageId,
      content: { type: "text", text },
    }) as const;

  it("keeps a budget warning visible, and an estimate folded away", () => {
    assert.deepEqual(normalized(thought("budget_7", "Budget · 2 requests left\n")), {
      sessionUpdate: "notice",
      severity: "warning",
      title: "Budget · 2 requests left",
    });
    for (const update of [
      thought("budget_8", "Estimate · 6 requests for this complex prompt"),
      thought("msg_1", "Budget thoughts of the model"),
    ]) {
      assert.deepEqual(normalized(update), update);
    }
  });

  it("counts cached tokens as part of the input, as the other providers do", () => {
    const update = normalized({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "end_turn",
      usage: {
        inputTokens: 100,
        outputTokens: 9,
        totalTokens: 159,
        cachedReadTokens: 40,
        cachedWriteTokens: 10,
      },
    });
    assert.deepInclude(update, {
      usage: {
        inputTokens: 150,
        outputTokens: 9,
        totalTokens: 159,
        cachedReadTokens: 40,
        cachedWriteTokens: 10,
      },
    });
  });

  it("turns the message that carries a proposed plan into the plan", () => {
    assert.deepEqual(
      normalized({
        sessionUpdate: "agent_message_chunk",
        messageId: "plan_1",
        content: { type: "text", text: "# Plan" },
      }),
      {
        sessionUpdate: "plan_update",
        plan: { type: "markdown", planId: "plan-mode", content: "# Plan" },
      },
    );
  });
});

describe("messages into a running ZCode reply", () => {
  const delivery = (zcode: object) => ({ messageId: "uprompt_1", _meta: { zcode } });
  const queued = delivery({ delivery: "queued", queueItemId: "queue_1" });
  const queueWith = (...admitted: ReadonlyArray<string>) => ({
    view: {
      queue: {
        items: admitted.map((value, index) => ({
          queueItemId: `queue_${index + 1}`,
          delivery: { requested: "guide", admitted: value },
        })),
      },
    },
  });
  const makeRuntime = (replies: Readonly<Record<string, unknown>>) =>
    makeFakeAcpRuntime({
      sessionId: SESSION,
      onRequest: (method) =>
        method in replies
          ? Effect.succeed(replies[method])
          : Effect.fail(EffectAcpErrors.AcpRequestError.methodNotFound(method)),
    });
  const echo = (text: string) =>
    ({
      sessionId: SESSION,
      update: {
        sessionUpdate: "user_message_chunk",
        messageId: "steer_msg_1",
        content: { type: "text", text },
      },
    }) as const;

  it.effect("is read when ZCode repeats it, not when ZCode takes it", () =>
    Effect.gen(function* () {
      const { runtime, controller } = yield* makeRuntime({
        "session/prompt": queued,
        "_zcode/queue/get": queueWith("guide"),
      });
      const steering = makeZCodeSteering();
      const steerId = yield* steering.send(runtime, SESSION, "Also the moon.", []);
      assert.isString(steerId);
      assert.isUndefined(steering.injectedSteerId?.(echo("Something else.")));
      assert.equal(steering.injectedSteerId?.(echo("Also the moon.")), steerId);
      assert.isUndefined(steering.injectedSteerId?.(echo("Also the moon.")));
      assert.deepEqual(
        controller.requests().map(({ method }) => method),
        ["session/prompt", "_zcode/queue/get"],
      );
    }),
  );

  // Stop leaves an entry behind. Matching it would send the new message a second time.
  it.effect("takes a repeat for the newest message with those words", () =>
    Effect.gen(function* () {
      const { runtime } = yield* makeRuntime({
        "session/prompt": delivery({ delivery: "guided" }),
      });
      const steering = makeZCodeSteering();
      yield* steering.send(runtime, SESSION, "continue", []);
      const newest = yield* steering.send(runtime, SESSION, "continue", []);
      assert.equal(steering.injectedSteerId?.(echo("continue")), newest);
    }),
  );

  // ZCode would run it as a turn of its own, and codeQomposer sends it again: the plan pays twice.
  it.effect("takes back a message that ZCode kept for a turn of its own", () =>
    Effect.gen(function* () {
      const { runtime, controller } = yield* makeRuntime({
        "session/prompt": queued,
        "_zcode/queue/get": queueWith("queue"),
        "_zcode/queue/delete": {},
      });
      assert.deepEqual(
        yield* makeZCodeSteering().send(runtime, SESSION, "Also the moon.", []),
        acpSteerRefused,
      );
      assert.deepEqual(controller.requests().at(-1), {
        method: "_zcode/queue/delete",
        payload: { sessionId: SESSION, queueItemId: "queue_1" },
      });
    }),
  );

  it.effect("does not wait for a repeat of a command ZCode answers itself", () =>
    Effect.gen(function* () {
      const { runtime } = yield* makeRuntime({
        "session/prompt": delivery({ delivery: "guided" }),
      });
      const send = (text: string) => makeZCodeSteering().send(runtime, SESSION, text, []);
      for (const command of ["/budget", "/auto stop", "/auto", "/goal status"]) {
        assert.isUndefined(yield* send(command), command);
      }
      assert.isString(yield* send("/auto stop the server"));
    }),
  );

  // Otherwise ZCode refuses every later message in the conversation.
  it.effect("clears what Stop left unread before the next message", () =>
    Effect.gen(function* () {
      const fake = yield* makeRuntime({
        "session/prompt": { messageId: "uprompt_1" },
        "_zcode/queue/get": queueWith("queue", "queue"),
        "_zcode/queue/delete": {},
      });
      const runtime = withZCodeSessionRules(fake.runtime, INSTANCE);
      const deleted = () =>
        fake.controller.requests().filter(({ method }) => method === "_zcode/queue/delete").length;
      yield* makeZCodeSteering().send(runtime, SESSION, "Also the moon.", []);
      assert.equal(deleted(), 0);
      yield* runtime.prompt({ prompt: [{ type: "text", text: "Next." }] });
      yield* runtime.prompt({ prompt: [{ type: "text", text: "And next." }] });
      assert.equal(deleted(), 2);
      assert.deepEqual(fake.controller.prompts()[0]?._meta, {
        zcode: { heldQueueDisposition: "clearQueueAndSend" },
      });
    }),
  );
});

describe("the end of a ZCode reply", () => {
  const makeSession = Effect.fn("test.makeSession")(function* (
    updates: ReadonlyArray<EffectAcpSchema.SessionUpdate>,
  ) {
    const fake = yield* makeFakeAcpRuntime({
      sessionId: SESSION,
      onPrompt: (_payload, options, controller) =>
        Effect.forEach(updates, (update) => controller.emitSessionUpdate(update)).pipe(
          Effect.andThen(options?.onAccepted?.({ messageId: "uprompt_1" }) ?? Effect.void),
          Effect.as({ stopReason: "end_turn" } as const),
        ),
    });
    const runtime = withZCodeSessionRules(fake.runtime, INSTANCE);
    const seen: Array<EffectAcpSchema.SessionUpdate> = [];
    yield* runtime.handleSessionUpdate(({ update }) => Effect.sync(() => void seen.push(update)));
    yield* runtime.prompt({ prompt: [{ type: "text", text: "/compact" }] });
    return seen;
  });
  const idle = { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" } as const;
  const said = (text: string) =>
    ({
      sessionUpdate: "agent_message_chunk",
      messageId: "msg_1",
      content: { type: "text", text },
    }) as const;

  // The adapter answers `/compact` and a few others without ever repeating the message. The shared
  // adapter waits for that before it lets an idle end the turn.
  it.effect("comes for a command that ZCode answers without a turn", () =>
    Effect.gen(function* () {
      const seen = yield* makeSession([said("Compacted."), idle]);
      assert.deepEqual(
        seen.map(({ sessionUpdate }) => sessionUpdate),
        ["agent_message_chunk", "state_update", "user_message", "state_update"],
      );
    }),
  );

  it.effect("comes once for a message that ZCode takes as a turn", () =>
    Effect.gen(function* () {
      const taken = {
        sessionUpdate: "user_message",
        messageId: "msg_0",
        content: [{ type: "text", text: "/compact" }],
      } as const;
      assert.deepEqual(yield* makeSession([taken, idle]), [taken, idle]);
    }),
  );

  it.effect("says why it failed, though ZCode's error arrives without a code and is dropped", () =>
    Effect.gen(function* () {
      const failed = { ...idle, stopReason: "error" } as const;
      const words = "Z.ai Coding Plan usage limit reached. Wait for the plan to reset.";
      assert.deepEqual((yield* makeSession([said(words), failed])).at(-1), {
        ...failed,
        error: { code: -32603, message: words },
      });
    }),
  );
});

describe("new access while a ZCode chat is in Plan", () => {
  const PLAN = {
    id: "mode",
    name: "Mode",
    type: "select" as const,
    category: "mode" as const,
    currentValue: "plan",
    options: ["default", "plan"].map((value) => ({ value, name: value })),
  };
  const makeSession = Effect.fn("test.makeSession")(function* () {
    const refusals = new Set<string>();
    const written: Array<string> = [];
    let configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> = [PLAN];
    const fake = yield* makeFakeAcpRuntime({
      sessionId: SESSION,
      configOptions: [...configOptions],
      onSetConfigOption: (id, value) =>
        Effect.suspend(() => {
          const write = `${id}=${value}`;
          written.push(write);
          if (refusals.delete(write)) {
            return Effect.fail(
              new EffectAcpErrors.AcpRequestError({
                code: -32602,
                errorMessage: "Change permissions when the current turn and workers are idle.",
              }),
            );
          }
          if (id === "mode") configOptions = [{ ...PLAN, currentValue: String(value) }];
          return Effect.succeed({ configOptions: [...configOptions] });
        }),
    });
    const runtime = withZCodeSessionRules(fake.runtime, INSTANCE);
    return { runtime, refusals, written, prompts: fake.controller.prompts };
  });

  // Out of Plan with the earlier access, workers that still run could do more than the user chose.
  it.effect("puts Plan back at once when ZCode refuses the access", () =>
    Effect.gen(function* () {
      const { refusals, runtime, written } = yield* makeSession();
      refusals.add("permissions=build");
      yield* Effect.flip(runtime.setConfigOption("permissions", "build"));
      assert.deepEqual(written, ["mode=default", "permissions=build", "mode=plan"]);
    }),
  );

  it.effect("sends no message until Plan is back on", () =>
    Effect.gen(function* () {
      const { prompts, refusals, runtime, written } = yield* makeSession();
      const message = { prompt: [{ type: "text", text: "Hello" }] } as const;
      refusals.add("mode=plan");
      yield* runtime.setConfigOption("permissions", "yolo");
      yield* Effect.flip(runtime.prompt(message));
      assert.lengthOf(prompts(), 0);
      yield* runtime.prompt(message);
      assert.lengthOf(prompts(), 1);
      assert.deepEqual(written, ["mode=default", "permissions=yolo", "mode=plan", "mode=plan"]);
    }),
  );
});

describe("a ZCode chat that cannot reach the plan", () => {
  const select = (id: string, currentValue: string, values: ReadonlyArray<string>) => ({
    id,
    name: id,
    type: "select" as const,
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  });
  const refused = (code: number, details: string, method = "session/set_config_option") =>
    new EffectAcpErrors.AcpRequestError({
      code,
      errorMessage: "Internal error",
      data: { details },
      method,
    });
  const OFFLINE = "Could not verify the Z.ai Coding Plan quota. Retry when online.";
  const prompt = { prompt: [{ type: "text", text: "Hello" }] } as const;

  const makeSession = Effect.fn("test.makeSession")(function* () {
    const failures: Array<EffectAcpErrors.AcpRequestError> = [];
    const written: Array<string> = [];
    const fake = yield* makeFakeAcpRuntime({
      sessionId: SESSION,
      configOptions: [
        select("permissions", "build", ["build", "yolo"]),
        select("thought", "max", ["low", "max"]),
      ],
      onSetConfigOption: (id, value) =>
        Effect.suspend(() => {
          written.push(`${id}=${value}`);
          const failure = failures.shift();
          return failure === undefined
            ? Effect.succeed({ configOptions: [] })
            : Effect.fail(failure);
        }),
    });
    const runtime = withZCodeSessionRules(fake.runtime, INSTANCE);
    const valueOf = (id: string) =>
      Effect.map(
        runtime.getConfigOptions,
        (options) => options.find((option) => option.id === id)?.currentValue,
      );
    return { runtime, failures, written, valueOf, prompts: fake.controller.prompts };
  });

  it.effect("sends the options before the message once it can, and only then", () =>
    Effect.gen(function* () {
      const { failures, prompts, runtime, valueOf, written } = yield* makeSession();
      failures.push(refused(-32603, OFFLINE), refused(-32603, OFFLINE));
      yield* runtime.setConfigOption("permissions", "yolo");
      yield* runtime.setConfigOption("thought", "low");
      assert.equal(yield* valueOf("permissions"), "yolo");
      const failed = yield* Effect.flip(runtime.prompt(prompt));
      assert.deepInclude(failed, { data: { details: OFFLINE } });
      assert.lengthOf(prompts(), 0);

      written.length = 0;
      yield* runtime.prompt(prompt);
      yield* runtime.prompt(prompt);
      assert.deepEqual(written, ["permissions=yolo", "thought=low"]);
      assert.lengthOf(prompts(), 2);
    }),
  );

  // Otherwise a level the user has left again would still be granted.
  it.effect("keeps only the last level the user chose", () =>
    Effect.gen(function* () {
      const { failures, runtime, written } = yield* makeSession();
      failures.push(refused(-32603, OFFLINE));
      yield* runtime.setConfigOption("permissions", "yolo");
      yield* runtime.setConfigOption("permissions", "build");
      yield* runtime.prompt(prompt);
      assert.deepEqual(written, ["permissions=yolo", "permissions=build"]);
    }),
  );

  it.effect("does not send a message when ZCode refuses the access level", () =>
    Effect.gen(function* () {
      const { failures, prompts, runtime } = yield* makeSession();
      failures.push(refused(-32603, OFFLINE), refused(-32602, "Unknown value"));
      yield* runtime.setConfigOption("permissions", "yolo");
      assert.equal((yield* Effect.flip(runtime.prompt(prompt)))._tag, "AcpRequestError");
      assert.lengthOf(prompts(), 0);
    }),
  );

  it.effect("does not call a slow start a missing sign-in", () =>
    Effect.gen(function* () {
      const slow = "ZCode did not finish its account setup in time. Try again.";
      const { runtime } = yield* makeFakeAcpRuntime({
        onResumeSession: () => Effect.fail(refused(-32000, slow, "session/resume")),
      });
      const error = yield* Effect.flip(
        withZCodeSessionRules(runtime, INSTANCE).resumeSession(SESSION),
      );
      assert.equal(knownProviderFailureMessage(error), slow);
      assert.deepInclude(error, { method: "session/resume" });
    }),
  );
});
