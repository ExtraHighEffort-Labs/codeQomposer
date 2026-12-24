import { WorkspaceIdentity, type CompletionCheckReasonCode } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { AttemptHooks } from "./AttemptHooks.ts";
import { changesFor, saveEvidence, segment } from "./SnapshotChanges.ts";
import type { ProcessRunner } from "../processRunner.ts";
import {
  diffSnapshots,
  snapshotWorkspace,
  SnapshotManifest,
  type Snapshot,
} from "./WorkspaceSnapshot.ts";

/**
 * What a check's result applies to: a Git checkpoint ref when Git can serve, else a content snapshot
 * kept under the server's state directory, never inside the workspace.
 */
export type SnapshotHost = {
  fs: FileSystem.FileSystem;
  path: Path.Path;
  /** Where snapshot manifests are kept. Without it a snapshot still compares, but keeps no detail. */
  identityDir?: string | undefined;
};
export type IdentityHost = SnapshotHost & { run: ProcessRunner["Service"]["run"] };
const encodeIdentity = Schema.encodeEffect(Schema.fromJsonString(WorkspaceIdentity));
const encodeManifest = Schema.encodeEffect(SnapshotManifest);

export type Established =
  | { kind: "git"; ref: string }
  | { kind: "snapshot"; identity: WorkspaceIdentity; cwd: string; manifest: string | null }
  | { kind: "none"; code: CompletionCheckReasonCode; detail: string };

export type Compared = {
  matches: boolean;
  tree: string | null;
  state: string;
  identity: WorkspaceIdentity | null;
  /** Why it does not match, when the cause is known. */
  code?: CompletionCheckReasonCode;
  /** What differs, in words a person can act on. */
  detail?: string;
};

const initialize = (sql: SqlClient.SqlClient) =>
  sql`CREATE TABLE IF NOT EXISTS harness_workspace_identity (
    thread_id TEXT NOT NULL, checkpoint_id TEXT NOT NULL, cwd TEXT NOT NULL, state TEXT NOT NULL,
    identity TEXT, code TEXT, detail TEXT, captured_at TEXT NOT NULL,
    PRIMARY KEY(thread_id, checkpoint_id))`.pipe(
    Effect.andThen(
      sql`CREATE TABLE IF NOT EXISTS harness_workspace_changes (
    thread_id TEXT NOT NULL, run_id TEXT NOT NULL, state TEXT NOT NULL, detail TEXT,
    files INTEGER, truncated INTEGER, captured_at TEXT NOT NULL, PRIMARY KEY(thread_id, run_id))`,
    ),
  );

const manifestFile = (host: SnapshotHost, threadId: string, checkpointId: string) =>
  host.identityDir
    ? host.path.join(host.identityDir, segment(threadId), segment(checkpointId) + ".json")
    : null;

/** Names the files that differ. `partial` when the list was cut short, so there may be more. */
const changedFiles = (sample: readonly string[], count: number, partial = false) =>
  `${count}${partial ? " or more files" : count === 1 ? " file" : " files"} changed since this attempt: ${sample.slice(0, 5).join(", ")}${partial || count > 5 ? ", …" : ""}.`;

const NAMES_MAX_BYTES = 16 * 1024;

/** Compare the live worktree with the recorded tree using a private index. */
const compareGit = Effect.fn("WorkspaceIdentity.compareGit")(function* (
  runner: IdentityHost,
  cwd: string,
  ref: string,
) {
  if (!ref.startsWith("refs/t3/"))
    return {
      tree: null,
      state: "Recorded checkpoint reference unavailable.",
      matches: false,
      identity: null,
    } satisfies Compared;
  return yield* Effect.gen(function* () {
    const dir = yield* runner.fs.makeTempDirectoryScoped({ prefix: "mh-check-index-" });
    const git = (args: string[], maxOutputBytes = 512) =>
      runner.run({
        command: "git",
        args: ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + dir, ...args],
        cwd,
        env: { GIT_INDEX_FILE: runner.path.join(dir, "index"), GIT_OPTIONAL_LOCKS: "0" },
        maxOutputBytes,
        outputMode: "truncate",
      });
    const root = yield* git(["rev-parse", "--show-toplevel"]);
    if (root.code !== 0 || runner.path.resolve(root.stdout.trim()) !== runner.path.resolve(cwd))
      return {
        tree: null,
        state: "The approved directory is not the checkpoint repository root.",
        matches: false,
        identity: null,
        code: "directory_differs" as const,
      } satisfies Compared;
    // T3 captures HEAD as the checkpoint commit's first parent, or no parent before the repository's
    // first commit. A different commit with identical files can change build/version scripts.
    const target = yield* git([
      "show",
      "--no-patch",
      "--no-show-signature",
      "--format=%H%n%T%n%P",
      ref,
      "--",
    ]);
    const [commit, tree = "", parents = ""] = target.stdout.trim().split(/\r?\n/);
    const [capturedHead = ""] = parents.split(" ");
    if (target.code !== 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree))
      return {
        tree: null,
        state: "Checkpoint tree unavailable.",
        matches: false,
        identity: null,
      } satisfies Compared;
    const identity = { kind: "git" as const, id: tree };
    const index = yield* git(["read-tree", tree]);
    if (index.code !== 0)
      return {
        tree,
        state: "Could not compare the checkpoint.",
        matches: false,
        identity,
      } satisfies Compared;
    const diff = yield* git(
      [
        "diff",
        "--exit-code",
        "--name-only",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=none",
        tree,
        "--",
      ],
      NAMES_MAX_BYTES,
    );
    const extras = yield* git(
      ["ls-files", "--others", "--exclude-standard", "-z"],
      NAMES_MAX_BYTES,
    );
    const head = yield* git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    const branch = yield* git(["symbolic-ref", "-q", "HEAD"]);
    const currentHead = head.stdout.trim();
    // Before the first commit HEAD names a branch that does not exist yet: exit 1, and no commit.
    const unborn = head.code === 1 && !currentHead && branch.code === 0;
    const compared =
      (diff.code === 0 || diff.code === 1) &&
      extras.code === 0 &&
      (head.code === 0 || unborn) &&
      (branch.code === 0 || branch.code === 1);
    const changed = [diff, extras]
      .flatMap((listed) => listed.stdout.split("\0").slice(0, -1))
      .toSorted();
    const matches = compared && diff.code === 0 && !extras.stdout && currentHead === capturedHead;
    const state = `${currentHead || "no commits"} · ${branch.stdout.trim() || "detached"} · checkpoint ${commit}`;
    if (matches) return { tree, matches, identity, state: "Matched · " + state } satisfies Compared;
    const named = (sha: string) => sha.slice(0, 10) || "none";
    const moved = `${named(capturedHead)} → ${named(currentHead)}.`;
    return {
      tree,
      matches,
      identity,
      state: (compared ? "Changed · " : "Could not compare · ") + state,
      code: "workspace_changed" as const,
      detail: !compared
        ? "Git could not compare the files."
        : !changed.length
          ? "No file changed since this attempt, but the current commit did: " + moved
          : changedFiles(changed, changed.length, diff.stdoutTruncated || extras.stdoutTruncated) +
            (currentHead === capturedHead ? "" : " The current commit changed too: " + moved),
    } satisfies Compared;
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(
      () =>
        ({
          tree: null,
          state: "Could not verify workspace identity.",
          matches: false,
          identity: null,
        }) satisfies Compared,
    ),
  );
});

const identityOf = (snapshot: Extract<Snapshot, { state: "ready" }>): WorkspaceIdentity => ({
  kind: "snapshot",
  id: snapshot.id,
  rules: snapshot.rules,
  files: snapshot.entries.length,
});
const describe = (matches: boolean, identity: WorkspaceIdentity) =>
  (matches ? "Matched" : "Changed") +
  ` · snapshot ${identity.id.slice(0, 12)} · ${identity.files ?? 0} files · ignore rules ${identity.rules?.source ?? "default"}`;
const UNAVAILABLE: Record<"too_large" | "unreadable", CompletionCheckReasonCode> = {
  too_large: "identity_unavailable",
  unreadable: "identity_unavailable",
};

/** Read the folder now and compare it with the recorded identity. */
const compareSnapshot = Effect.fn("WorkspaceIdentity.compareSnapshot")(function* (
  host: SnapshotHost,
  cwd: string,
  expected: WorkspaceIdentity,
  manifest: string | null,
) {
  const now = yield* snapshotWorkspace(cwd);
  if (now.state === "unavailable")
    return {
      tree: null,
      matches: false,
      identity: null,
      state: "The workspace could not be read: " + now.detail,
      code: UNAVAILABLE[now.code],
    } satisfies Compared;
  const identity = identityOf(now);
  const matches = now.id === expected.id;
  if (matches)
    return { tree: now.id, matches, identity, state: describe(true, identity) } satisfies Compared;
  const stored = manifest
    ? yield* host.fs.readFileString(manifest).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(SnapshotManifest)),
        Effect.orElseSucceed(() => null),
      )
    : null;
  const diff = stored ? diffSnapshots(stored.entries, now.entries) : null;
  return {
    tree: now.id,
    matches,
    identity,
    code: "workspace_changed" as const,
    state:
      describe(false, identity) +
      (diff
        ? ` · ${diff.count} changed: ${diff.sample.join(", ")}${diff.count > 5 ? ", …" : ""}`
        : ""),
    detail: diff ? changedFiles(diff.sample, diff.count) : "Some files changed since this attempt.",
  } satisfies Compared;
});

export const compare = Effect.fn("WorkspaceIdentity.compare")(function* (
  host: IdentityHost,
  cwd: string,
  established: Extract<Established, { kind: "git" | "snapshot" }>,
) {
  return established.kind === "git"
    ? yield* compareGit(host, cwd, established.ref)
    : yield* compareSnapshot(host, cwd, established.identity, established.manifest);
});

/** The planned-task approval a run was started for, and whether its task has checks. */
const approvalOf = Effect.fn("WorkspaceIdentity.approvalOf")(function* (
  sql: SqlClient.SqlClient,
  threadId: string,
  approvalId: string,
) {
  const [tables] = yield* sql<{
    count: number;
  }>`SELECT count(*) AS count FROM sqlite_master WHERE type='table' AND name IN ('harness_task_approvals','harness_plan_revisions')`;
  if (tables?.count !== 2) return null;
  const [row] = yield* sql<{
    checks: number;
  }>`SELECT coalesce(max(json_array_length(t.value,'$.checks')),0) AS checks FROM harness_task_approvals a JOIN harness_plan_revisions p ON p.thread_id=a.thread_id AND p.revision=a.revision,json_each(p.tasks) t
    WHERE a.id=${approvalId} AND a.thread_id=${threadId} AND json_extract(t.value,'$.id')=a.task_id`;
  return row ? { hasChecks: row.checks > 0 } : null;
});

export interface CaptureShape {
  /**
   * The folder as the run starts, kept for change evidence when Git will not be able to show what
   * the run changed. Finishes before the provider turn starts.
   */
  readonly started: (input: {
    threadId: string;
    runId: string;
    approvalId: string;
    cwd: string;
  }) => Effect.Effect<void>;
  /** The patch between a run's two snapshots, or why there is none. */
  readonly readChanges: (input: {
    threadId: string;
    runId: string;
  }) => Effect.Effect<{ readonly patch: string } | null>;
  /**
   * Records the workspace a finished attempt left behind, when its task has checks and Git cannot
   * serve as the identity. Never fails the checkpoint: an unrecorded workspace is a reason, later.
   */
  readonly capture: (input: {
    threadId: string;
    checkpointId: string;
    runId: string;
    approvalId: string;
    cwd: string;
    checkpointReady: boolean;
  }) => Effect.Effect<void>;
}
export class Capture extends Context.Service<Capture, CaptureShape>()(
  "t3/orchestration-v2/WorkspaceIdentity/Capture",
) {}

export const captureLayer: Layer.Layer<
  Capture,
  never,
  SqlClient.SqlClient | FileSystem.FileSystem | Path.Path
> = Layer.effect(
  Capture,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    const identityDir = Option.isSome(config)
      ? path.join(config.value.stateDir, "workspace-identity")
      : undefined;
    const host = { fs, path, identityDir };
    const gitServes = (cwd: string) =>
      fs.exists(path.join(cwd, ".git")).pipe(Effect.orElseSucceed(() => false));
    const started = Effect.fn("WorkspaceIdentity.started")(
      function* (input: Parameters<CaptureShape["started"]>[0]) {
        // A Git attempt is shown by its checkpoints, and is never delayed by this.
        if (!(yield* approvalOf(sql, input.threadId, input.approvalId))) return;
        if (yield* gitServes(input.cwd)) return;
        yield* saveEvidence(host, {
          threadId: input.threadId,
          runId: input.runId,
          which: "before",
          snapshot: yield* snapshotWorkspace(input.cwd, undefined, { contents: true }),
        });
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("workspace snapshot at run start failed", { cause: String(cause) }),
      ),
    );
    const capture = Effect.fn("WorkspaceIdentity.capture")(
      function* (input: Parameters<CaptureShape["capture"]>[0]) {
        const approval = yield* approvalOf(sql, input.threadId, input.approvalId);
        if (!approval) return;
        // A repository root with a ready checkpoint is Git's to identify and to show.
        if (input.checkpointReady && (yield* gitServes(input.cwd))) return;
        yield* initialize(sql);
        const snapshot = yield* snapshotWorkspace(input.cwd, undefined, { contents: true });
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* saveEvidence(host, {
          threadId: input.threadId,
          runId: input.runId,
          which: "after",
          snapshot,
        });
        const changes = yield* changesFor(host, input.threadId, input.runId);
        yield* sql`INSERT OR REPLACE INTO harness_workspace_changes VALUES (${input.threadId},${input.runId},${changes.kind},${changes.kind === "available" ? null : changes.detail},${changes.kind === "available" ? changes.files : null},${changes.kind === "available" && changes.truncated ? 1 : 0},${now})`;
        if (!approval.hasChecks) return;
        if (snapshot.state === "ready") {
          const file = manifestFile(host, input.threadId, input.checkpointId);
          if (file) {
            yield* fs.makeDirectory(path.dirname(file), { recursive: true });
            yield* encodeManifest({
              id: snapshot.id,
              entries: snapshot.entries,
            }).pipe(
              Effect.flatMap((text) => fs.writeFileString(file, text)),
              Effect.ignore,
            );
          }
        }
        const identity =
          snapshot.state === "ready" ? yield* encodeIdentity(identityOf(snapshot)) : null;
        yield* sql`INSERT OR REPLACE INTO harness_workspace_identity VALUES (${input.threadId},${input.checkpointId},${input.cwd},${snapshot.state},${identity},${snapshot.state === "ready" ? null : snapshot.code},${snapshot.state === "ready" ? null : snapshot.detail},${now})`;
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("workspace identity capture failed", { cause: String(cause) }),
      ),
    );
    const readChanges = Effect.fn("WorkspaceIdentity.readChanges")(function* (
      input: Parameters<CaptureShape["readChanges"]>[0],
    ) {
      const changes = yield* changesFor(host, input.threadId, input.runId);
      return changes.kind === "available" ? { patch: changes.patch } : null;
    });
    const hooks = yield* AttemptHooks;
    yield* hooks.starting.subscribe((event) => started(event).pipe(Effect.ignoreCause));
    return Capture.of({ capture, started, readChanges });
  }),
);
