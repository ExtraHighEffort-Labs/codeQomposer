import {
  normalizeSelectedOptionValues,
  resolvePendingUserInputAnswer,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import {
  classifyMarkdownImageSource,
  type MarkdownImageSource,
} from "@t3tools/shared/markdownLinks";
import { mediaKindFromPath } from "@t3tools/shared/mediaPreview";

// Markup that would show as stray characters in a plain title.
const MARKUP =
  /(?:\*\*|__|~~|`)\S|(?:^|\s)[*_]\S|\]\(|<\/?[a-z][^>]*>|https?:\/\/|^(?:#{1,6}|[-+*>]|\d+[.)])\s/i;
const LONE_IMAGE =
  /^!\[((?:[^\]\\]|\\.)*)\]\(\s*(<[^<>\n]+>|[^\s()<>]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)$/;
const SUGGESTED = /\s*\(recommended\)\s*$/i;
/** The width to height of an option's picture frame, as `inbox-question.css` draws it. */
const FRAME_RATIO = 352 / 244;

/** The first line is the title. One that needs Markdown moves below the question's own header. */
export function questionText({
  header,
  question,
}: Pick<ThreadUserInputQuestion, "header" | "question">): { title: string; detail: string } {
  const text = question.trim();
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const name = header.trim();
  return name && (!firstLine || MARKUP.test(firstLine.replace(/`[^`]+`/g, "")))
    ? { title: name, detail: text }
    : {
        title: firstLine.replace(/`([^`]+)`/g, "$1"),
        detail: text.slice(firstLine.length).trim(),
      };
}

/** Codex and Claude end the label of the option they suggest with "(Recommended)". */
export function optionLabel(label: string): { text: string; suggested: boolean } {
  const text = label.replace(SUGGESTED, "");
  return text && text !== label ? { text, suggested: true } : { text: label, suggested: false };
}

export interface OptionPicture {
  readonly alt: string;
  readonly source: Exclude<MarkdownImageSource, { readonly _tag: "Blocked" }>;
}

/** The picture an option's preview is, when the preview holds nothing else. */
export function optionPicture(
  preview: string | undefined,
  workspaceRoot: string | undefined,
): OptionPicture | null {
  const [, alt = "", href] = LONE_IMAGE.exec(preview?.trim() ?? "") ?? [];
  const source = classifyMarkdownImageSource(href?.replaceAll("\\", "/"), workspaceRoot);
  if (source._tag === "Blocked") return null;
  const kind = mediaKindFromPath(source._tag === "Direct" ? source.uri : source.path);
  return kind === "image" || (kind === null && source._tag === "Direct") ? { alt, source } : null;
}

/** Fills the frame with a picture of about its shape and shows any other whole, but a very long page from its top. */
export function pictureFit(width: number, height: number): "fill" | "top" | "whole" {
  const ratio = width / height;
  if (Math.abs(ratio / FRAME_RATIO - 1) < 0.08) return "fill";
  return ratio < 0.42 ? "top" : "whole";
}

export interface AnswerSummary {
  /** The first part that still needs an answer. */
  readonly missing: number | null;
  readonly choices: readonly string[];
  readonly written: number;
  readonly files: number;
}

/** Joined the way the locale writes a list, with the choices kept apart from what else goes along. */
export function answerList(locale: string, choices: readonly string[], rest: readonly string[]) {
  let position = 0;
  return new Intl.ListFormat(locale, { type: "conjunction" })
    .formatToParts([...choices, ...rest])
    .map(({ type, value }) => ({
      text: value,
      choice: type === "element" && position++ < choices.length,
    }));
}

/** What Send would deliver. Files that are still uploading count as part of the answer. */
export function answerSummary(
  questions: readonly ThreadUserInputQuestion[],
  drafts: Readonly<Record<string, PendingUserInputDraftAnswer>>,
): AnswerSummary {
  const choices: string[] = [];
  let missing: number | null = null;
  let written = 0;
  let files = 0;
  for (const [index, question] of questions.entries()) {
    const draft = { ...drafts[question.id], attachmentsBlocked: false };
    const answer = resolvePendingUserInputAnswer(question, draft);
    files += draft.attachmentCount ?? 0;
    if (answer === null) {
      missing ??= index;
      continue;
    }
    const selected = new Set(normalizeSelectedOptionValues(question, draft.selectedOptionValues));
    if (selected.size === 0 && answer.length > 0) written += 1;
    for (const { label, value } of question.options) {
      if (selected.has(value ?? label.trim())) choices.push(optionLabel(label).text);
    }
  }
  return { missing, choices, written, files };
}
