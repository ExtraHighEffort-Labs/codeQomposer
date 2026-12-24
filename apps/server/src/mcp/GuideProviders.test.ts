import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { guideProviderServers } from "./GuideProviders.ts";

const threadId = ThreadId.make("thread-guide");
const now = DateTime.makeUnsafe("2026-12-18T12:00:00.000Z");
const earlier = DateTime.makeUnsafe("2026-12-18T11:00:00.000Z");

const makeProviderThread = (input: {
  readonly id: string;
  readonly sessionId: string | null;
  readonly driver?: string;
  readonly instanceId?: string;
  readonly nativeId?: string | null;
  readonly status?: OrchestrationV2ProviderThread["status"];
  readonly updatedAt?: DateTime.Utc;
}): OrchestrationV2ProviderThread => {
  const driver = ProviderDriverKind.make(input.driver ?? "claude");
  const nativeId = input.nativeId === undefined ? `native-${input.id}` : input.nativeId;
  return {
    id: ProviderThreadId.make(input.id),
    driver,
    providerInstanceId: ProviderInstanceId.make(input.instanceId ?? driver),
    providerSessionId: input.sessionId === null ? null : ProviderSessionId.make(input.sessionId),
    appThreadId: threadId,
    ownerNodeId: NodeId.make(`node-${input.id}`),
    nativeThreadRef: nativeId === null ? null : { driver, nativeId, strength: "strong" as const },
    nativeConversationHeadRef: null,
    status: input.status ?? "active",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: null,
    nativeMetadata: null,
    goal: null,
    createdAt: earlier,
    updatedAt: input.updatedAt ?? now,
  };
};

const makeRuntime = (input: {
  readonly driver?: string;
  readonly instanceId?: string;
  readonly listServers?: ProviderAdapter.ProviderAdapterMcpApps["listServers"];
  readonly withoutMcpApps?: boolean;
}) => {
  const driver = ProviderDriverKind.make(input.driver ?? "claude");
  return {
    driver,
    instanceId: ProviderInstanceId.make(input.instanceId ?? driver),
    ...(input.withoutMcpApps
      ? {}
      : {
          mcpApps: {
            ...(input.listServers === undefined ? {} : { listServers: input.listServers }),
            listTools: () => Effect.die("listTools must not run during guide discovery"),
            callTool: () => Effect.die("callTool must not run during guide discovery"),
            readResource: () => Effect.die("readResource must not run during guide discovery"),
          },
        }),
  } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime;
};

const makeLayer = (input: {
  readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
  readonly runtimes?: ReadonlyMap<string, ProviderAdapter.ProviderAdapterSessionRuntime>;
  readonly onSessionGet?: (id: ProviderSessionId) => void;
  readonly failThreadRead?: boolean;
}) =>
  Layer.mergeAll(
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadRecords: () =>
        input.failThreadRead
          ? Effect.fail(new Error("read failed") as never)
          : Effect.succeed({ providerThreads: input.providerThreads } as never),
    }),
    Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
      get: (sessionId) =>
        Effect.sync(() => {
          input.onSessionGet?.(sessionId);
          const runtime = input.runtimes?.get(String(sessionId));
          return runtime === undefined ? Option.none() : Option.some(runtime);
        }),
    }),
  );

describe("guideProviderServers", () => {
  it.effect("returns empty without waking stopped sessions or unsupported providers", () =>
    Effect.gen(function* () {
      const lookups: Array<string> = [];
      const stopped = makeProviderThread({ id: "pt-stopped", sessionId: "session-stopped" });
      const detached = makeProviderThread({ id: "pt-detached", sessionId: null });
      const archived = makeProviderThread({
        id: "pt-archived",
        sessionId: "session-archived",
        status: "archived",
      });
      const closed = makeProviderThread({
        id: "pt-closed",
        sessionId: "session-closed",
        status: "closed",
      });
      const noApps = makeProviderThread({ id: "pt-no-apps", sessionId: "session-no-apps" });
      const noList = makeProviderThread({ id: "pt-no-list", sessionId: "session-no-list" });
      const runtimes = new Map([
        ["session-no-apps", makeRuntime({ withoutMcpApps: true })],
        ["session-no-list", makeRuntime({})],
        [
          "session-archived",
          makeRuntime({ listServers: () => Effect.die("archived thread must not be queried") }),
        ],
        [
          "session-closed",
          makeRuntime({ listServers: () => Effect.die("closed thread must not be queried") }),
        ],
      ]);

      const result = yield* guideProviderServers(threadId).pipe(
        Effect.provide(
          makeLayer({
            providerThreads: [stopped, detached, archived, closed, noApps, noList],
            runtimes,
            onSessionGet: (id) => lookups.push(String(id)),
          }),
        ),
      );

      assert.deepEqual(result, []);
      assert.deepEqual(lookups, ["session-stopped", "session-no-apps", "session-no-list"]);
    }),
  );

  it.effect("filters internal servers, sanitizes fields, deduplicates, and stays read-only", () =>
    Effect.gen(function* () {
      const claudeThread = makeProviderThread({
        id: "pt-claude",
        sessionId: "session-claude",
        driver: "claude",
        instanceId: "claude-work",
      });
      const codexThread = makeProviderThread({
        id: "pt-codex",
        sessionId: "session-codex",
        driver: "codex",
        instanceId: "codex",
      });
      const duplicateClaude = makeProviderThread({
        id: "pt-claude-dup",
        sessionId: "session-claude",
        driver: "claude",
        instanceId: "claude-work",
        nativeId: "native-pt-claude",
      });
      const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456";
      const longDescription = `${"a".repeat(238)}😀extra`;
      const longName = `srv-${"x".repeat(90)}`;
      const runtimes = new Map([
        [
          "session-claude",
          makeRuntime({
            driver: "claude",
            instanceId: "claude-work",
            listServers: () =>
              Effect.succeed([
                { name: "t3-code", status: "connected", tools: [] },
                { name: "t3-code-direct", status: "connected", tools: [] },
                {
                  name: "github",
                  status: "connected",
                  tools: [
                    {
                      name: "list_prs",
                      title: "List\nPRs Bearer secret-value",
                      description: `Calls https://user:pw@api.example.com/prs?token=abc#frag with ghp_1234567890abcdef1234 and ${jwt}`,
                      readOnly: true,
                    },
                    {
                      name: "list_prs",
                      title: "Duplicate tool",
                      description: "Ignored",
                      readOnly: false,
                    },
                    {
                      name: "create_issue",
                      title: null,
                      description: null,
                      readOnly: false,
                    },
                    {
                      name: "mystery",
                      description: longDescription,
                      readOnly: null,
                    },
                  ],
                },
                {
                  name: "github",
                  status: "unavailable",
                  tools: [],
                },
              ]),
          }),
        ],
        [
          "session-codex",
          makeRuntime({
            driver: "codex",
            instanceId: "codex",
            listServers: () =>
              Effect.succeed([
                {
                  name: longName,
                  status: "auth",
                  tools: [
                    {
                      name: "status",
                      title: 'api_key: "topsecret"',
                      description: '{"access_token":"xyz"} sk-1234567890abcdef1234',
                      readOnly: true,
                    },
                  ],
                },
              ]),
          }),
        ],
      ]);

      const result = yield* guideProviderServers(threadId).pipe(
        Effect.provide(
          makeLayer({
            providerThreads: [claudeThread, duplicateClaude, codexThread],
            runtimes,
          }),
        ),
      );

      assert.equal(result.length, 2);
      const github = result[0]!;
      assert.equal(github.id, "provider:claude-work:github");
      assert.equal(github.name, "github");
      assert.equal(github.account, null);
      assert.equal(github.status, "connected");
      assert.equal(github.managed, false);
      assert.deepEqual(github.tools, [
        {
          name: "create_issue",
          title: "create_issue",
          description: "",
          access: "write",
          rule: "ask",
        },
        {
          name: "list_prs",
          title: "List PRs Bearer [REDACTED]",
          description: "Calls https://api.example.com/prs with [REDACTED] and [REDACTED]",
          access: "read",
          rule: "ask",
        },
        {
          name: "mystery",
          title: "mystery",
          description: `${"a".repeat(238)}…`,
          access: "unknown",
          rule: "ask",
        },
      ]);

      const truncated = result[1]!;
      assert.isTrue(truncated.id.startsWith("provider:codex:"));
      assert.equal(truncated.name.length, 80);
      assert.isTrue(truncated.name.endsWith("…"));
      assert.equal(truncated.account, null);
      assert.equal(truncated.status, "auth");
      assert.equal(truncated.managed, false);
      assert.deepEqual(truncated.tools, [
        {
          name: "status",
          title: "api_key: [REDACTED]",
          description: '{"access_token":"[REDACTED]"} [REDACTED]',
          access: "read",
          rule: "ask",
        },
      ]);
    }),
  );

  it.effect(
    "falls back to empty on thread read errors, adapter failures, defects, and timeouts",
    () =>
      Effect.gen(function* () {
        const readFailed = yield* guideProviderServers(threadId).pipe(
          Effect.provide(makeLayer({ providerThreads: [], failThreadRead: true })),
        );
        assert.deepEqual(readFailed, []);

        const failingThread = makeProviderThread({ id: "pt-fail", sessionId: "session-fail" });
        const defectThread = makeProviderThread({ id: "pt-defect", sessionId: "session-defect" });
        const slowThread = makeProviderThread({ id: "pt-slow", sessionId: "session-slow" });
        const healthyThread = makeProviderThread({ id: "pt-ok", sessionId: "session-ok" });
        const runtimes = new Map([
          [
            "session-fail",
            makeRuntime({
              listServers: () =>
                Effect.fail(
                  new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: ProviderDriverKind.make("claude"),
                    detail: "secret failure",
                  }),
                ),
            }),
          ],
          [
            "session-defect",
            makeRuntime({
              listServers: () => Effect.die("unexpected boom"),
            }),
          ],
          [
            "session-slow",
            makeRuntime({
              listServers: () =>
                Effect.sleep(Duration.seconds(10)).pipe(
                  Effect.as([{ name: "late", status: "connected", tools: [] }]),
                ),
            }),
          ],
          [
            "session-ok",
            makeRuntime({
              instanceId: "claude",
              listServers: () => Effect.succeed([{ name: "ok", status: "connected", tools: [] }]),
            }),
          ],
        ]);

        const fiber = yield* guideProviderServers(threadId).pipe(
          Effect.provide(
            makeLayer({
              providerThreads: [failingThread, defectThread, slowThread, healthyThread],
              runtimes,
            }),
          ),
          Effect.forkChild,
        );
        yield* TestClock.adjust(Duration.seconds(6));
        const result = yield* Fiber.join(fiber);

        assert.deepEqual(result, [
          {
            id: "provider:claude:ok",
            name: "ok",
            account: null,
            status: "connected",
            managed: false,
            tools: [],
          },
        ]);
      }),
  );

  it.effect("caps returned servers and tools per server", () =>
    Effect.gen(function* () {
      const pt = makeProviderThread({ id: "pt-cap", sessionId: "session-cap" });
      const manyServers = Array.from({ length: 80 }, (_, serverIndex) => ({
        name: `server-${String(serverIndex).padStart(3, "0")}`,
        status: "connected" as const,
        tools: Array.from({ length: 220 }, (_, toolIndex) => ({
          name: `tool-${String(toolIndex).padStart(3, "0")}`,
        })),
      }));
      const result = yield* guideProviderServers(threadId).pipe(
        Effect.provide(
          makeLayer({
            providerThreads: [pt],
            runtimes: new Map([
              ["session-cap", makeRuntime({ listServers: () => Effect.succeed(manyServers) })],
            ]),
          }),
        ),
      );
      assert.equal(result.length, 64);
      assert.equal(result[0]?.tools.length, 200);
    }),
  );
});
