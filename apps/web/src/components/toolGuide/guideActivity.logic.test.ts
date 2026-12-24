import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ToolGuideEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildCopyRequestText,
  canCreateActivityHandoff,
  countGuideActivities,
  filterGuideActivities,
  formatActivityDuration,
  guideActivity,
  isSensitiveKey,
  parseRequestEntries,
  redactSecrets,
} from "./guideActivity.logic";

const THREAD_ID = ThreadId.make("thread-1");
const OTHER_THREAD_ID = ThreadId.make("thread-2");
const PROJECT_ID = ProjectId.make("proj-1");
const RUN_ID = RunId.make("run-1");
const NODE_ID = NodeId.make("node-1");
const PROVIDER_TURN_ID = ProviderTurnId.make("pturn-1");

function utc(iso: string): DateTime.Utc {
  return DateTime.makeUnsafe(iso);
}

function makeProjection(input: {
  readonly turnItems?: readonly OrchestrationV2TurnItem[];
  readonly messages?: readonly OrchestrationV2ConversationMessage[];
  readonly runtimeRequests?: readonly OrchestrationV2RuntimeRequest[];
}): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Ferry reminder",
      providerInstanceId: ProviderInstanceId.make("inst-1"),
      modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-5" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      lineage: { kind: "root", depth: 0 },
      forkedFrom: null,
      activeProviderThreadId: ProviderThreadId.make("pthread-1"),
      status: "idle",
      archived: false,
      settled: false,
      snoozedUntil: null,
      createdAt: utc("2026-12-18T17:00:00.000Z"),
      updatedAt: utc("2026-12-18T17:15:00.000Z"),
      lastTurnCompletedAt: null,
      latestRunId: RUN_ID,
      createdBy: "user",
      creationSource: "web",
    } as unknown as OrchestrationV2ThreadProjection["thread"],
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: input.runtimeRequests ? [...input.runtimeRequests] : [],
    messages: input.messages ? [...input.messages] : [],
    plans: [],
    turnItems: input.turnItems ? [...input.turnItems] : [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: utc("2026-12-18T17:15:00.000Z"),
  };
}

function baseItem(
  id: string,
  ordinal: number,
  atIso: string,
  overrides?: Partial<OrchestrationV2TurnItem>,
) {
  return {
    id: TurnItemId.make(id),
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: NODE_ID,
    providerThreadId: ProviderThreadId.make("pthread-1"),
    providerTurnId: PROVIDER_TURN_ID,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: utc(atIso),
    completedAt: null,
    updatedAt: utc(atIso),
    ...overrides,
  };
}

describe("redactSecrets", () => {
  it("strips credentials, headers, token prefixes, and sensitive URL parameters while preserving safe text", () => {
    const raw = [
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload123456.sig1234567890",
      "OPENAI_API_KEY=sk-proj-1234567890abcdef",
      "ghp_1234567890abcdefghij123456",
      "curl -u admin:supersecret https://user:pass@example.com/api?access_token=abc&page=2#token=xyz",
      '{"clientSecret":"s3cr3t","author":"maya","tokenCount":42}',
      "-----BEGIN RSA PRIVATE KEY-----\nabc123\n-----END RSA PRIVATE KEY-----",
    ].join("\n");

    const clean = redactSecrets(raw);

    expect(clean).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(clean).not.toContain("sk-proj-1234567890abcdef");
    expect(clean).not.toContain("ghp_1234567890abcdefghij123456");
    expect(clean).not.toContain("admin:supersecret");
    expect(clean).not.toContain("user:pass@");
    expect(clean).not.toContain("access_token=abc");
    expect(clean).not.toContain("token=xyz");
    expect(clean).not.toContain("s3cr3t");
    expect(clean).not.toContain("abc123");
    expect(clean).toContain("page=2");
    expect(clean).toContain('"author":"maya"');
    expect(clean).toContain('"tokenCount":42');
  });

  it("distinguishes sensitive keys from benign lookalikes", () => {
    expect(isSensitiveKey("apiKey")).toBe(true);
    expect(isSensitiveKey("access-token")).toBe(true);
    expect(isSensitiveKey("GITHUB_TOKEN")).toBe(true);
    expect(isSensitiveKey("author")).toBe(false);
    expect(isSensitiveKey("beforeTokenCount")).toBe(false);
    expect(isSensitiveKey("primaryKey")).toBe(false);
  });
});

describe("guideActivity", () => {
  it("orders thread items and events newest first with stable IDs and only actual durations", () => {
    const msgId = MessageId.make("msg-1");
    const reqId = RuntimeRequestId.make("req-1");
    const projection = makeProjection({
      messages: [
        {
          id: msgId,
          threadId: THREAD_ID,
          runId: RUN_ID,
          nodeId: NODE_ID,
          role: "user",
          text: "Use issue #57 for the ferry times.",
          createdBy: "user",
          creationSource: "web",
          attachments: [],
          streaming: false,
          createdAt: utc("2026-12-18T17:08:00.000Z"),
          updatedAt: utc("2026-12-18T17:08:00.000Z"),
        },
      ],
      turnItems: [
        {
          ...baseItem("u1", 1, "2026-12-18T17:08:00.000Z"),
          type: "user_message",
          messageId: msgId,
          inputIntent: "turn_start",
          text: "",
          textOmitted: true,
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        } as OrchestrationV2TurnItem,
        {
          ...baseItem("t1", 2, "2026-12-18T17:10:06.000Z", {
            completedAt: utc("2026-12-18T17:10:06.284Z"),
          }),
          type: "dynamic_tool",
          toolName: "mcp__github__issue_read",
          input: {
            owner: "north-pier",
            repo: "site",
            issue_number: 57,
            api_key: "sk-hidden-1234567890abcdef",
          },
          output: {
            content: [
              { type: "text", text: "Departs Pier 2 at 9:40 PM" },
              { type: "image", mimeType: "image/png", data: "BASE64SECRET" },
            ],
          },
        } as OrchestrationV2TurnItem,
        {
          ...baseItem("t2", 3, "2026-12-18T17:10:08.000Z", {
            status: "running",
            completedAt: null,
          }),
          type: "dynamic_tool",
          toolName: "github.list_issues",
          input: { state: "open" },
        } as OrchestrationV2TurnItem,
        {
          ...baseItem("other", 4, "2026-12-18T17:12:00.000Z", {
            threadId: OTHER_THREAD_ID,
          }),
          type: "dynamic_tool",
          toolName: "github.search_code",
          input: {},
        } as OrchestrationV2TurnItem,
        {
          ...baseItem("cmd1", 5, "2026-12-18T17:10:07.000Z"),
          type: "command_execution",
          input: "GITHUB_TOKEN=ghp_1234567890abcdefghij123456 git status",
          output: "raw verbose stdout log with secret=topsecret",
          exitCode: 0,
        } as OrchestrationV2TurnItem,
        {
          ...baseItem("app1", 6, "2026-12-18T17:09:30.000Z", {
            completedAt: utc("2026-12-18T17:09:31.500Z"),
          }),
          type: "approval_request",
          requestId: reqId,
          requestKind: "permission",
          reason: "Allow reading issue #57",
        } as OrchestrationV2TurnItem,
        {
          ...baseItem("sec1", 7, "2026-12-18T17:09:40.000Z"),
          type: "secret_request",
          label: "GitHub token",
          reason: "Authenticate requests",
          url: "https://example.com?token=should-never-appear",
          secretStatus: "saved",
        } as OrchestrationV2TurnItem,
      ],
      runtimeRequests: [
        {
          id: reqId,
          nodeId: NODE_ID,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "permission",
          status: "resolved",
          responseCapability: { type: "message" },
          createdAt: utc("2026-12-18T17:09:30.000Z"),
          resolvedAt: utc("2026-12-18T17:09:31.500Z"),
          decision: "accept",
        },
        {
          id: RuntimeRequestId.make("req-orphan"),
          nodeId: NODE_ID,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "command",
          status: "resolved",
          responseCapability: { type: "message" },
          createdAt: utc("2026-12-18T17:09:50.000Z"),
          resolvedAt: utc("2026-12-18T17:09:51.000Z"),
          decision: "decline",
        },
      ],
    });

    const events: readonly ToolGuideEvent[] = [
      {
        id: "ev-allow",
        threadId: THREAD_ID,
        at: "2026-12-18T17:09:00.000Z",
        tool: "issue_read",
        kind: "allow",
        detail: "Allowed by project rule",
      },
      {
        id: "ev-test",
        threadId: null,
        at: "2026-12-18T17:09:10.000Z",
        tool: "github",
        kind: "test",
        detail: "Connection test passed",
      },
      {
        id: "ev-future",
        threadId: THREAD_ID,
        at: "2026-12-18T17:11:00.000Z",
        tool: "issue_read",
        kind: "deny",
        detail: "Later denied",
      },
    ];

    const entries = guideActivity(projection, events);
    const rolledBack = guideActivity(
      {
        ...projection,
        runs: [
          { id: RUN_ID, status: "rolled_back" } as OrchestrationV2ThreadProjection["runs"][number],
        ],
      },
      events,
    );
    expect(rolledBack.some((entry) => entry.runId === RUN_ID)).toBe(false);

    expect(entries.map((entry) => entry.id)).toEqual([
      "event:ev-future",
      "item:t2",
      "item:cmd1",
      "item:t1",
      "req:req-orphan",
      "item:sec1",
      "item:app1",
      "event:ev-test",
      "event:ev-allow",
      "item:u1",
    ]);

    const userMessage = entries.find((entry) => entry.id === "item:u1")!;
    expect(userMessage.detail).toBe("Use issue #57 for the ferry times.");

    const issueRead = entries.find((entry) => entry.id === "item:t1")!;
    expect(issueRead.server).toBe("github");
    expect(issueRead.tool).toBe("issue_read");
    expect(issueRead.durationMs).toBe(284);
    expect(issueRead.permission).toBe("Allowed by project rule");
    expect(issueRead.request).not.toContain("sk-hidden-1234567890abcdef");
    expect(issueRead.result).toContain("Departs Pier 2 at 9:40 PM");
    expect(issueRead.result).not.toContain("BASE64SECRET");
    expect(parseRequestEntries(issueRead.request)).toEqual([
      { key: "owner", value: '"north-pier"' },
      { key: "repo", value: '"site"' },
      { key: "issue_number", value: "57" },
      { key: "api_key", value: '"[redacted]"' },
    ]);
    expect(canCreateActivityHandoff(issueRead)).toBe(true);
    expect(buildCopyRequestText(issueRead)).toBe(issueRead.request);

    const runningTool = entries.find((entry) => entry.id === "item:t2")!;
    expect(runningTool.status).toBe("working");
    expect(runningTool.durationMs).toBeNull();
    expect(canCreateActivityHandoff(runningTool)).toBe(false);

    const command = entries.find((entry) => entry.id === "item:cmd1")!;
    expect(command.request).not.toContain("ghp_1234567890abcdefghij123456");
    expect(command.result).toBe("Exit code 0");
    expect(command.result).not.toContain("raw verbose stdout");

    const secretReq = entries.find((entry) => entry.id === "item:sec1")!;
    expect(secretReq.request).toBeNull();
    expect(secretReq.result).toBeNull();
    expect(secretReq.detail).not.toContain("should-never-appear");

    const orphanReq = entries.find((entry) => entry.id === "req:req-orphan")!;
    expect(orphanReq.status).toBe("failed");
    expect(orphanReq.durationMs).toBe(1000);

    const approval = entries.find((entry) => entry.id === "item:app1")!;
    expect(approval.status).toBe("succeeded");
    expect(approval.durationMs).toBe(1500);
    expect(approval.permission).toBe("Approved");

    const testEvent = entries.find((entry) => entry.id === "event:ev-test")!;
    expect(testEvent.status).toBe("succeeded");
    expect(testEvent.server).toBe("github");
    expect(testEvent.tool).toBeNull();

    expect(countGuideActivities(entries)).toEqual({
      all: 10,
      tool: 3,
      setting: 6,
      message: 1,
    });
    expect(filterGuideActivities(entries, "tool").map((entry) => entry.id)).toEqual([
      "item:t2",
      "item:cmd1",
      "item:t1",
    ]);
  });

  it("handles omitted tool output and negative clock skew without fabricating durations", () => {
    const projection = makeProjection({
      turnItems: [
        {
          ...baseItem("omitted", 1, "2026-12-18T17:10:06.000Z", {
            completedAt: utc("2026-12-18T17:10:05.000Z"),
          }),
          type: "dynamic_tool",
          toolName: "github.issue_read",
          input: {},
          output: { secret: "must-not-show" },
          outputOmitted: true,
        } as OrchestrationV2TurnItem,
        {
          ...baseItem("cmd-fail", 2, "2026-12-18T17:11:00.000Z"),
          type: "command_execution",
          input: "ls missing",
          output: "No such file or directory",
          outputIndicatesFailure: true,
        } as OrchestrationV2TurnItem,
      ],
    });

    const entries = guideActivity(projection, []);
    const omitted = entries.find((entry) => entry.id === "item:omitted")!;
    expect(omitted.durationMs).toBeNull();
    expect(omitted.result).toBeNull();
    expect(canCreateActivityHandoff(omitted)).toBe(false);

    const cmdFail = entries.find((entry) => entry.id === "item:cmd-fail")!;
    expect(cmdFail.status).toBe("failed");
    expect(formatActivityDuration(null)).toBeNull();
    expect(formatActivityDuration(284)).toBe("284 ms");
    expect(formatActivityDuration(1500)).toBe("1.50 s");
  });
});
