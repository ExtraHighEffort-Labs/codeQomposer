import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { harborCommandConfirmed } from "./Harbor.logic";

import {
  canExecuteHarborApprovalDecision,
  commandItemTimestampMs,
  filterMessagesSince,
  formatHarborCommandOutput,
  harborApprovalDecisionKey,
  resolveHarborAgentName,
  selectHarborAssistantMessages,
  selectHarborCommandSource,
  selectHarborLastFile,
  selectHarborPendingApproval,
  terminalCommandId,
} from "./HarborEvidence.logic";
import type { DeckCommandItem, DeckFileChangeItem } from "./MachineWorkDeck.logic";

const ENV_ID = EnvironmentId.make("env-harbor");
const OTHER_ENV_ID = EnvironmentId.make("env-other");
const THREAD_ID = ThreadId.make("thread-harbor");
const OTHER_THREAD_ID = ThreadId.make("thread-other");
const RUN_ID = RunId.make("run-1");
const REQUEST_ID = RuntimeRequestId.make("req-1");
const PROVIDER_SESSION_ID = ProviderSessionId.make("ps-1");
const WORKSPACE_ROOT = "/workspace/app";
const CWD = "/workspace/app";

const T1 = DateTime.makeUnsafe("2026-12-18T18:00:00.000Z");
const T2 = DateTime.makeUnsafe("2026-12-18T18:01:00.000Z");
const T3 = DateTime.makeUnsafe("2026-12-18T18:02:00.000Z");
const T1_MS = DateTime.toEpochMillis(T1);
const T2_MS = DateTime.toEpochMillis(T2);
const T3_MS = DateTime.toEpochMillis(T3);

function baseItemFields(overrides?: {
  readonly id?: TurnItemId;
  readonly threadId?: ThreadId;
  readonly ordinal?: number;
}) {
  return {
    id: overrides?.id ?? TurnItemId.make("item-1"),
    threadId: overrides?.threadId ?? THREAD_ID,
    runId: RUN_ID,
    nodeId: NodeId.make("node-1"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: overrides?.ordinal ?? 1,
    status: "completed" as const,
    title: null,
    startedAt: T1,
    completedAt: T2,
    updatedAt: T2,
  };
}

function fileEdit(
  overrides: Partial<DeckFileChangeItem> & Pick<DeckFileChangeItem, "fileName">,
): DeckFileChangeItem {
  return {
    ...baseItemFields({ id: TurnItemId.make(`edit-${overrides.fileName}`) }),
    type: "file_change",
    ...overrides,
  };
}

function commandItem(
  overrides: Partial<DeckCommandItem> & Pick<DeckCommandItem, "id" | "input">,
): DeckCommandItem {
  return {
    ...baseItemFields({ id: overrides.id }),
    type: "command_execution",
    ...overrides,
  };
}

function approvalProjection(input?: {
  readonly requestKind?: "command" | "file-change" | "file-read" | "permission" | "mcp-elicitation";
  readonly command?: string | null;
  readonly omitNativeRef?: boolean;
  readonly responseCapability?: "live" | "not_resumable";
  readonly fullAccessOverride?: "ask_rule" | "provider_check";
  readonly prompt?: string;
  readonly reason?: string;
  readonly options?: Extract<
    OrchestrationV2ThreadProjection["turnItems"][number],
    { type: "approval_request" }
  >["options"];
  readonly status?: "pending" | "resolved";
}): OrchestrationV2ThreadProjection {
  const nativeRef = {
    driver: ProviderDriverKind.make("codex"),
    nativeId: "call-1",
    strength: "strong" as const,
  };
  const commandExecution =
    input?.command === null
      ? []
      : [
          commandItem({
            id: TurnItemId.make("cmd-1"),
            input: input?.command ?? "vp test run src/foo.test.ts",
            status: "pending",
            nativeItemRef: input?.omitNativeRef ? null : nativeRef,
            completedAt: null,
          }),
        ];
  const approvalRequestItem: OrchestrationV2ThreadProjection["turnItems"][number] = {
    ...baseItemFields({ id: TurnItemId.make("approval-item-1"), ordinal: 2 }),
    type: "approval_request",
    requestId: REQUEST_ID,
    requestKind: input?.requestKind ?? "command",
    status: "pending",
    completedAt: null,
    nativeItemRef: input?.omitNativeRef ? null : nativeRef,
    ...(input?.prompt !== undefined ? { prompt: input.prompt } : {}),
    ...(input?.reason !== undefined ? { reason: input.reason } : {}),
    ...(input?.fullAccessOverride !== undefined
      ? { fullAccessOverride: input.fullAccessOverride }
      : {}),
    ...(input?.options !== undefined ? { options: input.options } : {}),
  };
  const turnItems = [...commandExecution, approvalRequestItem];
  return {
    thread: { id: THREAD_ID },
    runs: [],
    messages: [],
    plans: [],
    checkpoints: [],
    providerSessions: [
      {
        id: PROVIDER_SESSION_ID,
        cwd: CWD,
      },
    ],
    runtimeRequests: [
      {
        id: REQUEST_ID,
        kind: input?.requestKind ?? "command",
        status: input?.status ?? "pending",
        createdAt: T2,
        responseCapability:
          input?.responseCapability === "not_resumable"
            ? { type: "not_resumable", reason: "Session ended." }
            : { type: "live", providerSessionId: PROVIDER_SESSION_ID },
      },
    ],
    turnItems,
    visibleTurnItems: turnItems.map((item) => ({
      item,
      visibility: "local" as const,
      sourceThreadId: THREAD_ID,
    })),
  } as unknown as OrchestrationV2ThreadProjection;
}

describe("HarborEvidence.logic", () => {
  it("requires a local receipt for this command in the selected conversation", () => {
    const projection = approvalProjection();
    const rows = projection.visibleTurnItems;
    expect(harborCommandConfirmed(THREAD_ID, "cmd-1", rows)).toBe(true);
    expect(
      selectHarborCommandSource({ activityCommands: [], projection, terminalSessions: null })?.tone,
    ).toBe("pending");
    expect(harborCommandConfirmed(THREAD_ID, "cmd-2", rows)).toBe(false);
    expect(harborCommandConfirmed(THREAD_ID, "approval-item-1", rows)).toBe(false);
    expect(
      harborCommandConfirmed(
        THREAD_ID,
        "cmd-1",
        rows.map((row) => ({
          ...row,
          sourceThreadId: ThreadId.make("another-thread"),
        })),
      ),
    ).toBe(false);
  });

  it("selects the active or latest valid project-relative file and rejects traversal paths", () => {
    const result = selectHarborLastFile({
      threadId: THREAD_ID,
      cwd: CWD,
      workspaceRoot: WORKSPACE_ROOT,
      activityEdits: [
        fileEdit({ fileName: `${WORKSPACE_ROOT}/src/first.ts`, status: "completed" }),
        fileEdit({ fileName: "src/second.ts", status: "running" }),
        fileEdit({ fileName: "../outside.ts", status: "running" }),
      ],
      checkpointFiles: [
        {
          path: "src/checkpoint.ts",
          fileName: "checkpoint.ts",
          additions: 1,
          deletions: 0,
          hasDiffCounts: true,
          active: false,
          kind: "modified",
        },
      ],
      visibleTurnItems: [],
    });
    expect(result).toEqual({ path: "src/second.ts", line: null });

    const fallbackLatest = selectHarborLastFile({
      threadId: THREAD_ID,
      cwd: CWD,
      workspaceRoot: WORKSPACE_ROOT,
      activityEdits: [
        fileEdit({ fileName: "src/earlier.ts", status: "completed" }),
        fileEdit({ fileName: "src/later.ts", status: "completed" }),
        fileEdit({ fileName: "/other/repo/secret.ts", status: "completed" }),
      ],
      checkpointFiles: [
        {
          path: "src/checkpoint.ts",
          fileName: "checkpoint.ts",
          additions: 1,
          deletions: 0,
          hasDiffCounts: true,
          active: false,
          kind: "modified",
        },
      ],
      visibleTurnItems: [],
    });
    expect(fallbackLatest).toEqual({ path: "src/later.ts", line: null });
  });

  it("collects deduplicated assistant messages since sinceMs including bounded timeline items", () => {
    const projection = {
      messages: [
        {
          id: MessageId.make("m-old"),
          threadId: THREAD_ID,
          role: "assistant" as const,
          text: "Before disconnect",
          createdAt: T1,
          updatedAt: T1,
        },
        {
          id: MessageId.make("m-notif"),
          threadId: THREAD_ID,
          role: "assistant" as const,
          notification: { type: "info" },
          text: "Skip notification",
          createdAt: T2,
          updatedAt: T2,
        },
        {
          id: MessageId.make("m-script"),
          threadId: THREAD_ID,
          role: "assistant" as const,
          workflowScript: true,
          text: "Skip script",
          createdAt: T2,
          updatedAt: T2,
        },
        {
          id: MessageId.make("m-user"),
          threadId: THREAD_ID,
          role: "user" as const,
          text: "User prompt",
          createdAt: T2,
          updatedAt: T2,
        },
        {
          id: MessageId.make("m-other"),
          threadId: OTHER_THREAD_ID,
          role: "assistant" as const,
          text: "Wrong thread",
          createdAt: T2,
          updatedAt: T2,
        },
        {
          id: MessageId.make("m-dup"),
          threadId: THREAD_ID,
          role: "assistant" as const,
          text: "Updated after disconnect",
          createdAt: T1,
          updatedAt: T3,
        },
      ],
      visibleTurnItems: [
        {
          visibility: "local" as const,
          sourceThreadId: THREAD_ID,
          item: {
            ...baseItemFields({ id: TurnItemId.make("ti-dup") }),
            type: "assistant_message" as const,
            messageId: MessageId.make("m-dup"),
            text: "Older copy",
            streaming: false,
            updatedAt: T2,
          },
        },
        {
          visibility: "local" as const,
          sourceThreadId: THREAD_ID,
          item: {
            ...baseItemFields({ id: TurnItemId.make("ti-paged") }),
            type: "assistant_message" as const,
            messageId: MessageId.make("m-paged"),
            text: "Paged reply  ",
            streaming: false,
            updatedAt: T2,
          },
        },
      ],
    } as unknown as Pick<OrchestrationV2ThreadProjection, "messages" | "visibleTurnItems">;

    expect(selectHarborAssistantMessages(projection, THREAD_ID, T2_MS)).toEqual([
      { id: "m-paged", atMs: T2_MS, text: "Paged reply" },
      { id: "m-dup", atMs: T3_MS, text: "Updated after disconnect" },
    ]);
    expect(selectHarborAssistantMessages(projection, THREAD_ID, Number.NaN)).toEqual([]);
    expect(filterMessagesSince([{ id: "m1", atMs: T1_MS, text: "old" }], T2_MS)).toEqual([]);
  });

  it("allows inline decision only for live, simple, permitted, unlocked command approvals", () => {
    const allowed = selectHarborPendingApproval({
      projection: approvalProjection({
        command: "vp test run src/foo.test.ts",
        reason: "Run test",
      }),
      environmentId: ENV_ID,
      threadId: THREAD_ID,
      pendingRuntimeRequest: null,
      connected: true,
      threadLive: true,
      scopeMatches: true,
      grantKnown: true,
      canOperate: true,
      drafting: false,
      lockedKeys: new Set(),
    });
    expect(allowed).toEqual({
      id: REQUEST_ID,
      requestKind: "command",
      hasCommand: true,
      detail: "vp test run src/foo.test.ts\nRun test",
      atMs: T2_MS,
      canDecide: true,
    });

    const lockedKey = harborApprovalDecisionKey(ENV_ID, THREAD_ID, REQUEST_ID);
    const blockedCases = [
      { name: "offline", projection: approvalProjection(), connected: false },
      { name: "cached thread", projection: approvalProjection(), threadLive: false },
      { name: "host mismatch", projection: approvalProjection(), scopeMatches: false },
      { name: "unknown grant", projection: approvalProjection(), grantKnown: false },
      { name: "missing operate", projection: approvalProjection(), canOperate: false },
      { name: "drafting", projection: approvalProjection(), drafting: true },
      { name: "replay locked", projection: approvalProjection(), lockedKeys: new Set([lockedKey]) },
      {
        name: "not resumable",
        projection: approvalProjection({ responseCapability: "not_resumable" }),
      },
      {
        name: "full access override",
        projection: approvalProjection({ fullAccessOverride: "ask_rule" }),
      },
      { name: "file change", projection: approvalProjection({ requestKind: "file-change" }) },
      { name: "missing native command", projection: approvalProjection({ omitNativeRef: true }) },
      { name: "multiline command", projection: approvalProjection({ command: "ls\nrm -rf /" }) },
      {
        name: "warned accept option",
        projection: approvalProjection({
          options: [
            { decision: "accept", label: "Approve", warning: "Runs outside sandbox" },
            { decision: "decline", label: "Decline" },
          ],
        }),
      },
      {
        name: "missing decline option",
        projection: approvalProjection({
          options: [{ decision: "accept", label: "Approve" }],
        }),
      },
    ] as const;

    for (const testCase of blockedCases) {
      const result = selectHarborPendingApproval({
        projection: testCase.projection,
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        pendingRuntimeRequest: null,
        connected: "connected" in testCase ? testCase.connected : true,
        threadLive: "threadLive" in testCase ? testCase.threadLive : true,
        scopeMatches: "scopeMatches" in testCase ? testCase.scopeMatches : true,
        grantKnown: "grantKnown" in testCase ? testCase.grantKnown : true,
        canOperate: "canOperate" in testCase ? testCase.canOperate : true,
        drafting: "drafting" in testCase ? testCase.drafting : false,
        lockedKeys: "lockedKeys" in testCase ? testCase.lockedKeys : new Set(),
      });
      expect(result?.canDecide, testCase.name).toBe(false);
    }
  });

  it("re-verifies host, thread, freshness, and request id before executing an approval", () => {
    const freshProjection = approvalProjection({ command: "git status" });
    expect(
      canExecuteHarborApprovalDecision({
        requestedId: "stale-id",
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        refEnvironmentId: ENV_ID,
        refThreadId: THREAD_ID,
        connected: true,
        threadLive: true,
        hasOperateScope: true,
        drafting: false,
        freshProjection,
        pendingRuntimeRequest: null,
        lockedKeys: new Set(),
      }),
    ).toBeNull();

    expect(
      canExecuteHarborApprovalDecision({
        requestedId: REQUEST_ID,
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        refEnvironmentId: OTHER_ENV_ID,
        refThreadId: THREAD_ID,
        connected: true,
        threadLive: true,
        hasOperateScope: true,
        drafting: false,
        freshProjection,
        pendingRuntimeRequest: null,
        lockedKeys: new Set(),
      }),
    ).toBeNull();

    expect(
      canExecuteHarborApprovalDecision({
        requestedId: REQUEST_ID,
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        refEnvironmentId: ENV_ID,
        refThreadId: THREAD_ID,
        connected: true,
        threadLive: true,
        hasOperateScope: true,
        drafting: false,
        freshProjection: approvalProjection({ status: "resolved" }),
        pendingRuntimeRequest: null,
        lockedKeys: new Set(),
      }),
    ).toBeNull();

    expect(
      canExecuteHarborApprovalDecision({
        requestedId: REQUEST_ID,
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        refEnvironmentId: ENV_ID,
        refThreadId: THREAD_ID,
        connected: true,
        threadLive: true,
        hasOperateScope: true,
        drafting: false,
        freshProjection,
        pendingRuntimeRequest: null,
        lockedKeys: new Set(),
      })?.id,
    ).toBe(REQUEST_ID);
  });

  it("formats plain command output, timestamps, terminal IDs, and branded agent names", () => {
    expect(formatHarborCommandOutput("\u001b[32mPASS\u001b[0m tests\n\n", false)).toBe(
      "PASS tests",
    );
    expect(terminalCommandId("term-9")).toBe("terminal:term-9");
    expect(
      commandItemTimestampMs(
        commandItem({
          id: TurnItemId.make("cmd-run"),
          input: "pnpm dev",
          status: "running",
          startedAt: T1,
          completedAt: null,
          updatedAt: T3,
        }),
      ),
    ).toBe(T1_MS);
    expect(
      commandItemTimestampMs(
        commandItem({
          id: TurnItemId.make("cmd-done"),
          input: "pnpm test",
          status: "completed",
          startedAt: T1,
          completedAt: T2,
          updatedAt: T3,
        }),
      ),
    ).toBe(T2_MS);

    const instanceId = ProviderInstanceId.make("claudeAgent");
    const providers = [
      {
        instanceId,
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude Studio",
        enabled: true,
        installed: true,
        status: "ready",
        availability: "available",
        auth: { status: "authenticated" },
        models: [],
      },
    ] as unknown as ReadonlyArray<ServerProvider>;
    expect(
      resolveHarborAgentName({
        thread: { providerInstanceId: instanceId, runtime: null, latestRun: null },
        projection: null,
        providers,
        settings: {
          providerInstances: {},
        },
      }),
    ).toBe("Claude Studio");
  });
});
