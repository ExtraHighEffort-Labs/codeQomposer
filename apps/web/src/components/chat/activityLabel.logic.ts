import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import {
  liveActivityToolStatus,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupAction,
  workEntryCommandDescription,
} from "@t3tools/client-runtime/work-log/presentation";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import { workEntryDisplayIndicatesToolFailure, type WorkLogEntry } from "../../session-logic";

export interface ActivityLabelParts {
  readonly verb: string;
  readonly rest: string;
  readonly target: string;
  readonly after: string;
}

/**
 * Splits a row's sentence at what it acted on. The first word before that is the action; a sentence
 * without spaces, or one that starts with a number, stays whole.
 */
export function activityLabelParts(text: string, target: string | null): ActivityLabelParts {
  const at = target ? text.indexOf(target) : -1;
  const found = at < 0 ? "" : (target ?? "");
  const before = (at < 0 ? text : text.slice(0, at)).trim();
  const after = at < 0 ? "" : text.slice(at + found.length);
  const words = /^(\p{L}\S*)\s+(\S[\s\S]*)$/u.exec(before);
  return words
    ? { verb: words[1]!, rest: words[2]!, target: found, after }
    : { verb: before, rest: "", target: found, after };
}

export interface WorkEntryRowLabel {
  readonly text: string;
  readonly target: string | null;
  /** False for a name (a tool's title, a notice), which is not a sentence with a verb. */
  readonly sentence: boolean;
}

/**
 * How one entry's row reads. `label` is the row's own wording; a bare command or changed path gains
 * the sentence its collapsed row already uses, so every row says what was done and to what.
 */
export function workEntryRowLabel(
  entry: WorkLogEntry,
  label: string,
  workspaceRoot: string | undefined,
  resolve: MessageResolver = mSource,
): WorkEntryRowLabel {
  if (entry.itemType === "reasoning" || entry.tone === "thinking") {
    return { text: label, target: null, sentence: false };
  }
  if (resolveWorkEntryToolPresentation(entry, undefined, resolve)) {
    return { text: label, target: null, sentence: true };
  }
  const command = entry.command?.trim() ? commandDisplayText(entry.command) : null;
  if (command !== null) {
    return label === command
      ? { text: commandSentence(entry, command, resolve), target: command, sentence: true }
      : { text: label, target: null, sentence: true };
  }
  const action = toolGroupAction(entry);
  const files = entry.changedFiles ?? [];
  const paths = files.flatMap((path) => [formatWorkspaceRelativePath(path, workspaceRoot), path]);
  const named = paths.find((path) => label.includes(path)) ?? null;
  // "Created repo/src/a.ts" already says what was done to the file.
  if (action === "edit" && files.length === 1 && named !== null && label !== named) {
    return { text: label, target: named, sentence: true };
  }
  if (action === "edit" && files.length > 0) {
    const summary = summarizeToolGroup([entry], resolve).summary;
    const target = label === summary ? paths[0]! : label;
    return files.length === 1
      ? { text: `${summary} ${target}`, target, sentence: true }
      : { text: summary, target: null, sentence: true };
  }
  if (action === "read")
    return { text: label, target: named ?? pathAfterVerb(label), sentence: true };
  return { text: label, target: null, sentence: action === "code-search" };
}

/** How the row of the work in progress reads: the same, in the tense of what is happening. */
export function liveWorkEntryRowLabel(
  entry: WorkLogEntry,
  label: string,
  active: boolean,
  workspaceRoot: string | undefined,
  resolve: MessageResolver = mSource,
): WorkEntryRowLabel {
  if (
    !entry.command?.trim() ||
    entry.itemType === "reasoning" ||
    workEntryCommandDescription(entry, resolve) !== undefined ||
    resolveWorkEntryToolPresentation(entry, undefined, resolve)
  ) {
    return workEntryRowLabel(entry, label, workspaceRoot, resolve);
  }
  const status = liveActivityToolStatus(entry.toolLifecycleStatus, active);
  const command = commandDisplayText(entry.command);
  return {
    text: commandSentence(
      { ...entry, toolLifecycleStatus: status === "idle" ? "completed" : status },
      command,
      resolve,
    ),
    target: command,
    sentence: true,
  };
}

/** What an unanswered question asks; null for anything that is not waiting for your answer. */
export function waitingQuestion(entry: WorkLogEntry): string | null {
  const item = entry.projectedItem?.item;
  return item?.type === "user_input_request" &&
    item.questionAnswer === undefined &&
    entry.toolLifecycleStatus === "inProgress"
    ? item.questions.map((question) => question.question).join(" · ")
    : null;
}

/** The one path a sentence ends with, when its entry names no file. */
function pathAfterVerb(text: string): string | null {
  return /^\p{L}+\s+(\S*[\\/.]\S*)$/u.exec(text)?.[1] ?? null;
}

function commandSentence(
  entry: WorkLogEntry,
  program: string,
  resolve: MessageResolver = mSource,
): string {
  switch (entry.toolLifecycleStatus) {
    case "inProgress":
      return resolve(msg`Running ${{ program }}`);
    case "declined":
      return resolve(msg`Declined ${{ program }}`);
    case "stopped":
      return resolve(msg`Stopped ${{ program }}`);
    default:
      return entry.toolLifecycleStatus === "failed" || workEntryDisplayIndicatesToolFailure(entry)
        ? resolve(msg`Failed ${{ program }}`)
        : resolve(msg`Ran ${{ program }}`);
  }
}
