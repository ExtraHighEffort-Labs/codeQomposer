import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  canResumeThread,
  deriveResumableRunId,
  deriveThreadStructureRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  CheckpointId,
  ComposerContextId,
  EnvironmentId,
  MessageId,
  NodeId,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  PLANNED_TASK_MESSAGE_PREFIX,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  type ChatAttachment,
  type ComposerContextRecord,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import {
  makeStreamingTimelineFixture,
  makeThreadFixture,
  makeThreadProjectionFixture,
} from "../../test-fixtures";
import { replyContinuation, stoppedReply, stoppedReplyRunId } from "./StoppedDock.logic";

const { threadId, base, time } = makeStreamingTimelineFixture();
const { providerInstanceId, modelSelection } = makeThreadFixture({ id: threadId });
const root = NodeId.make("root");
const at = (second: number) => DateTime.makeUnsafe(time(second));

function makeRun(
  id: string,
  status: OrchestrationV2Run["status"],
  extra: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run {
  return {
    id: RunId.make(id),
    threadId,
    ordinal: 1,
    providerInstanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`${id}-prompt`),
    rootNodeId: root,
    activeAttemptId: null,
    status,
    requestedAt: at(0),
    startedAt: at(0),
    completedAt: at(42),
    checkpointId: null,
    contextHandoffId: null,
    ...extra,
  };
}

function makeMessage(
  id: string,
  runId: RunId,
  text: string,
  extra: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make(id),
    threadId,
    runId,
    nodeId: null,
    role: "user",
    text,
    attachments: [],
    streaming: false,
    createdBy: "user",
    creationSource: "web",
    createdAt: at(0),
    updatedAt: at(0),
    ...extra,
  };
}

function projectionOf(
  runs: OrchestrationV2Run[],
  items: OrchestrationV2TurnItem[] = [],
  overrides: Partial<ThreadStructure> = {},
): ThreadStructure {
  const projection = makeThreadProjectionFixture();
  return {
    ...projection,
    thread: { ...projection.thread, id: threadId },
    runs,
    turnItems: items,
    visibleTurnItems: items.map((item, position) => ({
      position,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    })),
    ...overrides,
  };
}

const reply = makeRun("reply", "interrupted");
const failed = makeRun("reply", "failed");
const stop = (message: string): OrchestrationV2TurnItem => ({
  ...base("stop", reply.id, 41),
  type: "run_interrupt_request",
  message,
});
const error = (failure: Partial<OrchestrationV2ProviderFailure>): OrchestrationV2TurnItem => ({
  ...base("error", reply.id, 41),
  nodeId: root,
  type: "error",
  status: "failed",
  failure: { class: "unknown", message: "It broke", code: null, retryable: null, ...failure },
});
const limit = error({ class: "usage_limit" });
const prompt = (extra: Partial<OrchestrationV2ConversationMessage> = {}) =>
  makeMessage("reply-prompt", reply.id, "Fix the tests", extra);

const withContext = (text: string, record: ComposerContextRecord) =>
  prompt({ text, context: { version: 1, records: [record] } });

const person = stop("Stopped by user");
const unprepared = {
  ...failed,
  workspacePreparation: { type: "worktree", baseRef: "main" },
} as const;
const setupError = error({ code: ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE });
it.each<[string, OrchestrationV2Run, OrchestrationV2TurnItem[], string | null]>([
  ["a person's Stop", reply, [person], "stopped"],
  [
    "a person's Stop before the agent took over",
    makeRun("reply", "cancelled"),
    [person],
    "stopped",
  ],
  ["another agent's stop", reply, [stop("The lead changed its plan")], "interrupted"],
  ["a server restart", reply, [], "interrupted"],
  ["a usage limit", failed, [limit], "limited"],
  ["a workspace that could not be set up", unprepared, [setupError], "setup"],
  ["any other failure", failed, [error({})], "failed"],
  ["a reply that is done", makeRun("reply", "completed"), [person], null],
  ["a rewound reply", makeRun("reply", "rolled_back"), [person], null],
])("names how a reply ended after %s", (_, run, items, outcome) => {
  expect(stoppedReply(projectionOf([run], items), run.id, "showAll")?.outcome ?? null).toBe(
    outcome,
  );
});

it.each<[string, Partial<OrchestrationV2Run>, boolean]>([
  ["a message waits in its held queue", { status: "queued", queueHeld: true }, true],
  ["a held message was deleted", { status: "cancelled", completedAt: at(50) }, true],
  ["the next reply starts", { status: "starting" }, false],
  ["the next reply is done", { status: "completed", completedAt: at(50) }, false],
])("knows if a stopped reply is still the latest when %s", (_, next, latest) => {
  const later = makeRun("later", "queued", {
    ordinal: 2,
    startedAt: null,
    completedAt: null,
    ...next,
  });
  expect(stoppedReplyRunId({ runs: [reply, later] })).toBe(latest ? reply.id : null);
});

it("counts steers and continuations as attempts at one reply, each with what it cut off", () => {
  const makeAttempt = (
    id: string,
    runId: RunId,
    attemptOrdinal: number,
    status: OrchestrationV2RunAttempt["status"],
    [start, end]: [number, number],
  ): OrchestrationV2RunAttempt => ({
    id: RunAttemptId.make(id),
    runId,
    attemptOrdinal,
    rootNodeId: NodeId.make(id),
    providerInstanceId,
    providerThreadId: ProviderThreadId.make("provider"),
    providerTurnId: null,
    reason: attemptOrdinal === 1 ? "initial" : "steering_restart",
    status,
    startedAt: at(start),
    completedAt: at(end),
  });
  const command = (
    id: string,
    attempt: string,
    runId: RunId,
    status: OrchestrationV2TurnItem["status"] = "interrupted",
  ): OrchestrationV2TurnItem => ({
    ...base(id, runId, 10),
    nodeId: NodeId.make(attempt),
    type: "command_execution",
    input: "npm test",
    status,
  });
  const first = makeRun("first", "interrupted", { activeAttemptId: RunAttemptId.make("steered") });
  const second = makeRun("second", "failed", {
    ordinal: 2,
    activeAttemptId: RunAttemptId.make("continued"),
    manualContinuationOfRunId: first.id,
  });
  const projection = projectionOf(
    [second, first],
    [
      command("lint", "steered", first.id),
      command("test", "continued", second.id),
      command("build", "continued", second.id, "completed"),
      command("broken", "continued", second.id, "failed"),
    ],
    {
      attempts: [
        makeAttempt("steered", first.id, 2, "interrupted", [10, 30]),
        makeAttempt("initial", first.id, 1, "superseded", [0, 10]),
        makeAttempt("continued", second.id, 1, "failed", [35, 40]),
      ],
      messages: [makeMessage("first-prompt", first.id, "Fix the tests")],
    },
  );
  const summary = stoppedReply(projection, second.id, "showAll");
  expect(
    summary?.attempts.map(({ end, elapsedMs, cutOff }) => [
      end,
      elapsedMs,
      cutOff.map(({ item }) => item.id),
    ]),
  ).toEqual([
    ["replaced", 10_000, []],
    ["stopped", 20_000, ["lint"]],
    ["failed", 5_000, ["test"]],
  ]);
  expect(summary).toMatchObject({ complete: true, prompt: { id: "first-prompt" } });
  expect(summary?.attempts.map((attempt) => attempt.failures.map((row) => row.item.id))).toEqual([
    [],
    [],
    ["broken"],
  ]);

  // Without the first run, neither the count nor the prompt is known.
  const paged = { ...projection, runs: [second] };
  expect(stoppedReply(paged, second.id, "showAll")).toMatchObject({
    complete: false,
    prompt: null,
    attempts: [{ end: "failed" }],
  });
  expect(
    stoppedReply(projection, second.id, "hideAll")?.attempts.flatMap(({ cutOff, failures }) => [
      ...cutOff,
      ...failures,
    ]),
  ).toEqual([]);
});

it("counts kept files from checkpoints, or from reported edits while one is missing", () => {
  const edit = (
    id: string,
    runId: RunId,
    status: OrchestrationV2TurnItem["status"] = "completed",
  ): OrchestrationV2TurnItem => ({
    ...base(id, runId, 10),
    type: "file_change",
    fileName: `/repo/${id}.ts`,
    status,
  });
  const checkpoint = (id: string, paths: string[], count?: number) =>
    ({
      id: CheckpointId.make(id),
      status: "ready",
      files: paths.map((path) => ({ path, kind: "modified", additions: 1, deletions: 0 })),
      ...(count === undefined ? {} : { filesTotal: { count, additions: 1, deletions: 0 } }),
    }) as unknown as ThreadStructure["checkpoints"][number];
  const first = makeRun("first", "interrupted", { checkpointId: CheckpointId.make("one") });
  const second = makeRun("second", "interrupted", {
    ordinal: 2,
    checkpointId: CheckpointId.make("two"),
    manualContinuationOfRunId: first.id,
  });
  const files = (checkpoints: ThreadStructure["checkpoints"]) =>
    stoppedReply(
      projectionOf(
        [first, second],
        [
          edit("a", first.id),
          edit("b", second.id),
          edit("unfinished", second.id, "interrupted"),
          edit("other", reply.id),
        ],
        { checkpoints },
      ),
      second.id,
      "showAll",
    )?.files;
  const [one, two] = [checkpoint("one", ["a.ts", "b.ts"]), checkpoint("two", ["b.ts"], 9)];
  expect(files([one, two])).toEqual({ paths: ["a.ts", "b.ts"], count: 9 });
  expect(files([one])).toEqual({ paths: ["/repo/a.ts", "/repo/b.ts"], count: 2 });
  expect(files([one, { ...two, status: "missing" }])?.count).toBe(2);
});

it("retries the person's own prompt with its attachments, and knows what that leaves out", () => {
  const screenshot: ChatAttachment = {
    type: "image",
    id: "screenshot" as ChatAttachment["id"],
    name: "screenshot.png",
    mimeType: "image/png",
    sizeBytes: 10,
  };
  const original = prompt({ attachments: [screenshot] });
  const steer = makeMessage("steer", reply.id, "Use the new API");
  const retry = (...messages: OrchestrationV2ConversationMessage[]) => {
    const summary = stoppedReply(projectionOf([reply], [], { messages }), reply.id, "showAll");
    return [summary?.prompt ?? null, summary?.followedUp, summary?.losesContext];
  };
  expect(retry(original)).toEqual([original, false, false]);
  expect(retry(original, steer)).toEqual([original, true, false]);
  expect(retry(original, { ...steer, createdBy: "agent" })).toEqual([original, false, false]);
  expect(retry(prompt({ text: "", attachments: [screenshot] }))[0]).not.toBeNull();

  // The composer takes back a mentioned thread, but not a terminal excerpt.
  const mention = withContext("See [Plan](t3-context://v1/thread/plan)", {
    version: 1,
    kind: "thread",
    contextId: ComposerContextId.make("plan"),
    label: "Plan",
    environmentId: EnvironmentId.make("local"),
    threadId,
    title: "Plan",
  });
  const excerpt: ComposerContextRecord = {
    version: 1,
    kind: "terminal",
    contextId: ComposerContextId.make("line"),
    label: "Terminal 1 line 3",
    terminalId: "terminal",
    terminalLabel: "Terminal 1",
    lineStart: 3,
    lineEnd: 3,
    text: "1 failed",
  };
  const chip = "[Terminal 1 line 3](t3-context://v1/terminal/line)";
  const output = withContext(`Fix ${chip}`, excerpt);
  expect(retry(mention)).toEqual([mention, false, false]);
  expect(retry(output)).toEqual([output, false, true]);
  expect(retry(withContext(chip, excerpt))).toEqual([null, false, false]);

  expect(retry(steer)).toEqual([null, false, false]);
  expect(retry(prompt({ text: " " }))[0]).toBeNull();
  expect(retry(prompt({ createdBy: "agent" }))[0]).toBeNull();
  expect(retry(prompt({ scheduledTaskId: ScheduledTaskId.make("nightly") }))[0]).toBeNull();

  // Its setup retry already sends the prompt, so putting it back as well would send it twice.
  const setup = projectionOf([unprepared], [setupError], { messages: [original] });
  expect(stoppedReply(setup, reply.id, "showAll")?.prompt).toBeNull();
});

const planned = makeRun("reply", "interrupted", {
  userMessageId: MessageId.make(`${PLANNED_TASK_MESSAGE_PREFIX}one`),
});
const withoutResume = {
  providerSessions: [
    { providerInstanceId, capabilities: { turns: { supportsNativeResume: false } } },
  ],
  attempts: [{ id: "sent", runId: reply.id, attemptOrdinal: 1, reason: "initial" }],
  providerTurns: [{ runAttemptId: "sent" }],
} as unknown as Partial<ThreadStructure>;
const openRequest = {
  runtimeRequests: [{ status: "pending" }],
} as unknown as Partial<ThreadStructure>;
// The last column is what ChatView passes as `canResume`, which must allow whatever the dock offers.
it.each<[string, ThreadStructure, boolean, ReturnType<typeof replyContinuation>, boolean]>([
  ["an interrupted reply", projectionOf([reply]), true, "reply", true],
  ["a limited reply", projectionOf([failed], [limit]), false, "reply", true],
  ["a failed reply", projectionOf([failed], [error({})]), false, "none", false],
  ["a failed reply with a held queue", projectionOf([failed], [error({})]), true, "queue", true],
  ["an agent that cannot resume", projectionOf([reply], [], withoutResume), false, "none", false],
  ["that agent with a held queue", projectionOf([reply], [], withoutResume), true, "queue", true],
  ["an open request", projectionOf([reply], [], openRequest), true, "request", false],
  // The server refuses this one, though the thread counts as resumable.
  ["a planned task", projectionOf([planned]), true, "none", true],
])("says what Resume does for %s", (_, projection, queueHeld, expected, canResume) => {
  const resumable = deriveResumableRunId(projection, deriveThreadStructureRuntime(projection));
  expect([
    replyContinuation(projection, reply.id, queueHeld),
    canResumeThread(projection, resumable, queueHeld),
  ]).toEqual([expected, canResume]);
});
