import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type {
  ThreadPendingApproval,
  ThreadUserInputQuestion,
} from "@t3tools/client-runtime/state/thread-requests";
import { getQuestionAnswerText } from "@t3tools/shared/questionAnswers";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection as Projection,
  RunId,
  RuntimeRequestId,
} from "@t3tools/contracts";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";

import type { AttentionItem, AttentionKind } from "../../state/attention";
import { inboxBriefMessage } from "./InboxContext.logic";

type Item = OrchestrationV2ProjectedTurnItem["item"];
type ItemOf<Type extends Item["type"]> = Extract<Item, { readonly type: Type }>;

export type ConversationRow =
  | { readonly kind: "you"; readonly id: string; readonly item: ItemOf<"user_message"> }
  | {
      readonly kind: "agent";
      readonly id: string;
      readonly item: ItemOf<"assistant_message" | "proposed_plan" | "dynamic_tool">;
      readonly text: string;
      readonly visual?: HtmlRenderReference;
    }
  | { readonly kind: "answered"; readonly id: string; readonly item: ItemOf<"user_input_request"> }
  | { readonly kind: "request"; readonly id: "request" };

const REQUEST: ConversationRow = { kind: "request", id: "request" };

/** What waits in a conversation. A stopped run and a guest message have no request id. */
export interface Waiting {
  readonly id: RuntimeRequestId | null;
}

/**
 * What was said or shown, in order, with the request in its own place or last when it has none.
 * Every type is listed by name, so secret and link cards stay out along with tool calls.
 */
export function conversationRows(
  items: ReadonlyArray<{ readonly item: Item }>,
  waiting: Waiting | null,
): ConversationRow[] {
  const requestId = waiting?.id ?? null;
  const rows: ConversationRow[] = [];
  // An answer that went out as a message is shown once, with its question.
  const answers = new Map<string, RunId | null>();
  for (const { item } of items) {
    if (item.type === "user_input_request" && item.questionAnswer)
      answers.set(`async-answer:${item.questionAnswer.requestId}`, item.runId);
  }
  for (const { item } of items) {
    switch (item.type) {
      case "user_message":
        if (
          (item.inputIntent === "queued_turn" && item.status === "pending") ||
          answers.get(item.messageId) === item.runId
        )
          break;
        rows.push({ kind: "you", id: item.messageId, item });
        break;
      case "assistant_message":
        if (item.streaming || item.text.trim() || item.attachments?.length)
          rows.push({ kind: "agent", id: item.messageId, item, text: item.text });
        break;
      case "proposed_plan":
        if (item.markdown.trim())
          rows.push({ kind: "agent", id: item.id, item, text: item.markdown });
        break;
      case "dynamic_tool": {
        if (item.status !== "completed") break;
        const visual = htmlRenderFromToolItem(item);
        const text = visual ? visual.title : sentMessageFromToolItem(item);
        if (text) rows.push({ kind: "agent", id: item.id, item, text, ...(visual && { visual }) });
        break;
      }
      case "approval_request":
        if (item.requestId === requestId && !rows.includes(REQUEST)) rows.push(REQUEST);
        break;
      case "user_input_request":
        if (item.requestId === requestId) {
          if (!rows.includes(REQUEST)) rows.push(REQUEST);
        } else if (settledAnswers(item).length > 0) {
          rows.push({ kind: "answered", id: item.id, item });
        }
        break;
    }
  }
  if (waiting && !rows.includes(REQUEST)) rows.push(REQUEST);
  return rows;
}

const RECENT = 8;
export const EARLIER_STEP = 20;

/** The row reading began at, and how many rows before it were asked for since. */
export interface ReadingStart {
  readonly id: string;
  readonly before: number;
}

/** The rows to mount. Counting from a fixed row keeps new replies from pushing old ones out. */
export function visibleRows(
  rows: ReadonlyArray<ConversationRow>,
  reading: ReadingStart | null,
  briefId: string | null,
) {
  const brief = rows.findIndex((row) => row.id === briefId);
  const began = reading ? rows.findIndex((row) => row.id === reading.id) : -1;
  let start: number;
  if (reading && began !== -1) start = Math.max(0, began - reading.before);
  else {
    const end = rows.includes(REQUEST) ? rows.indexOf(REQUEST) + 1 : rows.length;
    start = Math.max(0, end - RECENT);
    if (brief !== -1 && brief < start && start - brief <= RECENT) start = brief;
  }
  // What the person asked for stays in view, however many replies came after it.
  const pinned = brief !== -1 && brief < start ? rows[brief]! : null;
  return { rows: rows.slice(start), pinned, hidden: start - (pinned ? 1 : 0) };
}

/** The message that led to the request, or to the run that stopped. */
export function conversationBriefId(
  chat: {
    readonly messages: Parameters<typeof inboxBriefMessage>[0];
    readonly nodes: ReadonlyArray<Pick<Projection["nodes"][number], "id" | "runId">>;
    readonly runs: ReadonlyArray<Pick<Projection["runs"][number], "id" | "userMessageId">>;
    readonly runtimeRequests: ReadonlyArray<
      Pick<Projection["runtimeRequests"][number], "id" | "nodeId">
    >;
  },
  requestId: RuntimeRequestId | null,
  stoppedRunId: RunId | null,
): string | null {
  const nodeId = chat.runtimeRequests.find((one) => one.id === requestId)?.nodeId;
  const runId = requestId ? chat.nodes.find((one) => one.id === nodeId)?.runId : stoppedRunId;
  const anchor = chat.runs.find((run) => run.id === runId)?.userMessageId;
  return inboxBriefMessage(chat.messages, anchor)?.id ?? null;
}

/** Each question already settled, with its answer in the words of the options. */
export function settledAnswers({ questions, questionAnswer }: ItemOf<"user_input_request">) {
  if (!questionAnswer) return [];
  return questions.flatMap(({ id, question, options }) => {
    const given = questionAnswer.answers[id];
    const answer = (Array.isArray(given) ? given : [given])
      .map(
        (value) =>
          options.find((option) => (option.value ?? option.label) === value)?.label ??
          getQuestionAnswerText(value),
      )
      .filter(Boolean)
      .join(", ");
    const files = (questionAnswer.attachmentsByQuestionId[id] ?? []).map((file) => file.name);
    return answer || files.length > 0 ? [{ id, question, answer, files }] : [];
  });
}

/** The answers put down so far, the open question's first. */
export function draftedAnswers(
  questions: ReadonlyArray<ThreadUserInputQuestion>,
  drafts: Readonly<Record<string, PendingUserInputDraftAnswer>>,
  openId: string | undefined,
) {
  return questions
    .flatMap((question) => {
      const draft = drafts[question.id];
      const picks = question.options.filter((option) =>
        isPendingUserInputOptionSelected(question, draft, option.value ?? option.label),
      );
      const writable = question.allowCustomAnswer !== false;
      const text = (writable && draft?.customAnswer?.trim()) || "";
      const files = (writable && draft?.attachmentCount) || 0;
      return picks.length > 0 || text || files > 0 ? [{ question, picks, text, files }] : [];
    })
    .sort((a, b) => Number(b.question.id === openId) - Number(a.question.id === openId));
}

/** What an approval would allow, apart from the agent's own words about it. */
export function approvalWords(
  { requestKind, detail, reason }: Pick<ThreadPendingApproval, "requestKind" | "detail" | "reason">,
  command: string | null,
) {
  const prompt = detail?.trim() ?? "";
  const subject = (requestKind === "command" && command) || prompt;
  const reasons = new Set([reason?.trim() ?? "", subject.trim() === prompt ? "" : prompt]);
  reasons.delete("");
  return { subject, reasons: [...reasons] };
}

type ViewThread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "source">;

export interface ConversationView<Thread extends ViewThread = EnvironmentThreadShell> {
  readonly key: string;
  readonly child: boolean;
  readonly thread: Thread;
  /** A secret or link card waits here, so the conversation is never loaded. */
  readonly secret: boolean;
  /** What the Inbox row is about, when it was raised in this conversation. */
  readonly waiting: Waiting | null;
}

export function conversationView<Thread extends ViewThread>(
  kind: AttentionKind,
  thread: Thread,
  child: boolean,
): ConversationView<Thread> {
  const request = thread.source.pendingRuntimeRequest;
  const secret = request?.userOnly === true;
  let waiting: Waiting | null = null;
  if (kind === "question" || kind === "approval") {
    const raised =
      request?.kind === "user_input"
        ? "question"
        : request && request.kind !== "auth_refresh"
          ? "approval"
          : null;
    if (request && !secret && raised === kind) waiting = { id: request.id };
  } else if (!child) waiting = { id: null };
  return { key: `${thread.environmentId}:${thread.id}`, child, thread, secret, waiting };
}

/** The conversations behind one Inbox row. A row can pass on what a child agent asks. */
export function conversationViews<Thread extends ViewThread>(
  { kind, thread }: Pick<AttentionItem, "kind"> & { readonly thread: Thread },
  children: ReadonlyArray<Thread>,
) {
  const own = conversationView(kind, thread, false);
  const others = children
    .map((child) => conversationView(kind, child, true))
    .toSorted((a, b) => Number(b.waiting !== null) - Number(a.waiting !== null));
  const asked = own.waiting || own.secret ? own : (others.find((child) => child.waiting) ?? own);
  return { views: [own, ...others], asked };
}
