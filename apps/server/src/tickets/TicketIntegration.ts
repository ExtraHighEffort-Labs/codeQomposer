import {
  filesOutsideTicketScope,
  isPassingTicketCheck,
  type OrchestrationV2ThreadShell,
  TicketError,
  type TicketIntegration,
  type TicketRecord,
  type TicketState,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { identity } from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import type { Caller } from "../mcp/threadAccess.ts";
import type { ProjectService } from "../project/ProjectService.ts";
import { type GitVcsDriver, RepositoryHooks } from "../vcs/GitVcsDriver.ts";
import { ticketCheckCommand } from "./TicketCheckCommand.ts";
import { cleanTicketHead, ticketChecks } from "./TicketCommandCapture.ts";

const LISTED_FILES = 50;
const LISTED_CHECKS = 10;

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

/** The latest result of each recognized check the server saw run on exactly this commit. */
const workerChecks = Effect.fn("TicketIntegration.workerChecks")(function* (
  threads: Caller["threads"],
  childId: OrchestrationV2ThreadShell["id"],
  root: string,
  headSha: string,
) {
  const { turnItems } = yield* threads
    .getThreadRecords(childId, ["turnItems"], { turnItemTypes: ["command_execution"] })
    .pipe(Effect.mapError(unavailable));
  // Any time will do, because a commit never changes and workers check before they submit.
  const latest = new Map(
    ticketChecks(turnItems, childId, headSha, "1970-01-01T00:00:00.000Z").flatMap((result) => {
      const command = ticketCheckCommand(root, result.command);
      return command === null ? [] : [[command, isPassingTicketCheck(result)] as const];
    }),
  );
  return Array.from(latest, ([command, passed]) => ({ command: command.slice(0, 200), passed }))
    .toSorted((a, b) => Number(a.passed) - Number(b.passed))
    .slice(0, LISTED_CHECKS);
});

const check = Effect.fn("TicketIntegration.check")(function* ({
  threads,
  git,
  projects,
  board,
  ticket,
  lead,
  child,
  strict = false,
}: Checkouts & {
  readonly board: TicketState;
  /** Fail on an unreadable sibling worktree. Advice skips it, but a merge has to know. */
  readonly strict?: boolean;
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
        strict
          ? Effect.mapError(() =>
              refuse(
                `Could not read the worktree of ${id}, so its files can't be compared. Nothing was merged. Restore that worktree or settle ${id} first.`,
              ),
            )
          : Effect.orElseSucceed(() => ({ ticketId: id, files: [] })),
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
    // Unread evidence counts as none here, so it can only hold a merge back.
    checks: yield* workerChecks(threads, child.id, child.worktreePath ?? cwd, headSha).pipe(
      strict ? identity : Effect.orElseSucceed(() => []),
    ),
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

const refuse = (message: string) => new TicketError({ message });
const manual = "Nothing was merged. Ask the Lead to integrate this task by hand.";

const gitExit = Effect.fn("TicketIntegration.gitExit")(function* (
  git: Checkouts["git"],
  cwd: string,
  operation: string,
  ...args: readonly string[]
) {
  return yield* git
    .execute({ operation: `ticket.${operation}`, cwd, args, allowNonZeroExit: true })
    .pipe(Effect.mapError(unavailable));
});

const contains = Effect.fn("TicketIntegration.contains")(function* (
  git: Checkouts["git"],
  cwd: string,
  commit: string,
) {
  const { exitCode } = yield* gitExit(
    git,
    cwd,
    "merged",
    "merge-base",
    "--is-ancestor",
    commit,
    "HEAD",
  );
  if (exitCode !== 0 && exitCode !== 1) return yield* unavailable();
  return exitCode === 0;
});

/**
 * Two worktrees of one repository, compared by their real folders, because Windows can spell one
 * folder with another case, separator, drive or junction. Git inside a folder that lost its `.git`
 * file answers for the repository around it, and a copied folder answers for the original.
 */
const assertSeparateWorktrees = Effect.fn("TicketIntegration.assertSeparateWorktrees")(function* (
  git: Checkouts["git"],
  leadCwd: string,
  childCwd: string,
  otherWorktrees: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const canonical = (target: string) =>
    fs
      .realPath(target)
      .pipe(Effect.map(normalizeProjectPathForComparison), Effect.mapError(unavailable));
  const locate = Effect.fn("TicketIntegration.locate")(function* (cwd: string) {
    const { exitCode, stdout } = yield* gitExit(
      git,
      cwd,
      "worktree-identity",
      "rev-parse",
      "--path-format=absolute",
      "--git-dir",
      "--git-common-dir",
      "--show-toplevel",
    );
    const [own, common, top] = stdout.split(/\r?\n/u);
    if (exitCode !== 0 || !own || !common || !top) return yield* unavailable();
    return {
      gitDir: own,
      own: yield* canonical(own),
      common: yield* canonical(common),
      top: yield* canonical(top),
    };
  });
  const main = yield* locate(leadCwd);
  const worktree = yield* locate(childCwd);
  const folder = yield* canonical(childCwd);
  // Git's record of which folder owns this worktree. The main checkout has none.
  const owner =
    worktree.own === worktree.common
      ? undefined
      : yield* fs.readFileString(path.join(worktree.gitDir, "gitdir")).pipe(
          Effect.flatMap((file) => canonical(path.resolve(worktree.gitDir, file.trim(), ".."))),
          Effect.orElseSucceed(() => undefined),
        );
  // A sibling's folder may be gone already. One that cannot be resolved cannot be this folder.
  const others = yield* Effect.forEach(otherWorktrees, (other) =>
    canonical(other).pipe(Effect.orElseSucceed(() => undefined)),
  );
  if (
    main.common !== worktree.common ||
    main.own === worktree.own ||
    worktree.top !== folder ||
    owner !== folder ||
    others.includes(folder)
  ) {
    return yield* refuse(
      `This task's folder is not a separate worktree of the Lead's repository. ${manual}`,
    );
  }
});

const MERGE_HOOKS = [
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-merge",
  "reference-transaction",
];

/** Signing, merge hooks and per-branch merge options are the repository's own rules, so a merge that needs them stays manual. */
const assertPlainMerge = Effect.fn("TicketIntegration.assertPlainMerge")(function* (
  git: Checkouts["git"],
  cwd: string,
  branch: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const options = yield* gitExit(
    git,
    cwd,
    "merge-options",
    "config",
    "--get-all",
    `branch.${branch}.mergeOptions`,
  );
  // Git exits 1 when the option isn't set.
  if (options.exitCode !== 1) {
    return yield* refuse(`This branch has its own Git merge options. ${manual}`);
  }
  const signing = yield* gitExit(
    git,
    cwd,
    "merge-signing",
    "config",
    "--type=bool",
    "--get",
    "commit.gpgsign",
  );
  if (signing.exitCode !== 1 && signing.stdout.trim() !== "false") {
    return yield* refuse(`This repository signs its commits. ${manual}`);
  }
  const located = yield* gitExit(git, cwd, "merge-hooks", "rev-parse", "--git-path", "hooks");
  if (located.exitCode !== 0 || !located.stdout.trim()) return yield* unavailable();
  let hooks = path.resolve(cwd, located.stdout.trim());
  const exists = (file: string) => fs.exists(file).pipe(Effect.mapError(unavailable));
  // Husky and Vite+ install a stub for every hook in `_`. The real scripts sit one folder up.
  if (path.basename(hooks) === "_" && (yield* exists(path.join(hooks, "h")))) {
    hooks = path.dirname(hooks);
  }
  const files = yield* Effect.filter(MERGE_HOOKS, (name) => exists(path.join(hooks, name)));
  const configured = yield* gitExit(
    git,
    cwd,
    "merge-hook-config",
    "config",
    "--null",
    "--get-regexp",
    "^hook\\..+\\.event$",
  );
  if (configured.exitCode !== 0 && configured.exitCode !== 1) return yield* unavailable();
  const events = names(configured.stdout).map((entry) => entry.split("\n")[1] ?? "");
  const found = files[0] ?? MERGE_HOOKS.find((name) => events.includes(name));
  if (found) return yield* refuse(`This repository has a ${found} hook. ${manual}`);
});

/**
 * Merges one submitted worktree into the Lead's branch. The merge commit is built from the pinned
 * commits without a checkout, then only a fast-forward moves the branch, so Git itself refuses if
 * the branch gained commits or a file would be overwritten. Git can't pin which branch is checked
 * out, so that is read again afterwards. Nothing is stashed, reset, aborted or retried.
 */
export const integrateWorktree = Effect.fn("TicketIntegration.integrate")(function* (
  input: Omit<Parameters<typeof check>[0], "strict"> & {
    readonly headSha: string;
    readonly leadSha: string;
    /** Refuses while any agent works in the Lead checkout. */
    readonly assertIdle: (cwd: string) => Effect.Effect<void, TicketError>;
  },
): Effect.fn.Return<
  {
    readonly integration: TicketIntegration;
    /** Why nothing was merged. The refreshed check is still worth showing. */
    readonly refusal?: string;
  },
  TicketError,
  FileSystem.FileSystem | Path.Path
> {
  const { git, projects, ticket, lead, child, headSha, leadSha, assertIdle } = input;
  const saved = ticket.integration;
  if (
    ticket.isolation !== "worktree" ||
    !child.worktreePath ||
    child.worktreePath !== ticket.worktree ||
    !isCommitId(headSha) ||
    !isCommitId(leadSha) ||
    saved?.headSha !== headSha ||
    // A failed check on a resubmission leaves the older result behind.
    Date.parse(saved.checkedAt) < Date.parse(ticket.submittedAt ?? "")
  ) {
    return yield* refuse(`This task has no merge check for its latest submission. ${manual}`);
  }
  const childCwd = child.worktreePath;
  const cwd = yield* leadCheckout({ projects, lead });
  yield* assertSeparateWorktrees(
    git,
    cwd,
    childCwd,
    input.board.tickets.flatMap(({ id, isolation, worktree }) =>
      id !== ticket.id && isolation === "worktree" && worktree ? [worktree] : [],
    ),
  );
  yield* assertIdle(cwd);
  yield* assertIdle(childCwd);
  const branch = gitExit(git, cwd, "lead-branch", "symbolic-ref", "--quiet", "HEAD").pipe(
    Effect.map(({ stdout }) => stdout.trim()),
  );
  const target = yield* branch;
  if (!target) return yield* refuse(`The Lead checkout is not on a branch. ${manual}`);
  const { integration, note } = yield* check({ ...input, strict: true });
  if (!integration) return yield* refuse(note);
  if (integration.headSha !== headSha) {
    return yield* refuse(
      "The worktree changed after this task was submitted. Nothing was merged. Ask for a fresh submission.",
    );
  }
  if (yield* contains(git, cwd, headSha)) {
    // A worker that never committed is still on a commit the Lead always had.
    const { reviewBaseSha } = ticket;
    if (reviewBaseSha) {
      const { exitCode } = yield* gitExit(
        git,
        cwd,
        "own-commits",
        "merge-base",
        "--is-ancestor",
        headSha,
        reviewBaseSha,
      );
      if (exitCode === 0) {
        return yield* refuse("This task has no commits of its own, so there is nothing to merge.");
      }
      if (exitCode !== 1) return yield* unavailable();
    }
    return { integration: { ...integration, mergedSha: integration.leadSha } };
  }
  if (integration.leadSha !== leadSha) {
    return {
      integration,
      refusal:
        "The Lead's branch moved since this check. Nothing was merged. The check is up to date now, so review it and merge again.",
    };
  }
  if (
    integration.conflicts.length ||
    integration.outsideScope.length ||
    integration.overlaps.length
  ) {
    return { integration, refusal: `${note} ${manual}` };
  }
  const failed = integration.checks?.find(({ passed }) => !passed);
  if (failed || !integration.checks?.length) {
    return {
      integration,
      refusal: failed
        ? `${failed.command} failed on this commit. Nothing was merged. Ask the worker to fix it or run it again, then submit again.`
        : "The server saw no test, lint or type check run on this commit. Nothing was merged. Ask the worker to commit, run its checks on that commit and submit again.",
    };
  }
  yield* assertPlainMerge(git, cwd, target.replace(/^refs\/heads\//u, ""));
  const merged = yield* gitExit(
    git,
    cwd,
    "merge-tree",
    "merge-tree",
    "--write-tree",
    leadSha,
    headSha,
  );
  const tree = merged.stdout.trim();
  if (merged.exitCode !== 0 || !isCommitId(tree)) return yield* refuse(manual);
  const written = yield* gitExit(
    git,
    cwd,
    "merge-commit",
    "commit-tree",
    tree,
    "-p",
    leadSha,
    "-p",
    headSha,
    "-m",
    `Merge ${ticket.id}: ${ticket.title.replaceAll(/\s+/gu, " ")}`,
  );
  const commit = written.stdout.trim();
  if (written.exitCode !== 0 || !isCommitId(commit)) {
    return yield* refuse(
      `Git could not create the merge commit. Check your Git name and email. ${manual}`,
    );
  }
  yield* assertIdle(cwd);
  yield* assertIdle(childCwd);
  if (
    (yield* branch) !== target ||
    (yield* cleanTicketHead(git, childCwd)) !== headSha ||
    (yield* cleanTicketHead(git, cwd)) !== leadSha
  ) {
    return yield* refuse(
      "A checkout changed during the merge check. Nothing was merged. Try again.",
    );
  }
  // Stopping Git partway through a checkout would leave it half written.
  yield* git
    .execute({
      operation: "ticket.integrate",
      cwd,
      args: [
        "-c",
        "submodule.recurse=false",
        "merge",
        "--ff-only",
        "--no-squash",
        "--no-autostash",
        "--no-overwrite-ignore",
        "--no-stat",
        commit,
      ],
      allowNonZeroExit: true,
      timeoutMs: null,
    })
    .pipe(Effect.provideService(RepositoryHooks, { _tag: "none" }), Effect.ignore);
  // The branch itself says whether it worked, whatever Git reported.
  if (!(yield* contains(git, cwd, commit))) {
    return yield* refuse(
      (yield* cleanTicketHead(git, cwd)) === leadSha
        ? `Git refused to update the Lead checkout. ${manual}`
        : "The Lead checkout changed while merging. Nothing was retried or undone. Review it before continuing.",
    );
  }
  if ((yield* branch) !== target) {
    return yield* refuse(
      `Someone switched the Lead checkout to another branch during the merge. Nothing was undone. Check which branch has ${commit.slice(0, 7)} before continuing.`,
    );
  }
  return { integration: { ...integration, leadSha: commit, mergedSha: commit } };
}, Effect.uninterruptible);
