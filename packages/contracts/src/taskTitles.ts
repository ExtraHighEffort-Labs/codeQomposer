// What a person calls a task, shared by the clients and the server's summaries. Ids stay internal.
import type { TaskFollowUp } from "./plannedTasks.ts";

export interface NamedTask {
  readonly id: string;
  readonly instructions: string;
  readonly followUp?: TaskFollowUp | undefined;
}

/** The parts of a task's name; the clients choose the words around them. */
export type TaskName = {
  /** 1, 1.a, 1.b…: see `taskNumbers`. */
  readonly number: string;
  /** A few words: see `taskSubject`. */
  readonly subject: string;
} & (
  | { readonly kind: "original" }
  | {
      readonly kind: "fix" | "verification";
      /** Review items the correction takes on. */
      readonly findings: number;
      /** The number of the task it corrects, when that task is known. */
      readonly origin: string | null;
    }
);

const SUBJECT_CHARS = 70;

const clip = (text: string) => {
  if (text.length <= SUBJECT_CHARS) return text;
  const cut = text.slice(0, SUBJECT_CHARS - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > SUBJECT_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

const plain = (text: string) =>
  text
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.:;,。]+$/u, "");

/** The first sentence of the first line, without its Markdown markers. */
export function instructionSubject(instructions: string) {
  const line =
    instructions
      .split("\n")
      .map((raw) => raw.replace(/^\s*(?:(?:#{1,6}|[-*+]|\d+[.)])\s+)*/, "").trim())
      .find(Boolean) ?? "";
  // A full stop ends the sentence only before a capital, so "e.g. the" and "a.ts" stay whole.
  const sentence = /^.*?(?:。|[.!?](?=\s+\p{Lu}))/u.exec(line)?.[0] ?? line;
  return clip(plain(sentence));
}

/** The first item a corrective task lists, without the evidence ids it cites. */
function correctionGist(instructions: string) {
  const item = instructions.split("\n").find((line) => line.startsWith("- ")) ?? "";
  return clip(
    plain(
      item
        .slice(2)
        .replace(/^\[[A-Z]\d+\]\s*/, "")
        .replace(/\s*\[[A-Z]\d+(?:,\s*[A-Z]\d+)*\]\s*$/, ""),
    ),
  );
}

/** An original task's own first sentence, or the gist of what a correction takes on. */
export const taskSubject = (task: { readonly instructions: string; readonly followUp?: unknown }) =>
  task.followUp ? correctionGist(task.instructions) : instructionSubject(task.instructions);

export function taskName(
  tasks: readonly NamedTask[],
  taskId: string,
  /** `taskNumbers(tasks)`. */
  numbers: ReadonlyMap<string, string>,
): TaskName | null {
  const task = tasks.find((candidate) => candidate.id === taskId);
  if (!task) return null;
  const number = numbers.get(task.id) ?? "";
  const subject = taskSubject(task);
  const followUp = task.followUp;
  if (!followUp) return { number, subject, kind: "original" };
  return {
    number,
    subject,
    kind: followUp.kind,
    findings: (followUp.review?.findings.length ?? 0) + (followUp.review?.unverified.length ?? 0),
    origin: numbers.get(followUp.of.taskId) ?? null,
  };
}

/**
 * For a place that holds only an id, such as a summary from an older server: the original id
 * without the suffixes each correction added, so `library-fix-fix-fix` is never spelled out.
 */
export function idWithoutCorrections(taskId: string) {
  const base = taskId.replace(/(?:-(?:fix|verify)(?:-\d+)?)+$/, "");
  return base && base !== taskId ? { base, corrected: true } : { base: taskId, corrected: false };
}
