import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { openAcpConnection } from "./connection.ts";

// An ACP v2 agent whose sign-in ends only when its page was accepted and `pageDone` says so.
const agent = `
const seen = [];
let login;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const status = { state: "authenticated", accounts: [{ label: "Account", active: true }] };
const handle = ({ id, method, params, result }) => {
  if (method) seen.push(method);
  if (method === "initialize") return send({ id, result: { protocolVersion: 2,
    info: { name: params.info.name, version: "1" },
    capabilities: { auth: { status: {} }, session: {} },
    authMethods: params.capabilities.elicitation?.url
      ? [{ type: "agent", methodId: "account", name: "Sign in" }] : [] } });
  if (method === "auth/status") return send({ id, result: { state: "unauthenticated" } });
  if (method === "auth/login") {
    login = id;
    return send({ id: "page", method: "elicitation/create", params: { mode: "url", requestId: id,
      elicitationId: "page-1", url: params.methodId === "account" ? "https://example.test/" : "file:///x",
      message: "Sign in" } });
  }
  if (id === "page") {
    if (result.action !== "accept") return send({ id: login, error: { code: -32000, message: "Declined" } });
    return seen.push("accepted");
  }
  if (method === "_test/page_done") {
    send({ method: "elicitation/complete", params: { elicitationId: "page-1" } });
    send({ method: "auth/status_update", params: status });
    send({ id: login, result: {} });
  }
  if (method === "$/cancel_request") send({ id: params.requestId, error: { code: -32800, message: "Cancelled" } });
  if (method === "auth/logout") send({ id, result: {} });
  if (method === "_test/seen" || method === "_test/page_done") send({ id, result: seen });
};
let buffer = "";
process.stdin.on("data", (chunk) => {
  const lines = (buffer + chunk).split("\\n");
  buffer = lines.pop();
  for (const line of lines) if (line.trim()) handle(JSON.parse(line));
});
`;
const spawn = { command: process.execPath, args: ["-e", agent], shell: false } as const;

it.layer(NodeServices.layer)("openAcpConnection", (it) => {
  it.effect("reads the account, signs in and signs out without opening a session", () =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<string>();
      const done = yield* Deferred.make<string>();
      const changed = yield* Deferred.make<string>();
      const connection = yield* openAcpConnection({
        spawn,
        cwd: process.cwd(),
        onSignInPage: ({ url }) => Deferred.succeed(opened, url),
        onSignInPageDone: (id) => Deferred.succeed(done, id).pipe(Effect.asVoid),
        onAuthStatus: ({ state }) => Deferred.succeed(changed, state).pipe(Effect.asVoid),
      });
      assert.equal((yield* connection.authStatus).state, "unauthenticated");
      const login = yield* connection.login("account").pipe(Effect.forkScoped);
      assert.equal(yield* Deferred.await(opened), "https://example.test/");
      yield* connection.request("_test/page_done", {});
      yield* Fiber.join(login);
      assert.equal(yield* Deferred.await(done), "page-1");
      assert.equal(yield* Deferred.await(changed), "authenticated");
      yield* connection.logout;
      const seen = (yield* connection.request("_test/seen", {})) as ReadonlyArray<string>;
      assert.isFalse(seen.some((method) => method.startsWith("session/")));

      const unsafe = yield* connection.login("other").pipe(Effect.flip);
      assert.include(unsafe.message, "Declined");
    }),
  );

  it.effect("ends the agent's sign-in when the user gives up on it", () =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<void>();
      const connection = yield* openAcpConnection({
        spawn,
        cwd: process.cwd(),
        onSignInPage: () => Deferred.succeed(opened, undefined),
      });
      const login = yield* connection.login("account").pipe(Effect.forkScoped);
      yield* Deferred.await(opened);
      yield* Fiber.interrupt(login);
      assert.include(
        (yield* connection.request("_test/seen", {})) as ReadonlyArray<string>,
        "$/cancel_request",
      );
    }),
  );

  it.effect("does not offer pages the caller cannot open", () =>
    Effect.gen(function* () {
      const connection = yield* openAcpConnection({ spawn, cwd: process.cwd() });
      assert.deepEqual(connection.initializeResult.authMethods, []);
    }),
  );
});
