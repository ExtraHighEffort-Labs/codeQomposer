import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  MessageId,
  NodeId,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type PreviewVersion,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import type { ComparisonRun } from "../chat/modelComparison.logic";
import { runAttempts } from "./runAttempts.logic";

const at = (second: number) => DateTime.makeUnsafe(new Date(Date.UTC(2026, 0, 1, 0, 0, second)));
const environmentId = EnvironmentId.make("env-desktop");
const claudeId = ProviderInstanceId.make("claude-work");
const codexId = ProviderInstanceId.make("codex-main");
const baseFixture = makeThreadProjectionFixture();
const threadId = baseFixture.thread.id;
const projectId = baseFixture.thread.projectId;

function makeShell(overrides: { id?: ThreadId; projectId?: ProjectId } = {}) {
  const id = overrides.id ?? threadId;
  const targetProjectId = overrides.projectId ?? projectId;
  return presentThreadShell(environmentId, {
    id,
    projectId: targetProjectId,
    title: "Room comparison",
    providerInstanceId: claudeId,
    modelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "feat/rooms",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: at(0),
    updatedAt: at(0),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
  });
}

function makeEntries() {
  const providers: ServerProvider[] = [
    {
      instanceId: claudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude Work",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        {
          slug: "claude-sonnet-4-6",
          name: "Sonnet 4.6",
          isCustom: false,
          capabilities: null,
        },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: codexId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex Main",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          isCustom: false,
          capabilities: null,
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ];
  return deriveProviderInstanceEntries(providers);
}

function makeRun(
  name: string,
  ordinal: number,
  status: OrchestrationV2Run["status"],
  extra: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run {
  const instanceId = extra.providerInstanceId ?? claudeId;
  const model = instanceId === codexId ? "gpt-5.4" : "claude-sonnet-4-6";
  return {
    id: RunId.make(name),
    threadId,
    ordinal,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model },
    providerThreadId: ProviderThreadId.make(`${name}-pt`),
    userMessageId: MessageId.make(`${name}-msg`),
    rootNodeId: NodeId.make(`${name}-root`),
    activeAttemptId: RunAttemptId.make(`${name}-attempt`),
    status,
    requestedAt: at(ordinal * 10),
    startedAt: at(ordinal * 10),
    completedAt:
      status === "preparing" ||
      status === "queued" ||
      status === "starting" ||
      status === "running" ||
      status === "waiting"
        ? null
        : at(ordinal * 10 + 20),
    checkpointId: null,
    contextHandoffId: null,
    ...extra,
  };
}

function makeSession(
  id: string,
  instanceId: ProviderInstanceId,
  supportsNativeResume: boolean,
  lastError: string | null = null,
): OrchestrationV2ProviderSession {
  return {
    id: ProviderSessionId.make(id),
    providerInstanceId: instanceId,
    driver:
      instanceId === codexId
        ? ProviderDriverKind.make("codex")
        : ProviderDriverKind.make("claudeAgent"),
    status: "ready",
    cwd: "/workspace/rooms",
    model: null,
    lastError,
    capabilities: {
      turns: { supportsNativeResume },
    } as OrchestrationV2ProviderSession["capabilities"],
    createdAt: at(0),
    updatedAt: at(0),
  };
}

function makeProviderThread(
  run: OrchestrationV2Run,
  sessionId: ProviderSessionId,
): OrchestrationV2ProviderThread {
  return {
    id: run.providerThreadId!,
    driver:
      run.providerInstanceId === codexId
        ? ProviderDriverKind.make("codex")
        : ProviderDriverKind.make("claudeAgent"),
    providerInstanceId: run.providerInstanceId,
    providerSessionId: sessionId,
    appThreadId: threadId,
    ownerNodeId: run.rootNodeId,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "active",
    firstRunOrdinal: run.ordinal,
    lastRunOrdinal: run.ordinal,
    handoffIds: [],
    forkedFrom: null,
    createdAt: at(0),
    updatedAt: at(0),
  };
}

function makeAttempt(
  run: OrchestrationV2Run,
  id: string,
  status: OrchestrationV2RunAttempt["status"] = "completed",
): OrchestrationV2RunAttempt {
  return {
    id: RunAttemptId.make(id),
    runId: run.id,
    attemptOrdinal: 1,
    rootNodeId: run.rootNodeId ?? NodeId.make(`${id}-root`),
    providerInstanceId: run.providerInstanceId,
    providerThreadId: run.providerThreadId ?? ProviderThreadId.make(`${run.id}-pt`),
    providerTurnId: null,
    reason: "initial",
    status,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
  };
}

function makeTurn(
  id: string,
  attempt: OrchestrationV2RunAttempt,
  usage: { inputTokens?: number; outputTokens?: number } | null,
  nodeId = attempt.rootNodeId,
): OrchestrationV2ProviderTurn {
  return {
    id: ProviderTurnId.make(id),
    providerThreadId: attempt.providerThreadId,
    nodeId,
    runAttemptId: attempt.id,
    nativeTurnRef: null,
    ordinal: 1,
    status: "completed",
    startedAt: null,
    completedAt: null,
    ...(usage === null
      ? {}
      : {
          turnTokenUsage: {
            usageScope: "main_agent" as const,
            usageStatus: "partial" as const,
            hasSubagents: false,
            ...usage,
          },
        }),
  };
}

function makeMessage(
  id: MessageId,
  run: OrchestrationV2Run,
  role: "user" | "assistant",
  text: string,
): OrchestrationV2ConversationMessage {
  return {
    id,
    threadId,
    runId: run.id,
    nodeId: null,
    role,
    text,
    attachments: [],
    streaming: false,
    createdAt: run.requestedAt,
    updatedAt: run.requestedAt,
    createdBy: role === "user" ? "user" : "agent",
    creationSource: role === "user" ? "web" : "provider",
  };
}

function makeCheckpoint(
  run: OrchestrationV2Run,
  id: string,
  capturedSecond: number,
  files: OrchestrationV2Checkpoint["files"],
  extra: Partial<OrchestrationV2Checkpoint> = {},
): OrchestrationV2Checkpoint {
  return {
    id: CheckpointId.make(id),
    threadId,
    scopeId: CheckpointScopeId.make("root"),
    runId: run.id,
    nodeId: run.rootNodeId ?? NodeId.make(`${run.id}-root`),
    parentCheckpointId: null,
    ordinalWithinScope: run.ordinal,
    appRunOrdinal: run.ordinal,
    ref: CheckpointRef.make(`refs/t3/${id}`),
    status: "ready",
    files,
    capturedAt: at(capturedSecond),
    ...extra,
  };
}

function makeVersion(
  targetThreadId: ThreadId,
  runId: RunId,
  id: string,
  version: number,
  second: number,
): PreviewVersion {
  return {
    id,
    threadId: targetThreadId,
    runId,
    tabId: "tab-1",
    runtime: "server",
    profileId: null,
    root: "",
    route: "/",
    port: 3000,
    siteKey: "site-1",
    version,
    branch: "feat/rooms",
    checkpoint: null,
    width: 1280,
    height: 720,
    scrollX: 0,
    scrollY: 0,
    createdAt: DateTime.formatIso(at(second)),
  };
}

function baseItem(id: string, run: OrchestrationV2Run, ordinal: number) {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId: run.id,
    nodeId: run.rootNodeId,
    providerThreadId: run.providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at(ordinal),
    completedAt: at(ordinal + 1),
    updatedAt: at(ordinal + 1),
  };
}

function makeProjection(
  overrides: Partial<OrchestrationV2ThreadProjection>,
): OrchestrationV2ThreadProjection {
  return {
    ...makeThreadProjectionFixture(),
    thread: {
      ...baseFixture.thread,
      id: threadId,
      projectId,
      providerInstanceId: claudeId,
      modelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
    },
    ...overrides,
  };
}

it("guards thread, project, seed identity, and missing or rolled-back projections", () => {
  const shell = makeShell();
  const entries = makeEntries();
  const run = makeRun("r1", 1, "completed");
  const projection = makeProjection({
    runs: [run],
    messages: [makeMessage(run.userMessageId, run, "user", "Compare rooms")],
  });
  const seed: ComparisonRun = {
    threadId,
    messageId: run.userMessageId,
    instanceId: claudeId,
    model: "claude-sonnet-4-6",
  };

  expect(
    runAttempts(makeShell({ id: ThreadId.make("other-thread") }), projection, seed, entries, []),
  ).toEqual([]);
  expect(
    runAttempts(
      makeShell({ projectId: ProjectId.make("other-project") }),
      projection,
      seed,
      entries,
      [],
    ),
  ).toEqual([]);
  expect(
    runAttempts(
      shell,
      projection,
      { ...seed, threadId: ThreadId.make("other-thread") },
      entries,
      [],
    ),
  ).toEqual([]);
  expect(
    runAttempts(shell, projection, { ...seed, messageId: MessageId.make("missing") }, entries, []),
  ).toEqual([]);
  expect(runAttempts(shell, makeProjection({ runs: [] }), null, entries, [])).toEqual([]);
  expect(
    runAttempts(
      shell,
      makeProjection({ runs: [makeRun("rb", 1, "rolled_back")] }),
      null,
      entries,
      [],
    ),
  ).toEqual([]);
});

it("follows only explicit continuation chains oldest first and aggregates final evidence", () => {
  const entries = makeEntries();
  const shell = makeShell();
  const r1 = makeRun("r1", 1, "failed", {
    checkpointId: CheckpointId.make("cp1"),
  });
  const r2 = makeRun("r2", 2, "failed", {
    providerInstanceId: codexId,
    modelSelection: { instanceId: codexId, model: "gpt-5.4" },
    usageLimitContinuationOfRunId: r1.id,
    checkpointId: CheckpointId.make("cp2"),
  });
  const rRolledBack = makeRun("r-rb", 3, "rolled_back", {
    manualContinuationOfRunId: r2.id,
  });
  const r3 = makeRun("r3", 4, "completed", {
    providerInstanceId: codexId,
    modelSelection: { instanceId: codexId, model: "gpt-5.4" },
    restartContinuationOfRunId: r2.id,
    checkpointId: CheckpointId.make("cp3"),
  });
  const steered = makeRun("steered", 5, "completed", {
    steerWhenReadyRunId: r1.id,
  });
  const unrelated = makeRun("later", 6, "completed");

  const a1 = makeAttempt(r1, "a1", "failed");
  const a2 = makeAttempt(r2, "a2", "failed");
  const a3 = makeAttempt(r3, "a3", "completed");

  const claudeSession = makeSession("s-claude", claudeId, true, "limit reached");
  const codexSession = makeSession("s-codex", codexId, true);

  const projection = makeProjection({
    runs: [r3, unrelated, r1, rRolledBack, steered, r2],
    attempts: [a1, a2, a3],
    providerSessions: [claudeSession, codexSession],
    providerThreads: [
      makeProviderThread(r1, claudeSession.id),
      makeProviderThread(r2, codexSession.id),
      makeProviderThread(r3, codexSession.id),
    ],
    providerTurns: [
      makeTurn("t1", a1, { inputTokens: 100, outputTokens: 20 }),
      makeTurn("t1-sub", a1, { inputTokens: 9000, outputTokens: 900 }, NodeId.make("subagent")),
      makeTurn("t2", a2, { inputTokens: 200, outputTokens: 30 }),
      makeTurn("t3", a3, { inputTokens: 300, outputTokens: 50 }),
    ],
    messages: [
      makeMessage(r1.userMessageId, r1, "user", "Build the room comparison"),
      makeMessage(r2.userMessageId, r2, "user", ""),
      makeMessage(r3.userMessageId, r3, "user", ""),
      makeMessage(MessageId.make("r3-reply"), r3, "assistant", "Built the comparison."),
    ],
    checkpoints: [
      makeCheckpoint(r1, "cp1", 30, [
        { path: "src/Rooms.tsx", kind: "added", additions: 10, deletions: 0 },
      ]),
      makeCheckpoint(
        r2,
        "cp2",
        40,
        [
          { path: "src/Rooms.tsx", kind: "modified", additions: 4, deletions: 1 },
          { path: "src/Rates.tsx", kind: "added", additions: 15, deletions: 0 },
        ],
        { filesTotal: { count: 4, additions: 19, deletions: 1 } },
      ),
      makeCheckpoint(r3, "cp3", 60, [
        { path: "src/Summary.tsx", kind: "added", additions: 8, deletions: 0 },
      ]),
    ],
    turnItems: [
      {
        ...baseItem("e1", r1, 1),
        type: "error",
        status: "failed",
        failure: {
          class: "usage_limit",
          message: "secret-provider-banner sk-1234567890",
          code: "rate_limit",
          retryable: true,
          resetAt: "2026-01-01T02:00:00.000Z",
        },
      },
      {
        ...baseItem("cmd1", r1, 2),
        type: "command_execution",
        input: "vp test run rooms.test.ts",
        exitCode: 1,
      },
      {
        ...baseItem("cmd3", r3, 3),
        type: "command_execution",
        input: "vp test run rooms.test.ts",
        exitCode: 0,
      },
      {
        ...baseItem("reply3", r3, 4),
        type: "assistant_message",
        messageId: MessageId.make("r3-reply"),
        phase: "final_answer",
        text: "",
        textOmitted: true,
        streaming: false,
      },
    ],
  });

  const versions = [
    makeVersion(threadId, r1.id, "00000000-0000-4000-8000-000000000001", 1, 31),
    makeVersion(threadId, r3.id, "00000000-0000-4000-8000-000000000002", 1, 55),
    makeVersion(threadId, r3.id, "00000000-0000-4000-8000-000000000003", 2, 62),
    makeVersion(
      ThreadId.make("other-thread"),
      r3.id,
      "00000000-0000-4000-8000-000000000009",
      9,
      99,
    ),
  ];
  const seed: ComparisonRun = {
    threadId,
    messageId: r1.userMessageId,
    instanceId: claudeId,
    model: "claude-sonnet-4-6",
  };

  const result = runAttempts(shell, projection, seed, entries, versions);
  expect(result.map((item) => item.row.result?.runId)).toEqual([r1.id, r2.id, r3.id]);
  expect(result.map((item) => item.row.run.messageId)).toEqual([
    r1.userMessageId,
    r2.userMessageId,
    r3.userMessageId,
  ]);

  expect(result[0]).toMatchObject({
    status: "needs",
    reason: "Reached usage limit",
    limited: true,
    resetAt: "2026-01-01T02:00:00.000Z",
    canResume: false,
    checkpointAt: "2026-01-01T00:00:30.000Z",
    lastFile: "src/Rooms.tsx",
    row: {
      agent: "Claude Work",
      model: "Sonnet 4.6",
      label: "Sonnet 4.6 · Claude Work",
      version: { id: "00000000-0000-4000-8000-000000000001" },
    },
  });
  expect(result[0]!.reason).not.toContain("secret-provider-banner");
  expect(result[0]!.reason).not.toContain("sk-1234567890");

  expect(result[2]).toMatchObject({
    status: "ready",
    reason: null,
    limited: false,
    resetAt: null,
    canResume: false,
    checkpointAt: "2026-01-01T00:01:00.000Z",
    row: {
      agent: "Codex Main",
      model: "GPT-5.4",
      label: "GPT-5.4 · Codex Main",
      run: { instanceId: codexId, model: "gpt-5.4" },
      version: { id: "00000000-0000-4000-8000-000000000003" },
      result: {
        prompt: "Build the room comparison",
        answer: "Built the comparison.",
        elapsedMs: 60_000,
        inputTokens: 600,
        outputTokens: 100,
        filesReported: true,
        files: [
          { path: "src/Rooms.tsx", additions: null, deletions: null },
          { path: "src/Rates.tsx", additions: 15, deletions: 0 },
          { path: "src/Summary.tsx", additions: 8, deletions: 0 },
        ],
        moreFiles: 1,
        checks: [{ name: "vp test run rooms.test.ts", status: "passed" }],
      },
    },
  });
});

it("clears filesReported when any run in the chain lacks a reliable checkpoint", () => {
  const r1 = makeRun("r1", 1, "completed", { checkpointId: CheckpointId.make("cp1") });
  const r2 = makeRun("r2", 2, "completed", {
    manualContinuationOfRunId: r1.id,
    checkpointId: CheckpointId.make("cp2"),
  });
  const projection = makeProjection({
    runs: [r1, r2],
    messages: [
      makeMessage(r1.userMessageId, r1, "user", "First prompt"),
      makeMessage(r2.userMessageId, r2, "user", ""),
    ],
    checkpoints: [
      makeCheckpoint(r1, "cp1", 30, [
        { path: "src/a.ts", kind: "added", additions: 2, deletions: 0 },
      ]),
      makeCheckpoint(
        r2,
        "cp2",
        50,
        [{ path: "src/b.ts", kind: "added", additions: 3, deletions: 0 }],
        {
          status: "error",
        },
      ),
    ],
  });

  const attempts = runAttempts(makeShell(), projection, null, makeEntries(), []);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]!.row.result).toMatchObject({
    filesReported: true,
    files: [{ path: "src/a.ts", additions: 2, deletions: 0 }],
  });
  expect(attempts[1]).toMatchObject({
    checkpointAt: null,
    row: { result: { filesReported: false, files: [], moreFiles: 0 } },
  });
});

it("selects latest non-rolled-back root without seed and keeps usage limit ahead of queued follow-up", () => {
  const r1 = makeRun("r1", 1, "failed");
  const r2 = makeRun("r2", 2, "completed", { manualContinuationOfRunId: r1.id });
  const r3RolledBack = makeRun("r3", 3, "rolled_back");
  const baseProjection = makeProjection({
    runs: [r1, r2, r3RolledBack],
    messages: [
      makeMessage(r1.userMessageId, r1, "user", "Root prompt"),
      makeMessage(r2.userMessageId, r2, "user", ""),
    ],
  });
  expect(
    runAttempts(makeShell(), baseProjection, null, makeEntries(), []).map(
      (item) => item.row.result?.runId,
    ),
  ).toEqual([r1.id, r2.id]);

  const limited = makeRun("limited", 1, "failed");
  const queued = makeRun("queued", 2, "queued", { queueHeld: false });
  const session = makeSession("s-limit", claudeId, true);
  const limitedProjection = makeProjection({
    runs: [limited, queued],
    providerSessions: [session],
    providerThreads: [makeProviderThread(limited, session.id)],
    messages: [
      makeMessage(limited.userMessageId, limited, "user", "Finish pricing"),
      makeMessage(queued.userMessageId, queued, "user", "Follow up"),
    ],
    turnItems: [
      {
        ...baseItem("limit-err", limited, 1),
        type: "error",
        status: "failed",
        failure: {
          class: "usage_limit",
          message: "Usage limit reached",
          code: null,
          retryable: true,
          resetAt: "2026-01-01T03:00:00Z",
        },
      },
    ],
  });

  const attempts = runAttempts(makeShell(), limitedProjection, null, makeEntries(), []);
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatchObject({
    status: "needs",
    limited: true,
    resetAt: "2026-01-01T03:00:00.000Z",
    canResume: true,
    row: { result: { runId: limited.id } },
  });
});

it("gates resumability through deriveResumableRunId and canResumeThread across requests and capabilities", () => {
  const interrupted = makeRun("int", 1, "interrupted");
  const sessionNoResume = makeSession("s-no", claudeId, false);
  const sessionResume = makeSession("s-yes", claudeId, true);
  const attempt = makeAttempt(interrupted, "int-a", "interrupted");
  const node: OrchestrationV2ExecutionNode = {
    id: interrupted.rootNodeId!,
    threadId,
    runId: interrupted.id,
    parentNodeId: null,
    rootNodeId: interrupted.rootNodeId!,
    kind: "root_turn",
    status: "interrupted",
    countsForRun: true,
    providerThreadId: interrupted.providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: at(10),
    completedAt: at(20),
  };
  const pendingRequest: OrchestrationV2RuntimeRequest = {
    id: RuntimeRequestId.make("req-1"),
    nodeId: node.id,
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status: "pending",
    responseCapability: { type: "live", providerSessionId: sessionResume.id },
    createdAt: at(15),
    resolvedAt: null,
  };

  // Native resume unsupported after provider turn accepted: cannot resume.
  const noResumeProjection = makeProjection({
    runs: [interrupted],
    attempts: [attempt],
    providerSessions: [sessionNoResume],
    providerThreads: [makeProviderThread(interrupted, sessionNoResume.id)],
    providerTurns: [makeTurn("turn-sent", attempt, null)],
    turnItems: [
      {
        ...baseItem("stop-by-user", interrupted, 1),
        type: "run_interrupt_request",
        message: "Stopped by user",
      },
    ],
  });
  expect(runAttempts(makeShell(), noResumeProjection, null, makeEntries(), [])[0]).toMatchObject({
    status: "stopped",
    reason: "Stopped by you",
    canResume: false,
  });

  // Pending runtime request switches state to needs and blocks resume.
  const blockedProjection = makeProjection({
    runs: [interrupted],
    attempts: [attempt],
    nodes: [node],
    providerSessions: [sessionResume],
    providerThreads: [makeProviderThread(interrupted, sessionResume.id)],
    runtimeRequests: [pendingRequest],
  });
  expect(runAttempts(makeShell(), blockedProjection, null, makeEntries(), [])[0]).toMatchObject({
    status: "needs",
    reason: "Waiting for command approval",
    canResume: false,
  });

  // Workspace setup failure never leaks raw error message or becomes resumable.
  const setupFailed = makeRun("setup", 1, "failed", {
    workspacePreparation: {
      type: "worktree",
      baseRef: "main",
      branch: "x",
      startFromOrigin: false,
    },
  });
  const setupProjection = makeProjection({
    runs: [setupFailed],
    turnItems: [
      {
        ...baseItem("setup-err", setupFailed, 1),
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "raw-setup-secret-path",
          code: ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
          retryable: false,
        },
      },
    ],
  });
  const setupAttempt = runAttempts(makeShell(), setupProjection, null, makeEntries(), [])[0]!;
  expect(setupAttempt).toMatchObject({
    status: "stopped",
    reason: "Workspace setup failed",
    limited: false,
    canResume: false,
  });
  expect(setupAttempt.reason).not.toContain("raw-setup-secret-path");
});

it("extracts chronological steps without leaking secrets and pending items from real todo_list plans", () => {
  const r1 = makeRun("r1", 1, "failed", { checkpointId: CheckpointId.make("cp1") });
  const r2 = makeRun("r2", 2, "running", { manualContinuationOfRunId: r1.id });
  const planId = PlanId.make("plan-1");
  const activePlan: OrchestrationV2PlanArtifact = {
    id: planId,
    threadId,
    runId: r1.id,
    nodeId: r1.rootNodeId!,
    kind: "todo_list",
    status: "active",
    detailInTurnItem: true,
    steps: [],
  };
  const proposedMarkdownPlan: OrchestrationV2PlanArtifact = {
    id: PlanId.make("plan-md"),
    threadId,
    runId: r2.id,
    nodeId: r2.rootNodeId!,
    kind: "proposed_plan",
    status: "draft",
    markdown: "- [ ] Do not scrape markdown checkboxes",
  };
  const projection = makeProjection({
    runs: [r1, r2],
    plans: [activePlan, proposedMarkdownPlan],
    checkpoints: [
      makeCheckpoint(r1, "cp1", 30, [
        { path: "src/Rooms.tsx", kind: "modified", additions: 5, deletions: 2 },
      ]),
    ],
    turnItems: [
      {
        ...baseItem("todo1", r1, 1),
        type: "todo_list",
        planId,
        steps: [
          { id: "s1", text: "Add room cards", status: "completed" },
          { id: "s2", text: "Wire price breakdown", status: "running" },
          { id: "s3", text: "Verify mobile layout", status: "pending" },
        ],
      },
      {
        ...baseItem("fc1", r1, 2),
        type: "file_change",
        fileName: "src/Rooms.tsx",
        changes: [
          { operation: "modify", path: "src/Rooms.tsx" },
          { operation: "modify", path: "src/RoomCard.tsx" },
        ],
      },
      {
        ...baseItem("fc-rejected", r1, 3),
        type: "file_change",
        fileName: "src/Secret.env",
        toolNonExecutionKind: "rejected",
      },
      {
        ...baseItem("cmd-secret", r1, 4),
        type: "command_execution",
        input: "curl -H 'Authorization: Bearer super-secret-token' https://example.com",
        exitCode: 0,
      },
      {
        ...baseItem("check-secret", r1, 5),
        type: "command_execution",
        input: "pnpm test --token=hidden-value",
        exitCode: 0,
      },
      {
        ...baseItem("check-unknown", r1, 6),
        type: "command_execution",
        input: "vp lint",
        status: "failed",
      },
      {
        ...baseItem("secret-req", r1, 7),
        type: "secret_request",
        label: "PROD_TOKEN_SENTINEL",
        reason: "Paste private key",
        secretStatus: "saved",
      },
      {
        ...baseItem("cp-item", r1, 8),
        type: "checkpoint",
        checkpointId: CheckpointId.make("cp1"),
        scopeId: CheckpointScopeId.make("root"),
        files: [],
        filesOmitted: true,
      },
      {
        ...baseItem("err1", r1, 9),
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "api_key=leak-me",
          code: null,
          retryable: false,
        },
      },
    ] as OrchestrationV2TurnItem[],
  });

  const attempts = runAttempts(makeShell(), projection, null, makeEntries(), []);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]!.lastFile).toBe("src/RoomCard.tsx");
  expect(attempts[0]!.pending).toEqual(["Wire price breakdown", "Verify mobile layout"]);
  expect(attempts[1]!.pending).toEqual(["Wire price breakdown", "Verify mobile layout"]);
  expect(attempts[1]!.lastFile).toBeNull();

  const stepTitles = attempts[0]!.steps.map((step) => step.title);
  expect(stepTitles).toEqual([
    "Edited src/Rooms.tsx (+1 more)",
    "Ran curl",
    "Check passed: pnpm",
    "Check result unknown: vp lint",
    "Secret provided",
    "Checkpoint saved",
    "Provider error",
  ]);
  const serialized = JSON.stringify(attempts);
  expect(serialized).not.toContain("super-secret-token");
  expect(serialized).not.toContain("hidden-value");
  expect(serialized).not.toContain("PROD_TOKEN_SENTINEL");
  expect(serialized).not.toContain("Paste private key");
  expect(serialized).not.toContain("leak-me");
  expect(serialized).not.toContain("src/Secret.env");
});

it("handles cyclic continuation references without looping", () => {
  const r1 = makeRun("r1", 1, "failed", { manualContinuationOfRunId: RunId.make("r2") });
  const r2 = makeRun("r2", 2, "failed", { manualContinuationOfRunId: r1.id });
  const projection = makeProjection({ runs: [r1, r2] });

  const attempts = runAttempts(makeShell(), projection, null, makeEntries(), []);
  expect(attempts.map((item) => item.row.result?.runId)).toEqual([r1.id, r2.id]);
});
