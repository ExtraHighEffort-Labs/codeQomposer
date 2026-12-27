import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  RunId,
  ThreadId,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { assert, expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import { makeStreamingTimelineFixture, makeThreadFixture } from "../../test-fixtures";
import {
  completedChildReply,
  deriveAgentFamily,
  runsOutsideTickets,
  sideQuestionAction,
} from "./agentFamily.logic";

function setup() {
  const parent = makeThreadFixture();
  const { id: threadId, environmentId, providerInstanceId, modelSelection } = parent;
  const main = { threadId, environmentId };
  const startedAt = parent.source.createdAt;
  const rootNodeId = NodeId.make("root");
  const run = (
    ordinal: number,
    status: OrchestrationV2Run["status"] = "completed",
  ): OrchestrationV2Run => ({
    id: RunId.make(String(ordinal)),
    threadId,
    ordinal,
    status,
    rootNodeId,
    providerInstanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make("message-" + ordinal),
    activeAttemptId: null,
    requestedAt: startedAt,
    startedAt,
    completedAt: startedAt,
    checkpointId: null,
    contextHandoffId: null,
  });
  const agent = (name: string, ordinal: number): OrchestrationV2Subagent => ({
    id: NodeId.make(name),
    threadId,
    runId: run(ordinal).id,
    parentNodeId: rootNodeId,
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId,
    providerThreadId: null,
    childThreadId: ThreadId.make(name),
    nativeTaskRef: null,
    prompt: name,
    title: name,
    model: null,
    status: "completed",
    result: "Finished",
    startedAt,
    completedAt: startedAt,
    updatedAt: startedAt,
  });
  const following = { environmentId, threadId: ThreadId.make("first") };
  const input = {
    main,
    mainTitle: parent.title,
    following: null,
    hidden: new Set<string>(),
    projection: {
      messages: [],
      runs: [run(2), run(1), run(3, "rolled_back")],
      subagents: [agent("first", 1), agent("second", 1), agent("new", 2), agent("discard", 3)],
    },
    shell: (ref: ScopedThreadRef) => makeThreadFixture({ id: ref.threadId }),
    question: () => null,
    provider: () => "Codex",
  };
  return { input, following, agent, run };
}

it("keeps results through automatic completion turns until the next real request", () => {
  const { input, run } = setup();
  const delivery = run(4);
  const notification = run(5);
  const taskIds = [NodeId.make("new")];
  const projection = {
    ...input.projection,
    runs: [...input.projection.runs, delivery, notification],
    messages: [
      {
        id: delivery.userMessageId,
        delegatedCompletion: { parentRunId: run(2).id, generation: 1, taskIds },
      },
      {
        id: notification.userMessageId,
        notification: {
          source: { kind: "delegated_task" as const, taskIds },
          outcome: "completed" as const,
          summary: "Delivery complete",
        },
      },
    ],
  };
  expect(deriveAgentFamily({ ...input, projection })?.runs.map((entry) => entry.title)).toEqual([
    "new",
  ]);
  projection.runs.push(run(6));
  const idle = deriveAgentFamily({ ...input, projection });
  assert.isNull(idle);
  const askMain = () => "main";
  expect(sideQuestionAction(idle, askMain, false)).toBe(askMain);
  expect(sideQuestionAction(idle, askMain, true)).toBeNull();
  expect(sideQuestionAction(idle, null, false)).toBeNull();
});

it("keeps identical local and linked thread ids distinct and checks the remote parent", () => {
  const { input, agent, following } = setup();
  const remote = { ...following, environmentId: EnvironmentId.make("linked") };
  input.projection.subagents.push({
    ...agent("in another environment", 1),
    childThreadId: null,
    remoteChild: { ...remote, label: "Linked" },
  });
  const linked = makeThreadFixture({ environmentId: remote.environmentId, id: remote.threadId });
  const family = (parent: ScopedThreadRef) =>
    deriveAgentFamily({
      ...input,
      following: remote,
      shell: (ref) =>
        ref.environmentId === remote.environmentId
          ? { ...linked, delegatedFrom: { ...parent, title: "Parent" } }
          : input.shell(ref),
    });
  const localAndRemote = family(input.main);
  assert.isNotNull(localAndRemote);
  expect(localAndRemote.selected?.ref).toEqual(remote);
  const tickets = [{ childThreadId: following.threadId }];
  const { runs } = localAndRemote;
  expect(runs.map((run) => run.ref)).toContainEqual(following);
  const visible = runsOutsideTickets(runs, input.main, tickets);
  expect(visible.map((run) => run.ref)).toEqual(
    expect.arrayContaining([remote, { ...following, threadId: ThreadId.make("second") }]),
  );
  expect(visible.map((run) => run.ref)).not.toContainEqual(following);
  expect(family(following)).toBeNull();
});

it("pins a followed turn with its siblings without reviving rolled back or duplicate children", () => {
  const { input, following, agent } = setup();
  input.projection.subagents.push({ ...agent("second", 1), id: NodeId.make("duplicate") });
  expect(deriveAgentFamily(input)?.runs.map((run) => run.title)).toEqual(["new"]);
  const family = deriveAgentFamily({ ...input, following });
  expect(family?.selected?.ref).toEqual(following);
  const askRun = () => "run";
  const selected = family?.selected ?? null;
  expect(sideQuestionAction({ selected, onSideQuestion: askRun }, null, false)).toBe(askRun);
  expect(sideQuestionAction({ selected, onSideQuestion: null }, () => "main", false)).toBeNull();
  expect(family?.runs.map((run) => run.title).toSorted()).toEqual(["first", "second"]);
  expect(
    deriveAgentFamily({
      ...input,
      following: { ...following, threadId: ThreadId.make("discard") },
    }),
  ).toBeNull();
});

it("keeps a resumed older child live with its current question instead of its old result", () => {
  const { input, following } = setup();
  const child = input.shell(following);
  const family = deriveAgentFamily({
    ...input,
    shell: (ref) =>
      ref.threadId === following.threadId
        ? {
            ...child,
            hasPendingUserInput: true,
            source: { ...child.source, activityRunStatus: "waiting" },
          }
        : input.shell(ref),
    question: () => "Which branch?",
  });
  expect(family?.runs.map((run) => run.title)).toEqual(["first", "new"]);
  expect(family?.runs[0]).toMatchObject({
    needs: "answer",
    status: "waiting",
    detail: "Which branch?",
  });
  assert.isNotNull(family);
  const tickets = [{ childThreadId: following.threadId }];
  expect(runsOutsideTickets(family.runs, input.main, tickets)).toEqual(family.runs);
  const interrupted = deriveAgentFamily({
    ...input,
    following,
    shell: (ref) =>
      ref.threadId === following.threadId
        ? {
            ...child,
            source: {
              ...child.source,
              latestRunId: RunId.make("follow-up"),
              latestRunStartedAt: DateTime.add(child.source.createdAt, { minutes: 2 }),
              status: "interrupted",
            },
          }
        : input.shell(ref),
  });
  expect(interrupted?.selected).toMatchObject({
    status: "interrupted",
    detail: null,
    agent: { result: null },
  });
});

it("reads only a finished reply from the selected child's exact follow-up", () => {
  const { threadId, runId, visibleTurnItems } = makeStreamingTimelineFixture("Final answer");
  const run = {
    status: "completed" as const,
    ref: { environmentId: EnvironmentId.make("local"), threadId },
    latestRunId: runId,
  };
  expect(completedChildReply(run, visibleTurnItems)).toBeNull();
  const done = visibleTurnItems.map((row) =>
    row.item.type === "assistant_message"
      ? { ...row, item: { ...row.item, streaming: false, status: "completed" as const } }
      : row,
  );
  expect(completedChildReply(run, done)).toBe("Final answer");
  expect(completedChildReply({ ...run, latestRunId: RunId.make("later") }, done)).toBeNull();
  expect(completedChildReply({ ...run, status: "interrupted" }, done)).toBeNull();
  expect(
    completedChildReply({ ...run, ref: { ...run.ref, threadId: ThreadId.make("sibling") } }, done),
  ).toBeNull();
});

it("drops inaccessible selections instead of treating them as the main thread", () => {
  const { input, following } = setup();
  const selected = { ...input, following };
  expect(
    deriveAgentFamily({
      ...selected,
      following: { ...following, environmentId: EnvironmentId.make("other") },
    }),
  ).toBeNull();
  expect(deriveAgentFamily({ ...selected, shell: () => null })).toBeNull();
  expect(
    deriveAgentFamily({
      ...selected,
      shell: (ref) => ({ ...input.shell(ref), archivedAt: "2026-01-01T00:00:00Z" }),
    }),
  ).toBeNull();
  expect(deriveAgentFamily({ ...selected, hidden: new Set([threadKey(following)]) })).toBeNull();
});
