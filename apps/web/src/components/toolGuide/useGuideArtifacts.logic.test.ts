import {
  EnvironmentId,
  MessageId,
  NodeId,
  PlanId,
  PreviewTabId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type PreviewVersion,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  collectGuideArtifacts,
  decodePreviewDataUrl,
  formatToolImageArtifactId,
  parseToolImageArtifactId,
  resolveArtifactBlobMime,
  validateSameOriginAssetUrl,
} from "./useGuideArtifacts.logic";

const ENV_ID = EnvironmentId.make("env-1");
const THREAD_ID = ThreadId.make("thread-1");
const OTHER_THREAD_ID = ThreadId.make("thread-2");
const REF: ScopedThreadRef = { environmentId: ENV_ID, threadId: THREAD_ID };

const iso = (s: string) => DateTime.makeUnsafe(s);

function baseItem(id: string, at: string, runId: string | null = "run-1") {
  return {
    id: TurnItemId.make(id),
    threadId: THREAD_ID,
    runId: runId === null ? null : RunId.make(runId),
    nodeId: NodeId.make("node-1"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed" as const,
    title: null,
    startedAt: iso(at),
    completedAt: iso(at),
    updatedAt: iso(at),
  };
}

function project(
  item: OrchestrationV2TurnItem,
  position: number,
  visibility: OrchestrationV2ProjectedTurnItem["visibility"] = "local",
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility,
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  };
}

function makeRun(id: string, status: OrchestrationV2Run["status"]): OrchestrationV2Run {
  return {
    id: RunId.make(id),
    threadId: THREAD_ID,
    ordinal: 1,
    providerInstanceId: ProviderInstanceId.make("claude"),
    modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4" },
    providerThreadId: null,
    userMessageId: MessageId.make(`msg-${id}`),
    rootNodeId: NodeId.make("node-1"),
    activeAttemptId: null,
    status,
    requestedAt: iso("2026-12-18T17:00:00Z"),
    startedAt: iso("2026-12-18T17:00:00Z"),
    completedAt: iso("2026-12-18T17:01:00Z"),
    checkpointId: null,
    contextHandoffId: null,
  };
}

function makeThread(overrides: {
  id?: ThreadId;
  runs?: OrchestrationV2Run[];
  plans?: OrchestrationV2PlanArtifact[];
  turnItems?: OrchestrationV2TurnItem[];
  visibleTurnItems?: OrchestrationV2ProjectedTurnItem[];
}): OrchestrationV2ThreadProjection {
  const threadId = overrides.id ?? THREAD_ID;
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project-1"),
      title: "Thread",
      modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      activeRunId: null,
      latestRunId: null,
      lastReadAt: null,
      createdAt: iso("2026-12-18T17:00:00Z"),
      updatedAt: iso("2026-12-18T17:20:00Z"),
      archivedAt: null,
      pinnedAt: null,
      deletedAt: null,
    },
    runs: overrides.runs ?? [makeRun("run-1", "completed"), makeRun("run-rb", "rolled_back")],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: overrides.plans ?? [],
    turnItems: overrides.turnItems ?? [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: overrides.visibleTurnItems ?? [],
    updatedAt: iso("2026-12-18T17:20:00Z"),
  } as unknown as OrchestrationV2ThreadProjection;
}

function makePreviewVersion(overrides: Partial<PreviewVersion> = {}): PreviewVersion {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    threadId: THREAD_ID,
    runId: RunId.make("run-1"),
    tabId: PreviewTabId.make("tab-1"),
    runtime: "server",
    profileId: null,
    root: "",
    route: "/booking",
    port: 3000,
    siteKey: "site-booking",
    version: 1,
    branch: "main",
    checkpoint: null,
    width: 1280,
    height: 800,
    scrollX: 0,
    scrollY: 0,
    createdAt: "2026-12-18T17:12:00Z",
    ...overrides,
  };
}

describe("collectGuideArtifacts", () => {
  it("collects real artifacts newest-first with stable grouped versions and excludes unsafe items", () => {
    const hiddenHtml: OrchestrationV2TurnItem = {
      ...baseItem("hidden-html", "2026-12-18T17:19:00Z"),
      type: "dynamic_tool",
      toolName: "mcp__t3-code__html_render",
      input: {},
      output: { htmlRender: { attachmentId: "att-hidden", title: "Hidden", height: 200 } },
    };
    const rolledBackHtml: OrchestrationV2TurnItem = {
      ...baseItem("rb-html", "2026-12-18T17:18:00Z", "run-rb"),
      type: "dynamic_tool",
      toolName: "mcp__t3-code__html_render",
      input: {},
      output: { htmlRender: { attachmentId: "att-rb", title: "Rolled back", height: 200 } },
    };
    const failedHtml: OrchestrationV2TurnItem = {
      ...baseItem("err-html", "2026-12-18T17:17:00Z"),
      type: "dynamic_tool",
      status: "failed",
      toolName: "mcp__t3-code__html_render",
      input: {},
      output: { htmlRender: { attachmentId: "att-err", title: "Errored", height: 200 } },
    };
    const htmlV1: OrchestrationV2TurnItem = {
      ...baseItem("html-1", "2026-12-18T17:11:00Z"),
      type: "dynamic_tool",
      toolName: "mcp__t3-code__html_render",
      input: {},
      output: { htmlRender: { attachmentId: "att-ferry-1", title: "Last ferry", height: 240 } },
    };
    const htmlV2: OrchestrationV2TurnItem = {
      ...baseItem("html-2", "2026-12-18T17:14:00Z"),
      type: "dynamic_tool",
      toolName: "mcp__t3-code__html_render",
      input: {},
      output: {
        structuredContent: {
          htmlRender: { attachmentId: "att-ferry-2", title: "Last ferry v2", height: 280 },
        },
        content: [],
      },
    };
    const previewCheck: OrchestrationV2TurnItem = {
      ...baseItem("html-preview", "2026-12-18T17:10:00Z"),
      type: "dynamic_tool",
      toolName: "mcp__t3-code__html_preview",
      input: {},
      output: { content: [{ type: "image", mimeType: "image/png" }] },
    };
    const viewedImage: OrchestrationV2TurnItem = {
      ...baseItem("viewed-img", "2026-12-18T17:10:30Z"),
      type: "dynamic_tool",
      toolName: "view_image",
      viewedImagePath: "/tmp/local.png",
      input: {},
      output: { content: [{ type: "image", mimeType: "image/png" }] },
    };
    const screenshot: OrchestrationV2TurnItem = {
      ...baseItem("shot-1", "2026-12-18T17:13:00Z"),
      type: "dynamic_tool",
      title: "Booking mobile",
      toolName: "mcp__playwright__browser_take_screenshot",
      input: {},
      output: {
        content: [
          { type: "image", mimeType: "image/png" },
          { type: "image", mimeType: "image/svg+xml" },
        ],
      },
    };
    const userUpload: OrchestrationV2TurnItem = {
      ...baseItem("user-msg", "2026-12-18T17:15:00Z"),
      type: "user_message",
      messageId: MessageId.make("m-user"),
      inputIntent: "turn_start",
      text: "See upload",
      createdBy: "user",
      creationSource: "web",
      attachments: [
        {
          type: "image",
          id: "user-img" as never,
          name: "user-upload.png",
          mimeType: "image/png",
          sizeBytes: 1200,
        },
      ],
    };
    const assistantMsg: OrchestrationV2TurnItem = {
      ...baseItem("assistant-msg", "2026-12-18T17:13:30Z"),
      type: "assistant_message",
      messageId: MessageId.make("m-asst"),
      text: "Plain reply should not become an artifact.",
      streaming: false,
      attachments: [
        {
          type: "image",
          id: "asst-map" as never,
          name: "pier-map.svg",
          mimeType: "image/svg+xml",
          sizeBytes: 2048,
        },
        {
          type: "file",
          id: "asst-pdf" as never,
          name: "report.pdf",
          mimeType: "application/octet-stream",
          sizeBytes: 1024,
        },
        {
          type: "file",
          id: "asst-log" as never,
          name: "debug.log",
          mimeType: "text/plain",
          sizeBytes: 900,
        },
        {
          type: "file",
          id: "asst-bin" as never,
          name: "raw.bin",
          mimeType: "application/octet-stream",
          sizeBytes: 300,
        },
      ],
    };
    const workV1: OrchestrationV2TurnItem = {
      ...baseItem("work-1", "2026-12-18T17:08:00Z"),
      type: "system_notice",
      message: "Published draft",
      work: {
        kind: "artifact",
        artifactId: "qa-notes" as never,
        version: 1,
        title: "QA draft",
        body: "# QA\nFirst draft",
        format: "markdown",
      },
    };
    const workV2: OrchestrationV2TurnItem = {
      ...baseItem("work-2", "2026-12-18T17:15:30Z"),
      type: "system_notice",
      message: "Updated QA notes",
      work: {
        kind: "artifact",
        artifactId: "qa-notes" as never,
        version: 2,
        title: "QA notes",
        body: "# QA\nVerified 5 checks",
        format: "markdown",
      },
    };
    const workProgress: OrchestrationV2TurnItem = {
      ...baseItem("work-prog", "2026-12-18T17:16:00Z"),
      type: "system_notice",
      message: "Progress",
      work: {
        kind: "progress",
        artifactId: "prog-1" as never,
        version: 1,
        title: "Working",
        body: "Halfway done",
        format: "text",
      },
    };
    const proposedPlan: OrchestrationV2TurnItem = {
      ...baseItem("plan-item-1", "2026-12-18T17:09:00Z"),
      type: "proposed_plan",
      planId: PlanId.make("plan-1"),
      markdown: "# Rollout plan\n1. Ship safely",
      streaming: false,
    };
    const syntheticNotice: OrchestrationV2TurnItem = {
      ...baseItem("syn-work", "2026-12-18T17:19:30Z"),
      type: "system_notice",
      message: "Synthetic",
      work: {
        kind: "artifact",
        artifactId: "syn" as never,
        version: 1,
        title: "Synthetic",
        body: "Nope",
        format: "text",
      },
    };
    const rawCommandLog: OrchestrationV2TurnItem = {
      ...baseItem("cmd-1", "2026-12-18T17:12:30Z"),
      type: "command_execution",
      input: "ls -la",
      output: "secret log output",
    };

    const thread = makeThread({
      turnItems: [hiddenHtml],
      visibleTurnItems: [
        project(rolledBackHtml, 0),
        project(failedHtml, 1),
        project(htmlV1, 2),
        project(htmlV2, 3),
        project(previewCheck, 4),
        project(viewedImage, 5),
        project(screenshot, 6),
        project(userUpload, 7),
        project(assistantMsg, 8),
        project(workV1, 9),
        project(workV2, 10),
        project(workProgress, 11),
        project(proposedPlan, 12),
        project(syntheticNotice, 13, "synthetic"),
        project(rawCommandLog, 14),
        project(
          {
            ...assistantMsg,
            streaming: true,
            attachments: [
              {
                type: "file",
                id: "partial" as never,
                name: "unfinished.txt",
                mimeType: "text/plain",
                sizeBytes: 22,
              },
            ],
          },
          15,
        ),
        project({ ...workV2, status: "running", work: { ...workV2.work!, version: 3 } }, 16),
      ],
      plans: [
        {
          id: PlanId.make("plan-1"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          nodeId: NodeId.make("node-1"),
          status: "completed",
          kind: "proposed_plan",
          markdown: "# Rollout plan\n1. Ship safely",
        },
        {
          id: PlanId.make("plan-paged"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          nodeId: NodeId.make("node-1"),
          status: "completed",
          kind: "proposed_plan",
          markdown: "",
          detailInTurnItem: true,
        },
        {
          id: PlanId.make("unfinished"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          nodeId: NodeId.make("node-1"),
          status: "draft",
          kind: "proposed_plan",
          markdown: "in progress",
        },
        {
          id: PlanId.make("plan-todo"),
          threadId: THREAD_ID,
          runId: RunId.make("run-1"),
          nodeId: NodeId.make("node-1"),
          status: "active",
          kind: "todo_list",
          steps: [],
        },
      ],
    });

    const previewVersions: PreviewVersion[] = [
      makePreviewVersion({
        id: "22222222-2222-4222-8222-222222222222",
        version: 2,
        createdAt: "2026-12-18T17:16:30Z",
      }),
      makePreviewVersion({
        id: "33333333-3333-4333-8333-333333333333",
        runId: RunId.make("run-rb"),
        version: 3,
        createdAt: "2026-12-18T17:19:00Z",
      }),
      makePreviewVersion({
        id: "44444444-4444-4444-8444-444444444444",
        threadId: OTHER_THREAD_ID,
        version: 4,
        createdAt: "2026-12-18T17:19:30Z",
      }),
    ];

    const artifacts = collectGuideArtifacts({
      ref: REF,
      thread,
      agent: "Claude Work",
      previewVersions,
    });

    expect(artifacts.map((item) => item.id)).toEqual([
      "preview:22222222-2222-4222-8222-222222222222",
      `work:${THREAD_ID}:qa-notes:v2`,
      "html:att-ferry-2",
      "attachment:asst-map",
      "attachment:asst-pdf",
      formatToolImageArtifactId({
        threadId: THREAD_ID,
        itemId: TurnItemId.make("shot-1"),
        index: 0,
      }),
      "html:att-ferry-1",
      "plan:plan-1",
      `work:${THREAD_ID}:qa-notes:v1`,
    ]);

    const ferryV2 = artifacts.find((item) => item.id === "html:att-ferry-2")!;
    const ferryV1 = artifacts.find((item) => item.id === "html:att-ferry-1")!;
    expect(ferryV2.group).toBe(ferryV1.group);
    expect(ferryV2.version).toBe(2);
    expect(ferryV1.version).toBe(1);

    const qaV2 = artifacts.find((item) => item.id === `work:${THREAD_ID}:qa-notes:v2`)!;
    const qaV1 = artifacts.find((item) => item.id === `work:${THREAD_ID}:qa-notes:v1`)!;
    expect(qaV2.group).toBe(qaV1.group);
    expect(qaV2.version).toBe(2);
    expect(qaV1.version).toBe(1);
    expect(qaV2.bytes).toBe(new TextEncoder().encode("# QA\nVerified 5 checks").byteLength);

    const saved = artifacts.find((item) => item.previewId !== null)!;
    expect(saved.version).toBe(2);
    expect(saved.kind).toBe("preview");

    const plan = artifacts.find((item) => item.id === "plan:plan-1")!;
    expect(plan.title).toBe("Rollout plan");
    expect(plan.mime).toBe("text/markdown");
  });

  it("does not leak a stale thread projection or strip meaningful numbers from groups", () => {
    const page1: OrchestrationV2TurnItem = {
      ...baseItem("p1", "2026-12-18T17:10:00Z"),
      type: "dynamic_tool",
      toolName: "html_render",
      input: {},
      output: { htmlRender: { attachmentId: "a1", title: "Page 1", height: 200 } },
    };
    const page2: OrchestrationV2TurnItem = {
      ...baseItem("p2", "2026-12-18T17:11:00Z"),
      type: "dynamic_tool",
      toolName: "html_render",
      input: {},
      output: { htmlRender: { attachmentId: "a2", title: "Page 2", height: 200 } },
    };

    const grouped = collectGuideArtifacts({
      ref: REF,
      thread: makeThread({ visibleTurnItems: [project(page1, 0), project(page2, 1)] }),
      agent: "Codex",
      previewVersions: [],
    });
    expect(grouped[0]!.group).not.toBe(grouped[1]!.group);
    expect(grouped.map((item) => item.version)).toEqual([1, 1]);

    const mismatched = collectGuideArtifacts({
      ref: REF,
      thread: makeThread({ id: OTHER_THREAD_ID, visibleTurnItems: [project(page1, 0)] }),
      agent: "Codex",
      previewVersions: [],
    });
    expect(mismatched).toEqual([]);
  });

  it("marks driver-agnostic fallback timestamps and uses deterministic tie breaks", () => {
    const first: OrchestrationV2TurnItem = {
      ...baseItem("item-a", "2026-12-18T17:10:00Z"),
      type: "dynamic_tool",
      toolName: "html_render",
      input: {},
      output: { htmlRender: { attachmentId: "z-att", title: "Report", height: 200 } },
    };
    const second: OrchestrationV2TurnItem = {
      ...baseItem("item-b", "2026-12-18T17:10:00Z"),
      type: "dynamic_tool",
      toolName: "html_render",
      input: {},
      output: { htmlRender: { attachmentId: "a-att", title: "Report", height: 200 } },
    };
    const artifacts = collectGuideArtifacts({
      ref: REF,
      thread: makeThread({ visibleTurnItems: [project(first, 0), project(second, 1)] }),
      agent: ProviderDriverKind.make("codex"),
      previewVersions: [],
    });
    expect(artifacts.map((item) => [item.id, item.version])).toEqual([
      ["html:z-att", 2],
      ["html:a-att", 1],
    ]);
  });
});

describe("artifact helpers", () => {
  it("decodes exact preview data URL bytes and rejects unsafe or malformed inputs", async () => {
    const blob = decodePreviewDataUrl("data:image/jpeg;base64,/9j/4AAQ");
    expect(blob.type).toBe("image/jpeg");
    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10,
    ]);
    for (const invalid of [
      "https://evil.test/image.png",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:text/html;base64,PHNjcmlwdD4=",
      "data:image/png;base64,abc",
    ]) {
      expect(() => decodePreviewDataUrl(invalid)).toThrow();
    }
  });

  it("round-trips valid tool-image IDs and rejects malformed or out-of-range ones", () => {
    const id = formatToolImageArtifactId({
      threadId: ThreadId.make("thread:1"),
      itemId: TurnItemId.make("item:2"),
      index: 3,
    });
    expect(parseToolImageArtifactId(id)).toEqual({
      threadId: "thread:1",
      itemId: "item:2",
      index: 3,
    });
    for (const invalid of [
      "html:123",
      "tool-image:thread-1:item-1:8",
      "tool-image:thread-1:item-1:-1",
      "tool-image:%E0%A4%A:item-1:0",
      "tool-image:thread-1:bad%00id:0",
      "tool-image:thread-1:item-1",
    ]) {
      expect(parseToolImageArtifactId(invalid)).toBeNull();
    }
  });

  it("validates same-origin asset URLs and preserves meaningful MIME types", () => {
    expect(validateSameOriginAssetUrl("https://host.test:4000/", "/api/assets/tok/file.html")).toBe(
      "https://host.test:4000/api/assets/tok/file.html",
    );
    for (const invalid of [
      "https://evil.test/api/assets/tok/file.html",
      "//evil.test/api/assets/tok/file.html",
      "/other/path",
      "javascript:alert(1)",
    ]) {
      expect(validateSameOriginAssetUrl("https://host.test:4000/", invalid)).toBeNull();
    }
    expect(resolveArtifactBlobMime("application/octet-stream", "text/html", "preview")).toBe(
      "text/html",
    );
    expect(resolveArtifactBlobMime("text/plain; charset=utf-8", "text/markdown", "note")).toBe(
      "text/markdown",
    );
    expect(resolveArtifactBlobMime("image/webp; charset=binary", "image/png", "image")).toBe(
      "image/webp",
    );
  });
});
