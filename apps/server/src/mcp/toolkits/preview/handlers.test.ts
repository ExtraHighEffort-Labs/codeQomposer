import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  PreviewTabId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type PreviewAutomationRequest,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createPendingAttachmentId } from "../../../attachmentStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell, liveThreadsLayer, threadsLayer } from "../../McpToolAccess.testkit.ts";
import * as PreviewVersionsTestkit from "../../../preview/PreviewVersions.testkit.ts";
import { feedback, feedbackStatus } from "./revisions.ts";
import {
  formatComposerContextReference,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { claimPreviewRecording, layerStandard } from "./handlers.ts";
import { PreviewStandardToolkit } from "./tools.ts";

it.effect.each(["target", "url"] as const)(
  "preview_open reuses a pending local %s across status checks and concurrent opens",
  (firstInput) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const connected = yield* Deferred.make<void>();
      const firstOpen = yield* Deferred.make<void>();
      const releaseOpen = yield* Deferred.make<void>();
      let created = 0;
      let humanControl = false;
      const target = {
        kind: "environment-port" as const,
        port: 3000,
        path: "/settings?tab=account",
      };
      const requests: PreviewAutomationRequest[] = [];
      const status = {
        available: true,
        visible: false,
        url: "http://localhost:3000/settings?tab=account",
        title: "Settings",
        loading: false,
      };
      const events = yield* broker.connect({
        clientId: "client-1",
        environmentId: scope.environmentId,
      });
      yield* Stream.runForEach(
        events,
        Effect.fn(function* (event) {
          if (event.type === "connected") return yield* Deferred.succeed(connected, undefined);
          const request = event.request;
          requests.push(request);
          let tabId = request.tabId;
          if (request.operation === "open") {
            if (humanControl && tabId) {
              return yield* broker.respond({
                clientId: "client-1",
                connectionId: event.connectionId,
                requestId: request.requestId,
                ok: false,
                error: {
                  _tag: "PreviewAutomationControlInterruptedError",
                  message: "A human controls this tab.",
                  detail: "humanControl",
                },
              });
            }
            if (
              !tabId ||
              (request.input as { reuseExistingTab: boolean }).reuseExistingTab === false
            ) {
              tabId = PreviewTabId.make(`opened-${++created}`);
            }
          }
          const respond = broker.respond({
            clientId: "client-1",
            connectionId: event.connectionId,
            requestId: event.request.requestId,
            ok: true,
            result: { ...status, available: !!tabId, tabId: tabId ?? null },
          });
          if (yield* Deferred.succeed(firstOpen, undefined)) {
            yield* Deferred.await(releaseOpen).pipe(Effect.andThen(respond), Effect.forkScoped);
          } else {
            yield* respond;
          }
        }),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(connected);
      const toolkit = yield* PreviewStandardToolkit.pipe(
        Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
      );
      const open = (input: { target: typeof target } | { url: string }) =>
        toolkit.handle("preview_open", input).pipe(Stream.unwrap, Stream.runCollect);
      const byUrl = { url: "http://127.0.0.1:3000/settings?tab=account" };
      const first = yield* open(firstInput === "target" ? { target } : byUrl).pipe(
        Effect.forkChild,
      );
      yield* Deferred.await(firstOpen);
      const second = yield* open(firstInput === "target" ? byUrl : { target }).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      const child = yield* open({ target }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          ...scope,
          thread: {
            threadId: ThreadId.make("thread-2"),
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerSessionId: "provider-session-1",
            subagent: true,
          },
        }),
      );
      yield* toolkit.handle("preview_status", {}).pipe(Stream.unwrap, Stream.runDrain);
      yield* Deferred.succeed(releaseOpen, undefined);
      const a = yield* Fiber.join(first);
      const b = yield* Fiber.join(second);
      expect(a.at(-1)?.result).toEqual({ ...status, tabId: "opened-1" });
      expect(b.at(-1)?.result).toEqual({ ...status, tabId: "opened-1" });
      expect(child.at(-1)?.result).toEqual({ ...status, tabId: "opened-2" });
      expect(
        requests
          .filter((request) => request.threadId === "thread-1" && request.operation === "open")
          .map(({ operation, tabId, tabIdExplicit }) => [operation, tabId, tabIdExplicit]),
      ).toEqual([
        ["open", undefined, false],
        ["open", "opened-1", false],
      ]);
      humanControl = true;
      expect(yield* open({ target }).pipe(Effect.flip)).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "humanControl",
      });
      expect(requests.at(-1)).toMatchObject({
        operation: "open",
        tabId: "opened-1",
        tabIdExplicit: false,
      });
      humanControl = false;
      requests.length = 0;
      const results = yield* toolkit
        .handle("preview_open", {
          url: "http://localhost:3000",
          target,
          open: false,
          reuseExistingTab: false,
        })
        .pipe(Stream.unwrap, Stream.runCollect);
      const tabId = PreviewTabId.make("opened-3");
      expect(results.at(-1)?.result).toEqual({ ...status, tabId });
      expect(requests.map(({ operation, input }) => ({ operation, input }))).toEqual([
        { operation: "open", input: { open: false, show: false, reuseExistingTab: false } },
        { operation: "navigate", input: { target } },
      ]);
      expect(requests[1]?.tabId).toBe(tabId);
      expect(requests[1]?.tabIdExplicit).toBe(true);
    }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment-1"),
        requestNamespace: "provider-session-1",
        thread: {
          threadId: ThreadId.make("thread-1"),
          providerSessionId: "provider-session-1",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["preview"] as const),
        issuedAt: 1,
      }),
      Effect.provide(
        Layer.mergeAll(PreviewAutomationBroker.layer, liveThreadsLayer).pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

const decodeFeedback = Schema.decodeUnknownEffect(
  PreviewStandardToolkit.tools.preview_read_feedback.successSchema,
);
const decodeStatus = Schema.decodeUnknownEffect(
  PreviewStandardToolkit.tools.preview_feedback_status.successSchema,
);

it.effect.each(["legacy", "message", "turn item"] as const)(
  "limits sent annotations to referenced user notes in the requested run and thread (%s)",
  (path) => {
    const reviewed = path !== "legacy";
    const threadId = ThreadId.make("notes");
    const runId = RunId.make("run:mcp-test");
    const scope = {
      environmentId: EnvironmentId.make("env"),
      requestNamespace: "provider",
      thread: {
        threadId,
        providerSessionId: "session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["preview", "orchestration"] as const),
      issuedAt: 1,
    };
    const regions = ["pin-z", "pin-a", "pin-m"].map((id, x) => ({
      id,
      rect: { x, y: 15, width: 1, height: 1 },
    }));
    const annotation = {
      kind: "preview-annotation" as const,
      contextId: toComposerContextId("note"),
      annotationId: "submitted",
      ...(reviewed ? { regions, regionCount: 3, sourceVersionId: "ver-3" } : {}),
      label: "Page",
      pageUrl: "https://host/private",
      comment:
        "#1 Reduce padding\n#2 token=private https://host/api/assets/grant/page.html\n#3 Logo",
    };
    const message = {
      id: "message",
      threadId,
      runId,
      role: "user",
      createdBy: "user",
      text: formatComposerContextReference(annotation),
      attachments: [{ type: "image", id: "submitted" }],
      context: {
        records: [
          annotation,
          { ...annotation, contextId: toComposerContextId("private"), comment: "draft" },
        ],
      },
    };
    return Effect.gen(function* () {
      const ref = {
        annotationId: "submitted",
        messageId: "message",
        runId,
        ...(reviewed ? { sourceVersionId: "ver-3" } : {}),
      };
      const pins = regions.map((region, index) => ({ ...region, number: index + 1 }));
      expect(yield* feedback({}).pipe(Effect.flatMap(decodeFeedback))).toEqual({
        feedback: [
          {
            ...ref,
            comment: "#1 Reduce padding\n#2 token=[REDACTED] [link]\n#3 Logo",
            ...(reviewed ? { pins } : {}),
            tags: [],
            screenshotAttachmentId: "submitted",
          },
        ],
      });
      expect(yield* feedbackStatus({}).pipe(Effect.flatMap(decodeStatus))).toEqual({
        feedback: [
          {
            ...ref,
            runStatus: "running",
            resultVersionId: null,
            ...(reviewed
              ? {
                  pins: [
                    { id: "pin-z", number: 1, status: "answered" },
                    { id: "pin-a", number: 2, status: "pending" },
                    { id: "pin-m", number: 3, status: "answered" },
                  ],
                }
              : {}),
          },
        ],
      });
      expect(yield* feedback({ annotationId: "missing" })).toEqual({ feedback: [] });
      expect((yield* feedback({ runId: RunId.make("other") }).pipe(Effect.result))._tag).toBe(
        "Failure",
      );
      expect(
        (yield* feedback({}).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            ...scope,
            capabilities: new Set(["preview"] as const),
          }),
          Effect.result,
        ))._tag,
      ).toBe("Failure");
    }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provide(
        Layer.merge(
          PreviewVersionsTestkit.layerEmpty(),
          threadsLayer({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            getThreadRecords: () =>
              Effect.succeed({
                thread: liveThreadShell(threadId),
                runs: [{ id: runId, threadId, status: "running", startedAt: "now" }],
                turnItems:
                  path === "turn item"
                    ? [
                        {
                          type: "assistant_message",
                          threadId,
                          runId,
                          text: "Pin pin-m: Logo.\n#1 Fixed in issue #2.",
                        },
                      ]
                    : [],
                messages: [
                  message,
                  { ...message, threadId: "other" },
                  { ...message, runId: "queued" },
                  { ...message, createdBy: "agent" },
                  {
                    threadId,
                    runId,
                    role: "assistant",
                    createdBy: "agent",
                    text:
                      path === "turn item"
                        ? "#2 Earlier."
                        : "Pin pin-m: Logo.\n#1 Fixed in issue #2.",
                  },
                  {
                    threadId,
                    runId: "other",
                    role: "assistant",
                    createdBy: "agent",
                    text: "#2 Changed.",
                  },
                  {
                    threadId: "other",
                    runId,
                    role: "assistant",
                    createdBy: "agent",
                    text: "#2 Done.",
                  },
                ],
              } as never),
          }),
        ),
      ),
    );
  },
);

describe("claimPreviewRecording", () => {
  it.effect("overlapping and repeated claims return the same retained recording", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const uploadedAttachmentId = createPendingAttachmentId(".webm");
      const pendingPath = path.join(config.attachmentsDir, `${uploadedAttachmentId}.webm`);
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* fileSystem.writeFileString(pendingPath, "video!");
      const response = {
        id: "desktop-recording",
        tabId: "tab-1",
        path: "/desktop/recording.webm",
        mimeType: "video/webm",
        sizeBytes: 6,
        createdAt: "2026-09-07T00:00:00.000Z",
        uploadedAttachmentId,
      };
      const claim = claimPreviewRecording(ThreadId.make("thread-1"), response);
      const [first, second] = yield* Effect.all([claim, claim], { concurrency: "unbounded" });
      expect(first).toEqual(second);
      expect(yield* claim).toEqual(first);
      expect(yield* fileSystem.readFileString(first.path)).toBe("video!");
      expect(yield* fileSystem.exists(pendingPath)).toBe(false);
      const wrongThread = yield* claimPreviewRecording(ThreadId.make("thread-2"), response).pipe(
        Effect.result,
      );
      expect(wrongThread._tag).toBe("Failure");
      const wrongPath = yield* claimPreviewRecording(ThreadId.make("thread-1"), {
        ...response,
        uploadedAttachmentId: `../${uploadedAttachmentId}`,
      }).pipe(Effect.result);
      expect(wrongPath._tag).toBe("Failure");
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-recording-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("rejects an incomplete uploaded recording and keeps the pending file", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const uploadedAttachmentId = createPendingAttachmentId(".webm");
      const pendingPath = path.join(config.attachmentsDir, `${uploadedAttachmentId}.webm`);
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* fileSystem.writeFileString(pendingPath, "video!");
      const response = {
        id: "desktop-recording",
        tabId: "tab-1",
        path: "/desktop/recording.webm",
        mimeType: "video/webm",
        sizeBytes: 5,
        createdAt: "2026-09-07T00:00:00.000Z",
        uploadedAttachmentId,
      };
      const failure = yield* claimPreviewRecording(ThreadId.make("thread-1"), response).pipe(
        Effect.flip,
      );
      expect(failure._tag).toBe("PreviewAutomationRecordingTransferError");
      expect(yield* fileSystem.exists(pendingPath)).toBe(true);
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-recording-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
});
