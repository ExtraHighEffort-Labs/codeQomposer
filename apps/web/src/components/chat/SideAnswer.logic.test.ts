import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import { expect, it } from "vite-plus/test";
import {
  makeStreamingTimelineFixture,
  makeThreadFixture,
  makeThreadProjectionFixture,
} from "../../test-fixtures";
import {
  appendSideAnswer,
  appendSideConversation,
  isSideAnswerQuote,
  latestSideAnswer,
  sideChatAnswers,
  sideQuestionTitle,
} from "./SideAnswer.logic";

it("only returns the completed local reply to the latest side question", () => {
  const initial = makeThreadProjectionFixture();
  const { threadId, runId, historyRunId, visibleTurnItems } =
    makeStreamingTimelineFixture("Result");
  const main = { environmentId: EnvironmentId.make("local"), threadId: initial.thread.id };
  const side = { ...main, threadId };
  const thread = {
    ...initial.thread,
    id: threadId,
    lineage: {
      ...initial.thread.lineage,
      sideChat: true,
      parentThreadId: main.threadId,
      relationshipToParent: "fork" as const,
    },
  };
  const run = {
    id: runId,
    threadId,
    ordinal: 2,
    providerInstanceId: thread.providerInstanceId,
    modelSelection: thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make("live-user"),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed" as const,
    requestedAt: thread.createdAt,
    startedAt: thread.createdAt,
    completedAt: thread.createdAt,
    checkpointId: null,
    contextHandoffId: null,
  };
  const projection = { ...initial, thread, runs: [run], visibleTurnItems };
  expect(latestSideAnswer(main, side, projection)).toBeNull();
  const completed = {
    ...projection,
    visibleTurnItems: visibleTurnItems.map((row) =>
      row.item.type === "assistant_message"
        ? { ...row, item: { ...row.item, status: "completed" as const, streaming: false } }
        : row,
    ),
  };
  expect(latestSideAnswer(main, side, completed)).toMatchObject({
    question: "Continue",
    text: "Result",
  });
  const history = {
    ...run,
    id: historyRunId,
    ordinal: 1,
    userMessageId: MessageId.make("history-user"),
  };
  const conversation = { ...completed, runs: [run, history] };
  expect(latestSideAnswer(main, side, conversation, historyRunId)).toBeNull();
  const answers = sideChatAnswers(main, side, conversation);
  expect(answers.map(({ question, text }) => [question, text])).toEqual([
    ["Inspect", "Done"],
    ["Continue", "Result"],
  ]);
  const latestOnly = appendSideAnswer("Main draft", answers[1]!)!;
  const whole = appendSideConversation(latestOnly, answers)!;
  expect(whole.startsWith("Main draft ")).toBe(true);
  expect(
    collectAssistantCitations(whole).map(({ citation }) => [citation.comment, citation.text]),
  ).toEqual([
    ["Inspect", "Done"],
    ["Continue", "Result"],
  ]);
  expect(appendSideConversation(whole, answers)).toBe(whole);
  expect(appendSideAnswer(whole, answers[1]!)).toBe(whole);
  const removed = whole.replace(collectAssistantCitations(whole)[0]!.source, "");
  const restored = appendSideConversation(removed, answers)!;
  expect(collectAssistantCitations(restored).map(({ citation }) => citation.text)).toEqual([
    "Done",
    "Result",
  ]);
  const noHistory = sideChatAnswers(main, side, {
    ...conversation,
    visibleTurnItems: conversation.visibleTurnItems.map((row) =>
      row.item.runId === historyRunId ? { ...row, visibility: "inherited" as const } : row,
    ),
  });
  expect(noHistory).toEqual(answers.slice(1));
  expect(
    sideChatAnswers(main, side, {
      ...conversation,
      runs: [run, { ...history, status: "rolled_back" }],
    }),
  ).toEqual(noHistory);
  expect(
    sideChatAnswers(main, { ...side, environmentId: EnvironmentId.make("remote") }, conversation),
  ).toEqual([]);
  const shell = makeThreadFixture({
    id: threadId,
    environmentId: side.environmentId,
    lineage: thread.lineage,
    title: "Follow up",
    latestRun: {
      runId,
      status: "completed",
      requestedAt: null,
      startedAt: null,
      completedAt: null,
      assistantMessageId: null,
    },
  });
  expect(sideQuestionTitle(main, side, shell, completed)).toBe("Continue");
  expect(sideQuestionTitle(main, side, shell, projection)).toBeNull();
  expect(
    sideQuestionTitle(
      main,
      side,
      { ...shell, latestRun: { ...shell.latestRun!, status: "running" } },
      completed,
    ),
  ).toBeNull();
  // Closing the tab can release its transcript. Only its own live shell may stand in.
  expect(sideQuestionTitle(main, side, shell, null)).toBe("Follow up");
  expect(
    sideQuestionTitle(
      main,
      side,
      {
        ...shell,
        latestUserMessageAt: shell.createdAt,
        latestRun: { ...shell.latestRun!, status: "running" },
      },
      null,
    ),
  ).toBe("Follow up");
  expect(
    sideQuestionTitle(main, side, { ...shell, title: "  A  long\n" + "🪴".repeat(80) }, null),
  ).toMatch(/^A long 🪴{1,22}…$/u);
  expect(sideQuestionTitle(main, side, { ...shell, latestRun: null }, null)).toBeNull();
  expect(sideQuestionTitle(main, side, { ...shell, deletedAt: "deleted" }, null)).toBeNull();
  expect(sideQuestionTitle(main, side, { ...shell, id: main.threadId }, null)).toBeNull();
  expect(
    sideQuestionTitle(main, side, { ...shell, environmentId: EnvironmentId.make("remote") }, null),
  ).toBeNull();
  expect(
    sideQuestionTitle({ ...main, threadId: ThreadId.make("other") }, side, shell, null),
  ).toBeNull();
  expect(
    latestSideAnswer({ ...main, threadId: ThreadId.make("other") }, side, completed),
  ).toBeNull();
  expect(
    latestSideAnswer({ ...main, environmentId: EnvironmentId.make("remote") }, side, completed),
  ).toBeNull();
  expect(
    latestSideAnswer(main, side, { ...completed, runs: [{ ...run, status: "failed" }] }),
  ).toBeNull();
});

it("preserves the draft and exact answer across quote boundaries and repeated imports", () => {
  const answer = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("side"),
    messageId: MessageId.make("reply"),
    question: "What changed?",
    text: "a".repeat(7999) + "🪴\n  **new**  ",
  };
  const prompt = appendSideAnswer("keep this", answer);
  expect(prompt?.startsWith("keep this ")).toBe(true);
  const quotes = collectAssistantCitations(prompt!).map(({ citation }) => citation);
  expect(quotes.map((citation) => citation.text).join("")).toBe(answer.text);
  for (const quote of quotes) expect(isSideAnswerQuote(answer.text, quote)).toBe(true);
  expect(isSideAnswerQuote(answer.text.replace("new", "old"), quotes[1]!)).toBe(false);
  expect(isSideAnswerQuote(answer.text, { ...quotes[0]!, end: 1, text: "a" })).toBe(false);
  expect(appendSideAnswer(prompt!, answer)).toBe(prompt);
  const whole = appendSideConversation(prompt!, [answer])!;
  expect(collectAssistantCitations(whole).map(({ citation }) => citation.comment)).toEqual([
    "What changed?",
    undefined,
  ]);
  expect(appendSideConversation(whole, [answer])).toBe(whole);
  expect(
    appendSideConversation(whole, [{ ...answer, question: "A different comment" }]),
  ).toBeNull();
  expect(
    appendSideConversation("keep this", [{ ...answer, question: "x".repeat(8001) }]),
  ).toBeNull();
});
