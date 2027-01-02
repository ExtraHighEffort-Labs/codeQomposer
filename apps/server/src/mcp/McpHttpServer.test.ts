import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_KNOWLEDGE_PROJECT,
  DeviceId,
  EnvironmentId,
  EventId,
  KNOWLEDGE_MAX_NOTE_BYTES,
  type KnowledgeProject,
  NodeId,
  type OrchestrationV2Subagent,
  type TicketAction,
  OrchestratorMcpFailure,
  PreviewTabId,
  type PreviewVersion,
  RunId,
  ProjectId,
  ProviderInstanceId,
  ProviderInteractionMode,
  ROLE_MEMORY_LIMIT,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as NetService from "@t3tools/shared/Net";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import { TestClock } from "effect/testing";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpClient, HttpClientRequest, HttpRouter, HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as SqlClient from "effect/sql/SqlClient";

import * as DesignFixtures from "../../testkit/DesignFixtures.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import {
  makeMessage,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  TEST_PROVIDER_DRIVER,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { FEEDBACK_CLI_CLIENT_LABEL } from "../feedback/FeedbackReport.ts";
import * as Feedback from "../feedback/FeedbackService.ts";
import * as GitManager from "../git/GitManager.ts";
import * as ServerHttp from "../http.ts";
import * as KnowledgeIndex from "../knowledge/KnowledgeIndex.ts";
import * as KnowledgeVault from "../knowledge/KnowledgeVaultService.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as RoleService from "../roles/RoleService.ts";
import * as RoleFixtures from "../../testkit/RoleFixtures.ts";
import { RoleStore } from "../roles/RoleStore.ts";
import { TicketOrchestrationService } from "../tickets/TicketOrchestrationService.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import { ticketAccess } from "./ticketAccess.ts";
import * as PullRequestSyncReactor from "../orchestration-v2/PullRequestSyncReactor.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PullRequestFilesViewed from "../persistence/PullRequestFilesViewed.ts";
import * as PullRequestReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewVersionsTestkit from "../preview/PreviewVersions.testkit.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as PullRequestProviderRegistry from "../pullRequest/PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "../pullRequest/PullRequestReadCache.ts";
import * as PullRequestReviewGuideService from "../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import * as McpClientInput from "./McpClientInput.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";
import * as FeedbackHandlers from "./toolkits/feedback/handlers.ts";
import { FeedbackToolkit } from "./toolkits/feedback/tools.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { PreviewToolkit } from "./toolkits/preview/tools.ts";
import { PreviewControlsToolkit } from "./toolkits/previewControls/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";

const environmentId = EnvironmentId.make("environment-mcp-test");
const environmentDescriptor = descriptorOf(environmentId, "MCP HTTP server test");
const layerEnvironment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(environmentDescriptor.environmentId),
  getDescriptor: Effect.succeed(environmentDescriptor),
});
const layerSessionRegistry = McpSessionRegistry.layer.pipe(
  Layer.provide(layerEnvironment),
  Layer.provide(NodeCrypto.layer),
);

const makeLayerMcpSupport = (prefix: string) =>
  Layer.mergeAll(
    OrchestratorMcpService.layer,
    PreviewManager.layer,
    PreviewAutomationBroker.layer,
    DocumentText.layer,
  ).pipe(
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        prefix,
        name: prefix,
        environmentDescriptor,
      }),
    ),
  );

const layerLiveThreadShell = Layer.effect(
  ThreadManagementService.ThreadManagementService,
  Effect.map(ThreadManagementService.ThreadManagementService, (real) =>
    ThreadManagementService.ThreadManagementService.of({
      ...real,
      getThreadShell: (id) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
    }),
  ),
);

const makeLayerPullRequestsSupport = (
  prefix: string,
  servesProject: PullRequestService.PullRequestService["Service"]["servesProject"],
) => {
  const layerSupport = makeLayerMcpSupport(prefix);
  const layerPullRequests = PullRequestService.layer.pipe(
    Layer.provide(PullRequestProviderRegistry.layer),
    Layer.provide(PullRequestFilesViewed.layer),
    Layer.provide(PullRequestReadCache.layer),
    Layer.provide(SourceControlRateLimit.layer),
  );
  const layerPullRequestsOverride = Layer.effect(
    PullRequestService.PullRequestService,
    Effect.map(PullRequestService.PullRequestService, (real) =>
      PullRequestService.PullRequestService.of({
        ...real,
        servesProject,
      }),
    ),
  ).pipe(Layer.provide(layerPullRequests));
  const layerGitManager = GitManager.layer.pipe(Layer.provide(layerPullRequestsOverride));
  return Layer.mergeAll(
    layerPullRequestsOverride,
    PullRequestReviewGuideService.layer.pipe(
      Layer.provide(PullRequestReviewGuides.layer),
      Layer.provide(layerPullRequestsOverride),
    ),
    layerGitManager,
    PullRequestSyncReactor.layer.pipe(
      Layer.provide(layerGitManager),
      Layer.provide(layerPullRequestsOverride),
    ),
    WorkspaceFolders.layer,
  ).pipe(Layer.provideMerge(layerSupport));
};

const seedThread = (
  eventSink: EventSink.EventSinkV2["Service"],
  threadId: ThreadId,
  projectId: ProjectId,
) =>
  eventSink.write({
    events: [
      {
        id: EventId.make(`seed:${threadId}`),
        type: "thread.created",
        threadId,
        occurredAt: DateTime.makeUnsafe(0),
        payload: McpToolAccessTestkit.idleThreadProjection({
          ...McpToolAccessTestkit.liveThreadShell(threadId),
          projectId,
        }).thread,
      },
    ],
  });
const threadId = ThreadId.make("thread-mcp-test");
const alternateTabId = PreviewTabId.make("tab-mcp-alternate");
const decodeJsonText = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const invocation = {
  environmentId,
  requestNamespace: "provider-session-mcp-test",
  thread: {
    threadId,
    providerSessionId: "provider-session-mcp-test",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});
const before: PreviewVersion = {
  id: "d26ae783-1bac-4f1e-aed7-57ba090526c9",
  version: 1,
  threadId,
  tabId: alternateTabId,
  runId: RunId.make("previous"),
  root: "site",
  route: "/index.html",
  runtime: "server",
  profileId: null,
  port: null,
  siteKey: "site",
  branch: null,
  checkpoint: null,
  width: 12,
  height: 8,
  scrollX: 0,
  scrollY: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
};
const after = {
  ...before,
  id: "5bcde4e1-c177-4b50-b5ef-03ff72e375b2",
  version: 2,
  route: "/voxel.html",
  runId: RunId.make("run:mcp-test"),
};
const elsewhere = { ...before, siteKey: "another", id: "a611395c-0a5e-48d4-a499-81d8b7ed6ff1" };
const layerTest = McpHttpServer.layerPreviewToolkit.pipe(
  Layer.provide(
    PreviewVersionsTestkit.layerEmpty({
      agentTarget: () => Effect.succeed(before.siteKey),
      saveForAgent: (agent) => Effect.succeed({ ...after, runId: agent.runId, tabId: agent.tabId }),
      list: () => Effect.succeed({ versions: [elsewhere, after, before] }),
      read: ({ id }) =>
        Effect.succeed({
          src: id === before.id ? "data:image/png;base64,AQ==" : "data:image/jpeg;base64,Ag==",
        }),
    }),
  ),
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
  Layer.provideMerge(PreviewAutomationBroker.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-http-server-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const snapshotResult = {
  url: "http://example.test/",
  title: "Example",
  loading: false,
  visibleText: "Example",
  accessibilityTree: {},
  consoleEntries: [],
  networkEntries: [],
  actionTimeline: [],
  screenshot: {
    mimeType: "image/png",
    data: Buffer.from("png").toString("base64"),
    width: 10,
    height: 5,
  },
};

const serveSnapshots = (clientId: string, result: unknown) =>
  Effect.gen(function* () {
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const connected = yield* Deferred.make<void>();
    const inputs: Array<unknown> = [];
    const events = yield* broker.connect({ clientId, environmentId });
    yield* Stream.runForEach(events, (event) => {
      if (event.type === "connected") return Deferred.succeed(connected, undefined);
      inputs.push(event.request.input);
      return broker.respond({
        clientId,
        connectionId: event.connectionId,
        requestId: event.request.requestId,
        ok: true,
        result,
      });
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
    return inputs;
  });

/** Records every span and the order spans start and end in, by span ID. */
const recordSpans = () => {
  const spans: Array<Tracer.NativeSpan> = [];
  const order: Array<string> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      order.push(`start ${span.spanId}`);
      const end = span.end.bind(span);
      span.end = (endTime, exit) => {
        end(endTime, exit);
        order.push(`end ${span.spanId}`);
      };
      return span;
    },
  });
  return { tracer, spans, order };
};

const callTool = (name: string, args: Record<string, unknown>) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  });

const callSnapshot = (args: Record<string, unknown>) => callTool("preview_snapshot", args);

it.effect(
  "preview_update reloads or selects an HTML sibling in place, respecting control and run identity",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
        const connected = yield* Deferred.make<void>();
        const clientId = "revision";
        const events = yield* broker.connect({ clientId, environmentId });
        const original = "http://localhost/api/assets/private.grant/index.html?token=secret";
        let url = original;
        let human = false;
        const visits: string[] = [];
        yield* Stream.runForEach(events, (event) => {
          if (event.type === "connected") return Deferred.succeed(connected, undefined);
          const request = event.request;
          if (request.operation === "navigate") {
            expect(request.tabId).toBe(alternateTabId);
            url = (request.input as { url: string }).url;
            visits.push(url);
          }
          return broker.respond({
            clientId,
            connectionId: event.connectionId,
            requestId: request.requestId,
            ok: true,
            result: {
              available: true,
              visible: true,
              tabId: alternateTabId,
              url,
              title: "Site",
              loading: false,
              control: {
                owner: human ? "human" : "unclaimed",
                ownedByCaller: false,
                generation: 1,
              },
            },
          });
        }).pipe(Effect.forkScoped);
        yield* Deferred.await(connected);
        expect((yield* callTool("preview_update", {})).isError).toBe(false);
        const revised = yield* callTool("preview_update", { file: "voxel.html" });
        expect(revised.isError).toBe(false);
        expect(JSON.stringify(revised)).not.toContain("private.grant");
        const saved = yield* callTool("preview_save_version", {});
        expect(saved.structuredContent).toMatchObject({
          id: after.id,
          runId: after.runId,
          tabId: alternateTabId,
          file: "voxel.html",
        });
        const forged = yield* callTool("preview_save_version", { runId: before.runId }).pipe(
          Effect.flip,
        );
        expect(forged.message).toContain('Unknown argument "runId"');
        human = true;
        expect((yield* callTool("preview_update", {})).isError).toBe(true);
        expect((yield* callTool("preview_save_version", {})).isError).toBe(true);
        expect(visits).toEqual([original, "http://localhost/api/assets/private.grant/voxel.html"]);
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect(
  "compares only the tab's saved site with two ordered image blocks and no signed URL",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* serveSnapshots("compare", {
          available: true,
          visible: true,
          tabId: alternateTabId,
          loading: false,
          title: "Page",
          url: "http://localhost/api/assets/private.grant/voxel.html",
          control: { owner: "agent", ownedByCaller: true, generation: 1 },
        });
        const input = { tabId: alternateTabId, beforeId: before.id, afterId: after.id };
        const result = yield* callTool("preview_compare", input);
        expect(result.isError).toBe(false);
        expect(result.content).toMatchObject([
          { type: "text" },
          { type: "image", data: Uint8Array.of(1), mimeType: "image/png" },
          { type: "image", data: Uint8Array.of(2), mimeType: "image/jpeg" },
        ]);
        expect(result.structuredContent).toMatchObject({
          before: { id: before.id },
          after: { id: after.id },
        });
        expect(JSON.stringify(result)).not.toContain("private.grant");
        expect(JSON.stringify(result.structuredContent)).not.toContain("base64");
        for (const afterId of [before.id, elsewhere.id]) {
          expect((yield* callTool("preview_compare", { ...input, afterId })).isError).toBe(true);
        }
        expect((yield* callTool("preview_compare", { ...input, threadId: "other" })).isError).toBe(
          true,
        );
        expect((yield* callTool("preview_versions", { tabId: "other" })).isError).toBe(true);
      }),
    ).pipe(Effect.provide(layerTest)),
);

const layerRecordingTools = (calls: Array<unknown>) => {
  const RecordingToolkit = Toolkit.make(
    OrchestratorToolkit.tools.delegate_task,
    OrchestratorToolkit.tools.t3_thread_list,
    OrchestratorToolkit.tools.t3_thread_read,
    OrchestratorToolkit.tools.t3_thread_wait,
    ProjectToolkit.tools.t3_project_list,
    ProjectToolkit.tools.t3_project_update,
    ThreadToolkit.tools.t3_queue,
    PreviewControlsToolkit.tools.t3_preview_list,
    ProjectToolkit.tools.t3_thread_launch,
  );
  const record = McpToolAccess.reads((params: unknown) =>
    Effect.sync(() => calls.push(params)).pipe(
      Effect.andThen(
        Effect.fail(new OrchestratorMcpFailure({ code: "thread_not_found", message: "Recorded." })),
      ),
    ),
  );
  return McpHttpServer.toolkitRegistration(
    RecordingToolkit,
    McpToolAccess.toLayer(RecordingToolkit, {
      delegate_task: record,
      t3_thread_list: record,
      t3_thread_read: record,
      t3_thread_wait: record,
      t3_project_list: record,
      t3_project_update: record,
      t3_queue: record,
      t3_preview_list: record,
      t3_thread_launch: record,
    }),
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(layerLiveThreadShell),
    Layer.provide(makeLayerMcpSupport("t3-mcp-http-server-test-")),
    Layer.provideMerge(NodeServices.layer),
  );
};

it.effect.each([
  { mode: "default", input: {}, images: false },
  { mode: "explicit image", input: { includeImage: true }, images: true },
])("returns fresh $mode snapshots on repeated MCP calls", ({ input, images }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const connected = yield* Deferred.make<void>();
      const png =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
      const page = {
        url: "http://example.test/",
        loading: false,
        visibleText: "Save your changes",
        accessibilityTree: { role: "document", name: "Example" },
        consoleEntries: [],
        networkEntries: [],
        actionTimeline: [],
      };
      const screenshot = { mimeType: "image/png", width: 1, height: 1 };
      let requests = 0;
      const events = yield* broker.connect({ clientId: "mcp-image-option-client", environmentId });
      yield* Stream.runForEach(events, (event) => {
        if (event.type === "connected") return Deferred.succeed(connected, undefined);
        requests += 1;
        expect(event.request).toMatchObject({
          operation: "snapshot",
          tabId: alternateTabId,
          threadId,
        });
        expect(event.request.input).toEqual(
          images && requests !== 7 ? {} : { pixelsRequired: false },
        );
        return broker.respond({
          clientId: "mcp-image-option-client",
          connectionId: event.connectionId,
          requestId: event.request.requestId,
          ok: true,
          result: {
            ...page,
            title: `Snapshot ${requests}`,
            screenshot:
              images || requests === 7 ? { ...screenshot, data: png } : { width: 1, height: 1 },
          },
        });
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(connected);

      for (const call of [1, 2, 3, 4, 5, 6]) {
        const snapshot = yield* server
          .callTool({
            name: "preview_snapshot",
            arguments: { ...input, tabId: alternateTabId },
          })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
        const metadata = { ...page, title: `Snapshot ${call}`, screenshot };
        const { accessibilityTree: _tree, ...boundedMetadata } = metadata;
        expect(snapshot.isError).toBe(false);
        expect(snapshot.structuredContent).toEqual({
          ...boundedMetadata,
          omitted: ["accessibilityTree (use preview_evaluate)"],
        });
        const [identity, text, ...rest] = snapshot.content;
        expect(identity?.type === "text" ? decodeJsonText(identity.text) : null).toEqual({
          url: page.url,
        });
        expect(text?.type === "text" ? decodeJsonText(text.text) : null).toEqual(boundedMetadata);
        expect(rest).toEqual([
          {
            type: "text",
            text: "Snapshot text was bounded. Omitted: accessibilityTree (use preview_evaluate).",
          },
          ...(images
            ? [
                {
                  type: "image",
                  mimeType: "image/png",
                  data: new Uint8Array(Buffer.from(png, "base64")),
                },
              ]
            : []),
        ]);
      }

      const nextDefault = yield* server
        .callTool({
          name: "preview_snapshot",
          arguments: { tabId: alternateTabId },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(nextDefault.content.map((content) => content.type)).toEqual(["text", "text", "text"]);
      expect(nextDefault.structuredContent).toMatchObject({ title: "Snapshot 7", screenshot });
      expect(nextDefault.structuredContent).not.toHaveProperty("accessibilityTree");
      expect(requests).toBe(7);
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("saves the uncapped screenshot while the agent sees the capped one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const connected = yield* Deferred.make<void>();
      const capped =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
      const full =
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGNgYGBgYAAAAAYAAXKCmeoAAAAASUVORK5CYII=";
      const events = yield* broker.connect({ clientId: "mcp-save-client", environmentId });
      yield* Stream.runForEach(events, (event) => {
        if (event.type === "connected") return Deferred.succeed(connected, undefined);
        expect(event.request.input).toEqual({ fullScreenshot: true });
        return broker.respond({
          clientId: "mcp-save-client",
          connectionId: event.connectionId,
          requestId: event.request.requestId,
          ok: true,
          result: {
            ...snapshotResult,
            screenshot: { mimeType: "image/png", data: capped, width: 1, height: 1 },
            fullScreenshot: { data: full, width: 2, height: 2 },
          },
        });
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(connected);

      const snapshot = yield* server
        .callTool({
          name: "preview_snapshot",
          arguments: { tabId: alternateTabId, save: true, includeImage: true },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      const { screenshotPath } = snapshot.structuredContent as { readonly screenshotPath: string };
      const saved = yield* (yield* FileSystem.FileSystem).readFile(screenshotPath);

      expect(Buffer.from(saved).toString("base64")).toBe(full);
      expect(snapshot.structuredContent).not.toHaveProperty("fullScreenshot");
      expect(snapshot.content.at(-1)).toEqual({
        type: "image",
        mimeType: "image/png",
        data: new Uint8Array(Buffer.from(capped, "base64")),
      });
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("keeps screenshot results only for provider instances that recover them", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      const png =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
      yield* serveSnapshots("mcp-capture-client", {
        ...snapshotResult,
        screenshot: { mimeType: "image/png", data: png, width: 1, height: 1 },
      });
      const args = { tabId: alternateTabId, includeImage: true };

      yield* callSnapshot(args);
      expect(yield* sessions.takeToolResult(threadId, "preview_snapshot", args)).toBeUndefined();

      yield* sessions.recoversToolResultImages(invocation.thread.providerInstanceId);
      yield* callSnapshot(args);
      expect(yield* sessions.takeToolResult(threadId, "preview_snapshot", args)).toMatchObject({
        content: [{ type: "image", mimeType: "image/png", data: png }],
        structuredContent: {
          url: snapshotResult.url,
          screenshot: { mimeType: "image/png", width: 1, height: 1 },
        },
      });
    }),
  ).pipe(Effect.provide(layerTest.pipe(Layer.provideMerge(McpProviderSessions.layer)))),
);

it.effect("refuses preview tools to a client outside a thread before they run", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const readOnly = {
      ...invocation,
      thread: undefined,
      requestNamespace: "client:session-1",
      client: { sessionId: "session-1", label: "Claude Code", access: "read-only" as const },
    };
    const click = yield* server
      .callTool({ name: "preview_act", arguments: { action: "click", locator: "text=Send" } })
      .pipe(
        Effect.flip,
        Effect.provideService(McpInvocationContext.McpInvocationContext, readOnly),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(click.message).toContain("Tool 'preview_act' not found");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("advertises the compact input schema for every registered tool", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const tools: Record<string, Tool.Any> = PreviewToolkit.tools;

    expect(server.tools.length).toBe(Object.keys(tools).length);
    for (const { tool } of server.tools) {
      expect(tool.inputSchema, tool.name).toEqual(advertisedJsonSchema(tools[tool.name]!));
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("checks each preview_act action against that action's own input", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const inputs = yield* serveSnapshots("mcp-act-client", {});

      const missingKey = yield* callTool("preview_act", { action: "press" });
      expect(missingKey.isError).toBe(true);
      expect(inputs).toEqual([]);

      const click = yield* callTool("preview_act", {
        action: "click",
        locator: "text=Send",
        key: "Enter",
      });
      expect(click.isError).toBe(false);
      expect(inputs[0]).toEqual({ locator: "text=Send" });

      yield* callTool("preview_act", { action: "type", selector: "#name", text: "Ada" });
      expect(inputs.at(-2)).toEqual({ selector: "#name", text: "Ada" });
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("decodes null optional arguments the way it decodes omitted ones", () => {
  const calls: Array<unknown> = [];
  return Effect.gen(function* () {
    const thread = { threadId: "thread-null-arguments" };
    yield* callTool("t3_thread_read", thread);
    yield* callTool("t3_thread_read", { ...thread, afterPosition: null, view: null });
    yield* callTool("delegate_task", { task: "Inspect", target: {} });
    yield* callTool("delegate_task", { task: "Inspect", title: null, target: { model: null } });
    yield* callTool("t3_project_update", { projectId: "project-1", projectIcon: null });

    expect(calls).toHaveLength(5);
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[3]).toEqual(calls[2]);
    expect(calls[4]).toStrictEqual({ projectId: "project-1", projectIcon: null });
  }).pipe(Effect.provide(layerRecordingTools(calls)));
});

it.effect("decodes a JSON-stringified delegate target as the same object", () => {
  const calls: Array<unknown> = [];
  return Effect.gen(function* () {
    const task = "Inspect";
    const target = {
      providerInstanceId: "codex",
      model: "gpt-6.2-sol",
      options: { reasoningEffort: "medium" },
    };
    yield* callTool("delegate_task", { task, target });
    yield* callTool("delegate_task", { task, target: JSON.stringify(target) });

    for (const invalidTarget of ["{model:", '{"model":42}']) {
      const error = yield* Effect.flip(callTool("delegate_task", { task, target: invalidTarget }));
      expect(error).toBeInstanceOf(McpSchema.InvalidParams);
    }
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      task,
      target: {
        ...target,
        options: [{ id: "reasoningEffort", value: "medium" }],
      },
    });
    expect(calls[1]).toEqual(calls[0]);
  }).pipe(Effect.provide(layerRecordingTools(calls)));
});

it.effect("rejects arguments a tool does not declare instead of dropping them", () => {
  const calls: Array<unknown> = [];
  return Effect.gen(function* () {
    const launch = yield* Effect.flip(
      callTool("t3_thread_launch", { title: "Repro", scratch: true, prompt: "say hi" }),
    );
    const wait = yield* Effect.flip(
      callTool("t3_thread_wait", { threadId: "thread-excess-arguments", timeout: 5_000 }),
    );

    expect(calls).toEqual([]);
    expect(launch.message).toContain('Unknown argument "prompt"');
    expect(wait.message).toContain('Unknown argument "timeout"');
  }).pipe(Effect.provide(layerRecordingTools(calls)));
});

it.effect(
  "clamps t3_thread_read page sizes above their maximum instead of rejecting the call",
  () => {
    const calls: Array<unknown> = [];
    return Effect.gen(function* () {
      const thread = { threadId: "thread-clamped-arguments" };
      // Codex never shows the model these bounds, so an over-large page must still read.
      yield* callTool("t3_thread_read", {
        ...thread,
        limit: 150,
        runLimit: 80,
        maxCharsPerItem: 60_000,
      });
      yield* callTool("t3_thread_read", {
        ...thread,
        limit: 100,
        runLimit: 50,
        maxCharsPerItem: 20_000,
      });
      yield* callTool("t3_thread_read", { ...thread, limit: 7, runLimit: 1, maxCharsPerItem: 1 });

      expect(calls).toEqual([
        { ...thread, limit: 100, runLimit: 50, maxCharsPerItem: 20_000 },
        { ...thread, limit: 100, runLimit: 50, maxCharsPerItem: 20_000 },
        { ...thread, limit: 7, runLimit: 1, maxCharsPerItem: 1 },
      ]);
    }).pipe(Effect.provide(layerRecordingTools(calls)));
  },
);

it.effect("bounds large ARIA trees without dropping every server locator", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const accessibilityTree = Array.from(
        { length: 2_000 },
        (_, index) => `- button "删除 ${index}" [ref=t3-snapshot-e${index}]`,
      ).join("\n");
      const visibleText = Array.from({ length: 700 }, (_, index) => `Row ${index} value`).join(
        "\n",
      );
      yield* serveSnapshots("mcp-large-server-refs", {
        ...snapshotResult,
        visibleText,
        accessibilityTree,
      });
      const result = yield* callSnapshot({ includeImage: false });
      expect(result.isError).toBe(false);
      const metadata = result.structuredContent as {
        accessibilityTree: string;
        visibleText: string;
      };
      expect(metadata.visibleText.slice(0, 1_000)).toBe(visibleText.slice(0, 1_000));
      expect(metadata.accessibilityTree).toContain("[ref=t3-snapshot-e0]");
      expect(metadata.accessibilityTree.length).toBeLessThan(accessibilityTree.length);
      const body = result.content[1];
      expect(Buffer.byteLength(body?.type === "text" ? body.text : "", "utf8")).toBeLessThanOrEqual(
        McpHttpServer.MAX_SNAPSHOT_TEXT_BYTES,
      );
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("keeps the snapshot text under the agent's output ceiling", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const pageText = "/Users/theo/Code/project\nClaude, Codex · 79 threads\n".repeat(600);
      const oversized = {
        ...snapshotResult,
        visibleText: pageText,
        accessibilityTree: { nodes: Array.from({ length: 2_000 }, (_, i) => ({ nodeId: `${i}` })) },
        consoleEntries: Array.from({ length: 100 }, (_, i) => ({
          level: "log",
          text: `entry ${i}`,
          timestamp: "t",
        })),
      };
      yield* serveSnapshots("mcp-bounded-client", oversized);

      const snapshot = yield* callSnapshot({ includeImage: false });

      expect(snapshot.isError).toBe(false);
      const [identity, text, notice] = snapshot.content;
      expect(identity?.type === "text" ? decodeJsonText(identity.text) : null).toEqual({
        url: oversized.url,
      });
      expect(text?.type).toBe("text");
      const body = text?.type === "text" ? text.text : "";
      expect(Buffer.byteLength(body, "utf8")).toBeLessThanOrEqual(
        McpHttpServer.MAX_SNAPSHOT_TEXT_BYTES,
      );
      const parsed = decodeJsonText(body) as {
        readonly accessibilityTree?: unknown;
        readonly visibleText: string;
        readonly consoleEntries: ReadonlyArray<{ readonly text: string }>;
      };
      expect(parsed.accessibilityTree).toBeUndefined();
      expect(parsed.visibleText.length).toBeLessThanOrEqual(8_001);
      expect(parsed.consoleEntries).toHaveLength(40);
      expect(parsed.consoleEntries[0]?.text).toBe("entry 60");
      expect(notice?.type === "text" ? notice.text : "").toContain("accessibilityTree");
      expect(notice?.type === "text" ? notice.text : "").toContain("60 older console entries");
      expect(snapshot.structuredContent).toEqual({
        ...parsed,
        omitted: expect.arrayContaining(["60 older console entries"]),
      });
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect(
  "a tool asks a sessionless client for approval and reads the answer on the next call",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const registryContext = yield* Layer.build(layerSessionRegistry);
        const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
        const issued = yield* registry.issue({
          threadId: ThreadId.make("thread-provider"),
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          capabilities: new Set(["orchestration"]),
        });
        const token = issued.config.authorizationHeader.slice("Bearer ".length);
        const AskToolkit = Toolkit.make(
          Tool.make("ask", {
            description: "Asks for approval.",
            success: Schema.Struct({ answer: Schema.String }),
          }),
        );
        let runs = 0;
        const layerServer = McpHttpServer.layerMcpTransport(
          McpHttpServer.toolkitRegistration(
            AskToolkit,
            McpToolAccess.toLayer(AskToolkit, {
              ask: McpToolAccess.reads(() =>
                Effect.sync(() => runs++).pipe(
                  Effect.andThen(
                    McpClientInput.askApproval({
                      key: "go",
                      state: "state-1",
                      message: "Run it?",
                    }),
                  ),
                  Effect.map((answer) => ({ answer })),
                ),
              ),
            }),
          ),
        ).pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(Layer.succeedContext(registryContext)),
        );
        yield* HttpRouter.serve(layerServer, {
          disableListenLog: true,
          disableLogger: true,
        }).pipe(Layer.build);
        const httpClient = (yield* HttpClient.HttpClient).pipe(
          HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
        );
        const call = (clientCapabilities: object, continuation: object = {}) =>
          httpClient
            .post("/mcp", {
              headers: {
                accept: "application/json, text/event-stream",
                "mcp-method": "tools/call",
                "mcp-name": "ask",
                "mcp-protocol-version": "2026-07-28",
              },
              body: HttpBody.text(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "tools/call",
                  params: {
                    name: "ask",
                    arguments: {},
                    ...continuation,
                    _meta: {
                      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                      "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
                      "io.modelcontextprotocol/clientInfo": { name: "mcp-test", version: "1.0.0" },
                    },
                  },
                }),
                "application/json",
              ),
            })
            .pipe(
              Effect.flatMap((response) => response.json),
              Effect.map((body) => (body as { readonly result: Record<string, unknown> }).result),
            );
        const canAsk = { elicitation: { form: {} } };

        const asked = yield* call(canAsk);
        expect(asked).toMatchObject({
          resultType: "input_required",
          requestState: "state-1",
          inputRequests: {
            go: {
              method: "elicitation/create",
              params: {
                mode: "form",
                message: "Run it?",
                requestedSchema: { type: "object", properties: {} },
              },
            },
          },
        });
        const answer = (action: string, requestState: string) =>
          call(canAsk, { inputResponses: { go: { action } }, requestState });
        expect(yield* answer("accept", "state-1")).toMatchObject({
          structuredContent: { answer: "accepted" },
        });
        expect(yield* answer("decline", "state-1")).toMatchObject({
          structuredContent: { answer: "declined" },
        });
        // An answer given for another state is not an answer to this question.
        expect(yield* answer("accept", "state-0")).toMatchObject({ resultType: "input_required" });
        expect(yield* call({})).toMatchObject({ structuredContent: { answer: "unavailable" } });
        // A client that takes only URL requests cannot show this one.
        expect(yield* call({ elicitation: { url: {} } })).toMatchObject({
          structuredContent: { answer: "unavailable" },
        });
        expect(runs).toBe(6);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("answers 2026-07-28 discovery and keeps 2025-06-18 as the initialize fallback", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const registryContext = yield* Layer.build(layerSessionRegistry);
      const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
      const issued = yield* registry.issue({
        threadId: ThreadId.make("thread-provider"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["orchestration"]),
      });
      const token = issued.config.authorizationHeader.slice("Bearer ".length);
      const ProbeToolkit = Toolkit.make(
        Tool.make("probe", {
          description: "Reports success.",
          success: Schema.Struct({ ok: Schema.Boolean }),
        }),
      );
      const layerServer = McpHttpServer.layerMcpTransport(
        McpHttpServer.toolkitRegistration(
          ProbeToolkit,
          McpToolAccess.toLayer(ProbeToolkit, {
            probe: McpToolAccess.reads(() => Effect.succeed({ ok: true })),
          }),
        ),
      ).pipe(
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(Layer.succeedContext(registryContext)),
      );
      yield* HttpRouter.serve(layerServer, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(Layer.build);
      const httpClient = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
      );

      const discoverResponse = yield* httpClient.post("/mcp", {
        headers: {
          accept: "application/json, text/event-stream",
          "mcp-method": "server/discover",
          "mcp-protocol-version": "2026-07-28",
        },
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"mcp-test","version":"1.0.0"}}}}`,
          "application/json",
        ),
      });
      expect(discoverResponse.status).toBe(200);
      const discovered = (yield* discoverResponse.json) as {
        result: { supportedVersions: ReadonlyArray<string> };
      };
      expect(discovered.result.supportedVersions).toEqual(
        expect.arrayContaining(["2026-07-28", "2025-06-18"]),
      );

      const toolsResponse = yield* httpClient.post("/mcp", {
        headers: {
          accept: "application/json, text/event-stream",
          "mcp-method": "tools/list",
          "mcp-protocol-version": "2026-07-28",
        },
        body: HttpBody.text(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/list",
            params: {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/clientInfo": { name: "mcp-test", version: "1.0.0" },
              },
            },
          }),
          "application/json",
        ),
      });
      expect(toolsResponse.status).toBe(200);
      const tools = (yield* toolsResponse.json) as {
        error?: unknown;
        result: { tools: ReadonlyArray<{ name: string }> };
      };
      expect(tools.error).toBeUndefined();
      expect(tools.result.tools).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "probe" })]),
      );

      // The Go MCP SDK sends this without request metadata, though 2026-07-28 does not define it.
      const rootsChanged = (
        client: HttpClient.HttpClient,
        message: object = {},
        headers: Record<string, string> = {},
      ) =>
        client.post("/mcp", {
          headers: {
            accept: "application/json, text/event-stream",
            "mcp-method": "notifications/roots/list_changed",
            "mcp-protocol-version": "2026-07-28",
            ...headers,
          },
          body: HttpBody.text(
            JSON.stringify({
              jsonrpc: "2.0",
              method: "notifications/roots/list_changed",
              params: {},
              ...message,
            }),
            "application/json",
          ),
        });
      const acknowledged = yield* rootsChanged(httpClient);
      expect(acknowledged.status).toBe(202);
      expect(yield* acknowledged.text).toBe("");
      expect((yield* rootsChanged(yield* HttpClient.HttpClient)).status).toBe(401);
      expect((yield* rootsChanged(httpClient, { id: 7 })).status).toBe(400);
      expect((yield* rootsChanged(httpClient, {}, { origin: "https://example.com" })).status).toBe(
        403,
      );

      const initializeResponse = yield* httpClient.post("/mcp", {
        headers: { accept: "application/json, text/event-stream" },
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":2,"method":"initialize","params":{"protocolVersion":"2099-01-01","capabilities":{},"clientInfo":{"name":"mcp-test","version":"1.0.0"}}}`,
          "application/json",
        ),
      });
      expect(initializeResponse.status).toBe(200);
      const initialized = (yield* initializeResponse.json) as {
        result: { protocolVersion: string };
      };
      expect(initialized.result.protocolVersion).toBe("2025-06-18");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("admits provider and OAuth client credentials and points only clients at OAuth", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const registryContext = yield* Layer.build(layerSessionRegistry);
      const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
      const providerIssued = yield* registry.issue({
        threadId: ThreadId.make("thread-provider"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["orchestration"]),
      });
      const providerToken = providerIssued.config.authorizationHeader.slice("Bearer ".length);
      const clientToken = "client-payload.client-signature";
      const clientScope: McpInvocationContext.McpInvocationScope = {
        environmentId,
        requestNamespace: "client:session-1",
        thread: undefined,
        client: { sessionId: "session-1", label: "Claude Code", access: "auto" },
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };
      const seen: Array<McpInvocationContext.McpInvocationScope> = [];
      const ProbeToolkit = Toolkit.make(
        Tool.make("probe", {
          description: "Reports the caller.",
          success: Schema.Struct({ ok: Schema.Boolean }),
          failure: OrchestratorMcpFailure,
          failureMode: "return",
          dependencies: [McpInvocationContext.McpInvocationContext],
        }),
      );
      const serverLayer = McpHttpServer.layerMcpTransport(
        McpHttpServer.toolkitRegistration(
          ProbeToolkit,
          McpToolAccess.toLayer(ProbeToolkit, {
            probe: McpToolAccess.reads(() =>
              McpInvocationContext.McpInvocationContext.pipe(
                Effect.tap((scope) => Effect.sync(() => seen.push(scope))),
                Effect.as({ ok: true }),
              ),
            ),
          }),
        ),
      ).pipe(
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(Layer.succeedContext(registryContext)),
        Layer.provide(
          Layer.succeed(McpHttpServer.McpClientAuthenticator, {
            authenticate: (request) =>
              Effect.succeed(
                request.headers.authorization === `Bearer ${clientToken}` ? clientScope : undefined,
              ),
          }),
        ),
        Layer.provide(ServerHttp.layerBrowserApiCors),
        Layer.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-origin-test-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
      );
      const traced = recordSpans();
      yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
        Effect.withTracer(traced.tracer),
      );
      const httpClient = yield* HttpClient.HttpClient;
      const call = (token: string | undefined) =>
        Effect.gen(function* () {
          const headers = {
            accept: "application/json, text/event-stream",
            ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
          };
          const initialize = yield* httpClient.post("/mcp", {
            headers,
            body: HttpBody.text(
              `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
              "application/json",
            ),
          });
          if (initialize.status !== 200) return initialize;
          return yield* httpClient.post("/mcp", {
            headers: {
              ...headers,
              "mcp-session-id": initialize.headers["mcp-session-id"]!,
              "mcp-protocol-version": "2025-06-18",
            },
            body: HttpBody.text(
              `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"probe","arguments":{}}}`,
              "application/json",
            ),
          });
        });

      expect((yield* call(providerToken)).status).toBe(200);
      // The tool gets its own span, without its arguments, which starts once authentication has ended.
      const toolSpan = traced.spans.find((span) => span.name === "mcp.tool.probe");
      expect(Object.fromEntries(toolSpan?.attributes ?? [])).toEqual({
        "rpc.system": "mcp",
        "rpc.method": "tools/call",
        "mcp.tool.name": "probe",
      });
      const authSpan = traced.spans.find(
        (span) =>
          span.name === "McpHttpServer.authenticateRequest" && span.traceId === toolSpan?.traceId,
      );
      expect(authSpan).toBeDefined();
      expect(traced.order.slice(0, traced.order.indexOf(`start ${toolSpan?.spanId}`))).toContain(
        `end ${authSpan?.spanId}`,
      );
      expect((yield* call(clientToken)).status).toBe(200);
      expect(seen.map((scope) => scope.requestNamespace)).toEqual([
        providerIssued.config.providerSessionId,
        "client:session-1",
      ]);

      const missing = yield* call(undefined);
      expect(missing.status).toBe(401);
      expect(missing.headers["www-authenticate"]).toMatch(
        /^Bearer resource_metadata="http:\/\/[^"]+\/\.well-known\/oauth-protected-resource\/mcp"$/,
      );

      const expiredClient = yield* call("stale-payload.stale-signature");
      expect(expiredClient.headers["www-authenticate"]).toContain("resource_metadata=");
      expect(expiredClient.headers["www-authenticate"]).toContain('error="invalid_token"');

      const spansBeforeRejection = traced.spans.length;
      const deadProvider = yield* call("deadProviderToken");
      expect(deadProvider.status).toBe(401);
      expect(deadProvider.headers["www-authenticate"]).toBe('Bearer error="invalid_token"');
      // A rejected credential is recorded on the auth span, and nothing is handled.
      const rejectedSpans = traced.spans.slice(spansBeforeRejection);
      expect(
        rejectedSpans
          .filter((span) => span.name === "McpHttpServer.authenticateRequest")
          .map((span) => span.events.map(([name]) => name)),
      ).toEqual([[expect.stringContaining("unknown_or_expired_token")]]);
      expect(
        rejectedSpans.filter(
          (span) => span.name.startsWith("mcp.tool.") || span.name.startsWith("McpServer."),
        ),
      ).toEqual([]);

      // A present, disallowed Origin is refused with 403 before credentials or CORS answer.
      const foreignOrigin = (method: "POST" | "OPTIONS", token: string | undefined) =>
        httpClient.execute(
          HttpClientRequest.make(method)("/mcp", {
            headers: {
              origin: "https://untrusted.invalid",
              accept: "application/json, text/event-stream",
              "access-control-request-method": "POST",
              ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
            },
            ...(method === "POST"
              ? {
                  body: HttpBody.text(
                    `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
                    "application/json",
                  ),
                }
              : {}),
          }),
        );
      expect((yield* foreignOrigin("POST", providerToken)).status).toBe(403);
      expect((yield* foreignOrigin("POST", undefined)).status).toBe(403);
      expect((yield* foreignOrigin("OPTIONS", undefined)).status).toBe(403);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("accepts case-insensitive MCP bearer schemes and diagnoses rejected credentials", () => {
  const messages: Array<unknown> = [];
  const logger = Logger.make(({ message }) => messages.push(message));
  const layerAuth = Layer.mergeAll(EnvironmentAuth.layer, McpSessionRegistry.layer).pipe(
    Layer.provideMerge(layerEnvironment),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provideMerge(ManagedPolicy.layerTest()),
    Layer.provideMerge(ServerEnvironment.layerIdentity),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-auth-header-test-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return Effect.scoped(
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
      });
      const providerToken = issued.config.authorizationHeader.slice("Bearer ".length);
      const oauth = yield* auth.issueMcpClientSession({
        label: "MCP header test",
        access: "read-only",
        peerLink: false,
        client: { deviceType: "bot" },
      });
      yield* HttpRouter.serve(
        McpHttpServer.layerMcpTransport(Layer.empty).pipe(
          Layer.provide(McpOAuth.layerMcpClientAuthenticator),
          Layer.provide(ServerSettings.layerTest()),
        ),
        { disableListenLog: true, disableLogger: true },
      ).pipe(Layer.build);
      const httpClient = yield* HttpClient.HttpClient;
      const initialize = (authorization?: string) =>
        httpClient.post("/mcp", {
          headers: {
            accept: "application/json, text/event-stream",
            ...(authorization === undefined ? {} : { authorization }),
          },
          body: HttpBody.text(
            `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"mcp-header-test","version":"1.0.0"}}}`,
            "application/json",
          ),
        });

      for (const scheme of ["Bearer", "bearer", "bEaReR"]) {
        for (const [kind, token] of [
          ["provider", providerToken],
          ["OAuth", oauth.token],
        ]) {
          const response = yield* initialize(`${scheme} ${token}`);
          expect.soft(response.status, `${kind} ${scheme}`).toBe(200);
        }
      }
      messages.length = 0;
      for (const [authorization, reason] of [
        [undefined, "missing_authorization_header"],
        [`Basic ${providerToken}`, "unsupported_scheme"],
        ["Bearer", "missing_bearer_token"],
        ["bEaReR ", "missing_bearer_token"],
        [`bearer ${providerToken.toUpperCase()}`, "unknown_or_expired_token"],
        [`bEaReR ${oauth.token.toUpperCase()}`, "unknown_or_expired_token"],
      ] as const) {
        const response = yield* initialize(authorization);
        expect(response.status).toBe(401);
        expect
          .soft(messages.at(-1))
          .toEqual(["rejected MCP request with an unusable credential", { reason }]);
        const body = yield* response.text;
        expect(body).not.toContain(providerToken);
        expect(body).not.toContain(oauth.token);
        expect(JSON.stringify(response.headers)).not.toContain(providerToken);
        expect(JSON.stringify(response.headers)).not.toContain(oauth.token);
      }
      yield* registry.revokeThread(threadId);
      yield* auth.revokeSession(oauth.sessionId);
      for (const token of [providerToken, oauth.token]) {
        expect((yield* initialize(`bearer ${token}`)).status).toBe(401);
      }
      expect(JSON.stringify(messages)).not.toContain(providerToken);
      expect(JSON.stringify(messages)).not.toContain(oauth.token);
      expect(JSON.stringify(messages)).not.toContain(providerToken.toUpperCase());
      expect(JSON.stringify(messages)).not.toContain(oauth.token.toUpperCase());
    }),
  ).pipe(
    Effect.provide(
      layerAuth.pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provideMerge(Logger.layer([logger], { mergeWithExisting: false })),
      ),
    ),
  );
});

it.effect("gives outside clients an upload URL on the origin their request reached", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const token = "outsideClientToken";
      const scope: McpInvocationContext.McpInvocationScope = {
        environmentId,
        requestNamespace: `client:${token}`,
        thread: undefined,
        client: { sessionId: token, label: "Hosted agent", access: "full-access" },
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };
      const serverLayer = McpHttpServer.layerMcpTransport(
        McpHttpServer.layerAttachmentToolkit,
      ).pipe(
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
        Layer.provide(layerSessionRegistry),
        // Signs in the way an OAuth client such as a hosted ChatGPT app does.
        Layer.provide(
          Layer.succeed(McpHttpServer.McpClientAuthenticator)({
            authenticate: (request) =>
              Effect.succeed(
                request.headers.authorization === `Bearer ${token}` ? scope : undefined,
              ),
          }),
        ),
        Layer.provide(
          AssetSigner.layer.pipe(
            Layer.provideMerge(ServerSecretStore.layer),
            Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-upload-" })),
            Layer.provideMerge(DocumentText.layer),
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );
      yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const httpClient = yield* HttpClient.HttpClient;
      const prepareUpload = (proxyHeaders: Record<string, string>) =>
        Effect.gen(function* () {
          const headers = {
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
            ...proxyHeaders,
          };
          const initialize = yield* httpClient.post("/mcp", {
            headers,
            body: HttpBody.text(
              `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
              "application/json",
            ),
          });
          const response = yield* httpClient.post("/mcp", {
            headers: {
              ...headers,
              "mcp-session-id": initialize.headers["mcp-session-id"]!,
              "mcp-protocol-version": "2025-06-18",
            },
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: {
                  name: "t3_attachment_prepare_upload",
                  arguments: {
                    upload: {
                      type: "image",
                      name: "shot.png",
                      mimeType: "image/png",
                      sizeBytes: 6,
                    },
                  },
                },
              }),
              "application/json",
            ),
          });
          const body = (yield* response.json) as {
            result: { structuredContent: { uploadUrl: string } };
          };
          return body.result.structuredContent;
        });

      const direct = yield* prepareUpload({});
      const { address } = yield* HttpServer.HttpServer;
      if (!NetAddress.isInetAddress(address)) throw new Error("Expected a TCP test server");
      expect(new URL(direct.uploadUrl).origin).toBe(`http://127.0.0.1:${address.port}`);

      const proxied = yield* prepareUpload({ "x-forwarded-proto": "https" });
      expect(new URL(proxied.uploadUrl).protocol).toBe("https:");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("offers agent feedback tools only while the setting is on, to every client", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const registryContext = yield* Layer.build(layerSessionRegistry);
      const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
      const agentIssued = yield* registry.issue({
        threadId: ThreadId.make("thread-feedback"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["orchestration"]),
      });
      const agentToken = agentIssued.config.authorizationHeader.slice("Bearer ".length);
      // Any OAuth client can register under the label `t3 feedback` signs in with.
      const cliScope: McpInvocationContext.McpInvocationScope = {
        environmentId,
        requestNamespace: "cliToken",
        thread: undefined,
        client: { sessionId: "cli", label: FEEDBACK_CLI_CLIENT_LABEL, access: "full-access" },
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };
      const settingsContext = yield* Layer.build(ServerSettings.layerTest());
      const settings = Context.get(settingsContext, ServerSettings.ServerSettingsService);
      const serverLayer = McpHttpServer.layerMcpTransport(
        Layer.mergeAll(
          McpHttpServer.toolkitRegistration(FeedbackToolkit, FeedbackHandlers.layer),
          McpHttpServer.layerToolSearch,
        ),
      ).pipe(
        Layer.provide(Layer.succeedContext(settingsContext)),
        Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
        Layer.provide(
          Layer.succeed(
            Feedback.FeedbackService,
            Feedback.FeedbackService.of({
              submit: () => Effect.die("unused feedback"),
            }),
          ),
        ),
        Layer.provide(Layer.succeedContext(registryContext)),
        Layer.provide(
          Layer.succeed(McpHttpServer.McpClientAuthenticator)({
            authenticate: (request) =>
              Effect.succeed(
                request.headers.authorization === "Bearer cliToken" ? cliScope : undefined,
              ),
          }),
        ),
      );
      yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const httpClient = yield* HttpClient.HttpClient;
      const rpc = (token: string, method: string, params: object) =>
        Effect.gen(function* () {
          const headers = {
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
          };
          const initialize = yield* httpClient.post("/mcp", {
            headers,
            body: HttpBody.text(
              `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
              "application/json",
            ),
          });
          const response = yield* httpClient.post("/mcp", {
            headers: {
              ...headers,
              "mcp-session-id": initialize.headers["mcp-session-id"]!,
              "mcp-protocol-version": "2025-06-18",
            },
            body: HttpBody.text(
              JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
              "application/json",
            ),
          });
          // tool_search answers as a stream, its result after the list_changed notice.
          const text = yield* response.text;
          const messages = text.startsWith("data:")
            ? text
                .split("\n")
                .filter((line) => line.startsWith("data:"))
                .map((line) => JSON.parse(line.slice(5)) as { readonly id?: number })
            : [JSON.parse(text) as { readonly id?: number }];
          return messages.find((message) => message.id === 2) as {
            readonly result?: {
              readonly tools?: ReadonlyArray<{ readonly name: string }>;
              readonly structuredContent?: { readonly tools?: ReadonlyArray<{ name: string }> };
              readonly content?: ReadonlyArray<{ readonly text: string }>;
            };
            readonly error?: unknown;
          };
        });
      const listed = (token: string) =>
        rpc(token, "tools/list", {}).pipe(
          Effect.map((body) => body.result?.tools?.map((tool) => tool.name)),
        );
      // Only provider sessions can search.
      const found = rpc(agentToken, "tools/call", {
        name: "tool_search",
        arguments: { query: "t3_feedback feedback report" },
      }).pipe(
        Effect.map((body) => body.result?.structuredContent?.tools?.map((tool) => tool.name)),
      );
      const report = (token: string) =>
        rpc(token, "tools/call", {
          name: "t3_feedback",
          arguments: { kind: "bug", subject: "", expected: "a", actual: "b", workaround: "" },
        });

      const expectHidden = Effect.gen(function* () {
        expect(yield* found).toEqual([]);
        for (const token of [agentToken, "cliToken"]) {
          expect(yield* listed(token)).toEqual([]);
          // `t3 feedback` turns exactly this answer into the feedback-off message.
          expect(yield* report(token)).toMatchObject({
            error: { code: -32602, message: "Tool 't3_feedback' not found" },
          });
        }
      });

      expect((yield* settings.getSettings).agentFeedback.mode).toBe("off");
      yield* expectHidden;

      yield* settings.updateSettings({ agentFeedback: { mode: "on-request" } });
      expect(yield* found).toEqual(expect.arrayContaining(["t3_feedback"]));
      for (const token of [agentToken, "cliToken"]) {
        expect(yield* listed(token)).toEqual(["t3_feedback"]);
      }

      yield* settings.updateSettings({ agentFeedback: { mode: "off" } });
      yield* expectHidden;
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "lists watch tools only to threads that are not delegated children, and forge tools only where the project has a forge",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const registryContext = yield* Layer.build(layerSessionRegistry);
        const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
        const supportContext = yield* Layer.build(
          makeLayerPullRequestsSupport("t3-mcp-pr-list-", (projectId) =>
            Effect.succeed(projectId !== "project-noForgeToken"),
          ),
        );
        const eventSink = Context.get(supportContext, EventSink.EventSinkV2);
        const issueFor = (name: string, subagent: boolean) =>
          Effect.gen(function* () {
            const tid = ThreadId.make(`thread-${name}`);
            yield* seedThread(eventSink, tid, ProjectId.make(`project-${name}`));
            const issued = yield* registry.issue({
              threadId: tid,
              providerInstanceId: ProviderInstanceId.make("codex"),
              capabilities: new Set(["pull-requests"]),
              subagent,
            });
            return issued.config.authorizationHeader.slice("Bearer ".length);
          });
        const parentToken = yield* issueFor("parentToken", false);
        const childToken = yield* issueFor("childToken", true);
        const noForgeToken = yield* issueFor("noForgeToken", false);
        const serverLayer = McpHttpServer.layerMcpTransport(
          McpHttpServer.layerPullRequestsToolkit,
        ).pipe(
          Layer.provide(Layer.succeedContext(registryContext)),
          Layer.provide(Layer.succeedContext(supportContext)),
        );
        yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );
        const httpClient = yield* HttpClient.HttpClient;
        const listedTools = (token: string) =>
          Effect.gen(function* () {
            const headers = {
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${token}`,
            };
            const initialize = yield* httpClient.post("/mcp", {
              headers,
              body: HttpBody.text(
                `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
                "application/json",
              ),
            });
            const listed = yield* httpClient.post("/mcp", {
              headers: {
                ...headers,
                "mcp-session-id": initialize.headers["mcp-session-id"]!,
                "mcp-protocol-version": "2025-06-18",
              },
              body: HttpBody.text(
                `{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}`,
                "application/json",
              ),
            });
            const body = (yield* listed.json) as {
              readonly result: { readonly tools: ReadonlyArray<{ readonly name: string }> };
            };
            return body.result.tools.map((tool) => tool.name);
          });

        const parentTools = yield* listedTools(parentToken);
        const childTools = yield* listedTools(childToken);
        expect(parentTools).toEqual(
          expect.arrayContaining([
            "link_pull_request",
            "watch_pull_request",
            "unwatch_pull_request",
          ]),
        );
        expect(childTools).toContain("link_pull_request");
        expect(childTools).not.toContain("watch_pull_request");
        expect(childTools).not.toContain("unwatch_pull_request");
        expect(parentTools).toEqual(
          expect.arrayContaining([
            "pull_request_read",
            "pull_request_review",
            "pull_request_merge",
            "ci_logs",
            "ci_rerun",
          ]),
        );
        const noForgeTools = yield* listedTools(noForgeToken);
        expect(noForgeTools).toEqual(
          expect.arrayContaining(["link_pull_request", "watch_pull_request"]),
        );
        expect(
          noForgeTools.filter((name) => name.startsWith("pull_request_") || name.startsWith("ci_")),
        ).toEqual([]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

// Claude retries an MCP request after 5 seconds and gives up on the server after 30.
it.effect("waits on a thread's unanswered forge lookup once, not once per MCP request", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const lookupStarted = yield* Deferred.make<void>();
      const firstAnswer = yield* Deferred.make<boolean>();
      let lookups = 0;
      let duringLookup: Effect.Effect<unknown> = Effect.void;
      const registryContext = yield* Layer.build(layerSessionRegistry);
      const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
      // A `gh auth token` stuck on the secret service never hands back an answer in time.
      const supportContext = yield* Layer.build(
        makeLayerPullRequestsSupport("t3-mcp-pr-hung-", () =>
          Effect.suspend(() => {
            lookups += 1;
            return lookups === 1
              ? Deferred.succeed(lookupStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(firstAnswer)),
                )
              : duringLookup.pipe(Effect.as(false));
          }),
        ),
      );
      const eventSink = Context.get(supportContext, EventSink.EventSinkV2);
      const hungThreadId = ThreadId.make("thread-hungForge");
      yield* seedThread(eventSink, hungThreadId, ProjectId.make("project-1"));
      const issued = yield* registry.issue({
        threadId: hungThreadId,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        capabilities: new Set(["pull-requests", "knowledge"]),
        subagent: false,
      });
      const token = issued.config.authorizationHeader.slice("Bearer ".length);
      const admittedRuns: Array<RunId | null | undefined> = [];
      const ProbeToolkit = Toolkit.make(
        Tool.make("probe", {
          description: "Reports the caller's run.",
          success: Schema.Struct({ ok: Schema.Boolean }),
          failure: OrchestratorMcpFailure,
          failureMode: "return",
          dependencies: [McpInvocationContext.McpInvocationContext],
        }),
      );
      const serverLayer = McpHttpServer.layerMcpTransport(
        Layer.mergeAll(
          McpHttpServer.layerPullRequestsToolkit,
          McpHttpServer.toolkitRegistration(
            ProbeToolkit,
            McpToolAccess.toLayer(ProbeToolkit, {
              probe: McpToolAccess.reads(() =>
                McpInvocationContext.McpInvocationContext.pipe(
                  Effect.tap(({ activeRunId }) =>
                    Effect.sync(() => admittedRuns.push(activeRunId)),
                  ),
                  Effect.as({ ok: true }),
                ),
              ),
            }),
          ),
        ),
      ).pipe(
        Layer.provide(Layer.succeedContext(registryContext)),
        Layer.provide(Layer.succeedContext(supportContext)),
      );
      yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const httpClient = yield* HttpClient.HttpClient;
      const headers = {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      };
      const initialize = yield* httpClient
        .post("/mcp", {
          headers,
          body: HttpBody.text(
            `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
            "application/json",
          ),
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(lookupStarted);
      yield* TestClock.adjust("1 second");
      const initialized = yield* Fiber.join(initialize);
      expect(initialized.status).toBe(200);
      const rpc = (request: string) =>
        httpClient.post("/mcp", {
          headers: {
            ...headers,
            "mcp-session-id": initialized.headers["mcp-session-id"]!,
            "mcp-protocol-version": "2025-06-18",
          },
          body: HttpBody.text(request, "application/json"),
        });
      const listTools = rpc(`{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}`).pipe(
        Effect.flatMap((response) => response.json),
        Effect.map((body) =>
          (
            body as {
              readonly result: { readonly tools: ReadonlyArray<{ readonly name: string }> };
            }
          ).result.tools.map((tool) => tool.name),
        ),
      );

      // The handshake's next request answers at once, with forge tools listed, while the
      // lookup is still out.
      expect(yield* listTools).toContain("pull_request_read");
      expect(lookups).toBe(1);

      // Once the cached answer expires, a new lookup gets its own wait.
      yield* Deferred.succeed(firstAnswer, true);
      yield* TestClock.adjust("1 millis");
      yield* TestClock.adjust("61 seconds");
      expect(yield* listTools).not.toContain("pull_request_read");
      expect(lookups).toBe(2);

      // A request belongs to the run that sent it, even when that run ends during the lookup.
      const now = yield* DateTime.now;
      const sender = makeRun(hungThreadId, RunId.make("run-sender"), now, { status: "running" });
      const next = makeRun(hungThreadId, RunId.make("run-next"), now, {
        ordinal: 2,
        status: "running",
      });
      yield* eventSink.write({ events: [runEvent("sender", "run.created", sender)] });
      duringLookup = eventSink
        .write({
          events: [
            runEvent("sender-stopped", "run.updated", {
              ...sender,
              status: "interrupted",
              completedAt: now,
            }),
            runEvent("next", "run.created", next),
          ],
        })
        .pipe(Effect.orDie);
      yield* TestClock.adjust("61 seconds");
      yield* rpc(
        `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"probe","arguments":{}}}`,
      ).pipe(Effect.flatMap((response) => response.text));
      expect(lookups).toBe(3);
      expect(admittedRuns).toEqual([sender.id]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "narrows an OAuth client's modes to the T3-Mode-Limit it sends, and never widens them",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const clientToken = "client-payload.client-signature";
        const clientScope: McpInvocationContext.McpInvocationScope = {
          environmentId,
          requestNamespace: "client:linked",
          thread: undefined,
          client: { sessionId: "linked", label: "T3 Code · laptop", access: "auto" },
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        };
        // Starts a thread at the modes the gate hands it, so the outcome is those modes.
        const StartsToolkit = Toolkit.make(
          Tool.make("starts", {
            description: "Reports the modes a started thread would run with.",
            parameters: Schema.Struct({
              runtimeMode: Schema.optional(RuntimeMode),
              interactionMode: Schema.optional(ProviderInteractionMode),
            }),
            success: Schema.Struct({ modes: Schema.String }),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
            dependencies: [
              McpInvocationContext.McpInvocationContext,
              ThreadManagementService.ThreadManagementService,
            ],
          }),
        );
        const serverLayer = McpHttpServer.layerMcpTransport(
          McpHttpServer.toolkitRegistration(
            StartsToolkit,
            McpToolAccess.toLayer(StartsToolkit, {
              starts: McpToolAccess.startsThreads(
                (input) => input,
                (_, modes) =>
                  Effect.succeed({ modes: `${modes.runtimeMode}/${modes.interactionMode}` }),
                "stamped",
              ),
            }),
          ),
        ).pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(layerSessionRegistry),
          Layer.provide(
            Layer.succeed(McpHttpServer.McpClientAuthenticator, {
              authenticate: (request) =>
                Effect.succeed(
                  request.headers.authorization === `Bearer ${clientToken}`
                    ? clientScope
                    : undefined,
                ),
            }),
          ),
        );
        yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );
        const httpClient = yield* HttpClient.HttpClient;
        const decodeOutcome = Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.Struct({
              result: Schema.Struct({
                content: Schema.Array(Schema.Struct({ text: Schema.String })),
              }),
            }),
          ),
        );
        const decodeText = Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.Union([
              Schema.Struct({ modes: Schema.String }),
              Schema.Struct({ code: Schema.String }),
            ]),
          ),
        );
        /** Starts a thread as the client, with `limit` as T3-Mode-Limit; the HTTP status or the outcome. */
        const start = (limit: string | undefined, args: Record<string, string> = {}) =>
          Effect.gen(function* () {
            const headers = {
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${clientToken}`,
              ...(limit === undefined ? {} : { "t3-mode-limit": limit }),
            };
            const initialize = yield* httpClient.post("/mcp", {
              headers,
              body: HttpBody.text(
                `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
                "application/json",
              ),
            });
            if (initialize.status !== 200) return initialize.status;
            const response = yield* httpClient.post("/mcp", {
              headers: {
                ...headers,
                "mcp-session-id": initialize.headers["mcp-session-id"]!,
                "mcp-protocol-version": "2025-06-18",
              },
              body: HttpBody.text(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: 2,
                  method: "tools/call",
                  params: { name: "starts", arguments: args },
                }),
                "application/json",
              ),
            });
            const body = yield* decodeOutcome(yield* response.text);
            const outcome = yield* decodeText(
              body.result.content.map((part) => part.text).join(""),
            );
            return "code" in outcome ? outcome.code : outcome.modes;
          });

        // Approved for auto: without the header the client keeps its ceiling.
        expect(yield* start(undefined)).toBe("auto/default");
        // The header narrows both modes, and asking above it is refused.
        expect(yield* start("approval-required/plan")).toBe("approval-required/plan");
        expect(yield* start("approval-required/plan", { runtimeMode: "auto" })).toBe(
          "runtime_mode_escalation_denied",
        );
        expect(yield* start("auto-accept-edits/plan", { interactionMode: "default" })).toBe(
          "interaction_mode_escalation_denied",
        );
        // A broader header changes nothing: the approved ceiling still holds.
        expect(yield* start("full-access/default")).toBe("auto/default");
        expect(yield* start("full-access/default", { runtimeMode: "full-access" })).toBe(
          "runtime_mode_escalation_denied",
        );
        // A malformed header is refused before anything runs.
        expect(yield* start("auto")).toBe(400);
        expect(yield* start("auto/default/extra")).toBe(400);
        expect(yield* start("root/default")).toBe(400);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

const decodeNoteRevision = Schema.decodeUnknownEffect(Schema.Struct({ revision: Schema.String }));
const decodeNoteContent = Schema.decodeUnknownEffect(Schema.Struct({ content: Schema.String }));

const seedTicketFollowup = Effect.fn("test.seedTicketFollowup")(function* () {
  const events = yield* EventSink.EventSinkV2;
  const store = yield* TicketStore.TicketStore;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const lead = makeThread(ThreadId.make("tickets-lead"), now);
  const leadRun = makeRun(lead.id, RunId.make("lead-run"), now, { status: "running" });
  const leadMessage = makeMessage(lead.id, leadRun.userMessageId, now, {
    runId: leadRun.id,
    role: "user",
    context: { version: 1, records: [], tickets: { autoDispatch: true } },
  });
  const original = NodeId.make("initial-task");
  const child = makeThread(ThreadId.make("tickets-child"), now, {
    projectId: lead.projectId,
    forkedFrom: { type: "node", nodeId: original },
    lineage: {
      rootThreadId: lead.id,
      parentThreadId: lead.id,
      relationshipToParent: "subagent",
      ticket: { ticketId: "T-1", mode: "design" },
    },
  });
  const task: OrchestrationV2Subagent = {
    id: NodeId.make("follow-up-task"),
    threadId: lead.id,
    childThreadId: child.id,
    parentNodeId: NodeId.make("root"),
    runId: leadRun.id,
    origin: "app_owned",
    createdBy: "agent",
    driver: TEST_PROVIDER_DRIVER,
    providerInstanceId: child.providerInstanceId,
    providerThreadId: null,
    nativeTaskRef: null,
    prompt: "Fix the invoice preview",
    title: null,
    model: null,
    status: "running",
    result: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  };
  const childRun = makeRun(child.id, RunId.make("fix-run"), now, {
    status: "running",
    delegatedTaskId: task.id,
  });
  const taskEvent = (status: "running" | "completed") => ({
    type: "subagent.updated" as const,
    id: EventId.make(`ticket-task-${status}`),
    threadId: lead.id,
    occurredAt: now,
    payload: { ...task, status },
  });
  yield* events.write({
    events: [
      threadCreatedEvent("lead", lead),
      runEvent("lead-run", "run.created", leadRun),
      messageUpdatedEvent("lead-message", leadMessage),
      threadCreatedEvent("child", child),
      runEvent("child-run", "run.created", childRun),
      taskEvent("running"),
    ],
  });
  expect(yield* ticketAccess(projections, store, lead.id, lead.providerInstanceId, true)).toBe(
    "tickets",
  );
  expect(
    yield* ticketAccess(projections, store, lead.id, lead.providerInstanceId, false),
  ).toBeUndefined();
  yield* store.start({
    threadId: lead.id,
    projectId: lead.projectId,
    runId: leadRun.id,
    autoDispatch: true,
  });
  // A chat can lose the project while it waits for a reply before drafting its spec.
  const other = ThreadId.make("replacement-lead");
  yield* store.start({
    threadId: other,
    projectId: lead.projectId,
    runId: RunId.make("replacement-run"),
    replaces: lead.id,
    autoDispatch: true,
  });
  expect(
    yield* ticketAccess(projections, store, lead.id, lead.providerInstanceId, false),
  ).toBeUndefined();
  yield* store.start({
    threadId: lead.id,
    projectId: lead.projectId,
    runId: leadRun.id,
    replaces: other,
    autoDispatch: true,
  });
  expect(yield* ticketAccess(projections, store, lead.id, lead.providerInstanceId, false)).toBe(
    "tickets",
  );
  // Building a saved design keeps the Swarm's tools only when that build leads the Swarm.
  const referenceSnapshotId = "00000000-0000-4000-8000-0000000000d1";
  for (const [name, design, access] of [
    ["direct", { mode: "code", referenceSnapshotId }, undefined],
    ["swarm", { mode: "code", referenceSnapshotId, swarm: true }, "tickets"],
  ] as const) {
    yield* events.write({
      events: [runEvent(`lead-${name}`, "run.updated", { ...leadRun, design })],
    });
    expect(yield* ticketAccess(projections, store, lead.id, lead.providerInstanceId, false)).toBe(
      access,
    );
  }
  yield* store.apply(lead.id, {
    type: "spec",
    expectedVersion: 0,
    content: "Private spec",
    tickets: [
      { mode: "design", title: "Invoices", task: "Design invoice", checklist: ["Preview"] },
    ],
  });
  const board = yield* store.apply(lead.id, {
    type: "bind",
    specVersion: 1,
    taskId: original,
    childThreadId: child.id,
    ticketId: "T-1",
  });
  return { board, lead, child, finish: events.write({ events: [taskEvent("completed")] }) };
});

it.effect("lists optional tools to a deferring client only after tool_search loads them", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const registryContext = yield* Layer.build(layerSessionRegistry);
      const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
      const issueFor = (name: string) =>
        registry
          .issue({
            threadId: ThreadId.make(`thread-${name}`),
            providerInstanceId: ProviderInstanceId.make("copilot"),
            capabilities: new Set(["orchestration", "device"]),
          })
          .pipe(Effect.map((issued) => issued.config.authorizationHeader.slice("Bearer ".length)));
      const deferringToken = yield* issueFor("deferringToken");
      const proxyToken = yield* issueFor("proxyToken");
      const otherToken = yield* issueFor("otherToken");
      const threadId = ThreadId.make("linked-vault");
      const shell = McpToolAccessTestkit.liveThreadShell(threadId);
      const { projectId } = shell;
      const designId = ThreadId.make("linked-design");
      const planId = ThreadId.make("linked-plan");
      const fencedId = ThreadId.make("linked-fenced");
      const issueVault = (subagent: boolean, id = threadId) =>
        registry
          .issue({
            threadId: id,
            providerInstanceId: shell.providerInstanceId,
            capabilities: new Set(["knowledge"]),
            subagent,
          })
          .pipe(Effect.map((issued) => issued.config.authorizationHeader.slice("Bearer ".length)));
      const support = yield* Layer.build(
        Layer.merge(KnowledgeVault.layer, TicketStore.layer).pipe(
          Layer.provide(KnowledgeIndex.layer),
          Layer.provideMerge(makeLayerMcpSupport("t3-mcp-proxy-test-")),
        ),
      );
      const fs = Context.get(support, FileSystem.FileSystem);
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "mcp-notes-" }));
      yield* fs.makeDirectory(`${root}/App`);
      yield* fs.writeFileString(`${root}/App/Rules.md`, "Body");
      const settings = Context.get(support, ServerSettings.ServerSettingsService);
      yield* settings.updateSettings({
        knowledgeRootsBase: [],
        projectSettingsBase: { [projectId]: {} },
        knowledgeRoots: [{ id: "vault", path: root, name: "Team" }],
        projectSettingsOverrides: {
          [projectId]: {
            knowledge: {
              budget: 600,
              policy: "balanced",
              mappings: [{ rootId: "vault", folder: "App", writable: true }],
              pins: [],
            },
          },
        },
      });
      const { thread } = McpToolAccessTestkit.idleThreadProjection(shell);
      const designRun = makeRun(designId, RunId.make("design-run"), yield* DateTime.now, {
        status: "running",
        design: { mode: "design" },
      });
      yield* Context.get(support, EventSink.EventSinkV2).write({
        events: [
          threadCreatedEvent("knowledge", thread),
          // The composer has switched back to Code, but the active run is still in Design.
          threadCreatedEvent("design", { ...thread, id: designId, design: { mode: "code" } }),
          runEvent("design-run", "run.created", designRun),
          threadCreatedEvent("plan", { ...thread, id: planId, interactionMode: "plan" }),
          threadCreatedEvent("fenced", {
            ...thread,
            id: fencedId,
            linkOrigin: { sessionId: "peer", label: "Peer", access: "approval-required" },
          }),
        ],
      });
      const noteId = "vault/App/Rules.md";
      const tool = (name: string, description: string) =>
        Tool.make(name, {
          description,
          parameters: Schema.Struct({ url: Schema.optional(Schema.String) }),
          success: Schema.Struct({ ok: Schema.Boolean }),
          failure: OrchestratorMcpFailure,
          failureMode: "return",
        });
      const disabledTool = Tool.make("disabled_secret", {
        description: "Hidden browser tool.",
        success: Schema.Struct({ ok: Schema.Boolean }),
        failure: OrchestratorMcpFailure,
        failureMode: "return",
      }).annotate(McpSchema.EnabledWhen, () => false);
      const oversizedTool = Tool.make("oversized_budget_tool", {
        description: "Budget boundary test tool with a giant schema.",
        parameters: Schema.Struct({
          payload: Schema.String.annotate({ description: "x".repeat(8_500) }),
        }),
        success: Schema.Struct({ ok: Schema.Boolean }),
        failure: OrchestratorMcpFailure,
        failureMode: "return",
      });
      const smallBudgetTool = Tool.make("small_budget_tool", {
        description: "Budget boundary test tool with a small schema.",
        parameters: Schema.Struct({ flag: Schema.optional(Schema.Boolean) }),
        success: Schema.Struct({ ok: Schema.Boolean }),
        failure: OrchestratorMcpFailure,
        failureMode: "return",
      });
      const OptionalToolkit = Toolkit.make(
        tool("delegate_task", "Delegates a task."),
        tool("preview_open", "Opens a browser preview."),
        tool("schedule_task", "Schedules a task."),
        oversizedTool,
        smallBudgetTool,
        disabledTool,
      );
      const reads = McpToolAccess.reads(() => Effect.succeed({ ok: true }));
      const pngBytes = new Uint8Array([
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1,
      ]);
      const layerDevice = Layer.effect(
        DeviceService.DeviceService,
        Effect.map(DeviceService.DeviceService, (real) =>
          DeviceService.DeviceService.of({
            ...real,
            locateSession: () => Effect.succeedNone,
            sessionsForThread: (tid) =>
              Effect.succeed([
                {
                  threadId: tid,
                  hostId: "local",
                  deviceId: DeviceId.make("phone"),
                  platform: "ios",
                  openedAt: "2026-10-23T00:00:00Z",
                },
              ]),
            screenshot: () =>
              Effect.succeed({
                device: {
                  hostId: "local",
                  id: DeviceId.make("phone"),
                  platform: "ios" as const,
                  name: "iPhone",
                  version: "18.0",
                  booted: true,
                  physical: false,
                },
                png: pngBytes,
              }),
          }),
        ),
      ).pipe(Layer.provide(DeviceService.layer.pipe(Layer.provide(NetService.layer))));
      const tickets = yield* seedTicketFollowup().pipe(Effect.provide(support));
      const actions: TicketAction[] = [];
      const threads = Context.get(support, ThreadManagementService.ThreadManagementService);
      const roleServices = yield* Layer.build(
        RoleService.layer.pipe(
          Layer.provideMerge(
            RoleFixtures.setup(undefined, { projectId, threadIds: [threadId, planId, fencedId] }),
          ),
          Layer.provide(RoleFixtures.gatewayLayer),
          Layer.provide(RoleFixtures.layerMemory()),
          Layer.provide(
            DesignFixtures.layerPictures.pipe(Layer.provideMerge(DesignFixtures.layerUnused)),
          ),
          Layer.provide(Layer.succeedContext(support)),
        ),
      );
      const roleStore = Context.get(roleServices, RoleStore);
      const roleService = Context.get(roleServices, RoleService.RoleService);
      const proposedBy: Array<{ origin: string; runId: RunId | null | undefined }> = [];
      const layerRoles = Layer.merge(
        Layer.succeed(RoleStore, roleStore),
        Layer.succeed(RoleService.RoleService, {
          ...roleService,
          propose: (input, origin, runId) => {
            proposedBy.push({ origin, runId });
            return roleService.propose(input, origin, runId);
          },
        }),
      );
      const builder = {
        ...RoleFixtures.draft("builder"),
        name: "Builder",
        permissionMode: "auto" as const,
      };
      const serverLayer = McpHttpServer.layerMcpTransport(
        Layer.mergeAll(
          McpHttpServer.layerTicketsToolkit.pipe(
            Layer.provide(
              Layer.succeed(TicketOrchestrationService, {
                execute: (_, action) => {
                  actions.push(action);
                  const { board } = tickets;
                  return Effect.succeed(
                    action.type === "spec_update"
                      ? {
                          ...board,
                          spec: { version: 2, content: action.content },
                          reconciliation: { fromVersion: 1 },
                        }
                      : board,
                  );
                },
                read: (_, { view }) =>
                  Effect.succeed({ view, specVersion: 1, text: "Saved", offset: 0, total: 5 }),
              }),
            ),
          ),
          McpHttpServer.toolkitRegistration(
            OptionalToolkit,
            McpToolAccess.toLayer(OptionalToolkit, {
              delegate_task: reads,
              preview_open: reads,
              schedule_task: reads,
              oversized_budget_tool: reads,
              small_budget_tool: reads,
              disabled_secret: reads,
            }),
          ),
          McpHttpServer.layerDeviceToolkit,
          McpHttpServer.layerKnowledgeToolkit,
          McpHttpServer.layerRolesToolkit,
          McpHttpServer.layerToolSearch,
        ),
      ).pipe(
        Layer.provide(layerDevice),
        Layer.provide(layerRoles),
        Layer.provide(
          Layer.succeed(ThreadManagementService.ThreadManagementService, {
            ...threads,
            getThreadShell: (id) =>
              id === tickets.child.id || id === tickets.lead.id || id === designId
                ? threads.getThreadShell(id)
                : Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
          }),
        ),
        Layer.provide(Layer.succeedContext(support)),
        Layer.provide(Layer.succeedContext(registryContext)),
      );
      yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const httpClient = yield* HttpClient.HttpClient;
      const session = (
        token: string,
        exposure?: "deferred" | "deferred-proxy",
        extraHeaders?: Record<string, string>,
      ) =>
        Effect.gen(function* () {
          const headers = {
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
            ...(exposure === undefined ? {} : { "t3-tool-exposure": exposure }),
            ...extraHeaders,
          };
          const initialize = yield* httpClient.post("/mcp", {
            headers,
            body: HttpBody.text(
              `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
              "application/json",
            ),
          });
          const rpcRaw = (method: string, params: object) =>
            httpClient
              .post("/mcp", {
                headers: {
                  ...headers,
                  "mcp-session-id": initialize.headers["mcp-session-id"]!,
                  "mcp-protocol-version": "2025-06-18",
                },
                body: HttpBody.text(
                  JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                  "application/json",
                ),
              })
              .pipe(Effect.flatMap((response) => response.text));
          const rpc = (method: string, params: object) =>
            rpcRaw(method, params).pipe(
              // tool_search answers over SSE, after its list_changed notification.
              Effect.map((text): unknown =>
                text
                  .split("\n")
                  .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                  .map((line) => JSON.parse(line.replace(/^data: /u, "")) as { id?: number })
                  .find((message) => message.id === 2),
              ),
            );
          return {
            listed: rpc("tools/list", {}).pipe(
              Effect.map((body) =>
                (body as { result: { tools: ReadonlyArray<{ name: string }> } }).result.tools
                  .map((listed) => listed.name)
                  .sort(),
              ),
            ),
            callRaw: (name: string, args: object) =>
              rpcRaw("tools/call", { name, arguments: args }),
            call: (name: string, args: object) =>
              rpc("tools/call", { name, arguments: args }).pipe(
                Effect.map(
                  (body) =>
                    body as {
                      readonly result?: {
                        readonly isError?: boolean;
                        readonly structuredContent?: unknown;
                        readonly content?: ReadonlyArray<{
                          readonly type: string;
                          readonly text?: string;
                          readonly mimeType?: string;
                        }>;
                      };
                      readonly error?: { readonly message: string };
                    },
                ),
              ),
          };
        });

      const deferring = yield* session(deferringToken, "deferred");
      const proxying = yield* session(proxyToken, "deferred-proxy");
      const other = yield* session(otherToken);
      const linked = yield* session(yield* issueVault(false), "deferred-proxy");
      const direct = yield* session(yield* issueVault(false), "deferred");
      const child = yield* session(yield* issueVault(true), "deferred");
      const design = yield* session(yield* issueVault(false, designId));
      const plan = yield* session(yield* issueVault(false, planId), "deferred");
      const fenced = yield* session(yield* issueVault(false, fencedId), "deferred");
      const lookups = ["knowledge_read", "knowledge_search"];
      // A Swarm role's chat lists the Lead's tools in every turn, but only a turn that leads can call.
      const roleChat = yield* registry.issue({
        threadId: ThreadId.make("swarm-role-chat"),
        providerInstanceId: shell.providerInstanceId,
        capabilities: new Set(["swarm-role"]),
      });
      const idleRole = yield* session(
        roleChat.config.authorizationHeader.slice("Bearer ".length),
        "deferred",
      );
      expect(yield* idleRole.listed).toEqual(
        expect.arrayContaining(["spec_write", "ticket_dispatch", "ticket_read"]),
      );
      const written = yield* idleRole.callRaw("spec_write", {
        content: "Dates",
        tickets: [{ title: "Dates", task: "Format dates", checklist: ["Dates match"] }],
      });
      expect(written).toContain("cannot use that ticket tool");
      const ticketSession = (subagent: boolean) =>
        registry
          .issue({
            threadId: subagent ? tickets.child.id : tickets.lead.id,
            providerInstanceId: shell.providerInstanceId,
            subagent,
            capabilities: new Set(["tickets", "ticket-child", "design"]),
          })
          .pipe(
            Effect.flatMap(({ config }) =>
              session(
                config.authorizationHeader.slice("Bearer ".length),
                subagent ? "deferred-proxy" : "deferred",
              ),
            ),
          );
      const lead = yield* ticketSession(false);
      const worker = yield* ticketSession(true);
      expect(yield* lead.listed).toEqual([
        "delegate_task",
        "spec_update",
        "spec_write",
        "ticket_cancel",
        "ticket_create",
        "ticket_dispatch",
        "ticket_edit",
        "ticket_read",
        "ticket_reconcile",
        "ticket_reply",
        "ticket_review",
        "ticket_sync_spec",
        "ticket_update",
        "ticket_verify",
        "tool_search",
      ]);
      expect(yield* worker.listed).toEqual([
        "delegate_task",
        "ticket_message_lead",
        "ticket_progress",
        "ticket_read",
        "ticket_submit_for_review",
        "tool_call",
        "tool_search",
      ]);
      for (const reader of [lead, worker]) {
        const page = yield* reader.call("ticket_read", { view: "messages" });
        expect(page.result?.structuredContent, JSON.stringify(page)).toEqual({
          view: "messages",
          specVersion: 1,
          text: "Saved",
          offset: 0,
          total: 5,
        });
      }
      expect(
        (yield* worker.call("tool_call", { name: "spec_write", arguments: {} })).error?.message,
      ).toContain("not found");
      expect(
        (yield* lead.call("ticket_progress", { specVersion: 1, completed: [0] })).error?.message,
      ).toContain("not found");
      const progress = yield* worker.call("ticket_progress", { specVersion: 1, completed: [0] });
      expect(progress.result?.structuredContent, JSON.stringify(progress)).toEqual({
        ticketId: "T-1",
        version: 1,
        status: "working",
      });
      yield* worker.call("ticket_progress", { specVersion: 1, completed: [0], ticketId: "T-2" });
      yield* lead.call("ticket_reply", { ticketId: "T-1", message: "Use the sample" });
      const revised = yield* lead.call("spec_update", { content: "New spec", expectedVersion: 1 });
      expect(revised.result?.structuredContent, JSON.stringify(revised)).toMatchObject({
        version: 2,
        reconcile: { fromVersion: 1, toVersion: 2, tickets: ["T-1"], diff: "Saved" },
      });
      yield* tickets.finish;
      expect(yield* worker.listed).toEqual(["delegate_task", "tool_call", "tool_search"]);
      expect(
        (yield* worker.call("ticket_progress", { specVersion: 1, completed: [0] })).error?.message,
      ).toContain("not found");
      expect(actions).toEqual([
        { type: "ticket_progress", specVersion: 1, completed: [0] },
        { type: "ticket_reply", ticketId: "T-1", message: "Use the sample" },
        { type: "spec_update", content: "New spec", expectedVersion: 1 },
      ]);
      expect(yield* direct.listed).toEqual([
        "delegate_task",
        "knowledge_capture",
        "knowledge_propose_edit",
        ...lookups,
        "tool_search",
      ]);
      expect(yield* linked.listed).toEqual([
        "delegate_task",
        "knowledge_capture",
        "knowledge_propose_edit",
        ...lookups,
        "tool_call",
        "tool_search",
      ]);
      expect(yield* child.listed).toEqual(["delegate_task", ...lookups, "tool_search"]);
      for (const restricted of [plan, fenced]) {
        expect(yield* restricted.listed).toEqual(["delegate_task", ...lookups, "tool_search"]);
        expect((yield* restricted.call("knowledge_capture", {})).error?.message).toContain(
          "not found",
        );
      }
      const search = yield* child.call("knowledge_search", { query: "rules" });
      expect(search.result?.structuredContent).toEqual({
        results: [{ noteId, citation: "[[Rules]]", title: "Rules", snippet: "Body" }],
      });
      const read = yield* linked.call("knowledge_read", { noteId });
      expect(read.result?.structuredContent).toEqual({
        noteId,
        citation: "[[Rules]]",
        title: "Rules",
        revision: expect.any(String),
        content: "Body",
      });
      const listing = yield* design.call("knowledge_list", { limit: 1 });
      expect(listing.result?.structuredContent).toEqual(search.result?.structuredContent);
      const { revision } = yield* decodeNoteRevision(read.result?.structuredContent);
      const edit = { noteId, revision, title: "Rules", content: "Replacement" };
      const proxyEdit = { name: "knowledge_propose_edit", arguments: edit };
      const proposal = yield* linked.call("knowledge_propose_edit", edit);
      expect(proposal.result?.structuredContent).toEqual({
        noteId,
        title: "Rules",
        status: "pending",
      });
      const capture = yield* linked.call("knowledge_capture", { title: "New", content: "Draft" });
      expect(capture.result?.structuredContent).toEqual({
        noteId: "vault/App/New.md",
        title: "New",
        status: "applied",
      });
      yield* linked.call("knowledge_capture", { ...edit, projectId: "other" });
      yield* linked.call("knowledge_propose_edit", { ...edit, threadId: "other" });
      const childEdit = yield* child.call("knowledge_propose_edit", edit);
      expect(childEdit.error?.message).toContain("not found");
      expect(yield* design.listed).toContain("knowledge_read");
      expect(yield* design.listed).toContain("knowledge_capture");
      expect(yield* design.listed).not.toContain("knowledge_propose_edit");
      const designEdit = yield* design.call("knowledge_propose_edit", edit);
      expect(designEdit.error?.message).toContain("not found");
      const saved = yield* design.call("knowledge_capture", { title: "Layout", content: "Grid" });
      expect(saved.result?.structuredContent, JSON.stringify(saved)).toEqual({
        noteId: "cq-internal/Layout.md",
        title: "Layout",
        status: "applied",
      });
      expect(yield* fs.exists(`${root}/App/Layout.md`)).toBe(false);
      const layout = yield* design.call("knowledge_read", { noteId: "cq-internal/Layout.md" });
      expect(layout.result?.structuredContent).toMatchObject({
        citation: "[[Layout]]",
        content: "Grid",
      });
      const vault = Context.get(support, KnowledgeVault.KnowledgeVaultService);
      const [state] = yield* yield* Stream.toPull(
        vault.changes({ projectId, threadId, receiptRunIds: [shell.activeRunId!] }),
      );
      expect(state.turnReceipts).toEqual([
        expect.objectContaining({
          runId: shell.activeRunId,
          notes: [
            {
              noteId,
              title: "Rules",
              revision,
              citation: "[[Rules]]",
              via: "tool",
              snippet: "Body",
            },
          ],
        }),
      ]);
      expect(state.receipts).toHaveLength(2);
      expect(yield* fs.readFileString(`${root}/App/New.md`)).toBe("Draft");
      expect(yield* fs.readFileString(`${root}/App/Rules.md`)).toBe("Body");
      yield* fs.writeFileString(
        `${root}/App/Long.md`,
        "a".repeat(KNOWLEDGE_MAX_NOTE_BYTES) + "end",
      );
      const long = yield* linked.call("knowledge_read", { noteId: "vault/App/Long.md" });
      const { content: shown } = yield* decodeNoteContent(long.result?.structuredContent);
      expect(shown.slice(KNOWLEDGE_MAX_NOTE_BYTES)).toMatch(
        /^\s+\[This note is longer than one read/,
      );
      const current = yield* settings.getSettings;
      const readOnly = yield* settings.updateSettings({
        knowledgeRootsBase: current.knowledgeRoots ?? [],
        projectSettingsBase: current.projectSettingsOverrides,
        projectSettingsOverrides: {
          [projectId]: {
            knowledge: {
              internal: false,
              budget: 600,
              policy: "balanced",
              pins: [],
              mappings: [{ rootId: "vault", folder: "App", writable: false }],
            },
          },
        },
      });
      expect(yield* linked.listed).toEqual([
        "delegate_task",
        ...lookups,
        "tool_call",
        "tool_search",
      ]);
      expect(yield* design.listed).not.toContain("knowledge_capture");
      expect((yield* linked.call("tool_call", proxyEdit)).error?.message).toContain("not found");
      yield* settings.updateSettings({
        knowledgeRootsBase: readOnly.knowledgeRoots ?? [],
        projectSettingsBase: readOnly.projectSettingsOverrides,
        projectSettingsOverrides: {
          [projectId]: {
            knowledge: { internal: false, budget: 600, policy: "balanced", pins: [], mappings: [] },
          },
        },
      });
      expect(yield* linked.listed).toEqual(["delegate_task", "tool_call", "tool_search"]);
      const hidden = yield* linked.call("tool_search", { query: "knowledge" });
      expect(hidden.result?.structuredContent).toEqual({ tools: [] });
      const disconnected = yield* linked.call("knowledge_read", { noteId });
      expect(disconnected.error?.message).toContain("not found");
      const stale = yield* linked.call("tool_call", proxyEdit);
      expect(stale.error?.message).toContain("not found");

      // Role tools follow the calling thread's binding, access and the Agent Team feature.
      yield* roleStore.save({ projectId, role: builder, expectedRevision: null });
      yield* roleStore.save({
        projectId,
        role: {
          ...RoleFixtures.draft("qa-review", "Standing prompt."),
          name: "Reviewer",
          workspaceMode: "design",
        },
        expectedRevision: null,
      });
      for (const id of [planId, fencedId, threadId]) {
        yield* roleStore.bind({ projectId, threadId: id, roleId: "builder" });
      }
      const proposals = roleStore
        .team({ projectId, threadId })
        .pipe(Effect.map((team) => team.handoffs));
      const roleSession = (subagent: boolean, id = threadId) =>
        issueVault(subagent, id).pipe(Effect.flatMap((token) => session(token)));
      const roleTools = (caller: Pick<typeof deferring, "listed">) =>
        caller.listed.pipe(Effect.map((names) => names.filter((name) => name.startsWith("role_"))));
      yield* settings.updateSettings({ features: { roles: true } });
      const bound = yield* roleSession(false);
      expect(yield* roleTools(bound)).toEqual(["role_list", "role_propose_handoff"]);
      expect(yield* roleTools(design)).toEqual([]);
      // Claude and Codex send this for a read-only role. It holds whatever the role becomes.
      const handoffOnly = (id = threadId) =>
        issueVault(false, id).pipe(
          Effect.flatMap((token) => session(token, undefined, { "t3-role-tools": "1" })),
        );
      const handoffs = yield* handoffOnly();
      expect(yield* handoffs.listed).toEqual(["role_list", "role_propose_handoff"]);
      expect((yield* handoffs.call("delegate_task", {})).error?.message).toContain("not found");
      expect(yield* (yield* handoffOnly(fencedId)).listed).toEqual(["role_list"]);
      for (const reader of [
        yield* roleSession(true),
        yield* roleSession(false, planId),
        yield* roleSession(false, fencedId),
      ]) {
        expect(yield* roleTools(reader)).toEqual(["role_list"]);
        const refused = yield* reader.call("role_propose_handoff", {
          targetRoleId: "qa-review",
          summary: "Check it.",
        });
        expect(refused.error?.message).toContain("not found");
      }
      const team = yield* bound.call("role_list", {});
      expect(team.result?.structuredContent, JSON.stringify(team)).toEqual({
        current: "builder",
        roles: [
          {
            id: "builder",
            name: "Builder",
            workspaceMode: builder.workspaceMode,
            permissionMode: builder.permissionMode,
            summary: "Works on code in the project.",
          },
          {
            id: "qa-review",
            name: "Reviewer",
            workspaceMode: "design",
            permissionMode: "read-only",
            summary: "Designs UI in Design mode. Cannot edit files.",
          },
        ],
      });

      // An agent reaches only its own role's instructions and memory, and a subagent has no role.
      const sql = Context.get(support, SqlClient.SqlClient);
      const internal = `${yield* fs.realPath(Context.get(support, ServerConfig.ServerConfig).stateDir)}/knowledge-vaults`;
      const [vaultFolder] = yield* fs.readDirectory(internal);
      yield* fs.makeDirectory(`${internal}/${vaultFolder}/roles`);
      for (const id of ["builder", "qa-review"]) {
        yield* sql`
          INSERT INTO cq_roles (project_id, role_id, card_json, revision)
          VALUES (${projectId}, ${id}, '{}', 1)
        `;
        yield* fs.writeFileString(
          `${internal}/${vaultFolder}/roles/${id}.memory.md`,
          `Quince notes of ${id}.`,
        );
        yield* fs.writeFileString(
          `${internal}/${vaultFolder}/roles/${id}.md`,
          `Quince rules of ${id}.`,
        );
      }
      const withKnowledge = Effect.fnUntraced(function* (knowledge: KnowledgeProject) {
        const saved = yield* settings.getSettings;
        yield* settings.updateSettings({
          knowledgeRootsBase: saved.knowledgeRoots ?? [],
          projectSettingsBase: saved.projectSettingsOverrides,
          projectSettingsOverrides: { [projectId]: { knowledge } },
        });
      });
      yield* withKnowledge(DEFAULT_KNOWLEDGE_PROJECT);
      const memoryId = (id: string) => `cq-internal/roles/${id}.memory.md`;
      const roleChild = yield* roleSession(true);
      const guidanceId = (id: string) => `cq-internal/roles/${id}.md`;
      for (const [tool, input] of [
        ["knowledge_search", { query: "quince" }],
        ["knowledge_search", { query: "" }],
        ["knowledge_list", {}],
      ] as const) {
        const found = (caller: Pick<typeof bound, "call">) =>
          caller
            .call(tool, input)
            .pipe(Effect.map((body) => JSON.stringify(body.result?.structuredContent)));
        const mine = yield* found(bound);
        for (const noteId of [memoryId, guidanceId]) {
          expect(mine).toContain(noteId("builder"));
          expect(mine).not.toContain(noteId("qa-review"));
        }
        expect(yield* found(roleChild)).not.toContain("cq-internal/roles/");
      }
      for (const [caller, id] of [
        [bound, "qa-review"],
        [roleChild, "builder"],
      ] as const) {
        for (const noteId of [memoryId(id), guidanceId(id)]) {
          const refused = yield* caller.call("knowledge_read", { noteId });
          expect(JSON.stringify(refused)).not.toContain("Quince");
        }
      }
      const rules = yield* bound.call("knowledge_read", { noteId: guidanceId("builder") });
      expect(rules.result?.structuredContent).toMatchObject({
        content: "Quince rules of builder.",
      });
      const own = yield* bound.call("knowledge_read", { noteId: memoryId("builder") });
      expect(own.result?.structuredContent).toMatchObject({ content: "Quince notes of builder." });
      const memoryEdit = {
        noteId: memoryId("builder"),
        revision: (yield* decodeNoteRevision(own.result?.structuredContent)).revision,
        title: "Memory",
      };
      for (const ending of ["m", "\n", "\r\n"]) {
        const tooLong = yield* bound.call("knowledge_propose_edit", {
          ...memoryEdit,
          content: "m".repeat(ROLE_MEMORY_LIMIT) + ending,
        });
        expect(JSON.stringify(tooLong)).toContain(`at most ${ROLE_MEMORY_LIMIT} characters`);
      }
      const remembered = yield* bound.call("knowledge_propose_edit", {
        ...memoryEdit,
        content: "Quince ships Friday.",
      });
      expect(remembered.result?.structuredContent).toMatchObject({ status: "applied" });
      yield* withKnowledge({ ...DEFAULT_KNOWLEDGE_PROJECT, internal: false });

      const handoff = { targetRoleId: "qa-review", summary: "Check the retry backoff." };
      const invalid = yield* bound.call("role_propose_handoff", {
        ...handoff,
        projectId: "other",
        threadId: "other",
        origin: "human",
        status: "sent",
      });
      expect(invalid.error?.message).toContain("Unknown arguments");
      expect(yield* proposals).toHaveLength(0);
      const proposed = yield* bound.call("role_propose_handoff", handoff);
      expect(proposed.result?.structuredContent, JSON.stringify(proposed)).toEqual({
        handoffId: expect.any(String),
        targetRoleId: "qa-review",
        status: "pending",
      });
      // No run was active when the request arrived, so the one the handler sees did not send it.
      expect(proposedBy).toEqual([{ origin: "agent", runId: null }]);
      expect(yield* proposals).toMatchObject([
        {
          ...handoff,
          projectId,
          threadId,
          origin: "agent",
          status: "pending",
          targetThreadId: null,
        },
      ]);
      yield* roleStore.save({
        projectId,
        role: { ...builder, permissionMode: "read-only" },
        expectedRevision: 1,
      });
      // A read-only role may propose. Nothing else opens up.
      expect(yield* bound.listed).toEqual(["role_list", "role_propose_handoff"]);
      expect(yield* handoffs.listed).toEqual(["role_list", "role_propose_handoff"]);
      expect((yield* handoffs.call("knowledge_read", {})).error?.message).toContain("not found");
      const sender = makeRun(threadId, RunId.make("run-sender"), yield* DateTime.now, {
        status: "running",
      });
      yield* Context.get(support, EventSink.EventSinkV2).write({
        events: [runEvent("sender-run", "run.created", sender)],
      });
      const asked = yield* handoffs.call("role_propose_handoff", {
        ...handoff,
        summary: "Fix the failing retry test.",
      });
      expect(asked.result?.structuredContent, JSON.stringify(asked)).toEqual({
        ...(proposed.result?.structuredContent as object),
        status: "updated",
      });
      // The handler already sees a newer run, but the handoff stays with the run that sent it.
      expect(shell.activeRunId).not.toBe(sender.id);
      expect(proposedBy.at(-1)).toEqual({ origin: "agent", runId: sender.id });
      expect(yield* proposals).toHaveLength(1);
      expect((yield* proposals).every(({ targetThreadId }) => targetThreadId === null)).toBe(true);
      for (const name of ["delegate_task", "schedule_task", "knowledge_propose_edit"]) {
        expect((yield* bound.call(name, {})).error?.message, name).toContain("not found");
      }
      const ownRole = yield* bound.call("role_propose_handoff", {
        ...handoff,
        targetRoleId: "builder",
      });
      expect(ownRole.result?.isError, JSON.stringify(ownRole)).toBe(true);
      for (const reader of [
        yield* roleSession(true),
        yield* roleSession(false, planId),
        yield* roleSession(false, fencedId),
      ]) {
        expect(yield* roleTools(reader)).toEqual(["role_list"]);
        const refused = yield* reader.call("role_propose_handoff", handoff);
        expect(refused.error?.message).toContain("not found");
      }
      expect(yield* proposals).toHaveLength(1);
      yield* settings.updateSettings({ features: { roles: false } });
      expect(yield* bound.listed).toEqual([]);
      expect(yield* handoffs.listed).toEqual([]);
      yield* settings.updateSettings({ features: { roles: true } });
      yield* roleStore.archive({
        projectId,
        roleId: "builder",
        expectedRevision: 2,
        archived: true,
      });
      expect(yield* roleTools(bound)).toEqual([]);
      expect(yield* handoffs.listed).toEqual([]);
      yield* roleStore.archive({
        projectId,
        roleId: "builder",
        expectedRevision: 3,
        archived: false,
      });
      yield* roleStore.save({ projectId, role: builder, expectedRevision: 4 });
      yield* settings.updateSettings({ features: { roles: false } });
      expect(yield* roleTools(bound)).toEqual([]);
      const off = yield* bound.call("role_propose_handoff", handoff);
      expect(off.error?.message).toContain("not found");
      expect(yield* proposals).toHaveLength(1);

      expect(yield* deferring.listed).toEqual(["delegate_task", "tool_search"]);
      expect(yield* proxying.listed).toEqual(["delegate_task", "tool_call", "tool_search"]);
      expect(yield* other.listed).toEqual([
        "delegate_task",
        "device_close",
        "device_list",
        "device_open",
        "device_screenshot",
        "oversized_budget_tool",
        "preview_open",
        "schedule_task",
        "small_budget_tool",
      ]);
      // Unlisted tools stay callable.
      expect((yield* deferring.call("schedule_task", {})).result?.structuredContent).toEqual({
        ok: true,
      });

      // Dynamic deferred mode (Copilot): omits inputSchema and adds matches to tools/list.
      expect(
        (yield* deferring.call("tool_search", { query: "browser" })).result?.structuredContent,
      ).toEqual({ tools: [{ name: "preview_open", description: "Opens a browser preview." }] });
      expect(yield* deferring.listed).toEqual(["delegate_task", "preview_open", "tool_search"]);

      expect(
        (yield* deferring.call("tool_search", { query: "remind me tomorrow" })).result
          ?.structuredContent,
      ).toEqual({ tools: [{ name: "schedule_task", description: "Schedules a task." }] });
      expect(yield* deferring.listed).toContain("schedule_task");

      // Proxy deferred mode (Antigravity): returns inputSchema, skips disabled tools and list_changed, keeps fixed list.
      const proxySearchRaw = yield* proxying.callRaw("tool_search", { query: "browser" });
      expect(proxySearchRaw).not.toContain("notifications/tools/list_changed");
      const proxySearch = yield* proxying.call("tool_search", { query: "browser" });
      expect(proxySearch.result?.structuredContent).toEqual({
        tools: [
          {
            name: "preview_open",
            description: "Opens a browser preview.",
            inputSchema: expect.objectContaining({ type: "object" }),
          },
        ],
      });
      expect(yield* proxying.listed).toEqual(["delegate_task", "tool_call", "tool_search"]);

      expect(
        (yield* proxying.call("tool_search", { query: "remind me tomorrow" })).result
          ?.structuredContent,
      ).toEqual({
        tools: [
          {
            name: "schedule_task",
            description: "Schedules a task.",
            inputSchema: expect.objectContaining({ type: "object" }),
          },
        ],
      });

      // An oversized schema falls back to name + description so the whole response stays <= 8 KB, while small matches keep schemas.
      const budgetSearch = yield* proxying.call("tool_search", { query: "budget" });
      const budgetPayload = budgetSearch.result?.structuredContent as {
        readonly tools: ReadonlyArray<{
          readonly name: string;
          readonly description: string;
          readonly inputSchema?: unknown;
        }>;
      };
      expect(Buffer.byteLength(JSON.stringify(budgetPayload), "utf8")).toBeLessThanOrEqual(8_000);
      expect(budgetPayload.tools).toEqual([
        {
          name: "oversized_budget_tool",
          description: "Budget boundary test tool with a giant schema.",
        },
        {
          name: "small_budget_tool",
          description: "Budget boundary test tool with a small schema.",
          inputSchema: expect.objectContaining({ type: "object" }),
        },
      ]);

      // tool_call invokes optional tools, preserves image content, blocks disabled/meta tools, and returns schema on bad args.
      expect(
        (yield* proxying.call("tool_call", { name: "schedule_task", arguments: {} })).result
          ?.structuredContent,
      ).toEqual({ ok: true });
      // Antigravity models copy agy's display-only toolSummary into the proxied arguments.
      expect(
        (yield* proxying.call("tool_call", {
          name: "schedule_task",
          arguments: { toolSummary: "Schedule a task" },
        })).result?.structuredContent,
      ).toEqual({ ok: true });
      // Core tools such as delegate_task also work through tool_call if the agent evicts them.
      expect(
        (yield* proxying.call("tool_call", { name: "delegate_task", arguments: {} })).result
          ?.structuredContent,
      ).toEqual({ ok: true });
      const imageCall = yield* proxying.call("tool_call", {
        name: "device_screenshot",
        arguments: {},
      });
      expect(imageCall.result?.content).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: "image", mimeType: "image/png" })]),
      );
      const blockedMeta = yield* proxying.call("tool_call", { name: "tool_call", arguments: {} });
      expect(blockedMeta.error?.message).toContain("Cannot invoke 'tool_call'");
      const blockedDisabled = yield* proxying.call("tool_call", {
        name: "disabled_secret",
        arguments: {},
      });
      expect(blockedDisabled.error?.message).toContain("Tool 'disabled_secret' not found");
      const badArgs = yield* proxying.call("tool_call", {
        name: "preview_open",
        arguments: { url: 123 },
      });
      expect(badArgs.result?.isError).toBe(true);
      expect(badArgs.result?.content?.[0]?.text).toContain("Expected inputSchema:");
      const withToolSummary = yield* proxying.call("tool_call", {
        name: "delegate_task",
        arguments: {},
        toolSummary: "Delegate a child task",
      });
      expect(withToolSummary.result?.structuredContent).toEqual({ ok: true });
      const unknownToolCallArg = yield* proxying.call("tool_call", {
        name: "schedule_task",
        args: {},
      });
      expect(unknownToolCallArg.error?.message).toContain('Unknown argument "args"');
      expect(unknownToolCallArg.error?.message).toContain("Accepted arguments: name, arguments.");
      expect(yield* other.listed).toEqual([
        "delegate_task",
        "device_close",
        "device_list",
        "device_open",
        "device_screenshot",
        "oversized_budget_tool",
        "preview_open",
        "schedule_task",
        "small_budget_tool",
      ]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "lists and runs only the tools a helper session was issued, hiding the rest as unknown",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const token = "helperTokenWithoutDots";
        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId,
          requestNamespace: "helper-session",
          toolNames: ["preview_probe", "t3_preview_probe"],
          thread: {
            threadId: ThreadId.make("thread-helper"),
            providerSessionId: "helper-session",
            providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          },
          client: undefined,
          capabilities: new Set(["preview"]),
          issuedAt: 1,
        };
        const succeeds = { success: Schema.Struct({ ok: Schema.Boolean }) };
        const ProbeToolkit = Toolkit.make(
          Tool.make("preview_probe", { description: "Allowed.", ...succeeds }),
          Tool.make("t3_preview_probe", { description: "Allowed.", ...succeeds }),
          Tool.make("delegate_probe", { description: "Not allowed.", ...succeeds }),
        );
        const layerServer = McpHttpServer.layerMcpTransport(
          Layer.mergeAll(
            McpHttpServer.toolkitRegistration(
              ProbeToolkit,
              McpToolAccess.toLayer(ProbeToolkit, {
                preview_probe: McpToolAccess.reads(() => Effect.succeed({ ok: true })),
                t3_preview_probe: McpToolAccess.reads(() => Effect.succeed({ ok: true })),
                delegate_probe: McpToolAccess.reads(() => Effect.succeed({ ok: true })),
              }),
            ),
            McpHttpServer.layerToolSearch,
          ),
        ).pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(
            Layer.effect(
              McpSessionRegistry.McpSessionRegistry,
              Effect.map(McpSessionRegistry.McpSessionRegistry, (real) =>
                McpSessionRegistry.McpSessionRegistry.of({
                  ...real,
                  resolve: (presented) =>
                    Effect.succeed(
                      presented === token
                        ? (scope as McpInvocationContext.McpThreadInvocationScope)
                        : undefined,
                    ),
                }),
              ),
            ).pipe(Layer.provide(layerSessionRegistry)),
          ),
        );
        yield* HttpRouter.serve(layerServer, {
          disableListenLog: true,
          disableLogger: true,
        }).pipe(Layer.build);
        const httpClient = (yield* HttpClient.HttpClient).pipe(
          HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
        );
        const rpc = (id: number, method: string, params: Record<string, unknown> = {}) =>
          httpClient.post("/mcp", {
            headers: {
              accept: "application/json, text/event-stream",
              "mcp-method": method,
              ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
              "mcp-protocol-version": "2026-07-28",
            },
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id,
                method,
                params: {
                  ...params,
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                    "io.modelcontextprotocol/clientInfo": { name: "mcp-test", version: "1.0.0" },
                  },
                },
              }),
              "application/json",
            ),
          });
        const listed = (yield* (yield* rpc(1, "tools/list")).json) as {
          result: { tools: ReadonlyArray<{ name: string }> };
        };
        expect(listed.result.tools.map((tool) => tool.name).sort()).toEqual([
          "preview_probe",
          "t3_preview_probe",
        ]);
        const allowed = (yield* (yield* rpc(2, "tools/call", {
          name: "preview_probe",
          arguments: {},
        })).json) as { error?: unknown };
        expect(allowed.error).toBeUndefined();
        // A name the client knows, but the session was not issued, fails as it would if unregistered.
        const refused = (yield* (yield* rpc(3, "tools/call", {
          name: "delegate_probe",
          arguments: {},
        })).json) as { error?: { message?: string }; result?: unknown };
        expect(refused.error).toBeDefined();
        expect(refused.result).toBeUndefined();
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
