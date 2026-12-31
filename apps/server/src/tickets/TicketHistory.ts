import {
  needsReconciliation,
  isTicketSettled,
  ticketHold,
  TICKET_READ_LIMIT,
  TicketError,
  type TicketIntegration,
  ticketOverlaps,
  type TicketReadInput,
  type TicketReadResult,
  type TicketRecord,
  type TicketReview,
  type TicketState,
  type TicketVerification,
} from "@t3tools/contracts";
import { FILE_HEADERS_ONLY, formatPatch, structuredPatch } from "diff";
import * as Effect from "effect/Effect";

import { textPageEnd, textPageStart } from "../mcp/resultPages.ts";
import type { TicketStore } from "../workflows/TicketStore.ts";

const RECONCILE_DIFF_BUDGET = 8000;
// The line diff is quadratic in changed lines. Past this it lists the whole old and new text.
const DIFF_EDIT_LIMIT = 1000;

const refuse = (message: string) => new TicketError({ message });

export const readCall = (input: TicketReadInput) => `ticket_read ${JSON.stringify(input)}`;

/** Cuts text on a whole character, and says how much is shown and where the rest is. */
export function clip(
  text: string,
  max: number,
  rest: string | { readonly view: "spec" | "diff"; readonly version: number },
) {
  if (text.length <= max) return text;
  const end = textPageEnd(text, 0, max);
  const how =
    typeof rest === "string" ? rest : `Read the rest with ${readCall({ ...rest, offset: end })}.`;
  return `${text.slice(0, end)}\n[${end} of ${text.length} characters shown. ${how}]`;
}

/** Quoted data in a prompt. Its text cannot close the tag. */
export const quoted = (tag: string, value: unknown) =>
  [`<${tag}>`, JSON.stringify(value).replaceAll("<", "\\u003c"), `</${tag}>`].join("\n");

export function tasksToSettle({ spec, tickets }: Pick<TicketState, "spec" | "tickets">) {
  return spec ? tickets.filter((ticket) => needsReconciliation(spec.version, ticket)) : [];
}

export function specDiff(
  from: { version: number; content: string },
  to: { version: number; content: string },
): string {
  const oldName = `Spec v${from.version}`;
  const newName = `Spec v${to.version}`;
  let patch = structuredPatch(oldName, newName, from.content, to.content, undefined, undefined, {
    maxEditLength: DIFF_EDIT_LIMIT,
  });
  if (!patch) {
    const removed = structuredPatch(oldName, newName, from.content, "");
    const added = structuredPatch(oldName, newName, "", to.content);
    const hunks = [...removed.hunks, ...added.hunks];
    patch = {
      ...removed,
      hunks: [
        {
          oldStart: 1,
          newStart: 1,
          oldLines: hunks.reduce((total, hunk) => total + hunk.oldLines, 0),
          newLines: hunks.reduce((total, hunk) => total + hunk.newLines, 0),
          lines: hunks.flatMap((hunk) => hunk.lines),
        },
      ],
    };
  }
  return patch.hunks.length ? formatPatch(patch, FILE_HEADERS_ONLY) : "";
}

const specText = Effect.fn("TicketHistory.specText")(function* (
  store: Pick<TicketStore["Service"], "spec">,
  board: TicketState,
  version: number,
) {
  if (board.spec?.version === version) return board.spec.content;
  const content = yield* store.spec(board.threadId, version);
  if (content === null) {
    return yield* refuse(
      `Spec v${version} is not saved. The current version is v${board.spec?.version ?? 0}.`,
    );
  }
  return content;
});

export const specChange = Effect.fn("TicketHistory.specChange")(function* (
  store: Pick<TicketStore["Service"], "spec">,
  board: TicketState,
  from: number,
  to: number,
) {
  const next = { version: to, content: yield* specText(store, board, to) };
  if (from < 1 || from === board.previousSpecVersion) return `Spec v${to} is the first version.`;
  const previous = { version: from, content: yield* specText(store, board, from) };
  return specDiff(previous, next) || `Spec v${from} and v${to} have the same text.`;
});

const changedFrom = (board: TicketState, to: number) => {
  const settled = board.reconciliation?.fromVersion;
  return settled !== undefined && settled < to ? settled : to - 1;
};

export const reconcileMessage = Effect.fn("TicketHistory.reconcileMessage")(function* (
  store: Pick<TicketStore["Service"], "spec">,
  board: TicketState,
) {
  if (!board.spec) return yield* refuse("Write the spec first.");
  const { version } = board.spec;
  const from = changedFrom(board, version);
  const change = yield* specChange(store, board, from, version).pipe(
    Effect.orElseSucceed(
      () =>
        `The text of v${from} is unavailable. Read the current spec with ${readCall({ view: "spec", version })}.`,
    ),
  );
  return [
    `The Swarm spec changed from v${from} to v${version}. Task reports and dispatch wait until you settle it.`,
    `Call ticket_reconcile once with specVersion ${version} and every task below:`,
    ...tasksToSettle(board).map(({ id, title, status }) => `- ${id} · ${title} · ${status}`),
    "Set affected true with the changed brief in edit, or affected false with the reason its work still holds. Never create a replacement task.",
    "Exact spec change:",
    clip(change, RECONCILE_DIFF_BUDGET, { view: "diff", version }),
  ].join("\n");
});

const list = (values: readonly string[]) => values.join(", ") || "none";

export const checkText = ({
  itemId,
  command,
  exitCode,
  outputTail,
}: TicketVerification["checks"][number]) =>
  [
    `checkId ${itemId} · ${exitCode === null ? "passed (confirmed by Claude, no exit code reported)" : `exit ${exitCode}`}`,
    `$ ${command}`,
    outputTail,
  ]
    .filter(Boolean)
    .join("\n");

const integrationText = (integration: TicketIntegration) =>
  [
    `Merge check ${integration.checkedAt}: ${integration.headSha} into ${integration.leadSha}`,
    `Conflicts: ${list(integration.conflicts)}`,
    `Outside scope: ${list(integration.outsideScope)}`,
    ...integration.overlaps.map(
      ({ ticketId, files }) => `Also changed by ${ticketId}: ${list(files)}`,
    ),
    integration.omitted && `${integration.omitted} more files are not listed.`,
  ]
    .filter(Boolean)
    .join("\n");

const reviewText = ({ verdict, specVersion, headSha, summary }: TicketReview) =>
  [`Review: ${verdict ?? "running"} · Spec v${specVersion} · ${headSha}`, summary]
    .filter(Boolean)
    .join("\n");

// A worker from an earlier revision still has a thread while its new assignment is queued.
export function taskProgress(board: TicketState, ticket: TicketRecord) {
  const status =
    ticket.rework?.sent === false && ticket.status === "working" ? "queued" : ticket.status;
  const dependency =
    status === "queued"
      ? ticket.dependsOn.find(
          (id) =>
            !board.tickets.some(
              (other) => other.id === id && isTicketSettled(board.spec?.version ?? 0, other),
            ),
        )
      : undefined;
  const waitsFor = dependency ?? ticketHold(board.tickets, ticket)?.ticket.id;
  return { status, ...(waitsFor ? { waitsFor } : {}) };
}
function taskText(board: TicketState, ticket: TicketRecord) {
  const progress = taskProgress(board, ticket);
  const { rework, verification: receipt } = ticket;
  const review = ticket.review ?? receipt?.review;
  return [
    `${ticket.id} · ${ticket.title}`,
    progress.waitsFor &&
      `Waiting for ${progress.waitsFor}. Verify the upstream task before waiting for this worker.`,
    `${progress.status} · Spec v${ticket.specVersion} · planVersion ${ticket.planVersion ?? 1} · ${ticket.mode} · ${ticket.isolation}`,
    `Depends on: ${list(ticket.dependsOn)}`,
    `Scope: ${ticket.scope?.length ? list(ticket.scope) : "not declared"}`,
    ...ticketOverlaps(board.tickets, ticket).map(
      ({ ticket: other, paths }) => `Overlaps ${other.id}: ${list(paths)}`,
    ),
    ticket.issue && `Issue: ${ticket.issue}`,
    "Brief:",
    ticket.task,
    "Checklist:",
    ...ticket.checklist.map(
      ({ text, done }, index) => `[${index}] ${done ? "done" : "open"} ${text}`,
    ),
    ticket.summary && `Summary: ${ticket.summary}`,
    ticket.unaffectedReason &&
      `Unaffected at Spec v${ticket.unaffectedAtSpecVersion}: ${ticket.unaffectedReason}`,
    rework &&
      `Rework for Spec v${rework.specVersion}, ${rework.sent ? "sent" : "not sent yet"}: ${rework.reason}`,
    receipt &&
      `Verified ${receipt.verifiedAt} on ${receipt.headSha}\nFiles: ${list(receipt.files)}`,
    ticket.evidence && `Evidence: ${ticket.evidence}`,
    receipt?.waiverReason && `Checks waived: ${receipt.waiverReason}`,
    ...(receipt?.checks.map(checkText) ?? []),
    review && reviewText(review),
    ticket.integration && integrationText(ticket.integration),
  ]
    .filter(Boolean)
    .join("\n");
}

const dependencyText = ({ id, title, status, summary, verification }: TicketRecord) =>
  [
    `${id} · ${title} · ${status}`,
    summary && `Summary: ${summary}`,
    verification && `Files: ${list(verification.files)}`,
  ]
    .filter(Boolean)
    .join("\n");

function page(
  { view, offset = 0 }: TicketReadInput,
  specVersion: number,
  text: string,
): TicketReadResult {
  const start = textPageStart(text, Math.min(offset, text.length));
  const end = Math.min(textPageEnd(text, start, TICKET_READ_LIMIT), text.length);
  return {
    view,
    specVersion,
    text: text.slice(start, end),
    offset: start,
    total: text.length,
    ...(end < text.length ? { next: end } : {}),
  };
}

export const readTicketView = Effect.fn("TicketHistory.read")(function* ({
  store,
  board,
  own,
  input,
  checks,
  changes,
}: {
  readonly store: Pick<TicketStore["Service"], "spec" | "messages">;
  readonly board: TicketState;
  readonly own?: TicketRecord;
  readonly input: TicketReadInput;
  readonly checks: (
    ticket: TicketRecord,
  ) => Effect.Effect<TicketVerification["checks"], TicketError>;
  readonly changes: (ticket: TicketRecord) => Effect.Effect<
    {
      readonly files: readonly string[];
      readonly integration?: TicketIntegration;
    },
    TicketError
  >;
}) {
  if (!board.spec) return yield* refuse("Write the spec first.");
  const current = board.spec.version;
  const { view, ticketId = own?.id } = input;
  const dependency = view === "tasks" && own?.dependsOn.some((id) => id === ticketId);
  if (own && ticketId !== own.id && !dependency) {
    return yield* refuse(
      "You can read your own task, its messages, and the summary of tasks it depends on.",
    );
  }
  if (own && view === "checks") return yield* refuse("Only the Lead can read checks.");
  const ticket = board.tickets.find(({ id }) => id === ticketId);
  if (ticketId && !ticket) return yield* refuse(`Unknown task ${ticketId}.`);

  switch (view) {
    case "tasks": {
      const shown = board.tickets.filter(({ id }) =>
        input.ticketId
          ? id === input.ticketId
          : !own || id === own.id || own.dependsOn.includes(id),
      );
      const texts = shown.map((item) =>
        !own || item.id === own.id ? taskText(board, item) : dependencyText(item),
      );
      return page(input, current, texts.join("\n\n"));
    }
    case "spec": {
      const version = input.version ?? current;
      return page(input, version, yield* specText(store, board, version));
    }
    case "diff": {
      const to = input.version ?? current;
      return page(input, to, yield* specChange(store, board, changedFrom(board, to), to));
    }
    case "messages": {
      const messages = yield* store.messages(board.threadId, ticketId);
      const texts = messages.map(
        (message) =>
          `[${message.createdAt} · ${message.ticketId} · ${message.from}]\n${message.text}`,
      );
      return page(input, current, texts.join("\n\n") || "No messages yet.");
    }
    case "checks": {
      if (!ticket) return yield* refuse("Pass ticketId to read checks.");
      const texts = (yield* checks(ticket)).map(checkText);
      if (texts.length) return page(input, current, texts.join("\n\n"));
      const { integration } = ticket;
      const lines = [
        "No Lead checks yet. Run them on the integrated Lead commit after submission.",
      ];
      if (
        integration?.checks?.length &&
        ticket.submittedAt &&
        Date.parse(integration.checkedAt) >= Date.parse(ticket.submittedAt)
      ) {
        lines.push(
          `Worker checks on ${integration.headSha} (merge evidence only, no verification IDs):`,
          ...integration.checks.map(
            ({ command, passed }) => `${passed ? "passed" : "failed"} · ${command}`,
          ),
        );
      }
      return page(input, current, lines.join("\n"));
    }
    case "changes": {
      if (!ticket) return yield* refuse("Pass ticketId to read changes.");
      const { files, integration } = yield* changes(ticket);
      return page(
        input,
        current,
        [
          files.length ? files.join("\n") : "No changed files.",
          integration && integrationText(integration),
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
    }
  }
});
