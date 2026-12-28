import {
  filesOutsideTicketScope,
  type OrchestrationV2ThreadShell,
  TicketError,
  type TicketIntegration,
  type TicketRecord,
  type TicketState,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { Caller } from "../mcp/threadAccess.ts";
import type { ProjectService } from "../project/ProjectService.ts";
import type { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { cleanTicketHead } from "./TicketCommandCapture.ts";

const LISTED_FILES = 50;

interface Checkouts {
  readonly threads: Caller["threads"];
  readonly git: Pick<GitVcsDriver["Service"], "execute" | "statusDetailsLocal">;
  readonly projects: Pick<ProjectService["Service"], "getById">;
  readonly ticket: TicketRecord;
  readonly lead: Pick<OrchestrationV2ThreadShell, "worktreePath" | "projectId">;
}

const unavailable = () =>
  new TicketError({ message: "Could not read this task's changes. Check its checkout and retry." });

export const leadCheckout = Effect.fn("TicketIntegration.leadCheckout")(function* ({
  projects,
  lead,
}: Pick<Checkouts, "projects" | "lead">) {
  const cwd =
    lead.worktreePath ??
    Option.getOrUndefined(
      yield* projects.getById(lead.projectId).pipe(Effect.mapError(unavailable)),
    )?.workspaceRoot;
  return cwd ? cwd : yield* unavailable();
});

export const leadHead = Effect.fn("TicketIntegration.leadHead")(function* (
  git: Checkouts["git"],
  cwd: string,
) {
  const { stdout } = yield* git
    .execute({ operation: "ticket.lead-head", cwd, args: ["rev-parse", "HEAD"] })
    .pipe(Effect.mapError(unavailable));
  return stdout.trim() || (yield* unavailable());
});

export const isCommitId = (value: string) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value);

const names = (output: string) => output.split("\0").filter(Boolean);

/** Without `head`, the live checkout counts, so uncommitted edits to tracked files do too. */
const changedSince = Effect.fn("TicketIntegration.changedSince")(function* (
  git: Checkouts["git"],
  cwd: string,
  leadSha: string,
  head?: string,
) {
  const { stdout, stdoutTruncated } = yield* git
    .execute({
      operation: "ticket.changed-files",
      cwd,
      args: [
        "diff",
        "--name-only",
        "--no-renames",
        "-z",
        "--merge-base",
        leadSha,
        ...(head ? [head] : []),
        "--",
      ],
    })
    .pipe(Effect.mapError(unavailable));
  if (stdoutTruncated) return yield* unavailable();
  return names(stdout);
});

/** Conflicting files, or null when this Git cannot merge without a checkout. */
const dryRunMerge = Effect.fn("TicketIntegration.dryRunMerge")(function* (
  git: Checkouts["git"],
  cwd: string,
  leadSha: string,
  headSha: string,
) {
  const { exitCode, stdout } = yield* git
    .execute({
      operation: "ticket.merge-check",
      cwd,
      args: ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", leadSha, headSha],
      allowNonZeroExit: true,
    })
    .pipe(Effect.mapError(unavailable));
  // Git before 2.38 answers with its usage text, which exits 129. Conflicts exit 1.
  if (exitCode === 129) return null;
  if (exitCode !== 0 && exitCode !== 1) return yield* unavailable();
  return names(stdout).slice(1);
});

/** Only the edits its own tools reported, because other tasks change the same checkout. */
const sharedFiles = Effect.fn("TicketIntegration.sharedFiles")(function* (
  threads: Caller["threads"],
  childId: OrchestrationV2ThreadShell["id"],
  cwd: string,
) {
  const { turnItems } = yield* threads
    .getThreadRecords(childId, ["turnItems"], { turnItemTypes: ["file_change"] })
    .pipe(Effect.mapError(unavailable));
  const root = `${cwd.replaceAll("\\", "/").replace(/\/+$/, "")}/`;
  const files = turnItems.flatMap((item) =>
    item.type === "file_change" && item.status === "completed"
      ? (item.changes?.map(({ path }) => path) ?? [item.fileName])
      : [],
  );
  return Array.from(
    new Set(
      files.map((file) => {
        const path = file.replaceAll("\\", "/");
        return path.toLowerCase().startsWith(root.toLowerCase()) ? path.slice(root.length) : path;
      }),
    ),
  );
});

// Shared checkpoints can include simultaneous edits by another task. Native edits have authorship.
export function taskPaths(
  declared: TicketRecord["scope"],
  checkpointPaths: readonly string[],
  authored: readonly string[],
) {
  if (!declared?.length) return authored.length ? authored : checkpointPaths;
  const unrelated = new Set(filesOutsideTicketScope(declared, checkpointPaths));
  return Array.from(
    new Set([...authored, ...checkpointPaths.filter((file) => !unrelated.has(file))]),
  );
}

export const sharedTaskPaths = Effect.fn("TicketIntegration.sharedTaskPaths")(function* (
  { threads, ticket, projects, lead }: Pick<Checkouts, "threads" | "ticket" | "projects" | "lead">,
  recorded: readonly string[],
) {
  if (ticket.isolation !== "shared" || !ticket.childThreadId) return recorded;
  const cwd = yield* leadCheckout({ projects, lead });
  const own = yield* sharedFiles(threads, ticket.childThreadId, cwd);
  return taskPaths(ticket.scope, recorded, own);
});

/** Restrict the integrated range to actual Git paths, never pathspecs supplied by a worker. */
export const reviewRange = Effect.fn("TicketIntegration.reviewRange")(function* (
  { git, threads, ticket }: Pick<Checkouts, "git" | "threads" | "ticket">,
  cwd: string,
  head: string,
  worktreeHead: string | undefined,
) {
  const base = ticket.reviewBaseSha;
  if (!base || base.length !== head.length || !isCommitId(base) || !isCommitId(head)) {
    return yield* unavailable();
  }
  yield* git
    .execute({
      operation: "ticket.review-base",
      cwd,
      args: ["merge-base", "--is-ancestor", base, head],
    })
    .pipe(Effect.mapError(unavailable));
  if (ticket.isolation === "worktree") {
    if (!worktreeHead || !isCommitId(worktreeHead)) return yield* unavailable();
    return { base, files: yield* changedSince(git, cwd, base, worktreeHead) };
  }
  if (!ticket.childThreadId) return yield* unavailable();
  const changed = yield* changedSince(git, cwd, base, head);
  const own = yield* sharedFiles(threads, ticket.childThreadId, cwd);
  // An unscoped range can include every other worker. Only native edits identify this task there.
  const paths = new Set(ticket.scope?.length ? taskPaths(ticket.scope, changed, own) : own);
  const files = changed.filter((path) => paths.has(path));
  if (changed.length && !files.length) return yield* unavailable();
  return { base, files };
});

const list = (files: readonly string[]) =>
  files.length > 3
    ? `${files.slice(0, 3).join(", ")} and ${files.length - 3} more`
    : files.join(", ");

const check = Effect.fn("TicketIntegration.check")(function* ({
  threads,
  git,
  projects,
  board,
  ticket,
  lead,
  child,
}: Checkouts & {
  readonly board: TicketState;
  readonly child: Pick<OrchestrationV2ThreadShell, "worktreePath" | "id">;
}): Effect.fn.Return<
  { readonly note: string; readonly integration?: TicketIntegration },
  TicketError
> {
  const cwd = yield* leadCheckout({ projects, lead });
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (ticket.isolation === "shared") {
    if (!ticket.scope?.length) return { note: "" };
    const files = yield* sharedFiles(threads, child.id, cwd);
    const outside = filesOutsideTicketScope(ticket.scope, files);
    const leadSha = yield* leadHead(git, cwd);
    const integration: TicketIntegration = {
      checkedAt,
      headSha: leadSha,
      leadSha,
      conflicts: [],
      outsideScope: outside.slice(0, LISTED_FILES),
      overlaps: [],
      ...(outside.length > LISTED_FILES && { omitted: outside.length - LISTED_FILES }),
    };
    return {
      integration,
      note: outside.length ? `Changed outside its scope: ${list(outside)}.` : "",
    };
  }
  const headSha = child.worktreePath ? yield* cleanTicketHead(git, child.worktreePath) : undefined;
  if (!headSha) return { note: "Merge not checked. The worktree has uncommitted changes." };
  const leadSha = yield* cleanTicketHead(git, cwd);
  if (!leadSha)
    return { note: "Merge not checked. Commit or set aside changes in the Lead checkout first." };
  const conflicts = yield* dryRunMerge(git, cwd, leadSha, headSha);
  if (!conflicts) return { note: "Merge not checked. It needs Git 2.38 or newer." };
  const files = yield* changedSince(git, cwd, leadSha, headSha);
  const outside = filesOutsideTicketScope(ticket.scope, files);
  const changed = new Set(files);
  const others = board.tickets.flatMap(({ id, isolation, status, worktree }) =>
    id !== ticket.id &&
    isolation === "worktree" &&
    worktree &&
    status !== "verified" &&
    status !== "cancelled"
      ? [{ id, worktree }]
      : [],
  );
  const overlaps = (yield* Effect.forEach(
    others,
    ({ id, worktree }) =>
      changedSince(git, worktree, leadSha).pipe(
        Effect.map((theirs) => ({
          ticketId: id,
          files: theirs.filter((file) => changed.has(file)),
        })),
        Effect.orElseSucceed(() => ({ ticketId: id, files: [] })),
      ),
    { concurrency: 4 },
  )).filter((overlap) => overlap.files.length > 0);
  const omitted = [conflicts, outside, ...overlaps.map((overlap) => overlap.files)].reduce(
    (total, entries) => total + Math.max(0, entries.length - LISTED_FILES),
    0,
  );
  const integration: TicketIntegration = {
    checkedAt,
    headSha,
    leadSha,
    conflicts: conflicts.slice(0, LISTED_FILES),
    outsideScope: outside.slice(0, LISTED_FILES),
    overlaps: overlaps.map((overlap) => ({
      ...overlap,
      files: overlap.files.slice(0, LISTED_FILES),
    })),
    ...(omitted > 0 && { omitted }),
  };
  const note = [
    conflicts.length
      ? `Merging it now conflicts in ${list(conflicts)}.`
      : "It merges without conflicts.",
    outside.length ? `Changed outside its scope: ${list(outside)}.` : "",
    ...overlaps.map((overlap) => `${overlap.ticketId} also changes ${list(overlap.files)}.`),
  ]
    .filter(Boolean)
    .join(" ");
  return { integration, note };
});

/** Advice for the Lead. A check that cannot run never holds back a submission. */
export const checkSubmission = (input: Parameters<typeof check>[0]) =>
  check(input).pipe(
    Effect.orElseSucceed((): Effect.Success<ReturnType<typeof check>> => ({
      note: "Merge not checked. Git could not read both checkouts.",
    })),
  );

/** Every file the task's finished runs changed, plus what its own worktree holds now. */
export const ticketFiles = Effect.fn("TicketIntegration.files")(function* ({
  threads,
  git,
  projects,
  ticket,
  lead,
}: Checkouts) {
  if (!ticket.childThreadId) return [];
  const { checkpoints } = yield* threads
    .getThreadRecords(ticket.childThreadId, ["checkpoints"])
    .pipe(Effect.mapError(unavailable));
  const recorded = checkpoints
    .filter((checkpoint) => !checkpoint.conversationOnly)
    .flatMap((checkpoint) => checkpoint.files.map((file) => file.path));
  const { worktree } = ticket;
  const live =
    worktree && ticket.status !== "verified"
      ? yield* leadCheckout({ projects, lead }).pipe(
          Effect.flatMap((cwd) => leadHead(git, cwd)),
          Effect.flatMap((leadSha) => changedSince(git, worktree, leadSha)),
          Effect.orElseSucceed((): readonly string[] => []),
        )
      : [];
  return yield* sharedTaskPaths(
    { threads, ticket, projects, lead },
    Array.from(new Set([...recorded, ...live])),
  );
});
