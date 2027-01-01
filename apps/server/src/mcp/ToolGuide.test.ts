import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import { Tool, Toolkit } from "effect/ai";
import * as ServerConfig from "../config.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as ToolGuide from "./ToolGuide.ts";

const environmentId = EnvironmentId.make("env-tool-guide");
const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const threadA1 = ThreadId.make("thread-a1");
const threadA2 = ThreadId.make("thread-a2");
const threadB1 = ThreadId.make("thread-b1");
const providerInstanceId = ProviderInstanceId.make("codex-test");

const makeShell = (threadId: ThreadId, projectId: ProjectId): OrchestrationV2ThreadShell =>
  ({
    id: threadId,
    projectId,
    lineage: { relationshipToParent: "root" },
    activeRunId: null,
  }) as unknown as OrchestrationV2ThreadShell;

const makeProviderThread = (
  threadId: ThreadId,
  providerSessionId: string,
): OrchestrationV2ProviderThread =>
  ({
    id: `pt-${threadId}`,
    threadId,
    providerInstanceId,
    providerSessionId,
    nativeThreadRef: { providerInstanceId, nativeId: `native-${threadId}` },
    status: "active",
    createdAt: DateTime.makeUnsafe("2026-12-18T12:00:00.000Z"),
    updatedAt: DateTime.makeUnsafe("2026-12-18T12:00:00.000Z"),
  }) as unknown as OrchestrationV2ProviderThread;

const makeSupportLayer = (input: {
  readonly stateRoot: string;
  readonly design?: boolean;
  readonly onRename?: () => Effect.Effect<void>;
  readonly providerStatus?: "connected" | "auth" | "unavailable";
  readonly providerCallCount?: { value: number };
}) => {
  const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
    [
      threadA1,
      {
        ...makeShell(threadA1, projectA),
        ...(input.design && { design: { mode: "design" as const } }),
      },
    ],
    [threadA2, makeShell(threadA2, projectA)],
    [threadB1, makeShell(threadB1, projectB)],
  ]);
  const providerStatus = input.providerStatus ?? "connected";
  const layerFs = input.onRename
    ? Layer.effect(
        FileSystem.FileSystem,
        Effect.map(FileSystem.FileSystem, (base) =>
          FileSystem.FileSystem.of({
            ...base,
            rename: (from, to) => base.rename(from, to).pipe(Effect.tap(input.onRename!)),
          }),
        ),
      ).pipe(Layer.provide(NodeServices.layer))
    : NodeServices.layer;

  const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
    getThreadRecords: (threadId) =>
      Effect.succeed({
        providerThreads:
          threadId === threadA1 ? [makeProviderThread(threadA1, "provider-session-a1")] : [],
      }) as never,
  });

  const layerSessions = Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
    get: (providerSessionId) =>
      Effect.succeed(
        providerSessionId === "provider-session-a1"
          ? Option.some({
              instanceId: providerInstanceId,
              mcpApps: {
                listServers: () => {
                  if (input.providerCallCount) {
                    input.providerCallCount.value += 1;
                  }
                  return Effect.succeed([
                    {
                      name: "Linear",
                      status: providerStatus,
                      tools: [
                        {
                          name: "linear_list",
                          title: "List issues",
                          description: "Read issues from Linear.",
                          readOnly: true,
                        },
                      ],
                    },
                  ]);
                },
              },
            } as never)
          : Option.none(),
      ),
  });

  return Layer.mergeAll(
    ServerConfig.layerTest(input.stateRoot, input.stateRoot),
    NodeCrypto.layer,
    layerThreads,
    layerSessions,
  ).pipe(Layer.provideMerge(layerFs), Layer.provideMerge(NodeServices.layer));
};

const makeScope = (
  threadId: ThreadId,
  overrides?: {
    readonly toolNames?: ReadonlyArray<string>;
    readonly access?: "read-only" | "full";
  },
): McpInvocationContext.McpThreadInvocationScope =>
  ({
    environmentId,
    requestNamespace: `ns-${threadId}`,
    ...(overrides?.toolNames === undefined ? {} : { toolNames: overrides.toolNames }),
    thread: {
      threadId,
      providerSessionId: `session-${threadId}`,
      providerInstanceId,
    },
    client: overrides?.access === undefined ? undefined : { access: overrides.access },
    capabilities: new Set(["preview"]),
    issuedAt: 1,
  }) as McpInvocationContext.McpThreadInvocationScope;

const ProbeToolkit = Toolkit.make(
  Tool.make("list_issues", {
    description: "List project issues.",
    parameters: Schema.Struct({ secret: Schema.optional(Schema.String) }),
    success: Schema.Struct({ ok: Schema.Boolean }),
  })
    .annotate(Tool.Title, "List issues")
    .annotate(Tool.Readonly, true),
  Tool.make("create_issue", {
    description: "Create a project issue.",
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService.ThreadManagementService,
    ],
    parameters: Schema.Struct({ note: Schema.optional(Schema.String) }),
    success: Schema.Struct({ ok: Schema.Boolean }),
  })
    .annotate(Tool.Title, "Create issue")
    .annotate(Tool.Readonly, false),
  Tool.make("custom_probe", {
    description: "Extra registered server tool.",
    success: Schema.Struct({ ok: Schema.Boolean }),
  }),
);

const readRpc = (
  httpClient: HttpClient.HttpClient,
  token: string,
  method: string,
  params: object,
) =>
  Effect.gen(function* () {
    const headers = {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    };
    const init = yield* httpClient.post("/mcp", {
      headers,
      body: HttpBody.text(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "probe", version: "1.0.0" },
          },
        }),
        "application/json",
      ),
    });
    const response = yield* httpClient.post("/mcp", {
      headers: {
        ...headers,
        "mcp-session-id": init.headers["mcp-session-id"]!,
        "mcp-protocol-version": "2025-06-18",
      },
      body: HttpBody.text(
        JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
        "application/json",
      ),
    });
    const text = yield* response.text;
    return text
      .split("\n")
      .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
      .map((line) => JSON.parse(line.replace(/^data: /u, "")) as { id?: number; result?: unknown })
      .find((message) => message.id === 2)?.result;
  });

it.effect("persists project-scoped rules across reloads, checks revisions, and groups tools", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tool-guide-persist-" });
      const support = makeSupportLayer({ stateRoot });
      const toolGuideLayer = Layer.fresh(ToolGuide.ToolGuideLive).pipe(Layer.provide(support));

      const fallbackSnapshot = yield* Effect.gen(function* () {
        const guide = yield* ToolGuide.ToolGuide;
        return yield* guide.list({ projectId: projectA, threadId: threadA1 });
      }).pipe(Effect.provide(toolGuideLayer));

      const groupNames = fallbackSnapshot.servers.filter((s) => s.managed).map((s) => s.name);
      expect(groupNames).toContain("Issues and pull requests");
      expect(groupNames).toContain("Preview");
      expect(groupNames).toContain("Swarm");
      const providerServer = fallbackSnapshot.servers.find((s) => s.id.startsWith("provider:"));
      expect(providerServer).toMatchObject({
        name: "Linear",
        status: "connected",
        managed: false,
      });

      const applied = yield* Effect.gen(function* () {
        const guide = yield* ToolGuide.ToolGuide;
        const result = yield* guide.apply({
          projectId: projectA,
          threadId: threadA1,
          serverId: "app:issues-prs",
          revision: fallbackSnapshot.revision,
          changes: [
            { tool: "list_issues", rule: "off" },
            { tool: "create_issue", rule: "ask" },
          ],
        });

        const stale = yield* Effect.exit(
          guide.apply({
            projectId: projectA,
            threadId: threadA1,
            serverId: "app:issues-prs",
            revision: fallbackSnapshot.revision,
            changes: [{ tool: "list_issues", rule: "allow" }],
          }),
        );
        expect(Exit.isFailure(stale)).toBe(true);

        const readonlyProvider = yield* Effect.exit(
          guide.apply({
            projectId: projectA,
            threadId: threadA1,
            serverId: providerServer!.id,
            revision: result.revision,
            changes: [{ tool: "linear_list", rule: "off" }],
          }),
        );
        expect(Exit.isFailure(readonlyProvider)).toBe(true);

        const unknownTool = yield* Effect.exit(
          guide.apply({
            projectId: projectA,
            threadId: threadA1,
            serverId: "app:issues-prs",
            revision: result.revision,
            changes: [{ tool: "nonexistent_tool", rule: "off" }],
          }),
        );
        expect(Exit.isFailure(unknownTool)).toBe(true);

        const wrongThread = yield* Effect.exit(
          guide.list({ projectId: projectA, threadId: threadB1 }),
        );
        expect(Exit.isFailure(wrongThread)).toBe(true);

        return result;
      }).pipe(Effect.provide(toolGuideLayer));

      expect(applied.revision).toBe("1");
      expect(applied.events.filter((e) => e.kind === "rule").map((e) => e.threadId)).toEqual([
        null,
        null,
      ]);

      const reloadedLayer = Layer.fresh(ToolGuide.ToolGuideLive).pipe(Layer.provide(support));
      const [afterReloadA, afterReloadB] = yield* Effect.gen(function* () {
        const guide = yield* ToolGuide.ToolGuide;
        return [
          yield* guide.list({ projectId: projectA, threadId: threadA2 }),
          yield* guide.list({ projectId: projectB, threadId: threadB1 }),
        ] as const;
      }).pipe(Effect.provide(reloadedLayer));

      const issuesA = afterReloadA.servers.find((s) => s.id === "app:issues-prs")!;
      const issuesB = afterReloadB.servers.find((s) => s.id === "app:issues-prs")!;
      expect(issuesA.tools.find((t) => t.name === "list_issues")?.rule).toBe("off");
      expect(issuesA.tools.find((t) => t.name === "create_issue")?.rule).toBe("ask");
      expect(afterReloadA.revision).toBe("1");
      expect(afterReloadA.events).toHaveLength(2);
      expect(issuesB.tools.find((t) => t.name === "list_issues")?.rule).toBe("allow");
      expect(afterReloadB.revision).toBe("0");
      expect(afterReloadB.events).toHaveLength(0);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "enforces off, allow, tool_search, existing guards, and non-mutating tests over MCP",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tool-guide-mcp-" });
        const support = makeSupportLayer({ stateRoot, providerStatus: "auth" });
        const guideLayer = Layer.fresh(
          ToolGuide.layerWithOptions({ approvalTimeout: Duration.seconds(30) }),
        ).pipe(Layer.provide(support));
        const calls: Array<string> = [];
        const scopes = new Map<string, McpInvocationContext.McpThreadInvocationScope>([
          ["tokA", makeScope(threadA1)],
          ["tokRestricted", makeScope(threadA1, { toolNames: ["list_issues", "custom_probe"] })],
          ["tokReadOnly", makeScope(threadA1, { access: "read-only" })],
        ]);

        yield* Effect.gen(function* () {
          const guide = yield* ToolGuide.ToolGuide;
          const serverLayer = McpHttpServer.layerMcpTransport(
            Layer.mergeAll(
              McpHttpServer.toolkitRegistration(
                ProbeToolkit,
                McpToolAccess.toLayer(ProbeToolkit, {
                  list_issues: McpToolAccess.reads(() => {
                    calls.push("list_issues");
                    return Effect.succeed({ ok: true });
                  }),
                  create_issue: McpToolAccess.writes(() => {
                    calls.push("create_issue");
                    return Effect.succeed({ ok: true });
                  }),
                  custom_probe: McpToolAccess.reads(() => {
                    calls.push("custom_probe");
                    return Effect.succeed({ ok: true });
                  }),
                }),
              ),
              McpHttpServer.layerToolSearch,
            ),
          ).pipe(
            Layer.provide(Layer.succeed(ToolGuide.ToolGuide, guide)),
            Layer.provide(support),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(
              Layer.mock(McpSessionRegistry.McpSessionRegistry)({
                resolve: (token) => Effect.succeed(scopes.get(token)),
              }),
            ),
          );
          yield* HttpRouter.serve(serverLayer, {
            disableListenLog: true,
            disableLogger: true,
          }).pipe(Layer.build);
          const httpClient = yield* HttpClient.HttpClient;

          const initial = yield* guide.list({ projectId: projectA, threadId: threadA1 });
          const managedIds = initial.servers.filter((s) => s.managed).map((s) => s.id);
          expect(managedIds).toEqual(["app:issues-prs", "app:other"]);

          const providerId = initial.servers.find((s) => s.id.startsWith("provider:"))!.id;
          const managedTest = yield* guide.test({
            projectId: projectA,
            threadId: threadA1,
            serverId: "app:issues-prs",
          });
          const providerTest = yield* guide.test({
            projectId: projectA,
            threadId: threadA1,
            serverId: providerId,
          });
          expect(managedTest.ok).toBe(true);
          expect(managedTest.count).toBe(2);
          expect(providerTest.ok).toBe(false);
          expect(calls).toEqual([]);

          yield* guide.apply({
            projectId: projectA,
            threadId: threadA1,
            serverId: "app:issues-prs",
            revision: initial.revision,
            changes: [{ tool: "list_issues", rule: "off" }],
          });

          const listed = (yield* readRpc(httpClient, "tokA", "tools/list", {})) as {
            tools: ReadonlyArray<{ name: string }>;
          };
          expect(listed.tools.map((t) => t.name).sort()).toEqual(["create_issue", "custom_probe"]);

          const searched = (yield* readRpc(httpClient, "tokA", "tools/call", {
            name: "tool_search",
            arguments: { query: "issue" },
          })) as { structuredContent: { tools: ReadonlyArray<{ name: string }> } };
          expect(searched.structuredContent.tools.map((t) => t.name)).toEqual(["create_issue"]);

          const offCall = (yield* readRpc(httpClient, "tokA", "tools/call", {
            name: "list_issues",
            arguments: { secret: "sk-should-never-appear-in-audit-events-1234567890" },
          })) as { isError: boolean; structuredContent: { error: { _tag: string } } };
          expect(offCall.isError).toBe(true);
          expect(offCall.structuredContent.error._tag).toBe("ToolGuideOff");
          expect(calls).toEqual([]);

          // Existing helper allow-list guard still hides create_issue even though Tool Guide rule is allow.
          const restrictedList = (yield* readRpc(
            httpClient,
            "tokRestricted",
            "tools/list",
            {},
          )) as {
            tools: ReadonlyArray<{ name: string }>;
          };
          expect(restrictedList.tools.map((t) => t.name)).toEqual(["custom_probe"]);

          // Existing read-only client guard still blocks create_issue when Tool Guide rule is allow.
          const readOnlyCall = (yield* readRpc(httpClient, "tokReadOnly", "tools/call", {
            name: "create_issue",
            arguments: { note: "blocked-by-existing-guard" },
          })) as { isError: boolean };
          expect(readOnlyCall.isError).toBe(true);
          expect(calls).toEqual([]);

          const after = yield* guide.list({ projectId: projectA, threadId: threadA1 });
          expect(after.events.some((e) => e.kind === "off" && e.tool === "list_issues")).toBe(true);
          expect(JSON.stringify(after.events)).not.toContain("sk-should-never-appear");
        }).pipe(Effect.provide(guideLayer));
      }),
    ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeHttpServer.layerTest))),
);

it.effect(
  "allows only reports, captures and handoff proposals in Design and respects project rules",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-guide-ticket-" });
        const support = makeSupportLayer({ stateRoot, design: true });
        const context = makeScope(threadA1);
        const scope: McpInvocationContext.McpThreadInvocationScope = {
          ...context,
          thread: { ...context.thread, subagent: true },
          capabilities: new Set(["orchestration", "design", "ticket-child"]),
          ticketDesignChild: true,
        };
        yield* Effect.gen(function* () {
          const guide = yield* ToolGuide.ToolGuide;
          const authorize = (tool: string, caller = scope) =>
            guide
              .authorizeCall({ threadId: threadA1, tool, readOnly: false })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, caller));
          const tool = "ticket_message_lead";
          const lead: McpInvocationContext.McpThreadInvocationScope = {
            ...context,
            capabilities: new Set(["knowledge", "design"]),
            knowledgeWrite: "capture",
          };
          expect((yield* authorize("knowledge_capture", lead)).allowed).toBe(true);
          expect((yield* authorize("knowledge_propose_edit", lead)).allowed).toBe(false);
          expect((yield* authorize("knowledge_capture")).allowed).toBe(false);
          expect(
            (yield* authorize("knowledge_capture", { ...lead, knowledgeWrite: undefined })).allowed,
          ).toBe(false);
          const designer = { ...context, roles: "propose" as const };
          const propose = "role_propose_handoff";
          expect((yield* authorize(propose, designer)).allowed).toBe(true);
          expect((yield* authorize(propose, { ...designer, roles: "read" })).allowed).toBe(false);
          expect((yield* authorize(propose, { ...scope, roles: "propose" })).allowed).toBe(false);
          expect((yield* authorize("knowledge_propose_edit", designer)).allowed).toBe(false);
          // Reading a teammate needs both the role and the limit that keeps it to teammates.
          const read = "t3_thread_read";
          const reader = { ...designer, teamReadsOnly: true };
          expect((yield* authorize(read, reader)).allowed).toBe(true);
          expect((yield* authorize(read, { ...reader, roles: "read" })).allowed).toBe(true);
          expect((yield* authorize(read, designer)).allowed).toBe(false);
          expect((yield* authorize(read, { ...context, teamReadsOnly: true })).allowed).toBe(false);
          expect(
            (yield* authorize(read, { ...scope, roles: "read", teamReadsOnly: true })).allowed,
          ).toBe(false);
          for (const write of ["t3_thread_send", "t3_thread_interrupt", "t3_pending_request"]) {
            expect((yield* authorize(write, reader)).allowed, write).toBe(false);
          }
          expect((yield* authorize(tool)).allowed).toBe(true);
          expect((yield* authorize(tool, { ...scope, ticketDesignChild: false })).allowed).toBe(
            false,
          );
          expect((yield* authorize("ticket_verify")).allowed).toBe(false);
          expect((yield* authorize("delegate_task")).allowed).toBe(false);
          yield* guide.apply({
            projectId: projectA,
            threadId: threadA1,
            serverId: "app:tickets",
            revision: "0",
            changes: [{ tool, rule: "off" }],
          });
          expect(yield* authorize(tool)).toEqual({ allowed: false, reason: "off" });
        }).pipe(Effect.provide(ToolGuide.ToolGuideLive.pipe(Layer.provide(support))));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("handles single-use approvals, denial, cancellation, timeout, and rule flip to off", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tool-guide-ask-" });
      const persisted = yield* Queue.unbounded<void>();
      const support = makeSupportLayer({
        stateRoot,
        onRename: () => Queue.offer(persisted, undefined).pipe(Effect.asVoid),
      });
      const guideLayer = Layer.fresh(
        ToolGuide.layerWithOptions({ approvalTimeout: Duration.seconds(30) }),
      ).pipe(Layer.provide(support));

      yield* Effect.gen(function* () {
        const guide = yield* ToolGuide.ToolGuide;
        const init = yield* guide.list({ projectId: projectA, threadId: threadA1 });
        yield* guide.apply({
          projectId: projectA,
          threadId: threadA1,
          serverId: "app:issues-prs",
          revision: init.revision,
          changes: [{ tool: "create_issue", rule: "ask" }],
        });
        yield* Queue.take(persisted);

        // 1. Approve once; second answer fails; next call asks again.
        const fiber1 = yield* Effect.forkChild(
          guide.authorizeCall({ threadId: threadA1, tool: "create_issue", readOnly: false }),
        );
        yield* Queue.take(persisted);
        const snap1 = yield* guide.list({ projectId: projectA, threadId: threadA1 });
        expect(snap1.pending).toHaveLength(1);
        const approval1 = snap1.pending[0]!;
        const scoped = yield* guide.list({
          projectId: projectA,
          threadId: threadA1,
          onlyPending: true,
        });
        expect(scoped).toMatchObject({ servers: [], events: [], pending: [approval1] });
        expect(
          (yield* guide.list({ projectId: projectA, threadId: threadA2, onlyPending: true }))
            .pending,
        ).toEqual([]);
        expect(
          yield* guide
            .answer({ projectId: projectA, threadId: threadA2, id: approval1.id, allow: true })
            .pipe(Effect.flip),
        ).toMatchObject({ _tag: "ToolGuideError" });
        yield* guide.answer({
          projectId: projectA,
          threadId: threadA1,
          id: approval1.id,
          allow: true,
        });
        yield* Queue.take(persisted);
        const secondAnswer = yield* Effect.exit(
          guide.answer({
            projectId: projectA,
            threadId: threadA1,
            id: approval1.id,
            allow: false,
          }),
        );
        expect(Exit.isFailure(secondAnswer)).toBe(true);
        expect(yield* Fiber.join(fiber1)).toEqual({ allowed: true });

        // 2. Deny once.
        const fiber2 = yield* Effect.forkChild(
          guide.authorizeCall({ threadId: threadA1, tool: "create_issue", readOnly: false }),
        );
        yield* Queue.take(persisted);
        const snap2 = yield* guide.list({ projectId: projectA, threadId: threadA1 });
        expect(snap2.pending).toHaveLength(1);
        yield* guide.answer({
          projectId: projectA,
          threadId: threadA1,
          id: snap2.pending[0]!.id,
          allow: false,
        });
        yield* Queue.take(persisted);
        expect(yield* Fiber.join(fiber2)).toEqual({ allowed: false, reason: "denied" });

        // 3. Cancel waiting call via interruption.
        const fiber3 = yield* Effect.forkChild(
          guide.authorizeCall({ threadId: threadA1, tool: "create_issue", readOnly: false }),
        );
        yield* Queue.take(persisted);
        const snap3 = yield* guide.list({ projectId: projectA, threadId: threadA1 });
        expect(snap3.pending).toHaveLength(1);
        yield* Fiber.interrupt(fiber3);
        yield* Queue.take(persisted);
        const afterCancel = yield* guide.list({ projectId: projectA, threadId: threadA1 });
        expect(afterCancel.pending).toEqual([]);
        expect(afterCancel.events[0]).toMatchObject({
          kind: "deny",
          detail: "Approval cancelled.",
        });

        // 4. Timeout via TestClock.
        const fiber4 = yield* Effect.forkChild(
          guide.authorizeCall({ threadId: threadA1, tool: "create_issue", readOnly: false }),
        );
        yield* Queue.take(persisted);
        yield* TestClock.adjust(Duration.seconds(31));
        expect(yield* Fiber.join(fiber4)).toEqual({ allowed: false, reason: "timeout" });
        yield* Queue.take(persisted);

        // 5. Rule switched to off while waiting overrides approval.
        const fiber5 = yield* Effect.forkChild(
          guide.authorizeCall({ threadId: threadA1, tool: "create_issue", readOnly: false }),
        );
        yield* Queue.take(persisted);
        const snap5 = yield* guide.list({ projectId: projectA, threadId: threadA1 });
        yield* guide.apply({
          projectId: projectA,
          threadId: threadA1,
          serverId: "app:issues-prs",
          revision: snap5.revision,
          changes: [{ tool: "create_issue", rule: "off" }],
        });
        yield* Queue.take(persisted);
        yield* guide.answer({
          projectId: projectA,
          threadId: threadA1,
          id: snap5.pending[0]!.id,
          allow: true,
        });
        yield* Queue.take(persisted);
        expect(yield* Fiber.join(fiber5)).toEqual({ allowed: false, reason: "off" });
      }).pipe(Effect.provide(guideLayer));
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("bounds audit events, scopes thread events, and fails closed on corrupt storage", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tool-guide-bounds-" });
      const support = makeSupportLayer({ stateRoot });
      const guideLayer = Layer.fresh(ToolGuide.ToolGuideLive).pipe(Layer.provide(support));

      yield* Effect.gen(function* () {
        const guide = yield* ToolGuide.ToolGuide;
        for (let i = 0; i < 210; i += 1) {
          yield* guide.test({
            projectId: projectA,
            threadId: threadA1,
            serverId: "app:issues-prs",
          });
        }
        const snapA1 = yield* guide.list({ projectId: projectA, threadId: threadA1 });
        const snapA2 = yield* guide.list({ projectId: projectA, threadId: threadA2 });
        expect(snapA1.events).toHaveLength(200);
        expect(snapA2.events).toHaveLength(0);
      }).pipe(Effect.provide(guideLayer));

      const corruptDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tool-guide-corrupt-" });
      const stateDir = path.join(corruptDir, "userdata");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(path.join(stateDir, "tool-guide.json"), "{not-valid-json");

      const corruptSupport = makeSupportLayer({ stateRoot: corruptDir });
      const corruptLayer = Layer.fresh(ToolGuide.ToolGuideLive).pipe(Layer.provide(corruptSupport));
      yield* Effect.gen(function* () {
        const guide = yield* ToolGuide.ToolGuide;
        expect(yield* guide.isToolHidden(threadA1, "list_issues")).toBe(true);
        expect(
          yield* guide.authorizeCall({ threadId: threadA1, tool: "list_issues", readOnly: true }),
        ).toEqual({
          allowed: false,
          reason: "unavailable",
        });
        const listExit = yield* Effect.exit(
          guide.list({ projectId: projectA, threadId: threadA1 }),
        );
        expect(Exit.isFailure(listExit)).toBe(true);
      }).pipe(Effect.provide(corruptLayer));
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
