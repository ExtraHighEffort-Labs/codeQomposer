import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  PlanId,
  ProviderDriverKind,
  ProviderThreadId,
  RunAttemptId,
  ThreadId,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  makeStreamingTimelineFixture,
  makeThreadFixture,
  makeThreadProjectionFixture,
} from "../../test-fixtures";
import {
  canStopLiveAgent,
  liveAgentDetail,
  liveAgentRow,
  liveRunActivity,
  liveRunAgents,
  visibleAgentRows,
} from "./LiveRunDetails.logic";

const { threadId, runId, historyRunId, visibleTurnItems, base } = makeStreamingTimelineFixture();
const thread = makeThreadFixture({ id: threadId, title: "Archive" });
const { providerInstanceId, modelSelection } = thread;
const started = thread.source.createdAt;
const root = NodeId.make("root");
const run: OrchestrationV2Run = {
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId,
  modelSelection,
  providerThreadId: null,
  userMessageId: MessageId.make("live-user"),
  rootNodeId: root,
  activeAttemptId: RunAttemptId.make("retry"),
  status: "running",
  requestedAt: started,
  startedAt: started,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
};
const child: OrchestrationV2Subagent = {
  id: NodeId.make("review"),
  threadId,
  runId,
  parentNodeId: root,
  origin: "app_owned",
  createdBy: "agent",
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId,
  providerThreadId: null,
  childThreadId: ThreadId.make("review-thread"),
  nativeTaskRef: null,
  prompt: "Check the keyboard.",
  title: "/root/keyboard_navigation",
  model: "gpt-5.4",
  status: "running",
  progress: "Checking focus",
  result: null,
  startedAt: started,
  completedAt: null,
  updatedAt: started,
};
const initial = makeThreadProjectionFixture();
const projection = {
  ...initial,
  thread: { ...initial.thread, id: threadId },
  runs: [run],
  subagents: [child],
  visibleTurnItems,
};

it("shows earlier results with nested workers while excluding hidden, foreign and rolled back tasks", () => {
  const remote = {
    environmentId: EnvironmentId.make("remote"),
    threadId: child.childThreadId!,
    label: "Laptop",
  };
  const agents = liveRunAgents(
    {
      thread,
      runId,
      status: "working",
      projection: {
        ...projection,
        runs: [run, { ...run, id: historyRunId, status: "rolled_back" }],
        subagents: [
          { ...child, id: NodeId.make("old"), status: "completed", runId: historyRunId },
          { ...child, id: NodeId.make("earlier"), status: "completed", runId: null },
          { ...child, id: NodeId.make("remote"), childThreadId: null, remoteChild: remote },
          { ...child, id: NodeId.make("self"), childThreadId: threadId },
          {
            ...child,
            id: NodeId.make("self-remote"),
            childThreadId: null,
            remoteChild: { ...remote, environmentId: thread.environmentId, threadId },
          },
          { ...child, id: NodeId.make("background"), parentNodeId: child.id, status: "waiting" },
          { ...child, id: NodeId.make("other-parent"), threadId: ThreadId.make("other") },
          { ...child, status: "completed", executedModel: "actual" },
        ],
      },
    },
    new Set([threadKey(remote)]),
    "Unnamed",
  );
  expect(agents.map(({ id, status }) => [id, status])).toEqual([
    ["lead:" + threadId, "working"],
    ["earlier", "done"],
    ["background", "waiting"],
    ["review", "done"],
  ]);
  expect(agents[3]).toMatchObject({ name: "Keyboard Navigation", model: "actual" });
  expect(visibleAgentRows(agents, "all", "").map(({ agent, depth }) => [agent.id, depth])).toEqual([
    ["earlier", 0],
    ["review", 0],
    ["background", 1],
  ]);
  expect(visibleAgentRows(agents, "history", "actual").map(({ agent }) => agent.id)).toEqual([
    "review",
  ]);
});

it("limits drawer actions to the matching idle conversation and reflects follow-ups and reversals", () => {
  const [lead, review] = liveRunAgents(
    {
      thread,
      runId,
      status: "done",
      projection: { ...projection, subagents: [{ ...child, status: "completed" }] },
    },
    new Set(),
    "Unnamed",
  );
  const local = makeThreadFixture({
    id: child.childThreadId!,
    lineage: { rootThreadId: threadId, parentThreadId: threadId, relationshipToParent: "subagent" },
  });
  const row = (shell: typeof local | null) => liveAgentRow(review!, thread, shell, true);
  expect(liveAgentRow(lead!, thread, thread, true)).toMatchObject({
    status: "done",
    canOrganize: true,
  });
  for (const status of ["working", "preparing", "waiting", "offline"] as const) {
    expect(liveAgentRow({ ...lead!, status }, thread, thread, true)).toEqual({
      status,
      canOrganize: false,
    });
  }
  expect(row(local)).toMatchObject({ status: "done", canOrganize: true });
  expect(row({ ...local, settledOverride: "settled" })).toMatchObject({
    status: "settled",
    canOrganize: true,
  });
  expect(row({ ...local, archivedAt: local.updatedAt })).toMatchObject({
    status: "archived",
    canOrganize: true,
  });
  expect(row({ ...local, hasPendingApprovals: true })).toMatchObject({
    status: "approval",
    canOrganize: false,
  });
  expect(row({ ...local, hasPendingUserInput: true })).toMatchObject({
    status: "answer",
    canOrganize: false,
  });
  expect(
    row({ ...local, source: { ...local.source, activityRunStatus: "running" } }),
  ).toMatchObject({ status: "working", canOrganize: false });
  for (const shell of [null, thread, { ...local, deletedAt: local.updatedAt }]) {
    expect(row(shell).canOrganize).toBe(false);
  }
  const detached = { ...review!, child: { ...review!.child!, childThreadId: null } };
  expect(liveAgentRow(detached, thread, thread, true).canOrganize).toBe(false);
  const remoteChild = {
    environmentId: EnvironmentId.make("other"),
    threadId: local.id,
    label: "Laptop",
  };
  const remote = {
    ...review!,
    child: { ...child, childThreadId: null, remoteChild, status: "completed" as const },
  };
  const linked = { ...local, environmentId: remoteChild.environmentId };
  expect(liveAgentRow(remote, thread, linked, true).canOrganize).toBe(false);
  const verified = {
    ...linked,
    delegatedFrom: { environmentId: thread.environmentId, threadId, title: "Desktop" },
  };
  expect(liveAgentRow(remote, thread, verified, true).canOrganize).toBe(true);
  expect(liveAgentRow(remote, thread, verified, false)).toMatchObject({
    status: "offline",
    canOrganize: false,
  });
});

it("offers stop only for started local agents supported by the existing interrupt command", () => {
  const driver = ProviderDriverKind.make("claudeAgent");
  const native = {
    ...child,
    driver,
    origin: "provider_native" as const,
    nativeTaskRef: { driver, nativeId: "task", strength: "strong" as const },
  };
  expect(canStopLiveAgent(child)).toBe(true);
  expect(canStopLiveAgent(native)).toBe(true);
  for (const unsupported of [
    { ...native, driver: child.driver },
    { ...native, nativeTaskRef: null },
    { ...native, runId: null },
    { ...native, workflow: { phases: [], agents: [] } },
    { ...child, status: "interrupted" as const },
    { ...child, startedAt: null },
    { ...child, childThreadId: threadId },
    {
      ...child,
      childThreadId: null,
      remoteChild: { environmentId: EnvironmentId.make("other"), threadId, label: "Laptop" },
    },
  ])
    expect(canStopLiveAgent(unsupported)).toBe(false);
});

it("shows a committed visible update when the message cache only holds streaming replies", () => {
  const [lead] = liveRunAgents(
    { thread, runId, status: "working", projection },
    new Set(),
    "Unnamed",
  );
  const timeline = visibleTurnItems.map((row) =>
    row.item.type === "assistant_message" && row.item.runId === runId
      ? { ...row, item: { ...row.item, streaming: false, text: "The switcher is in place." } }
      : row,
  );
  const data = liveRunActivity({ ...projection, visibleTurnItems: timeline }, runId);
  expect(liveAgentDetail(data, lead!, timeline).updates).toEqual(["The switcher is in place."]);
  expect(liveAgentDetail(liveRunActivity(projection, runId), lead!, timeline).updates).toEqual([]);
});

it("uses the latest local checklist and real commands, attributing an edit only to its recorded agent", () => {
  const previousRoot = NodeId.make("previous");
  const attempt = {
    id: RunAttemptId.make("first"),
    rootNodeId: previousRoot,
    runId,
    attemptOrdinal: 1,
    reason: "retry",
    providerInstanceId,
    providerThreadId: ProviderThreadId.make("provider"),
    providerTurnId: null,
    status: "failed",
    startedAt: started,
    completedAt: started,
  } as const;
  const todo = {
    ...base("steps", runId, 8),
    type: "todo_list",
    planId: PlanId.make("run-plan"),
    steps: [
      { id: "a", text: "Read", status: "completed" },
      { id: "b", text: "Edit", status: "running" },
    ],
  } as const;
  const task = {
    ...base("child", runId, 9),
    type: "subagent",
    subagentId: child.id,
    origin: child.origin,
    driver: child.driver,
    providerInstanceId,
    childThreadId: child.childThreadId,
    prompt: child.prompt,
    progress: "Checking focus",
    result: null,
  } as const;
  const file = {
    ...base("edit", runId, 10),
    type: "file_change",
    parentItemId: task.id,
    fileName: "src/key.ts",
  } as const;
  const test = {
    ...base("test", runId, 11),
    type: "command_execution",
    input: "vp test",
    exitCode: 0,
  } as const;
  function rows(...items: OrchestrationV2TurnItem[]) {
    return items.map((item, position) => ({
      item,
      position,
      visibility: "local" as const,
      sourceItemId: item.id,
      sourceThreadId: threadId,
    }));
  }
  const data = {
    ...projection,
    attempts: [attempt],
    visibleTurnItems: [
      ...visibleTurnItems,
      ...rows(
        { ...todo, steps: [] },
        todo,
        task,
        file,
        { ...file, parentItemId: null, fileName: "src/lead.ts" },
        test,
        { ...todo, nodeId: previousRoot, steps: [] },
        { ...test, nodeId: previousRoot },
        { ...test, toolNonExecutionKind: "read" },
      ),
      { ...rows(test)[0]!, visibility: "inherited" as const },
    ],
  };
  const output = liveRunActivity(data, runId);
  expect(output.steps).toEqual(todo.steps);
  expect(output.commands).toEqual([test]);
  const roster = liveRunAgents(
    { thread, runId, status: "working", projection },
    new Set(),
    "Unnamed",
  );
  expect(liveAgentDetail(output, roster[0]!)).toMatchObject({
    brief: "Continue",
    files: ["src/lead.ts"],
  });
  expect(liveAgentDetail(output, roster[1]!)).toMatchObject({
    brief: child.prompt,
    files: ["src/key.ts"],
    updates: ["Checking focus"],
  });
  expect(
    liveRunActivity(
      { ...data, visibleTurnItems: [...data.visibleTurnItems, ...rows({ ...todo, steps: [] })] },
      runId,
    ).steps,
  ).toEqual([]);
  expect(
    liveRunActivity({ ...data, runs: [{ ...run, status: "rolled_back" }] }, runId).commands,
  ).toEqual([]);
});
