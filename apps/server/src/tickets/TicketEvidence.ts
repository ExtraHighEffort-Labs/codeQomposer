import {
  isPassingTicketCheck,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  type TicketAction,
  TicketError,
  type TicketRecord,
  type TicketState,
  type TicketVerification,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { Caller } from "../mcp/threadAccess.ts";
import type { ProjectService } from "../project/ProjectService.ts";
import { sharedTaskPaths } from "./TicketIntegration.ts";
import { cleanTicketHead, type TicketGit } from "./TicketCommandCapture.ts";

interface CheckContext {
  readonly context: Caller;
  readonly board: TicketState;
  readonly ticket: TicketRecord;
  readonly lead: OrchestrationV2ThreadShell;
  readonly git: TicketGit;
  readonly projects: Pick<ProjectService["Service"], "getById">;
}

type Verify = Extract<TicketAction, { type: "ticket_verify" }>;

const unavailable = () =>
  new TicketError({
    message:
      "Couldn't confirm the integrated commit. Commit the changes in the Lead checkout before running checks.",
  });

const currentHead = Effect.fn("Tickets.currentHead")(function* ({
  board,
  lead,
  git,
  projects,
}: CheckContext) {
  if (board.threadId !== lead.id || board.projectId !== lead.projectId) return yield* unavailable();
  const cwd =
    lead.worktreePath ??
    Option.getOrUndefined(
      yield* projects.getById(board.projectId).pipe(Effect.mapError(unavailable)),
    )?.workspaceRoot;
  if (!cwd) return yield* unavailable();
  const head = yield* cleanTicketHead(git, cwd);
  if (!head) return yield* unavailable();
  return head;
});

export function ticketChecks(
  items: readonly OrchestrationV2TurnItem[],
  threadId: TicketState["threadId"],
  head: string,
  submittedAt: string | undefined,
): TicketVerification["checks"] {
  const after = Date.parse(submittedAt ?? "");
  if (!Number.isFinite(after)) return [];
  return items.flatMap((item) => {
    if (
      item.type !== "command_execution" ||
      item.threadId !== threadId ||
      !item.runId ||
      !item.startedAt ||
      !item.completedAt ||
      !item.swarmCheck ||
      item.swarmCheck.headSha !== head ||
      item.parentItemId ||
      item.monitor ||
      item.toolNonExecutionKind ||
      item.outputIndicatesDenial ||
      (item.exitCode == null) !== (item.swarmCheck.confirmedBy === "claude") ||
      !item.input.trim() ||
      (item.status !== "completed" && item.status !== "failed") ||
      ((item.exitCode === 0 || item.exitCode == null) &&
        (item.status !== "completed" || item.outputIndicatesFailure)) ||
      !(Date.parse(item.swarmCheck.observedAt) > after) ||
      !(DateTime.toEpochMillis(item.startedAt) > after) ||
      DateTime.toEpochMillis(item.completedAt) < DateTime.toEpochMillis(item.startedAt)
    )
      return [];
    return [
      {
        itemId: item.id,
        command: item.input,
        ...(item.exitCode === undefined
          ? { exitCode: null, confirmedBy: "claude" as const }
          : { exitCode: item.exitCode }),
        outputTail: (item.output ?? "").trimEnd().slice(-1000),
      },
    ];
  });
}

const checksFor = Effect.fn("Tickets.checksFor")(function* (
  { context, board, ticket }: CheckContext,
  head: string,
) {
  const { turnItems } = yield* context.threads
    .getThreadRecords(board.threadId, ["turnItems"], { turnItemTypes: ["command_execution"] })
    .pipe(Effect.mapError(unavailable));
  return ticketChecks(turnItems, board.threadId, head, ticket.submittedAt);
});

export const listTicketChecks = Effect.fn("Tickets.listChecks")(function* (input: CheckContext) {
  return yield* checksFor(input, yield* currentHead(input));
});

export function isDocumentationOnly(files: readonly string[]) {
  return files.length > 0 && files.every((path) => /\.(?:md|mdx|rst|txt)$/iu.test(path));
}

export const verifyTicketEvidence = Effect.fn("Tickets.verifyEvidence")(function* (
  input: CheckContext & { readonly child: OrchestrationV2ThreadShell; readonly action: Verify },
) {
  const { context, ticket, child, action } = input;
  const { submittedRunId } = ticket;
  if (
    !submittedRunId ||
    !ticket.submittedAt ||
    ticket.childThreadId !== child.id ||
    submittedRunId !== child.latestRunId
  )
    return yield* new TicketError({ message: "Request a fresh submission before verification." });
  const ids = action.checkIds ?? [];
  const waiverReason = action.waiverReason?.trim();
  if (Boolean(waiverReason) === Boolean(ids.length) || new Set(ids).size !== ids.length)
    return yield* new TicketError({
      message: "Reference distinct check IDs or supply a waiver reason for documentation only.",
    });
  const headSha = yield* currentHead(input);
  const { checkpoints } = yield* context.threads
    .getThreadRecords(child.id, ["checkpoints"])
    .pipe(Effect.mapError(unavailable));
  // The submission may be a follow-up turn. A docs-only last turn cannot waive earlier code.
  const records = checkpoints.filter(
    (c) =>
      c.threadId === child.id &&
      c.runId !== null &&
      c.ordinalWithinScope > 0 &&
      !c.conversationOnly,
  );
  const recorded = Array.from(new Set(records.flatMap((c) => c.files.map((file) => file.path))));
  const files = yield* sharedTaskPaths(
    { threads: context.threads, ticket, projects: input.projects, lead: input.lead },
    recorded,
  );
  if (
    waiverReason &&
    (!records.some((c) => c.runId === submittedRunId) ||
      !isDocumentationOnly(files) ||
      !isDocumentationOnly(recorded) ||
      records.some((c) => c.status !== "ready" || (c.filesTotal?.count ?? 0) > c.files.length))
  )
    return yield* new TicketError({
      message:
        "Only a complete documentation-only change can waive commands. Run a check on the integrated commit.",
    });
  const available = waiverReason ? [] : yield* checksFor(input, headSha);
  const checks = available.filter((check) => ids.includes(check.itemId));
  if (checks.length !== ids.length || !checks.every(isPassingTicketCheck))
    return yield* new TicketError({
      message:
        "Run and reference passing Lead checks on this commit after the latest task submission.",
    });
  if ((yield* currentHead(input)) !== headSha) return yield* unavailable();
  return {
    headSha,
    submittedRunId,
    verifiedAt: DateTime.formatIso(yield* DateTime.now),
    checks,
    files,
    ...(waiverReason ? { waiverReason } : {}),
  } satisfies TicketVerification;
});
