import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ScheduledTaskRunSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  almanacApprovalDecisionKey,
  evaluateAlmanacApprovalDecision,
  evaluateAlmanacStopRequest,
  resolveAlmanacRunMatch,
  selectAlmanacLatestCommandItem,
  selectAlmanacRunApproval,
  selectAlmanacRunResult,
  selectAlmanacRunSteps,
  type AlmanacStepLabels,
} from "./AlmanacEvidence.logic";

const ENV_ID = EnvironmentId.make("env-almanac");
const TASK_ID = ScheduledTaskId.make("task-morning");
const OTHER_TASK_ID = ScheduledTaskId.make("task-other");
const THREAD_ID = ThreadId.make("thread-run");
const PARENT_THREAD_ID = ThreadId.make("thread-parent");
const RUN_ID = RunId.make("run-42");
const OTHER_RUN_ID = RunId.make("run-41");
const USER_MSG_ID = MessageId.make("msg-task-42");
const OTHER_USER_MSG_ID = MessageId.make("msg-task-41");
const ROOT_NODE_ID = NodeId.make("node-root");
const APPROVAL_NODE_ID = NodeId.make("node-approval");
const PROVIDER_SESSION_ID = ProviderSessionId.make("ps-1");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pt-1");
const REQUEST_ID = RuntimeRequestId.make("req-42");
const OTHER_REQUEST_ID = RuntimeRequestId.make("req-41");
const ATTEMPT_OLD = RunAttemptId.make("attempt-1");
const ATTEMPT_ACTIVE = RunAttemptId.make("attempt-2");

const T1 = DateTime.makeUnsafe("2026-12-18T12:00:00.000Z");
const T2 = DateTime.makeUnsafe("2026-12-18T12:02:00.000Z");
const T3 = DateTime.makeUnsafe("2026-12-18T12:03:00.000Z");
const T1_ISO = DateTime.formatIso(T1);
const T2_ISO = DateTime.formatIso(T2);

const LABELS: AlmanacStepLabels = {
  command: "Command",
  fileChange: "File change",
  fileSearch: "File search",
  webSearch: "Web search",
  toolCall: "Tool call",
  subagent: "Subagent",
  error: "Error",
  stopped: "Stopped",
  approvalCommand: "Command approval",
  approvalFileChange: "File change approval",
  approvalFileRead: "File access approval",
  approvalPermission: "Permission approval",
  approvalMcp: "App access approval",
};

const NATIVE_REF = {
  driver: ProviderDriverKind.make("codex"),
  nativeId: "call-42",
  strength: "strong" as const,
};

function runSummary(overrides?: Partial<ScheduledTaskRunSummary>): ScheduledTaskRunSummary {
  return {
    taskId: TASK_ID,
    threadId: THREAD_ID,
    runId: RUN_ID,
    status: "running",
    startedAt: T1_ISO,
    completedAt: null,
    approvalCount: 1,
    number: 42,
    ...overrides,
  };
}

function baseItem(overrides?: {
  readonly id?: TurnItemId;
  readonly threadId?: ThreadId;
  readonly runId?: RunId;
  readonly nodeId?: NodeId;
  readonly ordinal?: number;
  readonly startedAt?: DateTime.Utc | null;
  readonly completedAt?: DateTime.Utc | null;
  readonly updatedAt?: DateTime.Utc;
}) {
  return {
    id: overrides?.id ?? TurnItemId.make("item-1"),
    threadId: overrides?.threadId ?? THREAD_ID,
    runId: overrides?.runId ?? RUN_ID,
    nodeId: overrides?.nodeId ?? ROOT_NODE_ID,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: overrides?.ordinal ?? 1,
    status: "completed" as const,
    title: null,
    startedAt: overrides?.startedAt === undefined ? T1 : overrides.startedAt,
    completedAt: overrides?.completedAt === undefined ? T2 : overrides.completedAt,
    updatedAt: overrides?.updatedAt ?? T2,
  };
}

function localRow(
  item: OrchestrationV2TurnItem,
  position: number,
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility: "local",
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  };
}

function inheritedRow(
  item: OrchestrationV2TurnItem,
  position: number,
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility: "inherited",
    sourceThreadId: PARENT_THREAD_ID,
    sourceItemId: item.id,
    item: { ...item, threadId: PARENT_THREAD_ID },
  };
}

function buildProjection(input?: {
  readonly threadId?: ThreadId;
  readonly deletedAt?: DateTime.Utc | null;
  readonly runStatus?: OrchestrationV2ThreadProjection["runs"][number]["status"];
  readonly rootNodeId?: NodeId | null;
  readonly providerThreadId?: ProviderThreadId | null;
  readonly activeAttemptId?: RunAttemptId | null;
  readonly messageTaskId?: ScheduledTaskId | undefined;
  readonly omitUserMessage?: boolean;
  readonly onlyInheritedUserMessage?: boolean;
  readonly requestKind?: "command" | "file-change" | "file-read" | "permission" | "mcp-elicitation";
  readonly command?: string | null;
  readonly omitNativeRef?: boolean;
  readonly responseCapability?: "live" | "not_resumable";
  readonly fullAccessOverride?: "ask_rule" | "provider_check";
  readonly options?: Extract<OrchestrationV2TurnItem, { type: "approval_request" }>["options"];
  readonly requestStatus?: "pending" | "resolved";
  readonly extraMessages?: OrchestrationV2ThreadProjection["messages"];
  readonly extraRows?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly attempts?: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["attempts"][number], "id" | "runId" | "rootNodeId">
  >;
  readonly nodes?: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["nodes"][number], "id" | "parentNodeId" | "rootNodeId">
  >;
}): OrchestrationV2ThreadProjection {
  const userMessageItem: OrchestrationV2TurnItem = {
    ...baseItem({ id: TurnItemId.make("ti-user"), ordinal: 0 }),
    type: "user_message",
    createdBy: "user",
    creationSource: "web",
    messageId: USER_MSG_ID,
    ...(input?.messageTaskId === undefined ? {} : { scheduledTaskId: input.messageTaskId }),
    inputIntent: "turn_start",
    text: "Run checks",
    attachments: [],
  };
  const commandItem: OrchestrationV2TurnItem[] =
    input?.command === null
      ? []
      : [
          {
            ...baseItem({
              id: TurnItemId.make("cmd-1"),
              ordinal: 1,
              startedAt: T1,
              completedAt: T2,
            }),
            type: "command_execution",
            input: input?.command ?? "vp run test:mobile",
            status: "pending",
            nativeItemRef: input?.omitNativeRef ? null : NATIVE_REF,
            output: "\u001b[32mready\u001b[0m",
          },
        ];
  const approvalItem: OrchestrationV2TurnItem = {
    ...baseItem({
      id: TurnItemId.make("approval-1"),
      nodeId: APPROVAL_NODE_ID,
      ordinal: 2,
      startedAt: T2,
      completedAt: null,
      updatedAt: T2,
    }),
    type: "approval_request",
    requestId: REQUEST_ID,
    requestKind: input?.requestKind ?? "command",
    status: "pending",
    nativeItemRef: input?.omitNativeRef ? null : NATIVE_REF,
    reason: "Run phone checks",
    ...(input?.fullAccessOverride ? { fullAccessOverride: input.fullAccessOverride } : {}),
    ...(input?.options !== undefined ? { options: input.options } : {}),
  };
  const baseRows: OrchestrationV2ProjectedTurnItem[] = [
    ...(input?.omitUserMessage
      ? []
      : [
          input?.onlyInheritedUserMessage
            ? inheritedRow(userMessageItem, 0)
            : localRow(userMessageItem, 0),
        ]),
    ...commandItem.map((item, idx) => localRow(item, idx + 1)),
    localRow(approvalItem, 2),
    ...(input?.extraRows ?? []),
  ];
  const messages = [
    ...(input?.omitUserMessage || input?.onlyInheritedUserMessage
      ? []
      : [
          {
            id: USER_MSG_ID,
            threadId: input?.threadId ?? THREAD_ID,
            runId: RUN_ID,
            nodeId: ROOT_NODE_ID,
            role: "user" as const,
            createdBy: "user" as const,
            creationSource: "web" as const,
            ...(input?.messageTaskId === undefined ? {} : { scheduledTaskId: input.messageTaskId }),
            text: "Run checks",
            attachments: [],
            streaming: false,
            createdAt: T1,
            updatedAt: T1,
          },
        ]),
    ...(input?.extraMessages ?? []),
  ];

  return {
    thread: {
      id: input?.threadId ?? THREAD_ID,
      deletedAt: input?.deletedAt ?? null,
    },
    runs: [
      {
        id: RUN_ID,
        threadId: THREAD_ID,
        ordinal: 1,
        userMessageId: USER_MSG_ID,
        rootNodeId: input?.rootNodeId === undefined ? ROOT_NODE_ID : input.rootNodeId,
        providerThreadId:
          input?.providerThreadId === undefined ? PROVIDER_THREAD_ID : input.providerThreadId,
        activeAttemptId: input?.activeAttemptId ?? null,
        status: input?.runStatus ?? "running",
      },
    ],
    attempts: input?.attempts ?? [],
    nodes: input?.nodes ?? [],
    subagents: [],
    providerSessions: [{ id: PROVIDER_SESSION_ID, cwd: "/workspace" }],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [
      {
        id: REQUEST_ID,
        nodeId: APPROVAL_NODE_ID,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: input?.requestKind ?? "command",
        status: input?.requestStatus ?? "pending",
        responseCapability:
          input?.responseCapability === "not_resumable"
            ? { type: "not_resumable", reason: "Session ended" }
            : { type: "live", providerSessionId: PROVIDER_SESSION_ID },
        createdAt: T2,
        resolvedAt: null,
      },
    ],
    messages,
    plans: [],
    turnItems: baseRows.map((row) => row.item),
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: baseRows,
    updatedAt: T3,
  } as unknown as OrchestrationV2ThreadProjection;
}

describe("AlmanacEvidence.logic", () => {
  it("matches only the exact task, thread, non-deleted, non-rolled-back, locally owned run", () => {
    const valid = buildProjection({ messageTaskId: TASK_ID });
    expect(
      resolveAlmanacRunMatch({ taskId: TASK_ID, run: runSummary(), projection: valid })?.runId,
    ).toBe(RUN_ID);

    expect(
      resolveAlmanacRunMatch({
        taskId: TASK_ID,
        run: runSummary({ taskId: OTHER_TASK_ID }),
        projection: valid,
      }),
    ).toBeNull();
    expect(
      resolveAlmanacRunMatch({
        taskId: TASK_ID,
        run: runSummary(),
        projection: buildProjection({ threadId: PARENT_THREAD_ID, messageTaskId: TASK_ID }),
      }),
    ).toBeNull();
    expect(
      resolveAlmanacRunMatch({
        taskId: TASK_ID,
        run: runSummary(),
        projection: buildProjection({ deletedAt: T2, messageTaskId: TASK_ID }),
      }),
    ).toBeNull();
    expect(
      resolveAlmanacRunMatch({
        taskId: TASK_ID,
        run: runSummary(),
        projection: buildProjection({ runStatus: "rolled_back", messageTaskId: TASK_ID }),
      }),
    ).toBeNull();
    expect(
      resolveAlmanacRunMatch({
        taskId: TASK_ID,
        run: runSummary(),
        projection: buildProjection({ messageTaskId: OTHER_TASK_ID }),
      }),
    ).toBeNull();
    expect(
      resolveAlmanacRunMatch({
        taskId: TASK_ID,
        run: runSummary(),
        projection: buildProjection({ messageTaskId: undefined }),
      }),
    ).toBeNull();
    expect(
      resolveAlmanacRunMatch({
        taskId: TASK_ID,
        run: runSummary(),
        projection: buildProjection({ omitUserMessage: true }),
      }),
    ).toBeNull();
    expect(
      resolveAlmanacRunMatch({
        taskId: TASK_ID,
        run: runSummary(),
        projection: buildProjection({ messageTaskId: TASK_ID, onlyInheritedUserMessage: true }),
      }),
    ).toBeNull();
    const contradicted = buildProjection({ messageTaskId: TASK_ID });
    expect(
      resolveAlmanacRunMatch({
        taskId: TASK_ID,
        run: runSummary(),
        projection: {
          ...contradicted,
          messages: contradicted.messages.map((message) =>
            message.id === USER_MSG_ID ? { ...message, scheduledTaskId: undefined } : message,
          ),
        } as unknown as OrchestrationV2ThreadProjection,
      }),
    ).toBeNull();
  });

  it("keeps a run with the automation that started it across restarts and later messages", () => {
    const restartId = MessageId.make("msg-restart");
    const restarted = (startedBy: ScheduledTaskId | undefined, joinedBy?: ScheduledTaskId) => {
      const tag = joinedBy === undefined ? {} : { scheduledTaskId: joinedBy };
      const projection = buildProjection({ messageTaskId: startedBy });
      const prompt = projection.visibleTurnItems[0]!.item as Extract<
        OrchestrationV2TurnItem,
        { type: "user_message" }
      >;
      const steer = {
        ...baseItem({ id: TurnItemId.make("ti-restart"), ordinal: 3 }),
        type: "user_message" as const,
        createdBy: "user" as const,
        creationSource: "web" as const,
        messageId: restartId,
        inputIntent: "steer" as const,
        text: "Start over",
        attachments: [],
        ...tag,
      };
      return {
        ...projection,
        runs: [{ ...projection.runs[0]!, userMessageId: restartId }],
        messages: [
          ...projection.messages,
          { ...projection.messages[0]!, id: restartId, scheduledTaskId: undefined, ...tag },
        ],
        visibleTurnItems: [
          localRow(prompt, 0),
          ...projection.visibleTurnItems.slice(1),
          localRow(steer, 3),
        ],
      } as OrchestrationV2ThreadProjection;
    };
    const match = (projection: OrchestrationV2ThreadProjection, runId = RUN_ID) =>
      resolveAlmanacRunMatch({ taskId: TASK_ID, run: runSummary({ runId }), projection })?.runId;

    expect(match(restarted(TASK_ID))).toBe(RUN_ID);
    expect(match(restarted(undefined, TASK_ID))).toBeUndefined();

    // A server restart continues the run as a new one.
    const continuationId = RunId.make("run-43");
    const source = restarted(TASK_ID);
    const continued = {
      ...source,
      runs: [
        ...source.runs,
        {
          ...source.runs[0]!,
          id: continuationId,
          ordinal: 2,
          userMessageId: MessageId.make("msg-continue"),
          restartContinuationOfRunId: RUN_ID,
        },
      ],
    };
    expect(match(continued, continuationId)).toBe(continuationId);
  });

  it("excludes inherited and other-run approvals and restricts inline decisions to simple safe live ones", () => {
    const projection = buildProjection({
      messageTaskId: TASK_ID,
      extraRows: [
        inheritedRow(
          {
            ...baseItem({ id: TurnItemId.make("inh-app"), nodeId: APPROVAL_NODE_ID, ordinal: 0 }),
            type: "approval_request",
            requestId: OTHER_REQUEST_ID,
            requestKind: "command",
            status: "pending",
          },
          0,
        ),
        localRow(
          {
            ...baseItem({
              id: TurnItemId.make("other-app"),
              runId: OTHER_RUN_ID,
              nodeId: APPROVAL_NODE_ID,
              ordinal: 0,
            }),
            type: "approval_request",
            requestId: OTHER_REQUEST_ID,
            requestKind: "command",
            status: "pending",
          },
          0,
        ),
      ],
    });
    const verifiedRun = resolveAlmanacRunMatch({
      taskId: TASK_ID,
      run: runSummary(),
      projection,
    })!;
    const allowed = selectAlmanacRunApproval({
      projection,
      verifiedRun,
      environmentId: ENV_ID,
      connected: true,
      threadLive: true,
      grantKnown: true,
      canRead: true,
      canOperate: true,
      drafting: false,
      lockedKeys: new Set(),
    });
    expect(allowed).toEqual({
      id: REQUEST_ID,
      requestKind: "command",
      hasCommand: true,
      detail: "vp run test:mobile\nRun phone checks",
      at: T2_ISO,
      canDecide: true,
      blockReason: null,
    });

    const lockedKey = almanacApprovalDecisionKey(ENV_ID, THREAD_ID, REQUEST_ID);
    const blockedCases = [
      {
        name: "offline",
        connected: false,
        projection,
        expected: "offline",
      },
      {
        name: "unknown grant",
        grantKnown: false,
        projection,
        expected: "permission_denied",
      },
      {
        name: "missing operate",
        canOperate: false,
        projection,
        expected: "permission_denied",
      },
      {
        name: "missing read",
        canRead: false,
        projection,
        expected: "permission_denied",
      },
      {
        name: "not live",
        threadLive: false,
        projection,
        expected: "thread_not_live",
      },
      {
        name: "drafting",
        drafting: true,
        projection,
        expected: "drafting",
      },
      {
        name: "already locked",
        lockedKeys: new Set([lockedKey]),
        projection,
        expected: "already_handled",
      },
      {
        name: "file change",
        projection: buildProjection({ messageTaskId: TASK_ID, requestKind: "file-change" }),
        expected: "not_safe_simple",
      },
      {
        name: "not resumable",
        projection: buildProjection({
          messageTaskId: TASK_ID,
          responseCapability: "not_resumable",
        }),
        expected: "not_safe_simple",
      },
      {
        name: "full access override",
        projection: buildProjection({ messageTaskId: TASK_ID, fullAccessOverride: "ask_rule" }),
        expected: "not_safe_simple",
      },
      {
        name: "missing native command",
        projection: buildProjection({ messageTaskId: TASK_ID, omitNativeRef: true }),
        expected: "not_safe_simple",
      },
      {
        name: "multiline command",
        projection: buildProjection({ messageTaskId: TASK_ID, command: "ls\nrm -rf /" }),
        expected: "not_safe_simple",
      },
      {
        name: "overlong command",
        projection: buildProjection({ messageTaskId: TASK_ID, command: "echo " + "x".repeat(60) }),
        expected: "not_safe_simple",
      },
      {
        name: "warned option",
        projection: buildProjection({
          messageTaskId: TASK_ID,
          options: [
            { decision: "accept", label: "Approve", warning: "Outside sandbox" },
            { decision: "decline", label: "Decline" },
          ],
        }),
        expected: "not_safe_simple",
      },
      {
        name: "session-only accept",
        projection: buildProjection({
          messageTaskId: TASK_ID,
          options: [
            { decision: "acceptForSession", label: "Session" },
            { decision: "decline", label: "Decline" },
          ],
        }),
        expected: "not_safe_simple",
      },
    ] as const;

    for (const testCase of blockedCases) {
      const targetRun = resolveAlmanacRunMatch({
        taskId: TASK_ID,
        run: runSummary(),
        projection: testCase.projection,
      })!;
      const result = selectAlmanacRunApproval({
        projection: testCase.projection,
        verifiedRun: targetRun,
        environmentId: ENV_ID,
        connected: "connected" in testCase ? testCase.connected : true,
        threadLive: "threadLive" in testCase ? testCase.threadLive : true,
        grantKnown: "grantKnown" in testCase ? testCase.grantKnown : true,
        canRead: "canRead" in testCase ? testCase.canRead : true,
        canOperate: "canOperate" in testCase ? testCase.canOperate : true,
        drafting: "drafting" in testCase ? testCase.drafting : false,
        lockedKeys: "lockedKeys" in testCase ? testCase.lockedKeys : new Set(),
      });
      expect(result?.canDecide, testCase.name).toBe(false);
      expect(result?.blockReason, testCase.name).toBe(testCase.expected);
    }
  });

  it("rechecks live identity, scopes, ownership, and interruptibility for decide and stop", () => {
    const oldRoot = NodeId.make("old-root");
    const base = buildProjection({
      messageTaskId: TASK_ID,
      activeAttemptId: ATTEMPT_ACTIVE,
      attempts: [
        { id: ATTEMPT_OLD, runId: RUN_ID, rootNodeId: oldRoot },
        { id: ATTEMPT_ACTIVE, runId: RUN_ID, rootNodeId: ROOT_NODE_ID },
      ],
      nodes: [{ id: APPROVAL_NODE_ID, parentNodeId: ROOT_NODE_ID, rootNodeId: ROOT_NODE_ID }],
      extraRows: [
        localRow(
          {
            ...baseItem({ id: TurnItemId.make("old-approval"), nodeId: oldRoot }),
            type: "approval_request",
            requestId: OTHER_REQUEST_ID,
            requestKind: "command",
            status: "pending",
            nativeItemRef: NATIVE_REF,
          },
          0,
        ),
        // Late output from the interrupted attempt reuses the command's native id.
        localRow(
          {
            ...baseItem({ id: TurnItemId.make("old-command"), nodeId: oldRoot }),
            type: "command_execution",
            input: "echo old",
            nativeItemRef: NATIVE_REF,
          },
          3,
        ),
      ],
    });
    const freshProjection = {
      ...base,
      runtimeRequests: [
        { ...base.runtimeRequests[0]!, id: OTHER_REQUEST_ID, nodeId: oldRoot },
        ...base.runtimeRequests,
      ],
    };
    expect(
      evaluateAlmanacApprovalDecision({
        requestedId: REQUEST_ID,
        environmentId: ENV_ID,
        taskId: TASK_ID,
        run: runSummary(),
        connected: true,
        threadLive: true,
        grantKnown: true,
        hasReadScope: true,
        hasOperateScope: true,
        drafting: false,
        freshProjection,
        lockedKeys: new Set(),
      }),
    ).toMatchObject({
      ok: true,
      threadId: THREAD_ID,
      runId: RUN_ID,
      approval: { id: REQUEST_ID, detail: "vp run test:mobile\nRun phone checks" },
    });

    expect(
      evaluateAlmanacApprovalDecision({
        requestedId: OTHER_REQUEST_ID,
        environmentId: ENV_ID,
        taskId: TASK_ID,
        run: runSummary(),
        connected: true,
        threadLive: true,
        grantKnown: true,
        hasReadScope: true,
        hasOperateScope: true,
        drafting: false,
        freshProjection,
        lockedKeys: new Set(),
      }),
    ).toEqual({ ok: false, reason: "request_mismatch" });

    expect(
      evaluateAlmanacApprovalDecision({
        requestedId: REQUEST_ID,
        environmentId: ENV_ID,
        taskId: TASK_ID,
        run: runSummary(),
        connected: true,
        threadLive: true,
        grantKnown: true,
        hasReadScope: true,
        hasOperateScope: false,
        drafting: false,
        freshProjection,
        lockedKeys: new Set(),
      }),
    ).toEqual({ ok: false, reason: "permission_denied" });

    expect(
      evaluateAlmanacApprovalDecision({
        requestedId: REQUEST_ID,
        environmentId: ENV_ID,
        taskId: TASK_ID,
        run: runSummary(),
        connected: true,
        threadLive: true,
        grantKnown: true,
        hasReadScope: true,
        hasOperateScope: true,
        drafting: false,
        freshProjection: buildProjection({ messageTaskId: OTHER_TASK_ID }),
        lockedKeys: new Set(),
      }),
    ).toEqual({ ok: false, reason: "ownership_unverified" });

    expect(
      evaluateAlmanacStopRequest({
        taskId: TASK_ID,
        run: runSummary(),
        connected: true,
        threadLive: true,
        grantKnown: true,
        hasReadScope: true,
        hasOperateScope: true,
        freshProjection,
      }),
    ).toEqual({ ok: true, threadId: THREAD_ID, runId: RUN_ID });

    expect(
      evaluateAlmanacStopRequest({
        taskId: TASK_ID,
        run: runSummary({ taskId: OTHER_TASK_ID }),
        connected: true,
        threadLive: true,
        grantKnown: true,
        hasReadScope: true,
        hasOperateScope: true,
        freshProjection,
      }),
    ).toEqual({ ok: false, reason: "target_mismatch" });

    expect(
      evaluateAlmanacStopRequest({
        taskId: TASK_ID,
        run: runSummary(),
        connected: true,
        threadLive: false,
        grantKnown: true,
        hasReadScope: true,
        hasOperateScope: true,
        freshProjection,
      }),
    ).toEqual({ ok: false, reason: "thread_not_live" });

    expect(
      evaluateAlmanacStopRequest({
        taskId: TASK_ID,
        run: runSummary(),
        connected: true,
        threadLive: true,
        grantKnown: true,
        hasReadScope: true,
        hasOperateScope: true,
        freshProjection: buildProjection({ messageTaskId: TASK_ID, runStatus: "completed" }),
      }),
    ).toEqual({ ok: false, reason: "not_stoppable" });

    expect(
      evaluateAlmanacStopRequest({
        taskId: TASK_ID,
        run: runSummary(),
        connected: true,
        threadLive: true,
        grantKnown: true,
        hasReadScope: true,
        hasOperateScope: true,
        freshProjection: buildProjection({ messageTaskId: TASK_ID, providerThreadId: null }),
      }),
    ).toEqual({ ok: false, reason: "not_stoppable" });
  });

  it("returns chronological own-run steps with streamed output and excludes inherited, other-run, and superseded attempt items", () => {
    const oldRoot = NodeId.make("node-attempt-old");
    const activeRoot = NodeId.make("node-attempt-active");
    const projection = buildProjection({
      messageTaskId: TASK_ID,
      activeAttemptId: ATTEMPT_ACTIVE,
      attempts: [
        {
          id: ATTEMPT_OLD,
          runId: RUN_ID,
          rootNodeId: oldRoot,
        },
        {
          id: ATTEMPT_ACTIVE,
          runId: RUN_ID,
          rootNodeId: activeRoot,
        },
      ],
      nodes: [
        { id: oldRoot, parentNodeId: null, rootNodeId: oldRoot },
        { id: activeRoot, parentNodeId: null, rootNodeId: activeRoot },
      ],
      extraRows: [
        inheritedRow(
          {
            ...baseItem({ id: TurnItemId.make("inh-cmd"), ordinal: 0 }),
            type: "command_execution",
            input: "echo inherited",
          },
          0,
        ),
        localRow(
          {
            ...baseItem({ id: TurnItemId.make("other-cmd"), runId: OTHER_RUN_ID, ordinal: 0 }),
            type: "command_execution",
            input: "echo other-run",
          },
          0,
        ),
        localRow(
          {
            ...baseItem({ id: TurnItemId.make("stale-cmd"), nodeId: oldRoot, ordinal: 1 }),
            type: "command_execution",
            input: "echo superseded",
          },
          1,
        ),
        localRow(
          {
            ...baseItem({ id: TurnItemId.make("stale-approval"), nodeId: oldRoot, ordinal: 2 }),
            type: "approval_request",
            requestId: OTHER_REQUEST_ID,
            requestKind: "command",
            status: "pending",
          },
          2,
        ),
        localRow(
          {
            ...baseItem({
              id: TurnItemId.make("cmd-fail"),
              nodeId: activeRoot,
              ordinal: 3,
              startedAt: T2,
              completedAt: T3,
            }),
            type: "command_execution",
            input: "vp run check",
            status: "completed",
            exitCode: 1,
          },
          3,
        ),
      ],
      extraMessages: [
        {
          id: OTHER_USER_MSG_ID,
          threadId: THREAD_ID,
          runId: OTHER_RUN_ID,
          nodeId: ROOT_NODE_ID,
          role: "assistant",
          createdBy: "agent",
          creationSource: "provider",
          text: "Wrong run reply",
          attachments: [],
          streaming: false,
          createdAt: T3,
          updatedAt: T3,
        },
        {
          id: MessageId.make("msg-reply"),
          threadId: THREAD_ID,
          runId: RUN_ID,
          nodeId: activeRoot,
          role: "assistant",
          createdBy: "agent",
          creationSource: "provider",
          text: "Six desktop checks passed.",
          attachments: [],
          streaming: false,
          createdAt: T3,
          updatedAt: T3,
        },
        {
          id: MessageId.make("msg-notif"),
          threadId: THREAD_ID,
          runId: RUN_ID,
          nodeId: activeRoot,
          role: "assistant",
          createdBy: "agent",
          creationSource: "provider",
          notification: {
            source: { kind: "command" },
            outcome: "completed",
            summary: "Ignore notification",
          },
          text: "Ignore notification",
          attachments: [],
          streaming: false,
          createdAt: T3,
          updatedAt: T3,
        },
      ] as unknown as OrchestrationV2ThreadProjection["messages"],
    });

    const verifiedRun = resolveAlmanacRunMatch({
      taskId: TASK_ID,
      run: runSummary(),
      projection,
    })!;
    expect(selectAlmanacLatestCommandItem(projection, verifiedRun)?.id).toBe(
      TurnItemId.make("cmd-1"),
    );

    const steps = selectAlmanacRunSteps({
      projection,
      verifiedRun,
      streamedCommand: { itemId: TurnItemId.make("cmd-1"), text: "\u001b[32mstreamed ok\u001b[0m" },
      labels: LABELS,
    });
    expect(steps.map((step) => step.title)).toEqual([
      "vp run test:mobile",
      "Command approval",
      "vp run check",
    ]);
    expect(steps[0]).toMatchObject({ output: "streamed ok", durationMs: 120_000, at: T1_ISO });
    expect(steps[1]).toMatchObject({
      status: "waiting",
      output: "vp run test:mobile\nRun phone checks",
    });
    expect(steps[2]).toMatchObject({ status: "failed", durationMs: 60_000, at: T2_ISO });
    expect(steps[2]?.output).toBeNull();
    expect(selectAlmanacRunResult(projection, verifiedRun)).toBe("Six desktop checks passed.");
  });

  it("rejects mismatched approval nodeId and falls back to run error or interrupt result", () => {
    const base = buildProjection({ messageTaskId: TASK_ID });
    const nodeMismatch = {
      ...base,
      runtimeRequests: base.runtimeRequests.map((request) => ({
        ...request,
        nodeId: ROOT_NODE_ID,
      })),
    } as unknown as OrchestrationV2ThreadProjection;
    const mismatchRun = resolveAlmanacRunMatch({
      taskId: TASK_ID,
      run: runSummary(),
      projection: nodeMismatch,
    })!;
    expect(
      selectAlmanacRunApproval({
        projection: nodeMismatch,
        verifiedRun: mismatchRun,
        environmentId: ENV_ID,
        connected: true,
        threadLive: true,
        grantKnown: true,
        canRead: true,
        canOperate: true,
        drafting: false,
        lockedKeys: new Set(),
      }),
    ).toBeNull();

    const failed = buildProjection({
      messageTaskId: TASK_ID,
      runStatus: "failed",
      extraRows: [
        localRow(
          {
            ...baseItem({ id: TurnItemId.make("err-1"), ordinal: 3 }),
            type: "error",
            failure: { class: "provider_error", message: "Disk full" },
          } as unknown as OrchestrationV2TurnItem,
          3,
        ),
      ],
    });
    expect(
      selectAlmanacRunResult(
        failed,
        resolveAlmanacRunMatch({ taskId: TASK_ID, run: runSummary(), projection: failed })!,
      ),
    ).toBe("Disk full");

    const stopped = buildProjection({
      messageTaskId: TASK_ID,
      runStatus: "interrupted",
      extraRows: [
        localRow(
          {
            ...baseItem({ id: TurnItemId.make("stop-1"), ordinal: 3 }),
            type: "run_interrupt_result",
            message: "Stopped by user",
          },
          3,
        ),
      ],
    });
    expect(
      selectAlmanacRunResult(
        stopped,
        resolveAlmanacRunMatch({ taskId: TASK_ID, run: runSummary(), projection: stopped })!,
      ),
    ).toBe("Stopped by user");
  });
});
