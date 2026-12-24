import {
  buildPendingUserInputAnswers,
  togglePendingUserInputOptionSelection,
  type PendingUserInputAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { RuntimeRequestId } from "@t3tools/contracts";
import { classifyMarkdownImageSource } from "@t3tools/shared/markdownLinks";
import { mediaKindFromPath } from "@t3tools/shared/mediaPreview";
import * as DateTime from "effect/DateTime";

import type { AttentionItem } from "../../state/attention";

const MOST_OPTIONS = 4;
// About six lines of a row. The row cuts a longer question short, so the chat takes its answer.
const LONGEST_QUESTION = 280;
const LONE_IMAGE =
  /^!\[(?:[^\]\\]|\\.)*\]\(\s*(<[^<>\n]+>|[^\s()<>]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)$/;

/** Null for a row that only relays what a subagent or delegated conversation asks. */
function ownRequest({ kind, thread }: AttentionItem) {
  const request = thread.source.pendingRuntimeRequest;
  if (!request || request.kind === "auth_refresh") return null;
  return kind === (request.kind === "user_input" ? "question" : "approval") ? request : null;
}

/** The request a row may load. Secret and link cards keep to what the thread list says. */
export function readableRequestId(item: AttentionItem): RuntimeRequestId | null {
  const request = ownRequest(item);
  return request && !request.userOnly ? request.id : null;
}

/** When the person was first needed, or the last activity where the list does not say. */
export function waitingSince(item: AttentionItem): string {
  const { kind, thread } = item;
  const request = ownRequest(item);
  if (request) return DateTime.formatIso(request.createdAt);
  const stopped = kind === "failed" || kind === "limited" ? thread.latestRun?.completedAt : null;
  return stopped ?? thread.updatedAt;
}

export interface OptionImage {
  readonly path: string;
  readonly relative?: true;
}

/** A preview that is nothing but a picture on the conversation's own machine. */
function optionImage(preview: string, workspaceRoot: string | undefined): OptionImage | null {
  const source = classifyMarkdownImageSource(
    LONE_IMAGE.exec(preview)?.[1]?.replaceAll("\\", "/"),
    workspaceRoot,
  );
  return source._tag === "WorkspaceFile" && mediaKindFromPath(source.path) === "image"
    ? source
    : null;
}

export interface QuickAnswer {
  readonly label: string;
  readonly description: string | null;
  readonly image: OptionImage | null;
  readonly answers: Record<string, PendingUserInputAnswer>;
}

/**
 * One press per option, or null when the chat has to take the answer: another question waits too,
 * it wants several choices or an edit, or its options need more than their labels to choose.
 */
export function quickAnswers(
  { userInputs }: PendingThreadRequests,
  requestId: RuntimeRequestId,
  workspaceRoot: string | undefined,
): readonly QuickAnswer[] | null {
  const ask = userInputs[0];
  const question = ask?.questions[0];
  if (
    userInputs.length !== 1 ||
    ask?.requestId !== requestId ||
    ask.responseCapability === "not_resumable" ||
    ask.questions.length !== 1 ||
    !question ||
    question.multiSelect ||
    question.initialAnswer !== undefined ||
    question.question.length > LONGEST_QUESTION ||
    question.options.length === 0 ||
    question.options.length > MOST_OPTIONS
  )
    return null;
  const { id } = question;
  const quick: QuickAnswer[] = [];
  for (const { label, value, description, preview } of question.options) {
    const draft = togglePendingUserInputOptionSelection(question, undefined, value ?? label);
    const answers = buildPendingUserInputAnswers([question], { [id]: draft });
    const image = preview?.trim() ? optionImage(preview.trim(), workspaceRoot) : null;
    if (
      !answers ||
      (preview?.trim() && !image) ||
      quick.some((other) => other.label === label || other.answers[id] === answers[id])
    )
      return null;
    quick.push({ label, description: description === label ? null : description, image, answers });
  }
  return quick;
}
