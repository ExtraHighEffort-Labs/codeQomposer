import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  TurnItemId,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { modelResult } from "./modelResult.logic";

const initial = makeThreadProjectionFixture();
const threadId = initial.thread.id;
const { providerInstanceId, modelSelection } = initial.thread;
const providerThreadId = ProviderThreadId.make("provider-thread");
const at = (second: number) => DateTime.makeUnsafe(new Date(Date.UTC(2026, 0, 1, 0, 0, second)));

function run(name: string, ordinal: number, start: number, end: number | null) {
  return {
    id: RunId.make(name),
    threadId,
    ordinal,
    providerInstanceId,
    modelSelection,
    providerThreadId,
    userMessageId: MessageId.make(`${name}-prompt`),
    rootNodeId: NodeId.make(`${name}-root`),
    activeAttemptId: RunAttemptId.make(`${name}-attempt`),
    status: end === null ? "running" : "completed",
    requestedAt: at(start),
    startedAt: at(start),
    completedAt: end === null ? null : at(end),
    checkpointId: end === null ? null : CheckpointId.make(`${name}-checkpoint`),
    contextHandoffId: null,
  } satisfies OrchestrationV2Run;
}

function attempt(
  of: OrchestrationV2Run,
  name: string,
  status: OrchestrationV2RunAttempt["status"],
) {
  return {
    id: RunAttemptId.make(name),
    runId: of.id,
    attemptOrdinal: 1,
    rootNodeId: NodeId.make(`${name}-root`),
    providerInstanceId,
    providerThreadId,
    providerTurnId: null,
    reason: "initial",
    status,
    startedAt: null,
    completedAt: null,
  } satisfies OrchestrationV2RunAttempt;
}

function turn(
  name: string,
  of: OrchestrationV2RunAttempt,
  usage: { inputTokens?: number; outputTokens?: number } | null,
  nodeId = of.rootNodeId,
): OrchestrationV2ProviderTurn {
  return {
    id: ProviderTurnId.make(name),
    providerThreadId,
    nodeId,
    runAttemptId: of.id,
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

function message(
  id: string,
  of: OrchestrationV2Run,
  role: "user" | "assistant",
  text: string,
): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make(id),
    threadId,
    runId: of.id,
    nodeId: null,
    role,
    text,
    attachments: [],
    streaming: false,
    createdAt: at(0),
    updatedAt: at(0),
    createdBy: role === "user" ? "user" : "agent",
    creationSource: role === "user" ? "web" : "provider",
  };
}

const base = (id: string, of: OrchestrationV2Run, ordinal: number) => ({
  id: TurnItemId.make(id),
  threadId,
  runId: of.id,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: at(ordinal),
});

const reply = (
  id: string,
  of: OrchestrationV2Run,
  ordinal: number,
  text: string,
  extra: Partial<Extract<OrchestrationV2TurnItem, { type: "assistant_message" }>> = {},
): OrchestrationV2TurnItem => ({
  ...base(id, of, ordinal),
  type: "assistant_message",
  messageId: MessageId.make(id),
  text,
  streaming: false,
  ...extra,
});

const command = (
  id: string,
  of: OrchestrationV2Run,
  ordinal: number,
  input: string,
  extra: Partial<Extract<OrchestrationV2TurnItem, { type: "command_execution" }>> = {},
): OrchestrationV2TurnItem => ({
  ...base(id, of, ordinal),
  type: "command_execution",
  input,
  ...extra,
});

function checkpoint(
  of: OrchestrationV2Run,
  files: OrchestrationV2Checkpoint["files"],
  extra: Partial<OrchestrationV2Checkpoint> = {},
): OrchestrationV2Checkpoint {
  return {
    id: of.checkpointId ?? CheckpointId.make("none"),
    threadId,
    scopeId: CheckpointScopeId.make("root-scope"),
    runId: of.id,
    nodeId: of.rootNodeId ?? NodeId.make("root"),
    parentCheckpointId: null,
    ordinalWithinScope: of.ordinal,
    appRunOrdinal: of.ordinal,
    ref: CheckpointRef.make(`refs/t3/${of.id}`),
    status: "ready",
    files,
    capturedAt: at(0),
    ...extra,
  };
}

const first = run("first", 1, 10, 75);
const later = run("later", 2, 100, 130);
const retried = attempt(first, "first-retry", "superseded");
const answered = attempt(first, "first-answer", "completed");
const laterAttempt = attempt(later, "later-attempt", "completed");
const projection: OrchestrationV2ThreadProjection = {
  ...initial,
  runs: [first, later],
  attempts: [retried, answered, laterAttempt],
  providerTurns: [
    turn("retry-turn", retried, { inputTokens: 300, outputTokens: 20 }),
    turn("answer-turn", answered, { inputTokens: 900, outputTokens: 80 }),
    // A native subagent's turn is not the main agent's usage.
    turn("child-turn", answered, { inputTokens: 5000, outputTokens: 500 }, NodeId.make("child")),
    turn("later-turn", laterAttempt, { inputTokens: 4000, outputTokens: 400 }),
  ],
  messages: [
    message("first-prompt", first, "user", "Add a retry button"),
    message("first-final", first, "assistant", "Added the retry button."),
    message("later-prompt", later, "user", "Now style it"),
    message("later-final", later, "assistant", "Styled it."),
  ],
  turnItems: [
    {
      ...base("first-reasoning", first, 1),
      type: "reasoning",
      text: "Thinking about buttons",
      streaming: false,
    },
    reply("first-commentary", first, 2, "Looking at the toolbar", { phase: "commentary" }),
    command("first-test-red", first, 3, "vp test run retry.test.ts", { exitCode: 1 }),
    command("first-list", first, 4, "ls src", { exitCode: 0 }),
    command("first-lint", first, 5, "pnpm lint", { status: "failed" }),
    command("first-tsc", first, 6, "npx tsc --noEmit", {
      status: "failed",
      outputIndicatesFailure: true,
    }),
    command("first-test-green", first, 7, "vp test run retry.test.ts", { exitCode: 0 }),
    command("first-denied", first, 8, "npm test", { toolNonExecutionKind: "rejected" }),
    reply("first-final", first, 9, "", { phase: "final_answer", textOmitted: true }),
    reply("first-child-reply", first, 10, "Subagent notes", { parentItemId: TurnItemId.make("x") }),
    reply("first-afterword", first, 11, "Anything else?", { phase: "commentary" }),
    reply("later-final", later, 20, "Styled it."),
    command("later-test", later, 21, "vp test run retry.test.ts", { exitCode: 2 }),
    command("later-typecheck", later, 22, "pnpm typecheck", { exitCode: 0 }),
  ],
  checkpoints: [
    checkpoint(first, [{ path: "src/Retry.tsx", kind: "added", additions: 12, deletions: 0 }]),
    // The transport caps long lists and says how many files it left out.
    checkpoint(later, [{ path: "src/retry.css", kind: "modified", additions: 4, deletions: 1 }], {
      filesTotal: { count: 201, additions: 400, deletions: 1 },
    }),
  ],
};

it("is null until the message's own run is loaded", () => {
  expect(modelResult(null, first.userMessageId)).toBeNull();
  expect(modelResult(undefined, first.userMessageId)).toBeNull();
  expect(modelResult(projection, MessageId.make("other-thread-prompt"))).toBeNull();
  expect(modelResult({ ...projection, runs: [] }, first.userMessageId)).toBeNull();
});

it("keeps an earlier result to its own run after a later turn", () => {
  expect(modelResult(projection, first.userMessageId)).toEqual({
    runId: first.id,
    status: "completed",
    prompt: "Add a retry button",
    answer: "Added the retry button.",
    startedAt: "2026-01-01T00:00:10.000Z",
    elapsedMs: 65_000,
    inputTokens: 1200,
    outputTokens: 100,
    filesReported: true,
    files: [{ path: "src/Retry.tsx", additions: 12, deletions: 0 }],
    moreFiles: 0,
    checks: [
      { name: "vp test run retry.test.ts", status: "passed" },
      { name: "pnpm lint", status: "unknown" },
      { name: "npx tsc --noEmit", status: "unknown" },
    ],
  });
  expect(modelResult(projection, later.userMessageId)).toMatchObject({
    runId: later.id,
    prompt: "Now style it",
    answer: "Styled it.",
    elapsedMs: 30_000,
    inputTokens: 4000,
    outputTokens: 400,
    files: [{ path: "src/retry.css", additions: 4, deletions: 1 }],
    moreFiles: 200,
    checks: [
      { name: "vp test run retry.test.ts", status: "failed" },
      { name: "pnpm typecheck", status: "passed" },
    ],
  });
});

it("leaves a running result's unproven fields empty", () => {
  const running = run("running", 1, 10, null);
  const working = attempt(running, "running-attempt", "running");
  const result = modelResult(
    {
      ...initial,
      runs: [running],
      attempts: [working],
      providerTurns: [
        turn("first-turn", working, { inputTokens: 700, outputTokens: 50 }),
        turn("partial-turn", working, { inputTokens: 300 }),
      ],
      messages: [message("running-prompt", running, "user", "Fix the flaky test")],
      turnItems: [
        reply("running-commentary", running, 1, "Reading the test", { phase: "commentary" }),
        reply("running-draft", running, 2, "The flake comes", { streaming: true }),
        command("running-test", running, 3, "vp test run flaky.test.ts", { status: "running" }),
        command("running-interrupted", running, 4, "pnpm test", {
          status: "completed",
          exitCode: 130,
        }),
      ],
    },
    running.userMessageId,
  );
  expect(result).toEqual({
    runId: running.id,
    status: "running",
    prompt: "Fix the flaky test",
    answer: "",
    startedAt: "2026-01-01T00:00:10.000Z",
    elapsedMs: null,
    inputTokens: 1000,
    outputTokens: null,
    filesReported: false,
    files: [],
    moreFiles: 0,
    checks: [
      { name: "vp test run flaky.test.ts", status: "unknown" },
      { name: "pnpm test", status: "unknown" },
    ],
  });
  const broken = checkpoint(
    first,
    [{ path: "src/Retry.tsx", kind: "added", additions: 1, deletions: 0 }],
    {
      status: "error",
      filesTotal: { count: 201, additions: 1, deletions: 0 },
    },
  );
  expect(modelResult({ ...projection, checkpoints: [broken] }, first.userMessageId)).toMatchObject({
    filesReported: false,
    files: [],
    moreFiles: 0,
  });
});
