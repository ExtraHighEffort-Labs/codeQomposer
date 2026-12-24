import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  RunId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  type Project,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import { checkpointRefForScopeOrdinal } from "../orchestration-v2/CheckpointService.ts";
import type {
  ProjectionCheckpointContext,
  ProjectionRecords,
} from "../orchestration-v2/ProjectionStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { GitWorkflowService } from "./GitWorkflowService.ts";
import { ModelComparison, ModelComparisonLive } from "./ModelComparison.ts";

const fixtureWith = Effect.fn("fixtureWith")(function* (
  baseFiles: Record<string, string> = {},
  beforeRemove: (target: string) => Effect.Effect<void, PlatformError.PlatformError> = () =>
    Effect.void,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vcs = yield* VcsProcess.VcsProcess;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "comparison-" });
  const cwd = path.join(root, "project"),
    source = path.join(root, "source");
  yield* fs.makeDirectory(cwd);
  const git = Effect.fn("fixture.git")(function* (dir: string, ...args: string[]) {
    return (yield* vcs.run({
      operation: "fixture",
      cwd: dir,
      command: "git",
      args: [
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "user.name=Fixture",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
    })).stdout.trim();
  });
  const write = Effect.fn("fixture.write")(function* (dir: string, name: string, text: string) {
    const target = path.join(dir, name);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, text);
  });
  const remove = (dir: string, name: string) =>
    fs.remove(path.join(dir, name), { recursive: true });
  const exists = (name: string) => fs.exists(path.join(cwd, name));
  const read = (name: string) => fs.readFileString(path.join(cwd, name));
  yield* git(cwd, "init", "-b", "main");
  yield* git(cwd, "config", "core.autocrlf", "false");
  yield* write(cwd, "file.txt", "base\n");
  yield* write(cwd, "other.txt", "old\n");
  for (const [name, text] of Object.entries(baseFiles)) yield* write(cwd, name, text);
  yield* git(cwd, "add", ".");
  yield* git(cwd, "commit", "-m", "base");
  const baseCommit = yield* git(cwd, "rev-parse", "HEAD");
  yield* git(cwd, "worktree", "add", "-b", "model", source);
  const scopeId = CheckpointScopeId.make("scope");
  const baseline = yield* checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: 0 });
  const ref = yield* checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: 1 });
  yield* git(source, "commit", "--allow-empty", "-m", "start");
  yield* git(source, "update-ref", baseline, "HEAD");
  yield* write(source, "file.txt", "result\n");
  yield* write(source, "new file.txt", "created\n");
  yield* git(source, "add", ".");
  yield* git(source, "commit", "-m", "checkpoint");
  yield* git(source, "update-ref", ref, "HEAD");
  yield* write(source, "file.txt", "later work\n");
  const projectId = ProjectId.make("project"),
    threadId = ThreadId.make("thread"),
    runId = RunId.make("run");
  const input = { projectId, threadId, runId, baseCommit };
  const parent = CheckpointId.make("baseline");
  const now = DateTime.makeUnsafe("2026-12-18T12:00:00.000Z");
  const modelSelection = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5",
  };
  const makeRun = (input: {
    id: RunId;
    ordinal: number;
    status: OrchestrationV2Run["status"];
    checkpointId: CheckpointId | null;
    manualContinuationOfRunId?: RunId;
    restartContinuationOfRunId?: RunId;
    usageLimitContinuationOfRunId?: RunId;
    freshContext?: boolean;
  }): OrchestrationV2Run => ({
    id: input.id,
    threadId,
    ordinal: input.ordinal,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`msg:${input.id}`),
    rootNodeId: NodeId.make(`node:${input.id}`),
    activeAttemptId: null,
    status: input.status,
    requestedAt: now,
    startedAt: now,
    completedAt: now,
    checkpointId: input.checkpointId,
    contextHandoffId: null,
    ...(input.manualContinuationOfRunId === undefined
      ? {}
      : { manualContinuationOfRunId: input.manualContinuationOfRunId }),
    ...(input.restartContinuationOfRunId === undefined
      ? {}
      : { restartContinuationOfRunId: input.restartContinuationOfRunId }),
    ...(input.usageLimitContinuationOfRunId === undefined
      ? {}
      : { usageLimitContinuationOfRunId: input.usageLimitContinuationOfRunId }),
    ...(input.freshContext === undefined ? {} : { freshContext: input.freshContext }),
  });
  const shell = {
    id: threadId,
    projectId,
    worktreePath: source,
    archivedAt: null,
    deletedAt: null,
  } as OrchestrationV2ThreadShell;
  const resultId = CheckpointId.make("result");
  const defaultRun = makeRun({
    id: runId,
    ordinal: 1,
    status: "completed",
    checkpointId: resultId,
  });
  const defaultContext: ProjectionCheckpointContext = {
    runs: [{ id: runId, status: "completed" as const, ordinal: 1 }],
    checkpointScopes: [{ id: scopeId, runId, kind: "root_run" as const, cwd: source }],
    checkpoints: [
      {
        id: parent,
        parentCheckpointId: null,
        scopeId,
        runId: null,
        ordinalWithinScope: 0,
        appRunOrdinal: null,
        status: "ready" as const,
        ref: baseline,
      },
      {
        id: resultId,
        parentCheckpointId: parent,
        scopeId,
        runId,
        ordinalWithinScope: 1,
        appRunOrdinal: 1,
        status: "ready" as const,
        ref,
      },
    ],
  };
  let state = {
    shell,
    context: defaultContext,
    runs: [defaultRun] as readonly OrchestrationV2Run[],
    turnItems: [] as readonly OrchestrationV2TurnItem[],
  };
  const layer = ModelComparisonLive.pipe(
    Layer.provide([
      Layer.succeed(FileSystem.FileSystem, {
        ...fs,
        remove: (target, options) =>
          beforeRemove(target).pipe(Effect.andThen(fs.remove(target, options))),
      }),
      Layer.mock(ProjectService)({
        getById: () => Effect.succeedSome({ id: projectId, workspaceRoot: cwd } as Project),
      }),
      Layer.mock(GitWorkflowService)({}),
      Layer.mock(ThreadManagementService)({
        getThreadShell: () => Effect.sync(() => state.shell),
        getCheckpointContext: () => Effect.sync(() => state.context),
        getThreadRecords: (_id, fields, filter) =>
          Effect.sync(() => {
            const result: {
              -readonly [
                K in keyof OrchestrationV2ThreadProjection
              ]?: OrchestrationV2ThreadProjection[K];
            } = {
              thread: state.shell as unknown as OrchestrationV2ThreadProjection["thread"],
            };
            if (fields.some((field) => field === "runs")) result.runs = [...state.runs];
            if (fields.some((field) => field === "turnItems")) {
              result.turnItems = state.turnItems.filter(
                (item) =>
                  (filter?.turnItemTypes === undefined ||
                    filter.turnItemTypes.includes(item.type)) &&
                  (filter?.turnItemStatuses === undefined ||
                    filter.turnItemStatuses.includes(item.status)) &&
                  (filter?.turnItemRunIds === undefined ||
                    filter.turnItemRunIds.includes(item.runId)),
              );
            }
            return result as ProjectionRecords<(typeof fields)[number]>;
          }),
      }),
    ]),
  );
  const service = yield* ModelComparison.pipe(Effect.provide(layer));
  const refFor = (ordinalWithinScope: number, targetScopeId = scopeId) =>
    checkpointRefForScopeOrdinal({ scopeId: targetScopeId, ordinalWithinScope });
  const captureAt = Effect.fn("fixture.captureAt")(function* (
    targetRef: string,
    parents: readonly string[] = [baseCommit],
  ) {
    yield* git(source, "add", "-A");
    const tree = yield* git(source, "write-tree");
    const commit = yield* git(
      source,
      "commit-tree",
      tree,
      ...parents.flatMap((oid) => ["-p", oid]),
      "-m",
      `t3 checkpoint ref=${targetRef}`,
    );
    yield* git(source, "update-ref", targetRef, commit);
    return commit;
  });
  const usageLimitItem = (
    targetRunId: RunId,
    failureClass: "usage_limit" | "provider_error" = "usage_limit",
  ): OrchestrationV2TurnItem => ({
    id: TurnItemId.make(`err:${targetRunId}`),
    threadId,
    runId: targetRunId,
    nodeId: NodeId.make(`node:${targetRunId}`),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "failed",
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "error",
    failure: {
      class: failureClass,
      message: failureClass === "usage_limit" ? "Usage limit reached" : "Provider error",
      code: null,
      retryable: false,
    },
  });
  const setState = (next: Partial<typeof state>) => {
    state = { ...state, ...next };
  };
  return {
    input,
    service,
    git,
    write,
    remove,
    exists,
    read,
    cwd,
    source,
    scopeId,
    baseline,
    ref,
    parent,
    resultId,
    makeRun,
    refFor,
    captureAt,
    usageLimitItem,
    setState,
  };
});

const fixture = fixtureWith();

const dependencies = Layer.mergeAll(NodeCrypto.layer, VcsProcess.layer).pipe(
  Layer.provideMerge(NodeServices.layer),
);
it.live(
  "reviews a pinned checkpoint and applies it once without changing HEAD, index or unrelated edits",
  () =>
    Effect.gen(function* () {
      const { input, service, git, write, read, cwd } = yield* fixture;
      const base = yield* service.base({
        projectId: input.projectId,
        branch: "main",
        startFromOrigin: false,
      });
      assert.equal(base.commit, input.baseCommit);
      yield* write(cwd, "other.txt", "staged\n");
      yield* git(cwd, "add", "other.txt");
      yield* write(cwd, "other.txt", "unstaged\n");
      yield* write(cwd, "keep.txt", "mine");
      const index = yield* git(cwd, "write-tree");
      const review = yield* service.review(input);
      assert.equal(review.blocked, null);
      assert.deepEqual(review.localChanges, ["other.txt", "keep.txt"]);
      assert.include(review.files[0]!.diff, "+result");
      assert.equal(yield* read("file.txt"), "base\n");
      const applied = yield* service.apply({ ...input, token: review.token });
      assert.deepEqual(applied.files, ["file.txt", "new file.txt"]);
      assert.equal(yield* read("file.txt"), "result\n");
      assert.equal(yield* read("new file.txt"), "created\n");
      assert.equal(yield* read("other.txt"), "unstaged\n");
      assert.equal(yield* read("keep.txt"), "mine");
      assert.equal(yield* git(cwd, "write-tree"), index);
      assert.equal(yield* git(cwd, "rev-parse", "HEAD"), input.baseCommit);
      yield* Effect.flip(service.apply({ ...input, token: review.token }));
    }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.live("refuses foreign projects, stale checkpoint tokens and untracked collisions", () =>
  Effect.gen(function* () {
    const { input, service, git, write, read, cwd, source, ref } = yield* fixture;
    yield* Effect.flip(service.review({ ...input, projectId: ProjectId.make("other") }));
    const { token } = yield* service.review(input);
    yield* git(source, "commit", "--allow-empty", "-m", "replacement");
    yield* git(source, "update-ref", ref, "HEAD");
    assert.include((yield* Effect.flip(service.apply({ ...input, token }))).detail, "changed");
    yield* write(cwd, "new file.txt", "must survive");
    const blocked = yield* service.review(input);
    assert.include(blocked.blocked ?? "", "overlap");
    yield* Effect.flip(service.apply({ ...input, token: blocked.token }));
    assert.equal(yield* read("new file.txt"), "must survive");
    yield* write(cwd, ".git/info/exclude", "new file.txt\n");
    assert.include((yield* service.review(input)).blocked ?? "", "overlap");
    assert.equal(yield* read("file.txt"), "base\n");
  }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.live("invalidates confirmation after a branch switch and protects assume-unchanged files", () =>
  Effect.gen(function* () {
    const { input, service, git, write, read, cwd } = yield* fixture;
    const { token } = yield* service.review(input);
    yield* git(cwd, "switch", "-c", "different");
    assert.include((yield* Effect.flip(service.apply({ ...input, token }))).detail, "changed");
    yield* git(cwd, "update-index", "--assume-unchanged", "file.txt");
    yield* write(cwd, "file.txt", "private edit\n");
    const review = yield* service.review(input);
    assert.deepEqual(review.localChanges, []);
    assert.include(review.blocked ?? "", "overlap");
    yield* Effect.flip(service.apply({ ...input, token: review.token }));
    assert.equal(yield* read("file.txt"), "private edit\n");
  }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.live(
  "reviews and applies the complete patch of an interrupted run recovered by manualContinuationOfRunId",
  () =>
    Effect.gen(function* () {
      const {
        input,
        service,
        git,
        write,
        read,
        cwd,
        source,
        scopeId,
        baseline,
        parent,
        makeRun,
        refFor,
        captureAt,
        setState,
      } = yield* fixture;
      const run1 = RunId.make("run-1");
      const run2 = RunId.make("run-2");
      const cp1Id = CheckpointId.make("cp-1");
      const cp2Id = CheckpointId.make("cp-2");
      const ref1 = yield* refFor(1);
      const ref2 = yield* refFor(2);
      yield* git(source, "checkout", "--force", "--detach", input.baseCommit);
      yield* git(source, "clean", "-fd");
      yield* captureAt(baseline);
      yield* write(source, "file.txt", "partial\n");
      yield* write(source, "saved-by-run-1.txt", "kept\n");
      yield* captureAt(ref1);
      yield* write(source, "file.txt", "recovered\n");
      yield* write(source, "added-by-run-2.txt", "finished\n");
      yield* captureAt(ref2);
      yield* write(source, "file.txt", "later unrelated work\n");
      setState({
        runs: [
          makeRun({ id: run1, ordinal: 1, status: "interrupted", checkpointId: cp1Id }),
          makeRun({
            id: run2,
            ordinal: 2,
            status: "completed",
            checkpointId: cp2Id,
            manualContinuationOfRunId: run1,
          }),
        ],
        context: {
          runs: [
            { id: run1, ordinal: 1, status: "interrupted" },
            { id: run2, ordinal: 2, status: "completed" },
          ],
          checkpointScopes: [{ id: scopeId, runId: run2, kind: "root_run", cwd: source }],
          checkpoints: [
            {
              id: parent,
              parentCheckpointId: null,
              scopeId,
              runId: null,
              ordinalWithinScope: 0,
              appRunOrdinal: null,
              status: "ready",
              ref: baseline,
            },
            {
              id: cp1Id,
              parentCheckpointId: parent,
              scopeId,
              runId: run1,
              ordinalWithinScope: 1,
              appRunOrdinal: 1,
              status: "ready",
              ref: ref1,
            },
            {
              id: cp2Id,
              parentCheckpointId: cp1Id,
              scopeId,
              runId: run2,
              ordinalWithinScope: 2,
              appRunOrdinal: 2,
              status: "ready",
              ref: ref2,
            },
          ],
        },
      });
      yield* write(cwd, "other.txt", "staged\n");
      yield* git(cwd, "add", "other.txt");
      yield* write(cwd, "other.txt", "unstaged\n");
      yield* write(cwd, "keep.txt", "mine");
      const index = yield* git(cwd, "write-tree");
      const recoveredInput = { ...input, runId: run2 };
      const initialReview = yield* service.review(recoveredInput);
      assert.equal(initialReview.blocked, null);
      assert.deepEqual(
        initialReview.files.map((file) => file.path),
        ["added-by-run-2.txt", "file.txt", "saved-by-run-1.txt"],
      );
      assert.include(
        initialReview.files.find((file) => file.path === "file.txt")!.diff,
        "-base\n+recovered",
      );
      const savedRef1 = yield* git(source, "rev-parse", ref1);
      yield* write(source, "file.txt", "tampered intermediate\n");
      yield* captureAt(ref1);
      assert.include(
        (yield* Effect.flip(service.apply({ ...recoveredInput, token: initialReview.token })))
          .detail,
        "changed",
      );
      yield* git(source, "update-ref", ref1, savedRef1);
      const review = yield* service.review(recoveredInput);
      assert.equal(review.blocked, null);
      assert.equal(yield* read("file.txt"), "base\n");
      const applied = yield* service.apply({ ...recoveredInput, token: review.token });
      assert.deepEqual(applied.files, ["added-by-run-2.txt", "file.txt", "saved-by-run-1.txt"]);
      assert.equal(yield* read("file.txt"), "recovered\n");
      assert.equal(yield* read("saved-by-run-1.txt"), "kept\n");
      assert.equal(yield* read("added-by-run-2.txt"), "finished\n");
      assert.equal(yield* read("other.txt"), "unstaged\n");
      assert.equal(yield* read("keep.txt"), "mine");
      assert.equal(yield* git(cwd, "write-tree"), index);
      assert.equal(yield* git(cwd, "rev-parse", "HEAD"), input.baseCommit);
      yield* Effect.flip(service.apply({ ...recoveredInput, token: review.token }));
    }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.live(
  "reviews and applies a usage-limit stop recovered by manualContinuationOfRunId with materialized intermediate baseline",
  () =>
    Effect.gen(function* () {
      const {
        input,
        service,
        git,
        write,
        read,
        source,
        scopeId,
        baseline,
        parent,
        makeRun,
        refFor,
        captureAt,
        usageLimitItem,
        setState,
      } = yield* fixture;
      const run1 = RunId.make("run-1");
      const run2 = RunId.make("run-2");
      const cp1Id = CheckpointId.make("cp-1");
      const cp2Id = CheckpointId.make("cp-2");
      const ref1 = yield* refFor(1);
      const ref2 = yield* refFor(2);
      yield* git(source, "checkout", "--force", "--detach", input.baseCommit);
      yield* git(source, "clean", "-fd");
      yield* captureAt(baseline);
      yield* write(source, "file.txt", "partial limit\n");
      yield* write(source, "saved-before-limit.txt", "saved\n");
      yield* captureAt(ref1);
      yield* write(source, "file.txt", "completed after limit\n");
      yield* write(source, "added-after-limit.txt", "done\n");
      yield* captureAt(ref2);
      setState({
        runs: [
          makeRun({ id: run1, ordinal: 1, status: "failed", checkpointId: null }),
          makeRun({
            id: run2,
            ordinal: 2,
            status: "completed",
            checkpointId: cp2Id,
            manualContinuationOfRunId: run1,
          }),
        ],
        turnItems: [usageLimitItem(run1, "usage_limit")],
        context: {
          runs: [
            { id: run1, ordinal: 1, status: "failed" },
            { id: run2, ordinal: 2, status: "completed" },
          ],
          checkpointScopes: [{ id: scopeId, runId: run2, kind: "root_run", cwd: source }],
          checkpoints: [
            {
              id: parent,
              parentCheckpointId: null,
              scopeId,
              runId: null,
              ordinalWithinScope: 0,
              appRunOrdinal: null,
              status: "ready",
              ref: baseline,
            },
            {
              id: cp1Id,
              parentCheckpointId: null,
              scopeId,
              runId: null,
              ordinalWithinScope: 1,
              appRunOrdinal: null,
              status: "ready",
              ref: ref1,
            },
            {
              id: cp2Id,
              parentCheckpointId: cp1Id,
              scopeId,
              runId: run2,
              ordinalWithinScope: 2,
              appRunOrdinal: 2,
              status: "ready",
              ref: ref2,
            },
          ],
        },
      });
      const recoveredInput = { ...input, runId: run2 };
      const review = yield* service.review(recoveredInput);
      assert.equal(review.blocked, null);
      assert.deepEqual(
        review.files.map((file) => file.path),
        ["added-after-limit.txt", "file.txt", "saved-before-limit.txt"],
      );
      yield* service.apply({ ...recoveredInput, token: review.token });
      assert.equal(yield* read("file.txt"), "completed after limit\n");
      assert.equal(yield* read("saved-before-limit.txt"), "saved\n");
      assert.equal(yield* read("added-after-limit.txt"), "done\n");
    }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.live(
  "supports chained stops with omitted earlier baseline rows and rejects invalid lineage or checkpoint state",
  () =>
    Effect.gen(function* () {
      const {
        input,
        service,
        git,
        write,
        read,
        cwd,
        source,
        scopeId,
        baseline,
        parent,
        makeRun,
        refFor,
        captureAt,
        usageLimitItem,
        setState,
      } = yield* fixture;
      const run1 = RunId.make("run-1");
      const run2 = RunId.make("run-2");
      const run3 = RunId.make("run-3");
      const cp1Id = CheckpointId.make("cp-1");
      const cp2Id = CheckpointId.make("cp-2");
      const cp3Id = CheckpointId.make("cp-3");
      const ref1 = yield* refFor(1);
      const ref2 = yield* refFor(2);
      const ref3 = yield* refFor(3);
      const otherScopeId = CheckpointScopeId.make("other-scope");
      yield* git(source, "checkout", "--force", "--detach", input.baseCommit);
      yield* git(source, "clean", "-fd");
      yield* captureAt(baseline);
      yield* write(source, "file.txt", "step 1\n");
      yield* write(source, "step1.txt", "saved 1\n");
      yield* captureAt(ref1);
      yield* write(source, "file.txt", "step 2\n");
      yield* write(source, "step2.txt", "saved 2\n");
      yield* captureAt(ref2);
      yield* write(source, "file.txt", "step 3\n");
      yield* write(source, "step3.txt", "done 3\n");
      yield* captureAt(ref3);

      const cp0 = {
        id: parent,
        parentCheckpointId: null,
        scopeId,
        runId: null,
        ordinalWithinScope: 0,
        appRunOrdinal: null,
        status: "ready" as const,
        ref: baseline,
      };
      const cp1 = {
        id: cp1Id,
        parentCheckpointId: parent,
        scopeId,
        runId: run1 as RunId | null,
        ordinalWithinScope: 1,
        appRunOrdinal: 1 as number | null,
        status: "ready" as const,
        ref: ref1,
      };
      const cp2 = {
        id: cp2Id,
        parentCheckpointId: null as CheckpointId | null,
        scopeId,
        runId: null as RunId | null,
        ordinalWithinScope: 2,
        appRunOrdinal: null as number | null,
        status: "ready" as const,
        ref: ref2,
      };
      const cp3 = {
        id: cp3Id,
        parentCheckpointId: cp2Id,
        scopeId,
        runId: run3,
        ordinalWithinScope: 3,
        appRunOrdinal: 3,
        status: "ready" as const,
        ref: ref3,
      };

      // Chained interrupted -> usage_limit -> completed succeeds and protects Run 1's saved file on collision.
      const mixedRuns = [
        makeRun({ id: run1, ordinal: 1, status: "interrupted", checkpointId: cp1Id }),
        makeRun({
          id: run2,
          ordinal: 2,
          status: "failed",
          checkpointId: null,
          manualContinuationOfRunId: run1,
        }),
        makeRun({
          id: run3,
          ordinal: 3,
          status: "completed",
          checkpointId: cp3Id,
          manualContinuationOfRunId: run2,
        }),
      ];
      setState({
        runs: mixedRuns,
        turnItems: [usageLimitItem(run2, "usage_limit")],
        context: {
          runs: mixedRuns.map(({ id, ordinal, status }) => ({ id, ordinal, status })),
          checkpointScopes: [{ id: scopeId, runId: run3, kind: "root_run", cwd: source }],
          checkpoints: [cp0, cp1, cp2, cp3],
        },
      });
      yield* write(cwd, "step1.txt", "local collision");
      const collided = yield* service.review({ ...input, runId: run3 });
      assert.include(collided.blocked ?? "", "overlap");
      assert.deepEqual(
        collided.files.map((file) => file.path),
        ["file.txt", "step1.txt", "step2.txt", "step3.txt"],
      );
      assert.equal(yield* read("step1.txt"), "local collision");

      // Chained usage_limit -> usage_limit -> completed succeeds with cp(1) omitted from DB.
      const doubleLimitRuns = [
        makeRun({ id: run1, ordinal: 1, status: "failed", checkpointId: null }),
        makeRun({
          id: run2,
          ordinal: 2,
          status: "failed",
          checkpointId: null,
          manualContinuationOfRunId: run1,
        }),
        makeRun({
          id: run3,
          ordinal: 3,
          status: "completed",
          checkpointId: cp3Id,
          manualContinuationOfRunId: run2,
        }),
      ];
      setState({
        runs: doubleLimitRuns,
        turnItems: [usageLimitItem(run1, "usage_limit"), usageLimitItem(run2, "usage_limit")],
        context: {
          runs: doubleLimitRuns.map(({ id, ordinal, status }) => ({ id, ordinal, status })),
          checkpointScopes: [{ id: scopeId, runId: run3, kind: "root_run", cwd: source }],
          checkpoints: [cp0, cp2, cp3],
        },
      });
      const doubleLimitReview = yield* service.review({ ...input, runId: run3 });
      assert.deepEqual(
        doubleLimitReview.files.map((file) => file.path),
        ["file.txt", "step1.txt", "step2.txt", "step3.txt"],
      );

      // Invalid lineage / checkpoint permutations must fail closed.
      const twoRunCp2 = { ...cp2, parentCheckpointId: cp1Id, runId: run2, appRunOrdinal: 2 };
      const baseTwoRuns = [
        makeRun({ id: run1, ordinal: 1, status: "interrupted", checkpointId: cp1Id }),
        makeRun({
          id: run2,
          ordinal: 2,
          status: "completed",
          checkpointId: cp2Id,
          manualContinuationOfRunId: run1,
        }),
      ];
      const baseTwoContext: ProjectionCheckpointContext = {
        runs: baseTwoRuns.map(({ id, ordinal, status }) => ({ id, ordinal, status })),
        checkpointScopes: [{ id: scopeId, runId: run2, kind: "root_run" as const, cwd: source }],
        checkpoints: [cp0, cp1, twoRunCp2],
      };
      const rejectedCases: ReadonlyArray<{
        name: string;
        targetRunId: RunId;
        patch: {
          runs: typeof baseTwoRuns;
          turnItems?: readonly OrchestrationV2TurnItem[];
          context: typeof baseTwoContext;
        };
      }> = [
        {
          name: "unrelated follow-up without manualContinuationOfRunId",
          targetRunId: run2,
          patch: {
            runs: [
              makeRun({ id: run1, ordinal: 1, status: "completed", checkpointId: cp1Id }),
              makeRun({ id: run2, ordinal: 2, status: "completed", checkpointId: cp2Id }),
            ],
            context: {
              ...baseTwoContext,
              runs: [
                { id: run1, ordinal: 1, status: "completed" },
                { id: run2, ordinal: 2, status: "completed" },
              ],
            },
          },
        },
        {
          name: "usageLimitContinuationOfRunId marker",
          targetRunId: run2,
          patch: {
            runs: [
              makeRun({ id: run1, ordinal: 1, status: "failed", checkpointId: null }),
              makeRun({
                id: run2,
                ordinal: 2,
                status: "completed",
                checkpointId: cp2Id,
                usageLimitContinuationOfRunId: run1,
              }),
            ],
            turnItems: [usageLimitItem(run1, "usage_limit")],
            context: {
              ...baseTwoContext,
              runs: [
                { id: run1, ordinal: 1, status: "failed" },
                { id: run2, ordinal: 2, status: "completed" },
              ],
              checkpoints: [
                cp0,
                { ...cp1, parentCheckpointId: null, runId: null, appRunOrdinal: null },
                twoRunCp2,
              ],
            },
          },
        },
        {
          name: "restartContinuationOfRunId mixed with manualContinuationOfRunId",
          targetRunId: run2,
          patch: {
            runs: [
              baseTwoRuns[0]!,
              makeRun({
                id: run2,
                ordinal: 2,
                status: "completed",
                checkpointId: cp2Id,
                manualContinuationOfRunId: run1,
                restartContinuationOfRunId: run1,
              }),
            ],
            context: baseTwoContext,
          },
        },
        {
          name: "freshContext continuation",
          targetRunId: run2,
          patch: {
            runs: [
              baseTwoRuns[0]!,
              makeRun({
                id: run2,
                ordinal: 2,
                status: "completed",
                checkpointId: cp2Id,
                manualContinuationOfRunId: run1,
                freshContext: true,
              }),
            ],
            context: baseTwoContext,
          },
        },
        {
          name: "non-usage-limit failed predecessor",
          targetRunId: run2,
          patch: {
            runs: [
              makeRun({ id: run1, ordinal: 1, status: "failed", checkpointId: null }),
              baseTwoRuns[1]!,
            ],
            turnItems: [usageLimitItem(run1, "provider_error")],
            context: {
              ...baseTwoContext,
              runs: [
                { id: run1, ordinal: 1, status: "failed" },
                { id: run2, ordinal: 2, status: "completed" },
              ],
              checkpoints: [
                cp0,
                { ...cp1, parentCheckpointId: null, runId: null, appRunOrdinal: null },
                twoRunCp2,
              ],
            },
          },
        },
        {
          name: "rolled_back predecessor",
          targetRunId: run2,
          patch: {
            runs: [
              makeRun({ id: run1, ordinal: 1, status: "rolled_back", checkpointId: cp1Id }),
              baseTwoRuns[1]!,
            ],
            context: {
              ...baseTwoContext,
              runs: [
                { id: run1, ordinal: 1, status: "rolled_back" },
                { id: run2, ordinal: 2, status: "completed" },
              ],
            },
          },
        },
        {
          name: "ordinal gap skipping a cancelled or rolled_back run",
          targetRunId: run3,
          patch: {
            runs: [
              makeRun({ id: run1, ordinal: 1, status: "interrupted", checkpointId: cp1Id }),
              makeRun({ id: run2, ordinal: 2, status: "cancelled", checkpointId: null }),
              makeRun({
                id: run3,
                ordinal: 3,
                status: "completed",
                checkpointId: cp3Id,
                manualContinuationOfRunId: run1,
              }),
            ],
            context: {
              runs: [
                { id: run1, ordinal: 1, status: "interrupted" },
                { id: run2, ordinal: 2, status: "cancelled" },
                { id: run3, ordinal: 3, status: "completed" },
              ],
              checkpointScopes: [{ id: scopeId, runId: run3, kind: "root_run", cwd: source }],
              checkpoints: [cp0, cp1, cp2, cp3],
            },
          },
        },
        {
          name: "stale intermediate checkpoint",
          targetRunId: run2,
          patch: {
            runs: baseTwoRuns,
            context: {
              ...baseTwoContext,
              checkpoints: [cp0, { ...cp1, status: "stale" }, twoRunCp2],
            },
          },
        },
        {
          name: "parentCheckpointId skipping intermediate checkpoint",
          targetRunId: run2,
          patch: {
            runs: baseTwoRuns,
            context: {
              ...baseTwoContext,
              checkpoints: [cp0, cp1, { ...twoRunCp2, parentCheckpointId: parent }],
            },
          },
        },
        {
          name: "intermediate checkpoint in another scope",
          targetRunId: run2,
          patch: {
            runs: baseTwoRuns,
            context: {
              ...baseTwoContext,
              checkpoints: [cp0, { ...cp1, scopeId: otherScopeId }, twoRunCp2],
            },
          },
        },
        {
          name: "mismatched final run checkpointId",
          targetRunId: run2,
          patch: {
            runs: [baseTwoRuns[0]!, { ...baseTwoRuns[1]!, checkpointId: cp1Id }],
            context: baseTwoContext,
          },
        },
        {
          name: "wrong threadId on predecessor run",
          targetRunId: run2,
          patch: {
            runs: [
              { ...baseTwoRuns[0]!, threadId: ThreadId.make("other-thread") },
              baseTwoRuns[1]!,
            ],
            context: baseTwoContext,
          },
        },
        {
          name: "chain root ordinal above 1",
          targetRunId: run3,
          patch: {
            runs: [
              makeRun({ id: run1, ordinal: 1, status: "rolled_back", checkpointId: cp1Id }),
              makeRun({ id: run2, ordinal: 2, status: "interrupted", checkpointId: cp2Id }),
              makeRun({
                id: run3,
                ordinal: 3,
                status: "completed",
                checkpointId: cp3Id,
                manualContinuationOfRunId: run2,
              }),
            ],
            context: {
              runs: [
                { id: run1, ordinal: 1, status: "rolled_back" },
                { id: run2, ordinal: 2, status: "interrupted" },
                { id: run3, ordinal: 3, status: "completed" },
              ],
              checkpointScopes: [{ id: scopeId, runId: run3, kind: "root_run", cwd: source }],
              checkpoints: [cp0, cp1, twoRunCp2, cp3],
            },
          },
        },
      ];
      for (const testCase of rejectedCases) {
        setState({ turnItems: [], ...testCase.patch });
        const error = yield* Effect.flip(service.review({ ...input, runId: testCase.targetRunId }));
        assert.include(error.detail, "unavailable", testCase.name);
      }

      // Missing intermediate Git ref fails closed even when DB marks it ready.
      setState({ turnItems: [], runs: baseTwoRuns, context: baseTwoContext });
      yield* git(source, "update-ref", "-d", ref1);
      yield* Effect.flip(service.review({ ...input, runId: run2 }));

      // Dirty ordinal-0 baseline fails closed even with valid lineage.
      yield* captureAt(ref1);
      yield* write(source, "file.txt", "dirty baseline\n");
      yield* captureAt(baseline);
      yield* Effect.flip(service.review({ ...input, runId: run2 }));
    }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.live("writes the reviewed result byte for byte whatever the diff and line ending settings", () =>
  Effect.gen(function* () {
    const mixed = "crlf\r\n" + "lf\n".repeat(8);
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { input, service, git, write, remove, exists, read, cwd, source, ref, captureAt } =
      yield* fixtureWith({
        "list.txt": "1\n2\n3\n4\n5\n6\n",
        "mixed.txt": mixed + "end\n",
        "gone/old.txt": "old\n",
      });
    yield* git(cwd, "config", "diff.context", "0");
    yield* write(cwd, ".git/info/attributes", "mixed.txt text=auto\n");
    yield* write(source, "list.txt", "1\n2\n3\nnew\n4\n5\n6\n");
    yield* write(source, "mixed.txt", mixed + "END\n");
    yield* remove(source, "gone");
    yield* write(source, "run.sh", "echo\n");
    yield* git(source, "add", "run.sh");
    yield* git(source, "update-index", "--chmod=+x", "run.sh");
    yield* captureAt(ref);
    const { token } = yield* service.review(input);
    yield* service.apply({ ...input, token });
    assert.equal(yield* read("list.txt"), "1\n2\n3\nnew\n4\n5\n6\n");
    assert.equal(yield* read("mixed.txt"), mixed + "END\n");
    assert.isFalse(yield* exists("gone"));
    if ((yield* HostProcess.Platform) !== "win32")
      assert.equal((yield* fs.stat(path.join(cwd, "run.sh"))).mode & 0o100, 0o100);
  }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.live("leaves every file alone when Git cannot produce part of the result", () =>
  Effect.gen(function* () {
    const { input, service, git, write, exists, read, cwd, source, ref, captureAt } =
      yield* fixture;
    yield* write(cwd, ".git/info/attributes", "other.txt filter=broken\n");
    yield* git(cwd, "config", "filter.broken.clean", "cat");
    yield* git(cwd, "config", "filter.broken.smudge", "false");
    yield* git(cwd, "config", "filter.broken.required", "true");
    yield* write(source, "other.txt", "changed\n");
    yield* captureAt(ref);
    const { token } = yield* service.review(input);
    yield* Effect.flip(service.apply({ ...input, token }));
    assert.equal(yield* read("file.txt"), "base\n");
    assert.equal(yield* read("other.txt"), "old\n");
    assert.isFalse(yield* exists("new file.txt"));
  }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.live("puts every file back when one is locked or edited while applying", () =>
  Effect.gen(function* () {
    let beforeRemove = (_target: string): Effect.Effect<void, PlatformError.PlatformError> =>
      Effect.void;
    const { input, service, git, write, remove, exists, read, cwd, source, ref, captureAt } =
      yield* fixtureWith({}, (target) => beforeRemove(target));
    yield* remove(source, "other.txt");
    yield* write(source, "added/new.txt", "created\n");
    yield* captureAt(ref);
    const { token } = yield* service.review(input);

    beforeRemove = (target) =>
      target.endsWith("other.txt")
        ? Effect.fail(
            PlatformError.systemError({ _tag: "Busy", module: "FileSystem", method: "remove" }),
          )
        : Effect.void;
    const locked = yield* Effect.flip(service.apply({ ...input, token }));
    assert.include(locked.detail, "other.txt");
    assert.equal(yield* git(cwd, "status", "--porcelain"), "");
    assert.isFalse(yield* exists("added"));

    beforeRemove = (target) =>
      target.endsWith("file.txt") ? write(cwd, "other.txt", "mine\n") : Effect.void;
    const edited = yield* Effect.flip(service.apply({ ...input, token }));
    assert.include(edited.detail, "other.txt");
    assert.equal(yield* read("other.txt"), "mine\n");
    assert.equal(yield* git(cwd, "status", "--porcelain"), "M other.txt");
  }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.live("does not write into another repository or over an edit Git status misses", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const lines = "line\n".repeat(20);
    const { input, service, git, write, remove, exists, read, cwd, source, ref, captureAt } =
      yield* fixtureWith({ "long.txt": "top\n" + lines + "end\n" });
    yield* write(source, "long.txt", "top\n" + lines + "END\n");
    yield* write(source, "nested/new.txt", "created\n");
    yield* captureAt(ref);

    yield* write(cwd, "nested/mine.txt", "mine\n");
    yield* git(path.join(cwd, "nested"), "init");
    const nested = yield* service.review(input);
    assert.include(nested.blocked ?? "", "nested");
    yield* Effect.flip(service.apply({ ...input, token: nested.token }));
    assert.isFalse(yield* exists("nested/new.txt"));
    yield* remove(cwd, "nested");

    // An edit that keeps the size and modified time looks unchanged to git status.
    const target = path.join(cwd, "long.txt");
    const saved = 1_767_225_600;
    yield* fs.utimes(target, saved, saved);
    yield* git(cwd, "config", "core.trustctime", "false");
    yield* git(cwd, "update-index", "--refresh");
    yield* write(cwd, "long.txt", "TOP\n" + lines + "end\n");
    yield* fs.utimes(target, saved, saved);
    const hidden = yield* service.review(input);
    assert.deepEqual(hidden.localChanges, []);
    assert.include(hidden.blocked ?? "", "overlap");
    yield* Effect.flip(service.apply({ ...input, token: hidden.token }));
    assert.equal(yield* read("long.txt"), "TOP\n" + lines + "end\n");
  }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.live("explains why a result cannot be applied", () =>
  Effect.gen(function* () {
    const { input, service, git, write, remove, cwd, source, ref, captureAt } = yield* fixtureWith({
      "folder/inside.txt": "inside\n",
      "skipped.txt": "skipped\n",
    });
    const reason = Effect.gen(function* () {
      const review = yield* Effect.result(service.review(input));
      return review._tag === "Failure" ? review.failure.detail : (review.success.blocked ?? "");
    });
    const capture = Effect.fn("capture")(function* <E>(change: Effect.Effect<unknown, E>) {
      yield* git(source, "reset", "--hard", input.baseCommit);
      yield* change;
      yield* captureAt(ref);
    });

    yield* capture(git(source, "mv", "other.txt", "OTHER.txt"));
    assert.include(yield* reason, "only by letter case");

    yield* capture(
      remove(source, "other.txt").pipe(
        Effect.andThen(write(source, "other.txt/inside.txt", "inside\n")),
      ),
    );
    assert.include(yield* reason, "file into a folder");

    yield* capture(
      remove(source, "folder").pipe(Effect.andThen(write(source, "folder", "now a file\n"))),
    );
    assert.include(yield* reason, "folder into a file");

    yield* capture(write(source, "skipped.txt", "changed\n"));
    yield* git(cwd, "update-index", "--skip-worktree", "skipped.txt");
    assert.include(yield* reason, "skipped.txt");
    yield* git(cwd, "update-index", "--no-skip-worktree", "skipped.txt");
    assert.equal(yield* reason, "");

    yield* git(cwd, "switch", "--detach");
    assert.include(yield* reason, "not on a branch");
    yield* git(cwd, "switch", "main");

    yield* git(cwd, "worktree", "remove", "--force", source);
    assert.include(yield* reason, "worktree is gone");
  }).pipe(Effect.scoped, Effect.provide(dependencies)),
);
