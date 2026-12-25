import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import * as AcpSessionRuntime from "./AcpSessionRuntime.ts";

// An ACP v2 agent whose fork answers with only the copy's id.
const agent = `
const seen = [];
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const option = (currentValue) => ({ type: "select", configId: "model", category: "model", name: "Model",
  currentValue, options: [{ value: "a", name: "A" }, { value: "b", name: "B" }] });
const handle = ({ id, method, params }) => {
  if (method !== "_test/seen") seen.push([method, params]);
  if (method === "initialize") return send({ id, result: { protocolVersion: 2,
    info: { name: "agent", version: "1" }, capabilities: { session: {} } } });
  if (method === "session/new") return send({ id, result: { sessionId: "source", configOptions: [option("a")] } });
  if (method === "session/prompt") {
    send({ id, result: { messageId: "user-1" } });
    return send({ method: "session/update", params: { sessionId: params.sessionId,
      update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" } } });
  }
  if (method === "session/fork") return send({ id, result: { sessionId: "copy", count: 1 } });
  if (method === "session/resume") return send({ id, result: { configOptions: [option("b")] } });
  if (method === "_test/seen") send({ id, result: seen });
};
let buffer = "";
process.stdin.on("data", (chunk) => {
  const lines = (buffer + chunk).split("\\n");
  buffer = lines.pop();
  for (const line of lines) if (line.trim()) handle(JSON.parse(line));
});
`;

it.layer(NodeServices.layer)("AcpSessionRuntime", (it) => {
  it.effect("opens the copy an agent forked at the message its prompt was accepted as", () =>
    Effect.gen(function* () {
      const cwd = process.cwd();
      const runtime = yield* AcpSessionRuntime.make({
        spawn: { command: process.execPath, args: ["-e", agent], shell: false },
        cwd,
        clientInfo: { name: "t3-test", version: "0.0.0" },
      });
      yield* runtime.start();
      const accepted = yield* Deferred.make<string | undefined>();
      yield* runtime.prompt(
        { prompt: [{ type: "text", text: "Hi" }] },
        {
          onAccepted: ({ messageId }) => Deferred.succeed(accepted, messageId).pipe(Effect.asVoid),
        },
      );
      const messageId = yield* Deferred.await(accepted);
      assert.equal(messageId, "user-1");

      const forked = yield* runtime.forkSession("source", undefined, undefined, {
        params: { messageId: messageId! },
        resumesCopy: true,
      });
      assert.equal(forked.sessionId, "copy");
      assert.equal((yield* runtime.getConfigOptions)[0]?.currentValue, "b");
      const seen = (yield* runtime.request("_test/seen", {})) as ReadonlyArray<unknown>;
      assert.deepEqual(seen.slice(-2), [
        ["session/fork", { sessionId: "source", cwd, mcpServers: [], messageId: "user-1" }],
        ["session/resume", { sessionId: "copy", cwd, mcpServers: [] }],
      ]);
    }),
  );
});
