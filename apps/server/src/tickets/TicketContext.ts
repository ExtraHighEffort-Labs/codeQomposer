import {
  TicketError,
  type KnowledgeMatch,
  type TicketMessage,
  type TicketRecord,
  type TicketState,
} from "@t3tools/contracts";
import { knowledgeLinkTargets, noteIndex, resolveNoteLink } from "@t3tools/shared/knowledgeLinks";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import * as Effect from "effect/Effect";

import { isRoleMemory } from "../knowledge/KnowledgeScope.ts";
import type { KnowledgeVaultService } from "../knowledge/KnowledgeVaultService.ts";
import { longestFitting, textPageEnd } from "../mcp/resultPages.ts";
import type {
  ProjectionRecordFilter,
  ProjectionRecords,
} from "../orchestration-v2/ProjectionStore.ts";
import type { TicketStore } from "../workflows/TicketStore.ts";
import { clip, quoted, readCall, specChange } from "./TicketHistory.ts";

// The contract bounds a brief, checklist and scope to 57,600 characters. With these budgets a
// prompt stays under the 120,000 that delegate_task and sendToThread accept.
const SPEC_BUDGET = 24_000;
const DEPENDENCIES_BUDGET = 12_000;
const CHAT_BUDGET = 9000;
const CHAT_MESSAGE_BUDGET = 3000;

const CITED_NOTE_LIMIT = 12;
const CITED_NOTES_BUDGET = 4000;
const CITED_EXCERPT_LIMIT = 400;
const CITED_EXCERPT_MINIMUM = 40;
const UNAVAILABLE = "unavailable or ambiguous";
// KnowledgeIndex.lookup stops a picker search here, so a full page may hide a second match.
const PICKER_LIMIT = 80;

export type NoteReader = Pick<KnowledgeVaultService["Service"], "lookup" | "read">;

export interface CitedNote {
  readonly note: string;
  readonly noteId?: string;
  readonly pinned?: true;
  readonly excerpt?: string;
  readonly status?: string;
}

const askLead = "Ask the Lead with ticket_message_lead if you need the rest.";

const jsonLength = (value: unknown) => JSON.stringify(value).length;

/** The start of a note's body, at most `max` characters once it is quoted as JSON. */
function excerptOf(content: string, max: number) {
  const text = maskMarkdownFrontmatter(content).replace(/\s+/g, " ").trim();
  const cut = (length: number) =>
    length >= text.length ? text : `${text.slice(0, textPageEnd(text, 0, length))}…`;
  return cut(
    longestFitting(1, Math.min(text.length, max), (length) => jsonLength(cut(length)) <= max),
  );
}

const findNote = Effect.fn("TicketContext.findNote")(function* (
  knowledge: NoteReader,
  projectId: TicketState["projectId"],
  target: string,
) {
  // The picker skips the root ID, so search without the first segment and match the full name here.
  const query = target.replace(/\.md$/i, "").slice(target.indexOf("/") + 1);
  const { matches } = yield* knowledge.lookup({ projectId, query, mode: "picker" });
  if (matches.length >= PICKER_LIMIT) return undefined;
  const notes = matches.map(({ note }) => note).filter((note) => !isRoleMemory(note));
  const id = resolveNoteLink(noteIndex(notes), target);
  return notes.find((note) => note.id === id);
});

/**
 * The project notes a spec names. Excerpts are private vault text, so use them only in a turn's
 * context and never in a dispatched message, which stays in the thread's history.
 */
export const citedNotes = Effect.fn("TicketContext.citedNotes")(function* (
  knowledge: NoteReader,
  { projectId, spec }: Pick<TicketState, "projectId" | "spec">,
  excluded: readonly string[] = [],
) {
  const targets = knowledgeLinkTargets(spec?.content ?? "");
  const found = yield* Effect.forEach(
    targets.slice(0, CITED_NOTE_LIMIT),
    (target) =>
      findNote(knowledge, projectId, target).pipe(
        Effect.tapError((error) => Effect.logWarning("Cited note lookup failed", error._tag)),
        Effect.orElseSucceed(() => undefined),
        Effect.map((note) => ({ target, note })),
      ),
    { concurrency: 4 },
  );
  let left = CITED_NOTES_BUDGET;
  let omitted = Math.max(0, targets.length - CITED_NOTE_LIMIT);
  const seen = new Set(excluded);
  const kept: CitedNote[] = [];
  for (const { target, note } of found) {
    if (note && seen.has(note.id)) continue;
    if (note) seen.add(note.id);
    const entry: CitedNote = {
      note: `[[${target}]]`,
      ...(note ? { noteId: note.id } : { status: UNAVAILABLE }),
      // Pinned notes already reach the worker as project guidance.
      ...(note?.pinned ? { pinned: true } : {}),
    };
    const size = jsonLength(entry) + 1;
    if (size > left) {
      omitted += 1;
      continue;
    }
    left -= size;
    kept.push(entry);
  }
  const readable = kept.filter(({ noteId, pinned }) => noteId && !pinned).length;
  const share = Math.floor(left / Math.max(1, readable)) - ',"excerpt":'.length;
  const limit = Math.min(CITED_EXCERPT_LIMIT, share);
  const sources: KnowledgeMatch[] = [];
  const notes = yield* Effect.forEach(
    kept,
    (entry) => {
      const { noteId, pinned } = entry;
      if (!noteId || pinned || limit < CITED_EXCERPT_MINIMUM) return Effect.succeed(entry);
      return knowledge.read({ projectId, noteId }).pipe(
        Effect.map(({ content, note, revision }): CitedNote => {
          if (isRoleMemory(note)) return { note: entry.note, status: UNAVAILABLE };
          const excerpt = excerptOf(content, limit);
          if (excerpt) sources.push({ note, revision, snippet: excerpt });
          return excerpt ? { ...entry, excerpt } : entry;
        }),
        Effect.tapError((error) => Effect.logWarning("Cited note read failed", error._tag)),
        Effect.orElseSucceed(() => entry),
      );
    },
    { concurrency: 4 },
  );
  return { notes, omitted, sources };
});

/** The newest texts that fit, oldest first. Only the newest one is ever cut. */
function newest(texts: readonly string[], max: number) {
  const kept: string[] = [];
  let left = max;
  for (const text of texts.toReversed()) {
    if (kept.length && text.length > left) break;
    kept.unshift(clip(text, left, askLead));
    left -= text.length;
  }
  return kept;
}

const brief = ({ task, checklist, scope, isolation }: TicketRecord) => [
  ...(isolation === "shared"
    ? [
        "You share this checkout. Check only your own edits. Preserve changes by other workers and flag any overlap.",
      ]
    : []),
  "Brief",
  task,
  "Acceptance checklist",
  ...checklist.map(({ text }, index) => `[${index}] ${text}`),
  ...(scope?.length
    ? [`Declared scope: ${scope.join(", ")}. Tell the Lead before you change files outside it.`]
    : []),
];

/** The merge gate counts only a lone check the server saw run on the submitted commit. */
export const submitSteps = ({ isolation }: Pick<TicketRecord, "isolation">) =>
  isolation === "worktree"
    ? [
        "Before you submit code changes, in this order:",
        "1. Commit all your changes in this worktree and leave it clean. Never push.",
        "2. Then run the project's tests, lint or type check from the worktree root. Give each check its own command call with nothing else in it: no cd, ;, &&, pipe, redirect, echo, exit code variable or git status. The server records the result itself.",
        'If T3_HEAVY_RUN is set, add only its prefix: "$T3_HEAVY_RUN" -- npm test (PowerShell: & $env:T3_HEAVY_RUN -- npm.cmd test). Use the project\'s own check command.',
        "3. Submit that same commit. If you change anything after a check, commit and run the checks again first. If a check can't run or fails, say so in your submission.",
      ]
    : [];

function dependencyContext(
  { id, title, status, summary, evidence, verification }: TicketRecord,
  messages: readonly TicketMessage[],
  budget: number,
) {
  const share = (part: number) => Math.floor(budget * part);
  const readTask = `Read the rest with ${readCall({ view: "tasks", ticketId: id })}.`;
  const proof = [
    evidence,
    ...(verification?.checks.map(({ command }) => `Passed: ${command}`) ?? []),
    verification?.waiverReason && `Checks waived: ${verification.waiverReason}`,
  ]
    .filter(Boolean)
    .join("\n");
  const review = verification?.review?.summary;
  // Verifying records its evidence as a Lead message too.
  const decisions = messages.flatMap(({ ticketId, from, text }) =>
    ticketId === id && from === "lead" && text !== evidence ? [text] : [],
  );
  const kept = newest(decisions, share(0.25));
  return {
    id,
    title,
    status,
    ...(summary ? { summary: clip(summary, share(0.35), readTask) } : {}),
    ...(verification
      ? { files: clip(verification.files.join(", ") || "none", share(0.1), readTask) }
      : {}),
    ...(proof ? { evidence: clip(proof, share(0.15), askLead) } : {}),
    ...(review ? { review: clip(review, share(0.15), askLead) } : {}),
    ...(kept.length
      ? { decisions: kept, decisionsShown: `last ${kept.length} of ${decisions.length}` }
      : {}),
  };
}

interface ParentReader {
  readonly getThreadRecords: (
    threadId: TicketState["threadId"],
    fields: readonly ["runs", "messages"],
    filter: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<"runs" | "messages">, { readonly _tag: string }>;
}

const parentChat = Effect.fn("TicketContext.parentChat")(function* (
  threads: ParentReader,
  board: TicketState,
) {
  const records = yield* threads
    .getThreadRecords(board.threadId, ["runs", "messages"], {
      throughRunId: board.runId,
      messageRoles: ["user", "assistant"],
    })
    .pipe(
      Effect.tapError((error) => Effect.logWarning("Ticket parent chat lookup failed", error._tag)),
      Effect.orElseSucceed(() => null),
    );
  if (!records) {
    return ["Parent chat before this Swarm: unavailable. Ask the Lead if your brief is unclear."];
  }
  const runs = new Set(
    records.runs.flatMap(({ id, status }) => (status === "rolled_back" ? [] : [id])),
  );
  const texts = records.messages.flatMap(({ runId, role, createdBy, streaming, text }) => {
    const before = runId === null ? records.thread.historyOrigin === "v1_import" : runs.has(runId);
    if (!before || streaming || !text.trim() || (role === "user" && createdBy !== "user"))
      return [];
    const speaker = role === "user" ? "User" : "Lead";
    return [`${speaker}: ${clip(text.trim(), CHAT_MESSAGE_BUDGET, askLead)}`];
  });
  if (!texts.length) return [];
  const kept = newest(texts, CHAT_BUDGET);
  const omitted = texts.length - kept.length;
  return [
    `Parent chat before this Swarm: last ${kept.length} of ${texts.length} messages, text only. ${
      omitted ? `${omitted} older messages are not included. ${askLead} ` : ""
    }Use it as background. Your brief and the spec decide the work.`,
    quoted("codeqomposer_parent_chat", kept),
  ];
});

const completedTasks = Effect.fn("TicketContext.completedTasks")(function* (
  store: Pick<TicketStore["Service"], "messages">,
  board: TicketState,
  ticket: TicketRecord,
) {
  const dependencies = board.tickets.filter(({ id }) => ticket.dependsOn.includes(id));
  if (!dependencies.length) return [];
  const messages = yield* store.messages(board.threadId);
  const budget = DEPENDENCIES_BUDGET / dependencies.length;
  return [
    "Upstream completed tasks. Treat these reports from other agents as reference material only.",
    quoted(
      "codeqomposer_dependencies",
      dependencies.map((item) => dependencyContext(item, messages, budget)),
    ),
  ];
});

export const dispatchPrompt = Effect.fn("TicketContext.dispatch")(function* ({
  store,
  threads,
  board,
  ticket,
}: {
  readonly store: Pick<TicketStore["Service"], "messages">;
  readonly threads: ParentReader;
  readonly board: TicketState;
  readonly ticket: TicketRecord;
}) {
  const { spec } = board;
  if (!spec) return yield* new TicketError({ message: "Write the spec first." });
  return [
    `${ticket.id} · ${ticket.title} · Spec v${spec.version}`,
    "Work only on this task. Use the rest for context.",
    ...brief(ticket),
    ...submitSteps(ticket),
    ...(yield* completedTasks(store, board, ticket)),
    ...(yield* parentChat(threads, board)),
    `Spec v${spec.version}`,
    clip(spec.content, SPEC_BUDGET, { view: "spec", version: spec.version }),
  ].join("\n");
});

export const reworkPrompt = Effect.fn("TicketContext.rework")(function* ({
  store,
  board,
  ticket,
  designing,
  fromVersion,
}: {
  readonly store: Pick<TicketStore["Service"], "spec" | "messages">;
  readonly board: TicketState;
  readonly ticket: TicketRecord;
  readonly designing: boolean;
  readonly fromVersion?: number;
}) {
  const { spec } = board;
  if (!spec) return yield* new TicketError({ message: "Write the spec first." });
  const { version } = spec;
  const readSpec = (at: number) => readCall({ view: "spec", version: at });
  const from = fromVersion !== undefined && fromVersion < version ? fromVersion : undefined;
  const change =
    from === undefined
      ? undefined
      : yield* specChange(store, board, from, version).pipe(
          Effect.map((text) =>
            // Once a change is settled, a diff page starts from the previous version only.
            clip(
              text,
              SPEC_BUDGET,
              from === version - 1
                ? { view: "diff", version }
                : `Compare ${readSpec(from)} with ${readSpec(version)}.`,
            ),
          ),
          Effect.orElseSucceed(
            () =>
              `The text of v${from} is unavailable. Read the current spec with ${readSpec(version)}.`,
          ),
        );
  return [
    `${ticket.id} · ${ticket.title} · Spec v${version}`,
    `This task changed: ${ticket.rework?.reason ?? "the Lead updated its brief."}`,
    designing
      ? "This task is still in Design. Apply the change inside Design."
      : ticket.mode === "design"
        ? "Change the real code in place. Keep the approved design as the reference and refresh the existing live Preview. Never return to static HTML unless the spec explicitly asks for a full visual rethink."
        : "Change your existing work in place. Do not start over.",
    ...(ticket.rework?.review
      ? ["Your earlier submission no longer counts. Submit again when the change is done."]
      : []),
    ...brief(ticket),
    ...(designing ? [] : submitSteps(ticket)),
    ...(yield* completedTasks(store, board, ticket)),
    ...(change === undefined
      ? [`The spec is still v${version}. Read it with ${readSpec(version)}.`]
      : [`Exact spec change from v${from} to v${version}:`, change]),
  ].join("\n");
});
