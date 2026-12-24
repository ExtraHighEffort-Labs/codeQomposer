import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  collectAssistantCitations,
  serializeAssistantCitation,
  splitsSurrogatePair,
} from "@t3tools/shared/assistantCitations";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import type { ThreadShell } from "../../types";

export function isSideChatOf(
  main: ScopedThreadRef,
  side: ScopedThreadRef,
  thread: Pick<
    ThreadShell | OrchestrationV2ThreadProjection["thread"],
    "id" | "lineage" | "deletedAt"
  >,
) {
  return (
    !thread.deletedAt &&
    main.environmentId === side.environmentId &&
    main.threadId !== side.threadId &&
    thread.id === side.threadId &&
    thread.lineage.sideChat &&
    thread.lineage.relationshipToParent === "fork" &&
    thread.lineage.parentThreadId === main.threadId
  );
}

function shortTitle(text: string) {
  const title = text.replace(/\s+/g, " ").trim();
  if (title.length <= 48) return title;
  const end = splitsSurrogatePair(title, 47) ? 46 : 47;
  return title.slice(0, end).trimEnd() + "…";
}

export function sideQuestionTitle(
  main: ScopedThreadRef,
  side: ScopedThreadRef,
  shell: ThreadShell,
  projection: OrchestrationV2ThreadProjection | null,
) {
  if (shell.environmentId !== side.environmentId || !isSideChatOf(main, side, shell)) return null;
  if (shell.latestRun && shell.latestRun.status !== "completed")
    return shell.latestUserMessageAt ? shortTitle(shell.title) : null;
  if (!projection) return shell.latestRun ? shortTitle(shell.title) : null;
  const answer = latestSideAnswer(main, side, projection, shell.latestRun?.runId);
  if (answer) return shortTitle(answer.question || shell.title);
  return shell.latestUserMessageAt ? shortTitle(shell.title) : null;
}

type SideReply = ScopedThreadRef &
  Pick<AssistantCitation, "messageId" | "text"> & {
    readonly question: string;
  };

function replyForRun(
  side: ScopedThreadRef,
  items: readonly OrchestrationV2TurnItem[],
): SideReply | null {
  const questions = items.filter((item) => item.type === "user_message");
  const question = questions.at(-1);
  const answer = items.findLast((item) => item.type === "assistant_message");
  if (
    !question ||
    question.createdBy !== "user" ||
    question.workflowScript ||
    !answer ||
    answer.streaming ||
    answer.status !== "completed" ||
    (answer.phase && answer.phase !== "final_answer") ||
    answer.ordinal <= question.ordinal ||
    !answer.text.trim()
  )
    return null;
  const prompt = questions
    .filter((item) => item.createdBy === "user" && !item.workflowScript)
    .map((item) => replaceComposerContextReferences(item.text, () => "").trim())
    .filter(Boolean)
    .join("\n\n");
  return { question: prompt, text: answer.text, messageId: answer.messageId, ...side };
}

export function sideChatAnswers(
  main: ScopedThreadRef,
  side: ScopedThreadRef,
  projection: OrchestrationV2ThreadProjection,
  latestRunId?: RunId,
  latestOnly = false,
): SideReply[] {
  const { thread, runs, visibleTurnItems } = projection;
  if (!isSideChatOf(main, side, thread)) return [];
  const localRuns = runs
    .filter((run) => run.threadId === side.threadId && run.status !== "rolled_back")
    .sort((a, b) => a.ordinal - b.ordinal);
  const latest = localRuns.at(-1);
  if (latest?.status !== "completed" || (latestRunId && latest.id !== latestRunId)) return [];
  const selected = latestOnly ? localRuns.slice(-1) : localRuns;
  const byRun = new Map(
    selected
      .filter((run) => run.status === "completed")
      .map((run) => [run.id, new Array<OrchestrationV2TurnItem>()]),
  );
  for (const { visibility, sourceThreadId, item } of visibleTurnItems) {
    if (
      visibility === "local" &&
      sourceThreadId === side.threadId &&
      item.threadId === side.threadId &&
      item.runId &&
      (item.type === "user_message" || item.type === "assistant_message")
    )
      byRun.get(item.runId)?.push(item);
  }
  const replies: SideReply[] = [];
  for (const [id, items] of byRun) {
    if (!items.length && id !== latest.id) continue;
    const reply = replyForRun(side, items);
    if (!reply) return [];
    replies.push(reply);
  }
  return replies;
}

export function latestSideAnswer(
  main: ScopedThreadRef,
  side: ScopedThreadRef,
  projection: OrchestrationV2ThreadProjection,
  latestRunId?: RunId,
) {
  return sideChatAnswers(main, side, projection, latestRunId, true)[0] ?? null;
}

export function appendSideAnswer(prompt: string, answer: SideReply) {
  return appendSideConversation(prompt, [{ ...answer, question: "" }]);
}

function sideAnswerQuoteEnd(text: string, start: number) {
  const end = Math.min(start + ASSISTANT_CITATION_MAX_TEXT_LENGTH, text.length);
  return splitsSurrogatePair(text, end) ? end - 1 : end;
}

// An imported chunk can span Markdown that has no single rendered text range.
export function isSideAnswerQuote(text: string, quote: AssistantCitation) {
  if (quote.prefix || quote.suffix || quote.start >= text.length) return false;
  let start = 0;
  while (start < quote.start) start = sideAnswerQuoteEnd(text, start);
  return (
    start === quote.start &&
    sideAnswerQuoteEnd(text, start) === quote.end &&
    text.slice(start, quote.end) === quote.text
  );
}

export function appendSideConversation(prompt: string, answers: readonly SideReply[]) {
  if (!answers.length) return null;
  const existing = collectAssistantCitations(prompt);
  const additions: string[] = [];
  let result = "";
  let cursor = 0;
  for (const { environmentId, threadId, messageId, text, question } of answers) {
    for (let start = 0; start < text.length;) {
      const end = sideAnswerQuoteEnd(text, start);
      const quote: AssistantCitation = {
        version: 1,
        environmentId,
        threadId,
        messageId,
        start,
        end,
        text: text.slice(start, end),
        prefix: "",
        suffix: "",
        ...(start === 0 && question ? { comment: question } : {}),
      };
      const match = existing.find(
        ({ citation }) =>
          citation.environmentId === environmentId &&
          citation.threadId === threadId &&
          citation.messageId === messageId &&
          citation.start === start &&
          citation.text === quote.text,
      );
      start = end;
      // The question belongs to the first quote, never to the assistant's words.
      if (match?.citation.comment && quote.comment && match.citation.comment !== quote.comment)
        return null;
      const source = serializeAssistantCitation(quote);
      const parsed = collectAssistantCitations(source)[0]?.citation;
      if (parsed?.text !== quote.text || parsed.comment !== quote.comment) return null;
      if (!match) {
        additions.push(source);
      } else if (match.start >= cursor) {
        // Upgrade a latest-only import in place, keeping earlier answers in reading order.
        result += prompt.slice(cursor, match.start);
        if (additions.length) result += additions.splice(0).join(" ") + " ";
        result +=
          quote.comment && !match.citation.comment
            ? serializeAssistantCitation({ ...match.citation, comment: quote.comment })
            : match.source;
        cursor = match.end;
      }
    }
  }
  result += prompt.slice(cursor);
  if (!additions.length) return result;
  return result + (result && !/\s$/.test(result) ? " " : "") + additions.join(" ") + " ";
}
