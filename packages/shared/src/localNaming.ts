import { PLAN_PROPOSAL_COMMAND } from "@t3tools/contracts";

import { assistantCitationsToPlainText } from "./assistantCitations.ts";
import { replaceComposerContextReferences } from "./composerContextReferences.ts";
import { formatGeneratedBranchName } from "./git.ts";

/** Longest title Local naming writes, in characters, before the cut at a word boundary. */
export const LOCAL_THREAD_TITLE_MAX_LENGTH = 60;
// With its "…", still within the 50 characters a client keeps of a title it derives.
const PLAN_TITLE_MAX_LENGTH = 49;
const LOCAL_BRANCH_SLUG_MAX_LENGTH = 40;

const LINE_MARKER = /^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/;
/** `model:<instance>/` of a mentioned model, which leaves its slug. */
const MODEL_MENTION_PREFIX = /(?<![^\s,(["'])model:[a-zA-Z][\w-]*\/(?=[^\s,"'])/g;
/** Openers such as "can you please" or "I need a", which say nothing about the task. */
const REQUEST_OPENER =
  /^(?:(?:hi|hey|hello)(?: there)?[,!.]? )?(?:(?:please|(?:can|could|would) you|help me|let['’]?s|(?:i|we)(?: need| want|(?:['’]d| would) like))(?: (?:you )?to)?,? )+(?:(?:an?|the|some) )?(?!(?:it|this|that|these|those|them|you|him|her)\b)/i;
// Three letters or digits before the mark, so "e.g. the" does not end a sentence.
const SENTENCE_END = /(?<=[\p{L}\p{N}]{3}[.!?]) /u;
/** The message at the start of a title that older clients saved, cut at 50 characters. */
const CUT_MESSAGE = /^(.{50})\.{3}/u;

/** Cuts at the last space before the limit, by code point so a surrogate pair is never split. */
function cutAtWordBoundary(text: string, maxLength: number): string {
  const characters = Array.from(text);
  if (characters.length <= maxLength) return text;
  const head = characters.slice(0, maxLength).join("");
  const boundary = head.lastIndexOf(" ");
  const cut = boundary > 0 ? head.slice(0, boundary) : head;
  return `${cut.replace(/[\s.,;:!?-]+$/u, "")}…`;
}

/** The request after the planning command that starts the text, or null when none does. */
export function planRequestText(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith(PLAN_PROPOSAL_COMMAND)) return null;
  const rest = trimmed.slice(PLAN_PROPOSAL_COMMAND.length);
  return /^\S/.test(rest) ? null : rest.trim();
}

/** The message as its author saw it: chips by their labels, and no prefix set by the effort. */
function visibleText(message: string): string {
  return assistantCitationsToPlainText(
    replaceComposerContextReferences(message, (reference) =>
      reference.kind === "image" ? "" : reference.label,
    ),
  )
    .replace(/^\s*Ultrathink:\s*/i, "")
    .replace(MODEL_MENTION_PREFIX, "");
}

/**
 * The first meaningful line of a message as a thread title, without a model call. Returns an
 * empty string when the message has no letters or digits, so the caller keeps its placeholder.
 * No model ever names a planning request, so its title is shortened to the task itself.
 */
export function deriveLocalThreadTitle(message: string): string {
  const text = visibleText(message);
  const request = planRequestText(text);
  const line = (request ?? text)
    .split(/\r?\n/)
    .map((candidate) => candidate.replace(LINE_MARKER, "").replace(/\s+/g, " ").trim())
    .find((candidate) => /[\p{L}\p{N}]/u.test(candidate));
  if (line === undefined) return "";
  if (request === null) return cutAtWordBoundary(line, LOCAL_THREAD_TITLE_MAX_LENGTH);
  const task = line
    .replace(REQUEST_OPENER, "")
    .split(SENTENCE_END, 1)[0]!
    .replace(/[\s.,;:!?-]+$/u, "")
    // A first word with its own capitals or marks, such as iPhone or notes.md, stays as written.
    .replace(
      /^\p{Ll}[\p{Ll}'’-]*(?=[\s,…]|$)/u,
      (word) => word.charAt(0).toUpperCase() + word.slice(1),
    );
  return cutAtWordBoundary(task, PLAN_TITLE_MAX_LENGTH);
}

/**
 * The title to show for a thread. Planning requests were once saved as their raw message, command
 * included, so those are titled again here. A title the user chose is shown as written.
 */
export function threadDisplayTitle(thread: {
  readonly title: string;
  readonly titleRenamed?: boolean | undefined;
}): string {
  const { title } = thread;
  if (thread.titleRenamed === true || planRequestText(title) === null) return title;
  const message = title.replace(
    CUT_MESSAGE,
    // The cut is often inside a word, so the last one goes unless it is the only one.
    (_, kept: string) => `${kept.replace(/(\s\S+)\s\S*$/, "$1")}…`,
  );
  return deriveLocalThreadTitle(message) || title;
}

/** 32-bit FNV-1a, so the same message always yields the same suffix on every machine. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0").slice(0, 6);
}

/**
 * A deterministic branch name for a new worktree: the title's words as a lower-case slug under the
 * configured prefix, plus a short hash of the message. Existing branches are avoided by the git
 * layer, which appends a number when the name is taken.
 */
export function deriveLocalBranchName(message: string, prefix: string): string {
  const title = deriveLocalThreadTitle(message);
  const words = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const slug = cutSlug(words);
  const base = slug.length > 0 ? slug : "task";
  return formatGeneratedBranchName(`${base}-${fnv1a(message)}`, {
    mode: "static",
    prefix,
    instructions: "",
  });
}

function cutSlug(slug: string): string {
  if (slug.length <= LOCAL_BRANCH_SLUG_MAX_LENGTH) return slug;
  const head = slug.slice(0, LOCAL_BRANCH_SLUG_MAX_LENGTH);
  const boundary = head.lastIndexOf("-");
  return (boundary > 0 ? head.slice(0, boundary) : head).replace(/-+$/, "");
}
