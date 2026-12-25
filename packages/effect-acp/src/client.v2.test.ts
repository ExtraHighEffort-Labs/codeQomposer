import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { assert, it } from "@effect/vitest";

import * as AcpClient from "./client.ts";
import type * as AcpSchema from "./compat.ts";
import { makeInMemoryStdio } from "./_internal/stdio.ts";

type Wire = {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: unknown;
};
const decodeWire = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const encodeWire = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encoder = new TextEncoder();

/** A client connected to a scripted ACP v2 agent that answered `initialize` with `result`. */
const connect = Effect.fn("connect")(function* (
  result: Record<string, unknown> = {},
  clientCapabilities: AcpSchema.ClientCapabilities = {},
) {
  const { stdio, input, output } = yield* makeInMemoryStdio();
  const acp = yield* AcpClient.make(stdio);
  const send = (message: Record<string, unknown>) =>
    Queue.offer(input, encoder.encode(`${encodeWire({ jsonrpc: "2.0", ...message })}\n`));
  const next = Queue.take(output).pipe(
    Effect.flatMap(decodeWire),
    Effect.map((message) => message as Wire),
  );
  const starting = yield* acp.agent
    .initialize({ protocolVersion: 2, clientCapabilities })
    .pipe(Effect.forkScoped);
  yield* send({
    id: (yield* next).id,
    result: { protocolVersion: 2, info: { name: "agent", version: "1.0.0" }, ...result },
  });
  return { acp, send, next, initialized: yield* Fiber.join(starting) };
});

const signInMethod = { type: "agent", methodId: "account", name: "Sign in" };

it.effect("keeps the capability details an ACP v2 agent advertises", () =>
  Effect.gen(function* () {
    const { initialized } = yield* connect({
      capabilities: {
        auth: { status: { _meta: { watched: true } } },
        session: { title: {}, fork: { _meta: { vendor: { by: "message" } } }, archive: {} },
        _meta: { vendor: { rewind: true } },
      },
      _meta: { steering: { supported: true } },
    });
    assert.deepEqual(initialized.agentCapabilities?.sessionCapabilities, {
      list: {},
      resume: {},
      close: {},
      fork: { _meta: { vendor: { by: "message" } } },
      title: {},
    });
    assert.deepEqual(initialized.agentCapabilities?.auth, { status: { _meta: { watched: true } } });
    assert.deepEqual(initialized.agentCapabilities?._meta, { vendor: { rewind: true } });
    assert.deepEqual(initialized._meta, { steering: { supported: true } });

    const plain = (yield* connect({ capabilities: { session: {} } })).initialized;
    assert.notProperty(plain.agentCapabilities, "auth");
    assert.notProperty(plain.agentCapabilities, "_meta");
    assert.notProperty(plain.agentCapabilities?.sessionCapabilities, "title");
  }),
);

it.effect("keeps what a running command can take, and its withdrawal", () =>
  Effect.gen(function* () {
    const { acp, send } = yield* connect();
    const received = yield* Queue.unbounded<AcpSchema.SessionUpdate>();
    yield* acp.handleSessionUpdate(({ update }) =>
      Queue.offer(received, update).pipe(Effect.asVoid),
    );
    const update = Effect.fn("update")(function* (raw: Record<string, unknown>) {
      yield* send({ method: "session/update", params: { sessionId: "s", update: raw } });
      return yield* Queue.take(received);
    });
    const tool = { sessionUpdate: "tool_call_update", toolCallId: "call" };
    assert.deepEqual(yield* update({ ...tool, capabilities: { cancel: {} } }), {
      ...tool,
      capabilities: { cancel: {} },
    } as never);
    assert.deepEqual(
      yield* update({ ...tool, status: "cancelled", rawOutput: "stopped", capabilities: null }),
      { ...tool, status: "cancelled", rawOutput: "stopped", capabilities: null } as never,
    );
    assert.notProperty(yield* update({ ...tool, status: "in_progress" }), "capabilities");
    const terminal = { sessionUpdate: "terminal_update", terminalId: "shell", cwd: "/work" };
    assert.deepEqual(yield* update({ ...terminal, capabilities: { cancel: {} } }), {
      ...terminal,
      capabilities: { cancel: {} },
    } as never);
    assert.deepEqual(
      yield* update({ ...terminal, exitStatus: { exitCode: 1 }, capabilities: null }),
      { ...terminal, exitStatus: { exitCode: 1 }, capabilities: null } as never,
    );
  }),
);

it.effect("signs in through a page tied to the login request, with no session open", () =>
  Effect.gen(function* () {
    const { acp, send, next } = yield* connect(
      { authMethods: [signInMethod] },
      { elicitation: { url: {} } },
    );
    const completed = yield* Deferred.make<string>();
    yield* acp.handleElicitation((request) => {
      assert.equal(request.mode, "url");
      assert.notProperty(request, "sessionId");
      return Effect.succeed({ action: "accept" });
    });
    yield* acp.handleElicitationComplete(({ elicitationId }) =>
      Deferred.succeed(completed, elicitationId).pipe(Effect.asVoid),
    );
    const login = yield* acp.agent.authenticate({ methodId: "account" }).pipe(Effect.forkScoped);
    const request = yield* next;
    assert.equal(request.method, "auth/login");
    yield* send({
      id: 7,
      method: "elicitation/create",
      params: {
        mode: "url",
        requestId: request.id,
        elicitationId: "page-1",
        url: "https://example.test/sign-in",
        message: "Sign in",
      },
    });
    assert.deepInclude(yield* next, { id: 7, result: { action: "accept" } });
    yield* send({ method: "elicitation/complete", params: { elicitationId: "page-1" } });
    assert.equal(yield* Deferred.await(completed), "page-1");
    yield* send({ id: request.id, result: {} });
    assert.deepEqual(yield* Fiber.join(login), {});
  }),
);

it.effect("tells the agent to stop a sign-in the user gave up on, and waits for it briefly", () =>
  Effect.gen(function* () {
    const { acp, send, next } = yield* connect({ authMethods: [signInMethod] });
    const abandon = Effect.fn("abandon")(function* () {
      const login = yield* acp.agent
        .authenticate({ methodId: "account" })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      const request = yield* next;
      const interrupted = yield* Fiber.interrupt(login).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      const cancel = yield* next;
      assert.equal(cancel.method, "$/cancel_request");
      assert.deepEqual(cancel.params, { requestId: request.id });
      assert.isUndefined(cancel.id);
      assert.isUndefined(interrupted.pollUnsafe());
      return { request, interrupted };
    });

    const answered = yield* abandon();
    yield* send({ id: answered.request.id, error: { code: -32800, message: "Cancelled" } });
    yield* Fiber.join(answered.interrupted);

    const ignored = yield* abandon();
    yield* TestClock.adjust("2 seconds");
    yield* Fiber.join(ignored.interrupted);
  }),
);

it.effect("reads the account state and follows its changes", () =>
  Effect.gen(function* () {
    const { acp, send, next } = yield* connect({ capabilities: { auth: { status: {} } } });
    const changed = yield* Deferred.make<AcpSchema.AuthStatusResponse>();
    yield* acp.handleAuthStatusUpdate((status) =>
      Deferred.succeed(changed, status).pipe(Effect.asVoid),
    );
    const reading = yield* acp.agent.authStatus.pipe(Effect.forkScoped);
    const request = yield* next;
    assert.equal(request.method, "auth/status");
    yield* send({ id: request.id, result: { state: "unknown" } });
    assert.deepEqual(yield* Fiber.join(reading), { state: "unknown" });
    const signedIn = { state: "authenticated", accounts: [{ label: "Account", active: true }] };
    yield* send({ method: "auth/status_update", params: signedIn });
    assert.deepEqual(yield* Deferred.await(changed), signedIn);

    const malformed = yield* acp.agent.authStatus.pipe(Effect.flip, Effect.forkScoped);
    yield* send({ id: (yield* next).id, result: { accounts: [] } });
    assert.include((yield* Fiber.join(malformed)).message, "auth/status");
  }),
);

it.effect("keeps the reason of a failed turn whose error has no JSON-RPC code", () =>
  Effect.gen(function* () {
    const { acp, send, next } = yield* connect();
    const failWith = Effect.fn("failWith")(function* (error: Record<string, unknown>) {
      const prompt = yield* acp.agent
        .prompt({ sessionId: "s", prompt: [{ type: "text", text: "Hi" }] })
        .pipe(Effect.forkScoped);
      yield* send({ id: (yield* next).id, result: {} });
      yield* send({
        method: "session/update",
        params: {
          sessionId: "s",
          update: { sessionUpdate: "state_update", state: "idle", stopReason: "error", error },
        },
      });
      return (yield* Fiber.join(prompt)).error;
    });
    const message = "Quota used up";
    assert.deepEqual(yield* failWith({ message }), { code: -32603, message });
    assert.deepEqual(yield* failWith({ message, code: "quota", data: { resetAt: 1 } }), {
      code: -32603,
      message,
      data: { code: "quota", resetAt: 1 },
    });
    assert.deepEqual(yield* failWith({ message, code: 7 }), { code: 7, message });
  }),
);

it.effect("reports the accepted message id and forks at a point the agent names", () =>
  Effect.gen(function* () {
    const { acp, send, next } = yield* connect();
    const accepted = yield* Deferred.make<AcpSchema.PromptAccepted>();
    const prompt = yield* acp.agent
      .prompt({ sessionId: "s", prompt: [{ type: "text", text: "Hi" }] }, (reply) =>
        Deferred.succeed(accepted, reply).pipe(Effect.asVoid),
      )
      .pipe(Effect.forkScoped);
    yield* send({ id: (yield* next).id, result: { messageId: "user-1" } });
    assert.deepEqual(yield* Deferred.await(accepted), { messageId: "user-1" });
    yield* send({
      method: "session/update",
      params: {
        sessionId: "s",
        update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" },
      },
    });
    assert.deepEqual(yield* Fiber.join(prompt), { stopReason: "end_turn" });

    const fork = yield* acp.agent
      .forkSession({ sessionId: "s", cwd: "/work", mcpServers: [] }, { messageId: "user-1" })
      .pipe(Effect.forkScoped);
    const request = yield* next;
    assert.equal(request.method, "session/fork");
    assert.deepEqual(request.params, {
      sessionId: "s",
      cwd: "/work",
      mcpServers: [],
      messageId: "user-1",
    });
    yield* send({ id: request.id, result: { sessionId: "copy", count: 2 } });
    assert.equal((yield* Fiber.join(fork)).sessionId, "copy");
  }),
);
