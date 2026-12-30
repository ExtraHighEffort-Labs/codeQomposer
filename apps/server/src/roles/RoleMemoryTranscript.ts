import {
  isCompactionCommandMessage,
  type MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type ProjectRole,
  type RoleHandoff,
} from "@t3tools/contracts";

import { clip, ITEMS_PER_PASS, type MemoryItems, withoutPrivateValues } from "./RoleMemoryMerge.ts";

export interface TranscriptMessage {
  readonly id: MessageId;
  readonly role: "user" | "assistant";
  readonly text: string;
}

const TRANSCRIPT_LENGTH = 24_000;
const MESSAGE_START = 2_600;
const MESSAGE_END = 1_300;
const CURRENT_BRANCH = "Current branch: ";

/** Finished messages people and the role's agent wrote, in order, without credentials. */
export function transcriptOf(
  runs: readonly Pick<OrchestrationV2Run, "id">[],
  messages: readonly OrchestrationV2ConversationMessage[],
): readonly TranscriptMessage[] {
  return runs.flatMap((run) => {
    const kept: TranscriptMessage[] = [];
    for (const message of messages) {
      if (message.runId !== run.id) continue;
      // A guest's words shape every later reply in that run, so neither becomes project memory.
      if (message.context?.guest !== undefined) break;
      const { id, role, text } = message;
      if (
        role === "system" ||
        message.streaming ||
        !text.trim() ||
        message.workflowScript ||
        message.notification !== undefined ||
        message.delegatedCompletion !== undefined ||
        isCompactionCommandMessage(message)
      ) {
        continue;
      }
      kept.push({ id, role, text: withoutPrivateValues(text) });
    }
    return kept;
  });
}

/** Fits the newest messages in the limit. A long message keeps its start and its conclusion. */
export function fitTranscript(
  messages: readonly TranscriptMessage[],
): readonly TranscriptMessage[] {
  const kept: TranscriptMessage[] = [];
  let length = 0;
  for (const { id, role, text } of messages.toReversed()) {
    const short =
      text.length <= MESSAGE_START + MESSAGE_END
        ? text
        : `${text.slice(0, MESSAGE_START)}\n[…]\n${text.slice(-MESSAGE_END)}`.toWellFormed();
    length += short.length;
    if (length > TRANSCRIPT_LENGTH) break;
    kept.push({ id, role, text: short });
  }
  return kept.toReversed();
}

export function handoffLine(role: Pick<ProjectRole, "id">, handoff: RoleHandoff, limit: number) {
  const commit = handoff.commitSha ? ` (commit ${handoff.commitSha.slice(0, 12)})` : "";
  const heading =
    handoff.targetRoleId === role.id
      ? `Handoff from @${handoff.sourceRoleId}: `
      : `Handed off to @${handoff.targetRoleId}: `;
  const summary = withoutPrivateValues(handoff.summary).replace(/\s+/g, " ").trim();
  return heading + clip(summary, limit - heading.length - commit.length) + commit;
}

const MARKED =
  /^\s*(?:[-*+]\s+|\d{1,3}[.)]\s+)?(\*\*|__)?(decision|decided|constraint|gotcha|warning|note)(?::\1|\1:|:)\s*(\S.*)$/i;

/** Without a model, only what the chat marked itself, the handoffs and the branch. */
export function markedItems(input: {
  readonly role: Pick<ProjectRole, "id">;
  readonly messages: readonly Pick<TranscriptMessage, "text">[];
  readonly handoffs: readonly RoleHandoff[];
  readonly thread: Pick<OrchestrationV2AppThread, "branch" | "worktreePath">;
  /** Unfinished work already in the note. */
  readonly active: readonly string[];
}): MemoryItems {
  const decisions: string[] = [];
  const gotchas: string[] = [];
  for (const { text } of input.messages) {
    let fenced = false;
    for (const line of text.split(/\r\n?|\n/)) {
      if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
      const match = fenced ? null : MARKED.exec(line);
      if (!match) continue;
      const list = /^(?:deci|constraint)/i.test(match[2]!) ? decisions : gotchas;
      list.push(match[3]!.replace(/(?:\*\*|__)$/, ""));
    }
  }
  const { branch, worktreePath } = input.thread;
  const worktree = worktreePath?.split(/[\\/]/).findLast(Boolean);
  const place = [branch && `\`${branch}\``, worktree && `worktree \`${worktree}\``]
    .filter(Boolean)
    .join(", ");
  const handoffs = input.handoffs.map((handoff) => handoffLine(input.role, handoff, 220));
  return {
    // These messages are read again next time. Offering older lines would bring dropped ones back.
    decisions: decisions.slice(-ITEMS_PER_PASS),
    active: [
      ...handoffs.slice(1 - ITEMS_PER_PASS),
      ...(place === "" ? [] : [CURRENT_BRANCH + place]),
    ],
    // Nothing here can tell what is done. Only the branch line has a newer version.
    finished: place === "" ? [] : input.active.filter((item) => item.startsWith(CURRENT_BRANCH)),
    gotchas: gotchas.slice(-ITEMS_PER_PASS),
  };
}
