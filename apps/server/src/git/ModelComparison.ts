import {
  ModelComparisonError,
  type ModelComparisonBaseInput,
  type ModelComparisonBase,
  type ModelComparisonReviewInput,
  type ModelComparisonReview,
  type ModelComparisonApplyInput,
  type ModelComparisonApplied,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { checkpointRefForScopeOrdinal } from "../orchestration-v2/CheckpointService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { GitWorkflowService } from "./GitWorkflowService.ts";

export class ModelComparison extends Context.Service<
  ModelComparison,
  {
    readonly base: (
      input: ModelComparisonBaseInput,
    ) => Effect.Effect<ModelComparisonBase, ModelComparisonError>;
    readonly review: (
      input: ModelComparisonReviewInput,
    ) => Effect.Effect<ModelComparisonReview, ModelComparisonError>;
    readonly apply: (
      input: ModelComparisonApplyInput,
    ) => Effect.Effect<ModelComparisonApplied, ModelComparisonError>;
  }
>()("t3/git/ModelComparison") {}

const unavailable = "This result's saved changes are unavailable or do not match its worktree.";
const unsafe = "Git could not check the project. Review the repository and try again.";
const conflict = "Local changes overlap this result. Save them elsewhere and review again.";
const conflictAt = (file: string) =>
  `Local changes overlap this result at ${file}. Save them elsewhere and review again.`;
const unsupported =
  "This result changes binary files, symbolic links or submodules, which cannot be applied here.";
const oid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const records = (value: string) => value.split("\0").filter(Boolean);
const normalize = (value: string) => value.normalize("NFC").toLowerCase();
const encodeReview = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const ancestors = (file: string) =>
  file.split("/").flatMap((_, index, parts) => (index ? [parts.slice(0, index).join("/")] : []));
function overlaps(paths: readonly string[], changes: readonly string[]) {
  const touched = new Set(paths.map(normalize));
  const parents = new Set<string>();
  for (const file of touched) {
    for (let i = file.indexOf("/"); i >= 0; i = file.indexOf("/", i + 1))
      parents.add(file.slice(0, i));
  }
  return changes.some((change) => {
    const file = normalize(change);
    if (parents.has(file) || touched.has(file)) return true;
    for (let i = file.indexOf("/"); i >= 0; i = file.indexOf("/", i + 1)) {
      if (touched.has(file.slice(0, i))) return true;
    }
    return false;
  });
}
/** The lines Git writes above the first hunk, so file contents can never pass for them. */
const header = (diff: string) => diff.split("\n@@ ", 1)[0]!;
const adds = (diff: string) => /^new file mode /m.test(header(diff));
interface FileChange {
  readonly path: string;
  readonly target: string;
  readonly before: Uint8Array | null;
  readonly baseBlob: string | undefined;
  readonly oldMode: number;
  readonly mode: number;
  readonly deleted: boolean;
}
type PreparedChange = FileChange & { readonly after: Uint8Array | null };
const sameBytes = (a: Uint8Array | null, b: Uint8Array | null) =>
  a === null || b === null ? a === b : Buffer.compare(a, b) === 0;
function safePath(value: string) {
  return (
    !/[\\:\x00-\x1f\x7f]/u.test(value) &&
    value
      .split("/")
      .every(
        (part) =>
          part &&
          part !== "." &&
          part !== ".." &&
          !/[. ]$/.test(part) &&
          !/^(?:\.git|git~\d+|con|aux|nul|prn|com\d|lpt\d)(?:\.|$)/i.test(part),
      )
  );
}

const failWith =
  (detail: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapError((cause) =>
        Effect.logDebug("Model comparison step failed", { detail, cause }),
      ),
      Effect.mapError(() => new ModelComparisonError({ detail })),
    );

const make = Effect.gen(function* () {
  const projects = yield* ProjectService;
  const threads = yield* ThreadManagementService;
  const workflow = yield* GitWorkflowService;
  const vcs = yield* VcsProcess.VcsProcess;
  const lock = yield* Semaphore.make(1);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const digest = yield* Digest.Digest;
  const mac = yield* Mac.Mac;
  const key = yield* mac.generateKey(Mac.hmacSha256).pipe(Effect.orDie);
  const checkpointRef = (input: Parameters<typeof checkpointRefForScopeOrdinal>[0]) =>
    checkpointRefForScopeOrdinal(input).pipe(Effect.provideService(Digest.Digest, digest));

  const run = (cwd: string, args: string[], options: Partial<VcsProcess.VcsProcessInput>) =>
    vcs
      .run({
        operation: "ModelComparison.git",
        cwd,
        command: "git",
        args: [
          "--no-optional-locks",
          "--no-replace-objects",
          "--literal-pathspecs",
          ...(platform === "win32" ? ["-c", "core.longpaths=true"] : []),
          ...args,
        ],
        ...options,
      })
      .pipe(failWith(unsafe));
  const git = Effect.fn("ModelComparison.git")(function* (cwd: string, args: string[]) {
    const result = yield* run(cwd, args, { maxOutputBytes: 2_000_000 });
    if (result.stdoutTruncated || result.stdoutInvalidUtf8 || result.stdout.includes("\uFFFD"))
      return yield* new ModelComparisonError({
        detail: "This result is too large or contains text that is not UTF-8.",
      });
    return result.stdout;
  });
  /** The bytes a checkout of the commit would write, with its own line endings and filters. */
  const checkoutBytes = Effect.fn("ModelComparison.checkoutBytes")(function* (
    cwd: string,
    commit: string,
    file: string,
  ) {
    const chunks: Uint8Array[] = [];
    yield* run(cwd, ["cat-file", "--filters", `${commit}:${file}`], {
      env: { GIT_ATTR_SOURCE: commit },
      maxOutputBytes: 1,
      onStdoutChunk: (chunk) => chunks.push(chunk),
    });
    return Buffer.concat(chunks);
  });
  const orNull = <A>(effect: Effect.Effect<A, PlatformError.PlatformError>) =>
    effect.pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
  const canonical = Effect.fn("ModelComparison.canonical")(function* (cwd: string) {
    if (!path.isAbsolute(cwd)) return yield* new ModelComparisonError({ detail: unsafe });
    return yield* fs.realPath(cwd).pipe(failWith(unsafe));
  });
  const checkout = Effect.fn("ModelComparison.checkout")(function* (cwd: string) {
    const root = yield* canonical(cwd);
    const top = yield* git(root, ["rev-parse", "--show-toplevel"]);
    if ((yield* canonical(top.trimEnd())) !== root)
      return yield* new ModelComparisonError({
        detail: "Model comparison needs the project folder to be the top folder of its repository.",
      });
    return root;
  });
  const destinationFor = Effect.fn("ModelComparison.destinationFor")(function* (
    id: ModelComparisonBaseInput["projectId"],
  ) {
    const project = yield* projects.getById(id).pipe(failWith(unsafe));
    if (Option.isNone(project)) return yield* new ModelComparisonError({ detail: unsafe });
    return yield* checkout(project.value.workspaceRoot);
  });
  const resolve = Effect.fn("ModelComparison.resolve")(function* (cwd: string, ref: string) {
    const sha = (yield* git(cwd, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      ref + "^{commit}",
    ])).trim();
    if (!oid.test(sha)) return yield* new ModelComparisonError({ detail: unsafe });
    return sha;
  });
  const base = Effect.fn("ModelComparison.base")(function* (input: ModelComparisonBaseInput) {
    const cwd = yield* destinationFor(input.projectId);
    const branch = input.branch;
    if (branch.startsWith("-") || branch.includes("\0"))
      return yield* new ModelComparisonError({ detail: unsafe });
    yield* git(cwd, ["check-ref-format", "refs/heads/" + branch]);
    if (input.startFromOrigin) {
      const fetched = yield* workflow
        .fetchWorktreeBaseCommit({ cwd, refName: branch })
        .pipe(failWith("Unable to fetch the comparison base."));
      if (fetched) return { commit: yield* resolve(cwd, fetched.commitSha) };
      if (branch.startsWith("refs/remotes/"))
        return yield* new ModelComparisonError({ detail: "The remote branch is unavailable." });
      return {
        commit: yield* resolve(
          cwd,
          branch.startsWith("refs/heads/") ? branch : "refs/heads/" + branch,
        ),
      };
    }
    const ref =
      branch.startsWith("refs/heads/") || branch.startsWith("refs/remotes/")
        ? branch
        : (yield* Effect.isSuccess(
              git(cwd, ["show-ref", "--verify", "--quiet", "refs/heads/" + branch]),
            ))
          ? "refs/heads/" + branch
          : "refs/remotes/" + branch;
    return { commit: yield* resolve(cwd, ref) };
  });

  const inspect = Effect.fn("ModelComparison.inspect")(function* (
    input: ModelComparisonReviewInput,
  ) {
    const { projectId, threadId, runId, baseCommit } = input;
    const destination = yield* destinationFor(projectId);
    const shell = yield* threads.getThreadShell(threadId).pipe(failWith(unavailable));
    if (
      !shell?.worktreePath ||
      shell.projectId !== projectId ||
      shell.archivedAt !== null ||
      shell.deletedAt !== null ||
      !oid.test(baseCommit)
    )
      return yield* new ModelComparisonError({ detail: unavailable });
    const context = yield* threads.getCheckpointContext(threadId).pipe(failWith(unavailable));
    const matchingRuns = context.runs.filter((r) => r.id === runId);
    const run = matchingRuns.length === 1 ? matchingRuns[0] : undefined;
    const matchingCheckpoints = context.checkpoints.filter(
      (c) => c.runId === runId && c.status === "ready" && c.appRunOrdinal === run?.ordinal,
    );
    const checkpoint = matchingCheckpoints.length === 1 ? matchingCheckpoints[0] : undefined;
    const matchingScopes = context.checkpointScopes.filter(
      (s) => s.id === checkpoint?.scopeId && s.kind === "root_run",
    );
    const scope = matchingScopes.length === 1 ? matchingScopes[0] : undefined;
    if (
      run?.status !== "completed" ||
      !checkpoint ||
      !scope ||
      run.ordinal < 1 ||
      checkpoint.ordinalWithinScope !== run.ordinal ||
      checkpoint.ref !== (yield* checkpointRef(checkpoint))
    )
      return yield* new ModelComparisonError({ detail: unavailable });
    const runRecords = yield* threads
      .getThreadRecords(threadId, ["runs"])
      .pipe(failWith(unavailable));
    const contextRunsByOrdinal = new Map(context.runs.map((r) => [r.ordinal, r]));
    const fullRunsById = new Map(runRecords.runs.map((r) => [r.id, r]));
    if (
      runRecords.thread.id !== threadId ||
      runRecords.thread.projectId !== projectId ||
      runRecords.thread.archivedAt !== null ||
      runRecords.thread.deletedAt !== null ||
      contextRunsByOrdinal.size !== context.runs.length ||
      fullRunsById.size !== runRecords.runs.length ||
      new Set(runRecords.runs.map((r) => r.ordinal)).size !== runRecords.runs.length
    )
      return yield* new ModelComparisonError({ detail: unavailable });
    const finalRun = fullRunsById.get(runId);
    if (
      !finalRun ||
      finalRun.threadId !== threadId ||
      finalRun.status !== "completed" ||
      finalRun.ordinal !== run.ordinal ||
      finalRun.checkpointId !== checkpoint.id
    )
      return yield* new ModelComparisonError({ detail: unavailable });
    let contextRunsThroughTarget = 0;
    for (const candidate of context.runs) {
      if (candidate.ordinal <= finalRun.ordinal) contextRunsThroughTarget++;
    }
    let fullRunsThroughTarget = 0;
    for (const candidate of runRecords.runs) {
      if (candidate.ordinal > finalRun.ordinal) continue;
      fullRunsThroughTarget++;
      const summary = contextRunsByOrdinal.get(candidate.ordinal);
      if (!summary || summary.id !== candidate.id || summary.status !== candidate.status)
        return yield* new ModelComparisonError({ detail: unavailable });
    }
    const chain: OrchestrationV2Run[] = [finalRun];
    const seen = new Set<ModelComparisonReviewInput["runId"]>([finalRun.id]);
    let cursor = finalRun;
    while (true) {
      if (
        cursor.restartContinuationOfRunId !== undefined ||
        cursor.usageLimitContinuationOfRunId !== undefined ||
        cursor.freshContext === true
      )
        return yield* new ModelComparisonError({ detail: unavailable });
      if (cursor.manualContinuationOfRunId === undefined) break;
      const previousId = cursor.manualContinuationOfRunId;
      if (seen.has(previousId)) return yield* new ModelComparisonError({ detail: unavailable });
      const previous = fullRunsById.get(previousId);
      if (
        !previous ||
        previous.threadId !== threadId ||
        previous.ordinal >= cursor.ordinal ||
        (previous.status !== "interrupted" && previous.status !== "failed")
      )
        return yield* new ModelComparisonError({ detail: unavailable });
      seen.add(previous.id);
      chain.unshift(previous);
      cursor = previous;
    }
    if (
      chain.length !== finalRun.ordinal ||
      contextRunsThroughTarget !== chain.length ||
      fullRunsThroughTarget !== chain.length ||
      chain.some((entry, index) => entry.ordinal !== index + 1)
    )
      return yield* new ModelComparisonError({ detail: unavailable });
    const failedRuns = chain.slice(0, -1).filter((entry) => entry.status === "failed");
    if (failedRuns.length > 0) {
      const errorRecords = yield* threads
        .getThreadRecords(threadId, ["turnItems"], {
          turnItemRunIds: failedRuns.map((entry) => entry.id),
          turnItemTypes: ["error"],
          turnItemStatuses: ["failed"],
        })
        .pipe(failWith(unavailable));
      if (
        errorRecords.thread.id !== threadId ||
        errorRecords.thread.projectId !== projectId ||
        errorRecords.thread.archivedAt !== null ||
        errorRecords.thread.deletedAt !== null ||
        failedRuns.some(
          (failedRun) =>
            latestRootProviderFailure(failedRun, errorRecords.turnItems)?.class !== "usage_limit",
        )
      )
        return yield* new ModelComparisonError({ detail: unavailable });
    }
    if (
      context.checkpoints.some(
        (candidate) =>
          candidate.runId !== null && seen.has(candidate.runId) && candidate.scopeId !== scope.id,
      )
    )
      return yield* new ModelComparisonError({ detail: unavailable });
    const scopeCheckpointsByOrdinal = new Map<number, (typeof context.checkpoints)[number]>();
    for (const candidate of context.checkpoints) {
      if (candidate.scopeId !== scope.id || candidate.ordinalWithinScope > finalRun.ordinal)
        continue;
      if (
        candidate.ordinalWithinScope < 0 ||
        scopeCheckpointsByOrdinal.has(candidate.ordinalWithinScope)
      )
        return yield* new ModelComparisonError({ detail: unavailable });
      scopeCheckpointsByOrdinal.set(candidate.ordinalWithinScope, candidate);
    }
    const baseline = scopeCheckpointsByOrdinal.get(0);
    if (
      !baseline ||
      baseline.status !== "ready" ||
      baseline.runId !== null ||
      baseline.parentCheckpointId !== null ||
      baseline.appRunOrdinal !== null ||
      baseline.ref !== (yield* checkpointRef(baseline))
    )
      return yield* new ModelComparisonError({ detail: unavailable });
    const verifiedCheckpoints: Array<(typeof context.checkpoints)[number]> = [baseline];
    for (let ordinal = 1; ordinal <= finalRun.ordinal; ordinal++) {
      const owner = chain[ordinal - 1]!;
      const entry = scopeCheckpointsByOrdinal.get(ordinal);
      if (!entry) {
        // Usage-limit stops and uncaptured interruptions may leave earlier intermediate DB rows absent.
        if (ordinal >= finalRun.ordinal - 1 || owner.checkpointId !== null)
          return yield* new ModelComparisonError({ detail: unavailable });
        continue;
      }
      if (entry.status !== "ready" || entry.ref !== (yield* checkpointRef(entry)))
        return yield* new ModelComparisonError({ detail: unavailable });
      if (entry.runId === null) {
        if (
          ordinal === finalRun.ordinal ||
          owner.checkpointId !== null ||
          entry.parentCheckpointId !== null ||
          entry.appRunOrdinal !== null
        )
          return yield* new ModelComparisonError({ detail: unavailable });
      } else {
        const parentCheckpoint = scopeCheckpointsByOrdinal.get(ordinal - 1);
        if (
          entry.runId !== owner.id ||
          owner.checkpointId !== entry.id ||
          entry.appRunOrdinal !== ordinal ||
          !parentCheckpoint ||
          entry.parentCheckpointId !== parentCheckpoint.id
        )
          return yield* new ModelComparisonError({ detail: unavailable });
      }
      verifiedCheckpoints.push(entry);
    }
    const source = yield* checkout(shell.worktreePath).pipe(
      failWith("This result's worktree is gone, so its changes cannot be applied."),
    );
    if (source === destination || source !== (yield* canonical(scope.cwd)))
      return yield* new ModelComparisonError({ detail: unavailable });
    const common = Effect.fn("ModelComparison.common")(function* (root: string) {
      return yield* canonical(
        (yield* git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trimEnd(),
      );
    });
    const repository = yield* common(destination);
    if (repository !== (yield* common(source)))
      return yield* new ModelComparisonError({ detail: unavailable });
    const resolvedCheckpoints: Array<readonly [string, number, string]> = [];
    for (const entry of verifiedCheckpoints) {
      resolvedCheckpoints.push([
        entry.id,
        entry.ordinalWithinScope,
        yield* resolve(destination, entry.ref),
      ]);
    }
    const initial = resolvedCheckpoints[0]![2];
    const snapshot = resolvedCheckpoints.at(-1)![2];
    if ((yield* resolve(destination, initial + "^1")) !== baseCommit)
      return yield* new ModelComparisonError({ detail: unavailable });
    yield* git(destination, [
      "diff",
      "--quiet",
      "--no-ext-diff",
      "--no-textconv",
      baseCommit,
      initial,
    ]).pipe(
      failWith(
        "This result's worktree was changed before the model started, so its changes cannot be told apart.",
      ),
    );
    const fullBranch = (yield* git(destination, ["symbolic-ref", "HEAD"]).pipe(
      failWith("The project is not on a branch. Switch to a branch and review again."),
    )).trim();
    if (!fullBranch.startsWith("refs/heads/"))
      return yield* new ModelComparisonError({ detail: unsafe });
    const branch = fullBranch.slice("refs/heads/".length);
    const head = yield* resolve(destination, "HEAD");
    const diffArgs = [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--no-color",
      "--ignore-submodules=none",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--full-index",
    ];
    const patch = yield* git(destination, [...diffArgs, "--unified=3", baseCommit, snapshot]);
    const stats = records(
      yield* git(destination, [...diffArgs, "--numstat", "-z", baseCommit, snapshot]),
    );
    const chunks = patch ? patch.split(/(?<=\n)(?=diff --git )/) : [];
    const files = stats.map((line, index) => {
      const [added, removed, ...parts] = line.split("\t");
      return {
        path: parts.join("\t"),
        additions: added === "-" ? null : Number(added),
        deletions: removed === "-" ? null : Number(removed),
        diff: chunks[index] ?? "",
      };
    });
    // Git splits a change between a file and a link into two sections for one path.
    if (chunks.length !== files.length)
      return yield* new ModelComparisonError({ detail: unsupported });
    const unsafePath = files.find((file) => !safePath(file.path))?.path;
    if (unsafePath !== undefined)
      return yield* new ModelComparisonError({
        detail: `This result uses a file name that is not safe on every system: ${unsafePath}`,
      });
    if (new Set(files.map((file) => normalize(file.path))).size !== files.length)
      return yield* new ModelComparisonError({
        detail:
          "This result has paths that differ only by letter case, which cannot be applied here.",
      });
    const status = records(
      yield* git(destination, [
        "status",
        "--porcelain=v1",
        "-z",
        "--no-renames",
        "--untracked-files=all",
        "--ignore-submodules=none",
      ]),
    );
    const localChanges = status.map((line) => line.slice(3));
    const paths = files.map((file) => file.path);
    let blocked: string | null = null;
    const changes: FileChange[] = [];
    if (!files.length) blocked = "This result has no changes.";
    else if (head !== baseCommit)
      blocked = `The project is no longer at ${baseCommit.slice(0, 8)}, the commit this comparison started from.`;
    else if (
      files.some(
        (file) =>
          file.additions === null ||
          /^(?:new file mode|deleted file mode|old mode|new mode|index \S+) (?:120000|160000)$/m.test(
            header(file.diff),
          ),
      )
    )
      blocked = unsupported;
    else if (status.some((line) => /^(?:DD|AU|UD|UA|DU|AA|UU)/.test(line)))
      blocked = "Resolve the project's merge conflicts before applying a result.";
    else if (overlaps(paths, localChanges)) blocked = conflict;
    else if (paths.join(" ").length + paths.length * 3 > 24000)
      blocked = "This result changes too many files to apply safely.";
    else {
      // Status omits assume-unchanged and sparse entries. Require ordinary tracked files.
      const tracked = new Set(
        records(yield* git(destination, ["ls-files", "-v", "-z", "--", ...paths])),
      );
      const hidden = files.find((file) => !adds(file.diff) && !tracked.has("H " + file.path));
      if (hidden)
        blocked = `Local changes may overlap this result: Git is set to skip or ignore ${hidden.path} in the project.`;
    }
    if (!blocked) {
      const folders = new Set(paths.flatMap((file) => ancestors(file)));
      const swapped = paths.find((file) => folders.has(file));
      if (swapped !== undefined)
        blocked = `This result turns a file into a folder or a folder into a file at ${swapped}, which cannot be applied here.`;
    }
    if (!blocked) {
      blocked = yield* Effect.gen(function* () {
        for (const file of files) {
          for (const parent of ancestors(file.path)) {
            const current = path.join(destination, parent);
            const stat = yield* orNull(fs.lstat(current));
            if (!stat) break;
            if (stat.type === "SymbolicLink")
              return `${parent} is a link in the project, so this result cannot be written through it.`;
            if (stat.type !== "Directory") return conflictAt(parent);
            if (yield* fs.exists(path.join(current, ".git")))
              return `${parent} is a separate Git repository inside the project, so this result cannot be written there.`;
          }
          const target = path.join(destination, file.path);
          const stat = yield* orNull(fs.lstat(target));
          if (adds(file.diff) ? stat !== null : stat?.type !== "File") return conflictAt(file.path);
          const head = header(file.diff);
          const mode = /^new(?: file)? mode (\d+)$/m.exec(head)?.[1];
          const oldMode = stat ? stat.mode & 0o777 : 0;
          changes.push({
            path: file.path,
            target,
            before: stat && (yield* fs.readFile(target)),
            baseBlob: /^index (\w+)/m.exec(head)?.[1],
            oldMode,
            deleted: /^deleted file mode /m.test(head),
            mode: (mode ? mode === "100755" : oldMode & 0o100) ? 0o777 : 0o666,
          });
        }
        return null;
      }).pipe(failWith(unsafe));
    }
    const existing = changes.filter((change) => change.before);
    if (!blocked && existing.length) {
      // Status trusts sizes and times, so prove each file still holds the base before replacing it.
      const hashes = (yield* git(destination, [
        "hash-object",
        "--",
        ...existing.map((change) => change.path),
      ])).split("\n");
      for (const [index, change] of existing.entries()) {
        if (
          hashes[index] !== change.baseBlob &&
          !sameBytes(change.before, yield* checkoutBytes(destination, baseCommit, change.path))
        ) {
          blocked = conflictAt(change.path);
          break;
        }
      }
    }
    const payload = encodeReview([
      projectId,
      threadId,
      runId,
      baseCommit,
      repository,
      source,
      checkpoint.id,
      initial,
      snapshot,
      chain.map((entry) => entry.id),
      resolvedCheckpoints,
      destination,
      head,
      branch,
      status,
      patch,
      blocked,
    ]);
    const token = Hex.encode(
      yield* mac.sign(key, new TextEncoder().encode(payload)).pipe(Effect.orDie),
    );
    return {
      review: { branch, head, destination, files, localChanges, token, blocked },
      snapshot,
      changes,
    };
  });
  const restore = Effect.fn("ModelComparison.restore")(function* (change: FileChange) {
    if (sameBytes(yield* orNull(fs.readFile(change.target)), change.before)) return;
    if (change.before) yield* fs.writeFile(change.target, change.before, { mode: change.oldMode });
    else yield* fs.remove(change.target);
  });
  const removeEmptyFolders = Effect.fn("ModelComparison.removeEmptyFolders")(function* (
    destination: string,
    file: string,
  ) {
    for (const parent of ancestors(file).toReversed()) {
      const folder = path.join(destination, parent);
      if ((yield* fs.readDirectory(folder)).length > 0) return;
      yield* fs.remove(folder, { recursive: true });
    }
  });
  // `git apply` deletes every changed file before writing any, so one locked file loses the others.
  const replace = Effect.fn("ModelComparison.replace")(function* (
    destination: string,
    changes: readonly PreparedChange[],
  ) {
    const started: PreparedChange[] = [];
    for (const change of changes) {
      const written = yield* Effect.gen(function* () {
        if (!sameBytes(yield* orNull(fs.readFile(change.target)), change.before)) return false;
        started.push(change);
        if (change.before) yield* fs.remove(change.target);
        if (change.after) {
          yield* fs.makeDirectory(path.dirname(change.target), { recursive: true });
          yield* fs.writeFile(change.target, change.after, { flag: "wx", mode: change.mode });
        }
        return true;
      }).pipe(Effect.orElseSucceed(() => false));
      if (written) continue;
      const stuck: string[] = [];
      for (const undo of started.toReversed()) {
        if (!(yield* Effect.isSuccess(restore(undo)))) stuck.push(undo.path);
        else if (!undo.before)
          yield* removeEmptyFolders(destination, undo.path).pipe(Effect.ignore);
      }
      return yield* new ModelComparisonError({
        detail: stuck.length
          ? `Could not replace ${change.path}, and these files could not be put back: ${stuck.join(", ")}. Restore them with Git before trying again.`
          : `Could not replace ${change.path}. It was edited or is open in another program. Your files are unchanged.`,
      });
    }
    for (const change of changes)
      if (!change.after) yield* removeEmptyFolders(destination, change.path).pipe(Effect.ignore);
  }, Effect.uninterruptible);
  const review = Effect.fn("ModelComparison.review")(function* (input: ModelComparisonReviewInput) {
    return (yield* inspect(input)).review;
  });
  const apply = Effect.fn("ModelComparison.apply")(function* (input: ModelComparisonApplyInput) {
    const { review: result, snapshot, changes } = yield* inspect(input);
    if (result.blocked) return yield* new ModelComparisonError({ detail: result.blocked });
    if (result.token !== input.token)
      return yield* new ModelComparisonError({
        detail: "The review has changed. Review this result again.",
      });
    const ready = yield* Effect.forEach(
      changes,
      Effect.fnUntraced(function* (change) {
        if (change.deleted) return { ...change, after: null };
        const after = yield* checkoutBytes(result.destination, snapshot, change.path).pipe(
          failWith(`Git could not prepare ${change.path}. Your files are unchanged.`),
        );
        return { ...change, after };
      }),
      { concurrency: 4 },
    );
    yield* replace(result.destination, ready);
    return {
      branch: result.branch,
      head: result.head,
      files: result.files.map((file) => file.path),
    };
  }, lock.withPermits(1));
  return ModelComparison.of({ base, review, apply });
});
export const ModelComparisonLive = Layer.effect(ModelComparison, make).pipe(
  Layer.provide(VcsProcess.layer),
);
