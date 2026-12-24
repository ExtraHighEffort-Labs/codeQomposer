// oxlint-disable effecttsgo/node-builtin-import -- The replay agent test starts a real child process and reads its files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";

import { assert, describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { AcpRegistryDriver } from "@t3tools/provider-acp-registry/server/driver";
import { makeAcpRegistryAdapter } from "@t3tools/provider-acp-registry/testing";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as DocumentText from "../src/provider/DocumentText.ts";

interface AgentMessage {
  readonly id?: number;
  readonly method?: string;
  readonly result?: { readonly sessionId?: string };
}

/** Runs the agent over stdio, sending each request once the one before it is answered. */
async function talkToAgent(requests: ReadonlyArray<(sessionId: string) => object>) {
  const agent = NodeChildProcess.spawn(
    process.execPath,
    [NodeURL.fileURLToPath(new URL("./dev-replay-agent.ts", import.meta.url))],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const lines = NodeReadline.createInterface({ input: agent.stdout })[Symbol.asyncIterator]();
  let sessionId = "";
  try {
    for (const [index, request] of requests.entries()) {
      agent.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: index + 1, ...request(sessionId) })}\n`,
      );
      for (;;) {
        const message = JSON.parse((await lines.next()).value as string) as AgentMessage;
        if (message.method === "session/request_permission") {
          const result = { outcome: { outcome: "selected", optionId: "allow-once" } };
          agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`);
        }
        if (message.id !== index + 1 || message.method !== undefined) continue;
        sessionId = message.result?.sessionId ?? sessionId;
        break;
      }
    }
  } finally {
    agent.kill();
  }
}

describe("dev replay agent", () => {
  it("writes each finished edit of a page demo into the session's folder", async () => {
    const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-replay-page-"));
    const page = NodePath.join(cwd, "index.html");
    const prompt = (sessionId: string) => ({ method: "session/prompt", params: { sessionId } });
    const play = async (prompts: number) => {
      await talkToAgent([
        () => ({ method: "session/new", params: { cwd } }),
        (sessionId) => ({
          method: "session/set_model",
          params: { sessionId, modelId: "page-warm" },
        }),
        ...Array.from({ length: prompts }, () => prompt),
      ]);
      return NodeFS.readFileSync(page, "utf8");
    };
    try {
      const first = await play(1);
      const second = await play(2);
      expect(first).toContain("Coffee on the corner");
      expect(second).toContain("Coffee on the corner");
      expect(second).not.toBe(first);
    } finally {
      NodeFS.rmSync(cwd, { recursive: true });
    }
  });
});

// The v2 scenarios exist to show subagents and background work in a dev server, which only
// the real adapter decides; this runs the agent process through it.
const layer = Layer.mergeAll(
  DocumentText.layer,
  AcpRegistryRuntimeCoordinator.layer,
  AcpRegistrySupport.layerFromHost.pipe(Layer.provide(FetchHttpClient.layer)),
).pipe(Layer.provideMerge(AdapterHarness.testLayer()));

const decodeSettings = Schema.decodeEffect(AcpRegistryDriver.configSchema);

const openReplayV2 = Effect.fn("openReplayV2")(function* (scenario: string) {
  const path = yield* Path.Path;
  const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
    prefix: "t3-dev-replay-",
  });
  const instanceId = ProviderInstanceId.make("devReplayV2");
  const settings = yield* decodeSettings({
    source: "local",
    commandPath: process.execPath,
    commandArgs: [
      yield* path.fromFileUrl(new URL("./dev-replay-agent.ts", import.meta.url)),
      "--acp-v2",
    ],
  });
  const adapter = yield* makeAcpRegistryAdapter({
    selfInvocation: yield* resolveSelfInvocation(),
    instanceId,
    settings,
    environment: { T3_DEV_REPLAY_MAX_DELAY_MS: "20" },
    continuationRequests: { offer: () => Effect.void },
  });
  const harness = yield* AdapterHarness.open(adapter, {
    threadId: ThreadId.make(`thread-dev-replay-${scenario}`),
    providerSessionId: ProviderSessionId.make(`session-dev-replay-${scenario}`),
    modelSelection: { instanceId, model: scenario },
    runtimeMode: "full-access",
    cwd,
  });
  return { harness, thread: yield* harness.ensureThread() };
});

describe("dev-replay-agent --acp-v2", () => {
  it.live("shows subagents, one of them outliving the turn", () =>
    Effect.gen(function* () {
      const { harness, thread } = yield* openReplayV2("subagents");
      assert.equal((yield* thread.turn("Split the review")).terminal.status, "completed");
      const statuses = harness.subagents().map((subagent) => subagent.status);
      assert.lengthOf(statuses, 5);
      assert.isTrue(statuses.includes("running"));
      yield* harness.awaitEventOf("subagent.updated", () =>
        harness.subagents().every((subagent) => subagent.status === "completed"),
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("leaves a background shell pending after the turn until it exits", () =>
    Effect.gen(function* () {
      const { harness, thread } = yield* openReplayV2("background-shell");
      assert.equal((yield* thread.turn("Start the dev server")).terminal.status, "completed");
      const pending = yield* harness.awaitEventOf(
        "provider_thread.updated",
        (event) => (event.providerThread.pendingBackgroundTasks?.length ?? 0) > 0,
      );
      assert.equal(
        pending.providerThread.pendingBackgroundTasks?.[0]?.description,
        "pnpm dev --port 4173",
      );
      yield* harness.awaitEventOf(
        "provider_thread.updated",
        (event) => event.providerThread.pendingBackgroundTasks?.length === 0,
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
