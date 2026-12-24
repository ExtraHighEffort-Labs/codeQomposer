import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import {
  ChatAttachmentId,
  MessageId,
  NodeId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2PendingRuntimeRequestSummary,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeStreamingTimelineFixture, makeThreadFixture } from "../../test-fixtures";
import {
  approvalWords,
  conversationBriefId,
  conversationRows,
  conversationViews,
  draftedAnswers,
  settledAnswers,
  visibleRows,
  type ConversationRow,
} from "./InboxConversation.logic";

type ItemOf<Type extends OrchestrationV2TurnItem["type"]> = Extract<
  OrchestrationV2TurnItem,
  { type: Type }
>;

const { runId, historyRunId, base, time } = makeStreamingTimelineFixture();
const requestId = RuntimeRequestId.make("waiting");
const waiting = { id: requestId };

const question: ThreadUserInputQuestion = {
  id: "opening",
  header: "Opening",
  question: "Which opening should the page use?",
  multiSelect: false,
  options: [
    { label: "One bouquet", value: "one", description: "Calm on a phone" },
    { label: "All three", value: "three", description: "Shows the range" },
  ],
};
const said = (id: string, second: number): ItemOf<"user_message"> => ({
  ...base(id, runId, second),
  type: "user_message",
  messageId: MessageId.make(id),
  text: id,
  attachments: [],
  inputIntent: "turn_start",
  createdBy: "user",
  creationSource: "web",
});
const replied = (id: string, second: number): ItemOf<"assistant_message"> => ({
  ...base(id, runId, second),
  type: "assistant_message",
  messageId: MessageId.make(id),
  text: id,
  streaming: false,
});
const tool = (id: string, toolName: string, output: unknown): ItemOf<"dynamic_tool"> => ({
  ...base(id, runId, 2),
  type: "dynamic_tool",
  toolName,
  input: {},
  output,
});
const asked = (
  id: RuntimeRequestId,
  questionAnswer?: ItemOf<"user_input_request">["questionAnswer"],
): ItemOf<"user_input_request"> => ({
  ...base(`${id}-item`, runId, 3),
  type: "user_input_request",
  requestId: id,
  questions: [question],
  ...(questionAnswer && { questionAnswer }),
});
const rowsOf = (
  items: OrchestrationV2TurnItem[],
  waits: Parameters<typeof conversationRows>[1] = waiting,
) =>
  conversationRows(
    items.map((item) => ({ item })),
    waits,
  );
const ids = (rows: readonly ConversationRow[]) => rows.map((row) => row.id);

describe("conversationRows", () => {
  it("shows what was said or shown, and leaves private cards, tools and queued messages out", () => {
    const rows = rowsOf([
      said("prompt", 1),
      tool("read", "read_file", "Contents"),
      tool("note", "mcp__t3-code__send_to_user", { sentMessage: "A note midway" }),
      tool("page", "mcp__t3-code__html_render", {
        htmlRender: { attachmentId: "page-1", title: "Three openings", height: 300 },
      }),
      {
        ...base("secret", runId, 3),
        type: "secret_request",
        label: "Shop admin password",
        reason: "To publish the page",
        secretStatus: "saved",
      },
      {
        ...base("link", runId, 4),
        type: "link_request",
        reason: "Link the studio machine",
        linkStatus: "pending",
      },
      { ...said("queued", 5), inputIntent: "queued_turn", status: "pending" },
      asked(requestId),
    ]);
    expect(rows.map((row) => [row.kind, row.id, row.kind === "agent" ? row.text : null])).toEqual([
      ["you", "prompt", null],
      ["agent", "note", "A note midway"],
      ["agent", "page", "Three openings"],
      ["request", "request", null],
    ]);
  });

  it("keeps the request where it was asked, or last when the chat has no place for it", () => {
    const items = [said("prompt", 1), asked(requestId), replied("later", 4)];
    expect(ids(rowsOf(items))).toEqual(["prompt", "request", "later"]);
    expect(ids(rowsOf(items, { id: null }))).toEqual(["prompt", "later", "request"]);
    expect(ids(rowsOf(items, null))).toEqual(["prompt", "later"]);
  });

  it("shows an answer that went out as a message once, with its question", () => {
    const earlier = RuntimeRequestId.make("earlier");
    const answer = { requestId: earlier, answers: { opening: "one" }, attachmentsByQuestionId: {} };
    const rows = rowsOf([asked(earlier, answer), said("async-answer:earlier", 4)], null);
    expect(ids(rows)).toEqual(["earlier-item"]);
  });
});

describe("visibleRows", () => {
  const talk = [
    said("prompt", 0),
    ...Array.from({ length: 30 }, (_, index) => replied(`reply-${index + 1}`, index + 1)),
  ];
  const rows = rowsOf(talk);

  it("opens on the rows that lead to the request, with the message that began it on top", () => {
    const opened = visibleRows(rows, null, "prompt");
    expect(ids(opened.rows)).toEqual([
      "reply-24",
      "reply-25",
      "reply-26",
      "reply-27",
      "reply-28",
      "reply-29",
      "reply-30",
      "request",
    ]);
    expect(opened.pinned?.id).toBe("prompt");
    expect(opened.hidden).toBe(23);
  });

  it("reaches back a little instead of pinning a message that is nearly in view", () => {
    const opened = visibleRows(rows, null, "reply-20");
    expect(opened.rows[0]?.id).toBe("reply-20");
    expect(opened).toMatchObject({ pinned: null, hidden: 20 });
  });

  it("holds its first row while replies arrive, and adds the earlier ones asked for", () => {
    const longer = rowsOf([...talk, asked(requestId), replied("new", 40)]);
    const reading = { id: "reply-24", before: 0 };
    expect(visibleRows(longer, reading, "prompt").rows[0]?.id).toBe("reply-24");
    expect(visibleRows(longer, { ...reading, before: 20 }, "prompt").rows[0]?.id).toBe("reply-4");
    expect(visibleRows(longer, { ...reading, before: Infinity }, "prompt")).toMatchObject({
      pinned: null,
      hidden: 0,
    });
  });
});

describe("answers", () => {
  it("names a settled answer by its option, and lists its files", () => {
    const photo = {
      type: "file" as const,
      id: ChatAttachmentId.make("photo"),
      name: "card.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12,
    };
    expect(
      settledAnswers(
        asked(requestId, {
          requestId,
          answers: { opening: ["three", "In my own words"] },
          attachmentsByQuestionId: { opening: [photo] },
        }),
      ),
    ).toEqual([
      {
        id: "opening",
        question: "Which opening should the page use?",
        answer: "All three, In my own words",
        files: ["card.pdf"],
      },
    ]);
  });

  it("starts with the open question, and shows only what would be sent", () => {
    const notes: ThreadUserInputQuestion = { ...question, id: "notes", options: [] };
    const untouched: ThreadUserInputQuestion = { ...question, id: "untouched" };
    const drafts = {
      opening: { selectedOptionValues: ["one"] },
      notes: { customAnswer: "  Keep the cream paper ", attachmentCount: 2 },
    };
    const given = draftedAnswers([question, untouched, notes], drafts, "notes");
    expect(
      given.map((one) => [one.question.id, one.picks.map((pick) => pick.label), one.text]),
    ).toEqual([
      ["notes", [], "Keep the cream paper"],
      ["opening", ["One bouquet"], ""],
    ]);
    const rewritten = { opening: { selectedOptionValues: ["one"], customAnswer: "Neither" } };
    expect(draftedAnswers([question], rewritten, "opening")).toMatchObject([
      { picks: [], text: "Neither" },
    ]);
  });
});

describe("approvalWords", () => {
  it("tells the command that would run apart from the agent's reasons for it", () => {
    const command = "pnpm build -- --filter=shop";
    const detail = "May I check that the shop still builds?";
    expect(
      approvalWords({ requestKind: "command", detail, reason: "Needs a shell" }, command),
    ).toEqual({
      subject: command,
      reasons: ["Needs a shell", detail],
    });
    expect(approvalWords({ requestKind: "command", detail: ` ${command} ` }, command)).toEqual({
      subject: command,
      reasons: [],
    });
    expect(approvalWords({ requestKind: "file-read", detail: "notes.md" }, command)).toEqual({
      subject: "notes.md",
      reasons: [],
    });
  });
});

describe("conversationViews", () => {
  const request = (
    overrides: Partial<OrchestrationV2PendingRuntimeRequestSummary> = {},
  ): OrchestrationV2PendingRuntimeRequestSummary => ({
    id: requestId,
    kind: "user_input",
    createdAt: DateTime.makeUnsafe(time(3)),
    ...overrides,
  });
  const thread = (
    name: string,
    pendingRuntimeRequest: OrchestrationV2PendingRuntimeRequestSummary | null,
  ) => {
    const shell = makeThreadFixture({ id: ThreadId.make(name) });
    return { ...shell, source: { ...shell.source, pendingRuntimeRequest } };
  };

  it("opens the child agent that asked when the row only passes its question on", () => {
    const { views, asked: shown } = conversationViews(
      { kind: "question", thread: thread("own", null) },
      [thread("idle", null), thread("child", request())],
    );
    expect(shown).toMatchObject({ child: true, waiting, thread: { id: "child" } });
    expect(views.map((view) => view.thread.id)).toEqual(["own", "child", "idle"]);
  });

  it("stays on the row's own chat for its own question or a run that stopped", () => {
    const child = thread("child", request());
    const own = thread("own", request());
    expect(conversationViews({ kind: "question", thread: own }, [child]).asked).toMatchObject({
      child: false,
      waiting,
    });
    expect(
      conversationViews({ kind: "failed", thread: thread("own", null) }, [child]).asked,
    ).toMatchObject({ child: false, waiting: { id: null } });
  });

  it("never treats a secret or link card as something to read here", () => {
    const own = thread("own", request({ userOnly: true }));
    expect(conversationViews({ kind: "question", thread: own }, []).asked).toMatchObject({
      secret: true,
      waiting: null,
    });
  });
});

describe("conversationBriefId", () => {
  it("finds the message behind the request's run, or behind the run that stopped", () => {
    const prompt = { role: "user", createdBy: "user", text: "Draw the page" } as const;
    const first = MessageId.make("first");
    const second = MessageId.make("second");
    const nodeId = NodeId.make("asking");
    const chat = {
      messages: [
        { ...prompt, id: first },
        { ...prompt, id: second },
      ],
      runs: [
        { id: historyRunId, userMessageId: first },
        { id: runId, userMessageId: second },
      ],
      nodes: [{ id: nodeId, runId: historyRunId }],
      runtimeRequests: [{ id: requestId, nodeId }],
    };
    expect(conversationBriefId(chat, requestId, null)).toBe("first");
    expect(conversationBriefId(chat, null, runId)).toBe("second");
  });
});
