import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  type ManagedPolicySummary,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../../providerInstances";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import {
  evaluateRunResume,
  evaluateRunResumeChoice,
  shouldWatchFinishedSite,
} from "./runResume.logic";
import type { RetryChoice, RunItem } from "./types";

const ENV_ID = EnvironmentId.make("env-1");
const OTHER_ENV_ID = EnvironmentId.make("env-2");
const RUN_ID = RunId.make("run-1");
const NEWER_RUN_ID = RunId.make("run-2");
const MSG_ID = MessageId.make("msg-1");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pthread-1");
const SESSION_ID = ProviderSessionId.make("session-1");
const NOW = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

const CODEX = ProviderDriverKind.make("codex");

function makeEntry(overrides: {
  instanceId: string;
  driverKind?: ProviderInstanceEntry["driverKind"];
  continuationGroupKey?: string;
  enabled?: boolean;
  isAvailable?: boolean;
  status?: ProviderInstanceEntry["status"];
  installed?: boolean;
  authStatus?: ServerProvider["auth"]["status"];
  models?: ServerProvider["models"];
}): ProviderInstanceEntry {
  const instanceId = ProviderInstanceId.make(overrides.instanceId);
  const driver = overrides.driverKind ?? CODEX;
  const models = overrides.models ?? [
    { slug: "gpt-5.5", name: "GPT 5.5", isCustom: false, capabilities: null },
  ];
  const snapshot: ServerProvider = {
    instanceId,
    driver,
    enabled: overrides.enabled ?? true,
    installed: overrides.installed ?? true,
    availability: (overrides.isAvailable ?? true) ? "available" : "unavailable",
    status: overrides.status ?? "ready",
    auth: { status: overrides.authStatus ?? "authenticated" },
    models,
    ...(overrides.continuationGroupKey === undefined
      ? {}
      : { continuation: { groupKey: overrides.continuationGroupKey } }),
  } as ServerProvider;
  return {
    instanceId,
    driverKind: driver,
    displayName: overrides.instanceId,
    continuationGroupKey: overrides.continuationGroupKey,
    enabled: snapshot.enabled,
    installed: snapshot.installed,
    status: snapshot.status,
    isDefault: false,
    isAvailable: snapshot.availability !== "unavailable",
    snapshot,
    models,
  };
}

function makeResumableFixture(options?: {
  status?: "interrupted" | "failed";
  supportsHandoff?: boolean;
  supportsNativeResume?: boolean;
}) {
  const base = makeThreadProjectionFixture();
  const instanceId = ProviderInstanceId.make("codex");
  const modelSelection = { instanceId, model: "gpt-5.5" };
  const runStatus = options?.status ?? "interrupted";
  const projection: OrchestrationV2ThreadProjection = {
    ...base,
    thread: {
      ...base.thread,
      providerInstanceId: instanceId,
      modelSelection,
      activeProviderThreadId: PROVIDER_THREAD_ID,
      worktreePath: "/repo/wt",
    },
    providerSessions: [
      {
        id: SESSION_ID,
        driver: CODEX,
        providerInstanceId: instanceId,
        status: "ready",
        model: modelSelection.model,
        extensionStatuses: [],
        cwd: "/repo/wt",
        lastError: null,
        capabilities: {
          sessions: {
            supportsProviderSwitchingViaHandoff: options?.supportsHandoff ?? false,
          },
          turns: {
            supportsNativeResume: options?.supportsNativeResume ?? true,
          },
        } as OrchestrationV2ProviderCapabilities,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    providerThreads: [
      {
        id: PROVIDER_THREAD_ID,
        driver: CODEX,
        providerInstanceId: instanceId,
        providerSessionId: SESSION_ID,
        appThreadId: base.thread.id,
        ownerNodeId: null,
        nativeThreadRef: { driver: CODEX, nativeId: "native-1", strength: "strong" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        pendingBackgroundTasks: [],
        contextUsage: null,
        forkedFrom: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    runs: [
      {
        id: RUN_ID,
        threadId: base.thread.id,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId: PROVIDER_THREAD_ID,
        userMessageId: MSG_ID,
        rootNodeId: NodeId.make("node-1"),
        activeAttemptId: RunAttemptId.make("attempt-1"),
        status: runStatus,
        queuePosition: null,
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: NOW,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        id: MSG_ID,
        threadId: base.thread.id,
        runId: RUN_ID,
        nodeId: NodeId.make("node-1"),
        role: "user",
        text: "Fix the bug",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    turnItems:
      runStatus === "failed"
        ? [
            {
              id: TurnItemId.make("item-err"),
              threadId: base.thread.id,
              runId: RUN_ID,
              nodeId: NodeId.make("node-1"),
              providerThreadId: PROVIDER_THREAD_ID,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "failed",
              title: "Limit reached",
              startedAt: NOW,
              completedAt: NOW,
              updatedAt: NOW,
              type: "error",
              failure: {
                class: "usage_limit",
                code: null,
                message: "Usage limit hit",
                retryable: false,
              },
            },
          ]
        : [],
  };

  const shell = presentThreadShell(ENV_ID, {
    ...projection.thread,
    status: runStatus,
    latestRunId: RUN_ID,
    activeRunId: null,
    latestRunRequestedAt: NOW,
    latestRunStartedAt: NOW,
    latestRunCompletedAt: NOW,
    latestUserMessageAt: NOW,
    latestVisibleMessage: null,
    pendingRuntimeRequest: null,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
  });

  const primaryEntry = makeEntry({ instanceId: "codex", continuationGroupKey: "codex-group" });
  const altAccountEntry = makeEntry({
    instanceId: "codex-work",
    continuationGroupKey: "codex-group",
  });
  const claudeEntry = makeEntry({
    instanceId: "claudeAgent",
    driverKind: ProviderDriverKind.make("claudeAgent"),
    continuationGroupKey: "claude-group",
    models: [{ slug: "claude-opus-4-6", name: "Claude Opus", isCustom: false, capabilities: null }],
  });

  const item: RunItem = {
    key: `${ENV_ID}:${base.thread.id}`,
    shell,
    agent: "codex",
    model: "gpt-5.5",
    entry: primaryEntry,
    status: "needs",
    limited: runStatus === "failed",
    resetAt: null,
    attempts: [],
    current: null,
    picked: false,
  };

  const choice: RetryChoice = {
    entry: altAccountEntry,
    selection: { instanceId: altAccountEntry.instanceId, model: "gpt-5.5" },
  };

  return { projection, shell, item, choice, primaryEntry, altAccountEntry, claudeEntry };
}

function baseState(fixture: ReturnType<typeof makeResumableFixture>) {
  return {
    item: fixture.item,
    canOperate: true,
    environmentConnected: true,
    threadState: { status: "live" as const, error: null, projection: fixture.projection },
    liveShell: fixture.shell,
    sendInFlight: false,
    isRevertingCheckpoint: false,
    isFreshSessionArmed: false,
  };
}

describe("runResume.logic", () => {
  it("allows resuming an interrupted or usage-limited run on a valid alternate account", () => {
    for (const status of ["interrupted", "failed"] as const) {
      const fixture = makeResumableFixture({ status });
      const result = evaluateRunResumeChoice({
        ...baseState(fixture),
        expected: RUN_ID,
        choice: fixture.choice,
        liveEntries: [fixture.primaryEntry, fixture.altAccountEntry],
        isChoiceAvailable: () => true,
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.resumableRunId).toBe(RUN_ID);
        expect(result.selection).toEqual(fixture.choice.selection);
      }
      expect(shouldWatchFinishedSite(fixture.projection)).toBe(true);
    }
  });

  it("blocks permission, connection, lock, rewind, fresh-session, and non-live projection states", () => {
    const fixture = makeResumableFixture();
    const cases = [
      { ...baseState(fixture), canOperate: false },
      { ...baseState(fixture), environmentConnected: false },
      { ...baseState(fixture), sendInFlight: true },
      { ...baseState(fixture), isRevertingCheckpoint: true },
      { ...baseState(fixture), isFreshSessionArmed: true },
      {
        ...baseState(fixture),
        threadState: {
          status: "synchronizing" as const,
          error: null,
          projection: fixture.projection,
        },
      },
      {
        ...baseState(fixture),
        threadState: { status: "deleted" as const, error: null, projection: fixture.projection },
      },
      {
        ...baseState(fixture),
        threadState: { status: "empty" as const, error: "load failed", projection: null },
      },
    ];
    for (const input of cases) {
      expect(evaluateRunResume(input).ok).toBe(false);
    }
  });

  it("asks for an unsettle before resuming in a settled conversation", () => {
    const fixture = makeResumableFixture();
    const liveShell = { ...fixture.shell, settledOverride: "settled" as const };
    expect(evaluateRunResume({ ...baseState(fixture), liveShell })).toEqual({
      ok: false,
      reason: "Unsettle this conversation first.",
    });
  });

  it("blocks stale or mismatched run, thread, environment, worktree, and provider state", () => {
    const fixture = makeResumableFixture();
    expect(evaluateRunResume({ ...baseState(fixture), expected: NEWER_RUN_ID }).ok).toBe(false);
    expect(
      evaluateRunResume({
        ...baseState(fixture),
        liveShell: { ...fixture.shell, branch: "other-branch" },
      }).ok,
    ).toBe(false);
    expect(
      evaluateRunResume({
        ...baseState(fixture),
        liveShell: {
          ...fixture.shell,
          latestRun: { ...fixture.shell.latestRun!, runId: NEWER_RUN_ID },
        },
      }).ok,
    ).toBe(false);
    expect(
      evaluateRunResume({
        ...baseState(fixture),
        liveShell: { ...fixture.shell, environmentId: OTHER_ENV_ID },
      }).ok,
    ).toBe(false);
    expect(
      evaluateRunResume({
        ...baseState(fixture),
        threadState: {
          status: "live",
          error: null,
          projection: {
            ...fixture.projection,
            thread: { ...fixture.projection.thread, id: ThreadId.make("other-thread") },
          },
        },
      }).ok,
    ).toBe(false);
    expect(
      evaluateRunResume({
        ...baseState(fixture),
        threadState: {
          status: "live",
          error: null,
          projection: {
            ...fixture.projection,
            thread: { ...fixture.projection.thread, worktreePath: "/repo/other-wt" },
          },
        },
      }).ok,
    ).toBe(false);
    expect(
      evaluateRunResume({
        ...baseState(fixture),
        threadState: {
          status: "live",
          error: null,
          projection: {
            ...fixture.projection,
            thread: {
              ...fixture.projection.thread,
              providerInstanceId: ProviderInstanceId.make("other"),
            },
          },
        },
      }).ok,
    ).toBe(false);
  });

  it("blocks pending approvals, subagent requests, held queues, and queued or scheduled work", () => {
    const fixture = makeResumableFixture();
    const heldQueuedRun = {
      ...fixture.projection.runs[0]!,
      id: NEWER_RUN_ID,
      ordinal: 2,
      status: "queued" as const,
      queueHeld: true,
    };
    const scheduledMsgId = MessageId.make("msg-sched");
    const scheduledQueuedRun = {
      ...heldQueuedRun,
      userMessageId: scheduledMsgId,
    };

    const approval = evaluateRunResume({
      ...baseState(fixture),
      threadState: {
        status: "live",
        error: null,
        projection: {
          ...fixture.projection,
          runtimeRequests: [
            {
              id: RuntimeRequestId.make("req-1"),
              threadId: fixture.projection.thread.id,
              runId: RUN_ID,
              nodeId: NodeId.make("node-1"),
              providerThreadId: PROVIDER_THREAD_ID,
              providerTurnId: null,
              kind: "approval",
              status: "pending",
              title: "Approve command",
              payload: {},
              createdAt: NOW,
              updatedAt: NOW,
            } as unknown as OrchestrationV2ThreadProjection["runtimeRequests"][number],
          ],
        },
      },
    });
    expect(approval.ok).toBe(false);

    expect(
      evaluateRunResume({
        ...baseState(fixture),
        liveShell: { ...fixture.shell, pendingSubagentRequest: "approval" },
      }).ok,
    ).toBe(false);

    const heldQueue = evaluateRunResume({
      ...baseState(fixture),
      threadState: {
        status: "live",
        error: null,
        projection: {
          ...fixture.projection,
          runs: [fixture.projection.runs[0]!, heldQueuedRun],
        },
      },
    });
    expect(heldQueue.ok).toBe(false);
    if (!heldQueue.ok) expect(heldQueue.reason).toContain("held");

    const scheduled = evaluateRunResume({
      ...baseState(fixture),
      threadState: {
        status: "live",
        error: null,
        projection: {
          ...fixture.projection,
          runs: [fixture.projection.runs[0]!, scheduledQueuedRun],
          messages: [
            ...fixture.projection.messages,
            {
              ...fixture.projection.messages[0]!,
              id: scheduledMsgId,
              runId: NEWER_RUN_ID,
              scheduledTaskId: ScheduledTaskId.make("task-1"),
            },
          ],
        },
      },
    });
    expect(scheduled.ok).toBe(false);
    if (!scheduled.ok) expect(scheduled.reason).toContain("scheduled");
  });

  it("blocks unresolved worktree setup, managed policy ceilings, unavailable choices, and unsupported cross-provider handoff", () => {
    const fixture = makeResumableFixture({ supportsHandoff: false });
    const unresolvedWorktree = evaluateRunResume({
      ...baseState(fixture),
      item: { ...fixture.item, shell: { ...fixture.shell, worktreePath: null } },
      liveShell: { ...fixture.shell, worktreePath: null },
      threadState: {
        status: "live",
        error: null,
        projection: {
          ...fixture.projection,
          thread: { ...fixture.projection.thread, worktreePath: null },
          runs: [
            {
              ...fixture.projection.runs[0]!,
              workspacePreparation: { type: "worktree" },
            } as OrchestrationV2ThreadProjection["runs"][number],
          ],
        },
      },
    });
    expect(unresolvedWorktree.ok).toBe(false);

    const policy: ManagedPolicySummary = {
      organization: "Acme",
      lockedSettings: [],
      limits: { maxRuntimeMode: "approval-required" },
    };
    expect(evaluateRunResume({ ...baseState(fixture), managedPolicy: policy }).ok).toBe(false);

    const unavailableChoice = evaluateRunResumeChoice({
      ...baseState(fixture),
      expected: RUN_ID,
      choice: fixture.choice,
      liveEntries: [fixture.primaryEntry, { ...fixture.altAccountEntry, isAvailable: false }],
      isChoiceAvailable: () => true,
    });
    expect(unavailableChoice.ok).toBe(false);

    const deniedByHelper = evaluateRunResumeChoice({
      ...baseState(fixture),
      expected: RUN_ID,
      choice: fixture.choice,
      liveEntries: [fixture.primaryEntry, fixture.altAccountEntry],
      isChoiceAvailable: () => false,
    });
    expect(deniedByHelper.ok).toBe(false);

    const crossProviderChoice: RetryChoice = {
      entry: fixture.claudeEntry,
      selection: { instanceId: fixture.claudeEntry.instanceId, model: "claude-opus-4-6" },
    };
    expect(
      evaluateRunResumeChoice({
        ...baseState(fixture),
        expected: RUN_ID,
        choice: crossProviderChoice,
        liveEntries: [fixture.primaryEntry, fixture.claudeEntry],
        isChoiceAvailable: () => true,
      }).ok,
    ).toBe(false);

    const handoffFixture = makeResumableFixture({ supportsHandoff: true });
    expect(
      evaluateRunResumeChoice({
        ...baseState(handoffFixture),
        expected: RUN_ID,
        choice: crossProviderChoice,
        liveEntries: [handoffFixture.primaryEntry, handoffFixture.claudeEntry],
        isChoiceAvailable: () => true,
      }).ok,
    ).toBe(true);

    expect(
      evaluateRunResumeChoice({
        ...baseState(fixture),
        expected: RUN_ID,
        choice: { entry: fixture.primaryEntry, selection: fixture.choice.selection },
        liveEntries: [fixture.primaryEntry, fixture.altAccountEntry],
        isChoiceAvailable: () => true,
      }).ok,
    ).toBe(false);

    expect(
      evaluateRunResumeChoice({
        ...baseState(fixture),
        expected: RUN_ID,
        choice: fixture.choice,
        liveEntries: [
          fixture.primaryEntry,
          { ...fixture.altAccountEntry, driverKind: ProviderDriverKind.make("claudeAgent") },
        ],
        isChoiceAvailable: () => true,
      }).ok,
    ).toBe(false);
  });
});
