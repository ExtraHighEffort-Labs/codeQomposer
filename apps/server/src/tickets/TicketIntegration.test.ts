import { assert, it } from "@effect/vitest";
import {
  RunId,
  ThreadId,
  type TicketError,
  type TicketRecord,
  type TicketState,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import { makeThread, makeTurnItem } from "../../testkit/PersistenceFixtures.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { checkSubmission, integrateWorktree, reviewRange, taskPaths } from "./TicketIntegration.ts";

it.effect(
  "reports a real worktree conflict without touching the index or claiming a dirty Lead merges cleanly",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = yield* GitVcsDriver;
      const threads = yield* ThreadManagementService;
      const projects = yield* ProjectService;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "swarm-git-" });
      const main = path.join(root, "lead");
      const other = path.join(root, "change");
      const exec = (cwd: string, ...args: string[]) =>
        git
          .execute({ cwd, operation: "test.swarm", args })
          .pipe(Effect.map((v) => v.stdout.trim()));
      const file = "order é.txt";
      assert.deepEqual(taskPaths([file], [file, "footer.txt"], [file, "extra.txt"]), [
        file,
        "extra.txt",
      ]);
      const write = (cwd: string, content: string) =>
        fs.writeFileString(path.join(cwd, file), content + "\n");
      const commit = (cwd: string, msg: string) =>
        exec(
          cwd,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "commit",
          "-m",
          msg,
          "--",
          file,
        );
      yield* fs.makeDirectory(main);
      yield* exec(main, "init", "-b", "main");
      yield* write(main, "original");
      yield* exec(main, "add", "--", file);
      yield* commit(main, "base");
      yield* exec(main, "worktree", "add", "-b", "worker", other);
      yield* write(other, "worker");
      yield* commit(other, "worker");
      const now = yield* DateTime.now;
      const lead = makeThread(ThreadId.make("lead"), now, { worktreePath: main });
      const child = makeThread(ThreadId.make("child"), now, {
        projectId: lead.projectId,
        worktreePath: other,
      });
      const ticket: TicketRecord = {
        id: "T-1",
        title: "Update checkout",
        task: "Update the button",
        checklist: [{ text: "Checkout", done: true }],
        mode: "code",
        isolation: "worktree",
        dependsOn: [],
        status: "reviewing",
        fixes: 0,
        specVersion: 1,
        childThreadId: child.id,
        worktree: other,
        scope: ["checkout"],
      };
      const board: TicketState = {
        threadId: lead.id,
        projectId: lead.projectId,
        runId: RunId.make("plan"),
        revision: 1,
        autoDispatch: true,
        paused: false,
        spec: { version: 1, content: "Checkout" },
        tickets: [ticket],
        messages: [],
        createdAt: DateTime.formatIso(now),
        updatedAt: DateTime.formatIso(now),
      };
      const check = checkSubmission({ board, ticket, projects, threads, git, lead, child });
      const before = yield* check;
      assert.deepEqual(before.integration?.conflicts, []);
      assert.deepEqual(before.integration?.outsideScope, [file]);
      const { headSha, leadSha } = before.integration!;
      const range = (task: TicketRecord) =>
        reviewRange({ threads, git, ticket: task }, main, headSha, headSha);
      const submitted = { ...ticket, integration: before.integration! };
      yield* Effect.flip(range(submitted));
      assert.deepEqual(yield* range({ ...submitted, reviewBaseSha: leadSha }), {
        base: leadSha,
        files: [file],
      });
      yield* write(main, "lead");
      const dirty = yield* check;
      assert.isUndefined(dirty.integration);
      assert.include(dirty.note, "Merge not checked");
      assert.equal(yield* fs.readFileString(path.join(main, file)), "lead\n");
      yield* commit(main, "lead");
      const current = yield* exec(main, "rev-parse", "HEAD");
      yield* Effect.flip(range({ ...submitted, reviewBaseSha: current }));
      const conflict = yield* check;
      assert.deepEqual(conflict.integration?.conflicts, [file]);
      assert.equal(yield* exec(main, "status", "--porcelain"), "");
      assert.equal(yield* exec(main, "rev-parse", "HEAD"), current);
      assert.equal(yield* fs.readFileString(path.join(other, file)), "worker\n");
    }).pipe(Effect.scoped, Effect.provide(makeMcpTestBaseLayer({ name: "swarm-merge" }))),
);

const mergeFixture = Effect.fn("test.mergeFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver;
  const service = yield* ThreadManagementService;
  const projects = yield* ProjectService;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "swarm-merge-" });
  const main = path.join(root, "lead");
  const worker = path.join(root, "worker");
  const exec = (cwd: string, ...args: string[]) =>
    git.execute({ cwd, operation: "test.merge", args }).pipe(Effect.map((v) => v.stdout.trim()));
  const commit = Effect.fn("test.commit")(function* (cwd: string, file: string, text: string) {
    yield* fs.writeFileString(path.join(cwd, file), text);
    yield* exec(cwd, "add", "-f", "--", file);
    yield* exec(cwd, "commit", "-m", file);
    return yield* exec(cwd, "rev-parse", "HEAD");
  });
  yield* fs.makeDirectory(main);
  yield* exec(main, "init", "-b", "main");
  for (const [key, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.invalid"],
    ["commit.gpgsign", "false"],
    ["core.autocrlf", "false"],
    ["core.hooksPath", path.join(main, ".git", "hooks")],
  ] as const) {
    yield* exec(main, "config", key, value);
  }
  yield* commit(main, "app.txt", "one\n");
  yield* exec(main, "worktree", "add", "-b", "worker", worker);
  const headSha = yield* commit(worker, "feature.txt", "feature\n");
  const leadSha = yield* commit(main, "lead.txt", "lead\n");
  const now = yield* DateTime.now;
  const at = DateTime.formatIso(now);
  const lead = makeThread(ThreadId.make("lead"), now, { worktreePath: main });
  const state = {
    worktree: worker,
    checked: headSha,
    exitCode: 0,
    overlap: "",
    command: "vp test",
    base: undefined as string | undefined,
  };
  const threads = {
    ...service,
    getThreadRecords: (() =>
      Effect.succeed({
        turnItems: [
          makeTurnItem(
            ThreadId.make("child"),
            TurnItemId.make("check"),
            DateTime.makeUnsafe(1000),
            {
              type: "command_execution",
              runId: RunId.make("run"),
              ordinal: 1,
              input: state.command,
              output: "",
              exitCode: state.exitCode,
              swarmCheck: {
                headSha: state.checked,
                observedAt: DateTime.formatIso(DateTime.makeUnsafe(1000)),
              },
            },
          ),
        ],
      })) as unknown as typeof service.getThreadRecords,
  };
  const merge = Effect.fn("test.merge")(function* (
    assertIdle: (cwd: string) => Effect.Effect<void, TicketError> = () => Effect.void,
    pins: { readonly headSha: string; readonly leadSha: string } = { headSha, leadSha },
  ) {
    const child = makeThread(ThreadId.make("child"), now, {
      projectId: lead.projectId,
      worktreePath: state.worktree,
    });
    const ticket: TicketRecord = {
      id: "T-1",
      title: "Add feature",
      task: "Add it",
      checklist: [{ text: "Added", done: true }],
      mode: "code",
      isolation: "worktree",
      dependsOn: [],
      status: "reviewing",
      fixes: 0,
      specVersion: 1,
      childThreadId: child.id,
      worktree: state.worktree,
      submittedAt: at,
      ...(state.base && { reviewBaseSha: state.base }),
      integration: {
        checkedAt: at,
        headSha: pins.headSha,
        leadSha,
        conflicts: [],
        outsideScope: [],
        overlaps: [],
      },
    };
    const board: TicketState = {
      threadId: lead.id,
      projectId: lead.projectId,
      runId: RunId.make("plan"),
      revision: 1,
      autoDispatch: true,
      paused: false,
      spec: { version: 1, content: "Feature" },
      tickets: [
        ticket,
        ...(state.overlap
          ? [{ ...ticket, id: "T-2", status: "working" as const, worktree: state.overlap }]
          : []),
      ],
      messages: [],
      createdAt: at,
      updatedAt: at,
    };
    return yield* integrateWorktree({
      board,
      ticket,
      projects,
      threads,
      git,
      lead,
      child,
      ...pins,
      assertIdle,
    });
  });
  /** The message of a refusal, whether or not it brought a fresh check with it. */
  const refusal = (...args: Parameters<typeof merge>) =>
    merge(...args).pipe(
      Effect.match({
        onFailure: ({ message }) => message,
        onSuccess: (v) => v.refusal ?? "merged",
      }),
    );
  return { commit, exec, fs, headSha, leadSha, main, merge, path, refusal, root, state, worker };
});
const mergeLayer = makeMcpTestBaseLayer({ name: "swarm-integrate" });

it.effect("merges a checked worktree into the Lead branch once and only by fast-forward", () =>
  Effect.gen(function* () {
    const { exec, fs, headSha, leadSha, main, merge, path, state, worker } = yield* mergeFixture();
    if (path.sep === "\\") {
      // The same folder as Windows may spell it in a custom worktree location.
      state.worktree = worker.replaceAll("\\", "/").toUpperCase();
    }
    // The same merge can be tried again once the server has seen a check on this commit.
    state.command = "& $env:T3_HEAVY_RUN -- git status";
    const refused = yield* merge();
    assert.include(refused.refusal, "saw no test");
    assert.isEmpty(refused.integration.checks);
    state.command = `"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command '& $env:T3_HEAVY_RUN -- npm.cmd test'`;
    state.exitCode = 1;
    assert.include((yield* merge()).refusal, "npm.cmd test failed");
    state.exitCode = 0;
    const { integration, refusal } = yield* merge();
    assert.isUndefined(refusal);
    assert.deepEqual(integration.checks, [{ command: "npm.cmd test", passed: true }]);
    const head = yield* exec(main, "rev-parse", "HEAD");
    assert.equal(integration.mergedSha, head);
    assert.equal(
      yield* exec(main, "log", "-1", "--format=%P %s"),
      `${leadSha} ${headSha} Merge T-1: Add feature`,
    );
    assert.equal(yield* exec(main, "symbolic-ref", "HEAD"), "refs/heads/main");
    assert.equal(yield* exec(main, "status", "--porcelain"), "");
    assert.equal(yield* fs.readFileString(path.join(main, "feature.txt")), "feature\n");
    assert.equal(yield* exec(worker, "rev-parse", "HEAD"), headSha);
    // A second click finds the work already there.
    assert.equal((yield* merge()).integration.mergedSha, head);
    assert.equal(yield* exec(main, "rev-parse", "HEAD"), head);
  }).pipe(Effect.scoped, Effect.provide(mergeLayer)),
);

type Fixture = Effect.Success<ReturnType<typeof mergeFixture>>;
const stops: ReadonlyArray<
  readonly [
    name: string,
    message: string,
    act: (
      fixture: Fixture,
    ) => Effect.Effect<
      string,
      Effect.Error<ReturnType<Fixture["commit"]>>,
      FileSystem.FileSystem | Path.Path
    >,
  ]
> = [
  [
    "checks on another commit",
    "saw no test",
    (f) => {
      f.state.checked = f.leadSha;
      return f.refusal();
    },
  ],
  [
    "a failing check",
    "vp test failed",
    (f) => {
      f.state.exitCode = 1;
      return f.refusal();
    },
  ],
  [
    "work added after submission",
    "worktree changed",
    (f) => f.commit(f.worker, "late.txt", "late").pipe(Effect.andThen(f.refusal())),
  ],
  [
    "uncommitted worker files",
    "uncommitted changes",
    (f) =>
      f.fs
        .writeFileString(f.path.join(f.worker, "draft.txt"), "draft")
        .pipe(Effect.andThen(f.refusal())),
  ],
  [
    "uncommitted Lead files",
    "Commit or set aside",
    (f) =>
      f.fs
        .writeFileString(f.path.join(f.main, "app.txt"), "mine")
        .pipe(Effect.andThen(f.refusal())),
  ],
  [
    "a Lead branch that moved",
    "branch moved",
    (f) => f.commit(f.main, "next.txt", "next").pipe(Effect.andThen(f.refusal())),
  ],
  [
    "a conflict",
    "conflicts in feature.txt",
    (f) =>
      f
        .commit(f.main, "feature.txt", "other\n")
        .pipe(Effect.flatMap((leadSha) => f.refusal(undefined, { headSha: f.headSha, leadSha }))),
  ],
  [
    "another task changing the same file",
    "T-2 also changes feature.txt",
    (f) =>
      Effect.gen(function* () {
        f.state.overlap = f.path.join(f.root, "sibling");
        yield* f.exec(f.main, "worktree", "add", "-b", "sibling", f.state.overlap);
        yield* f.commit(f.state.overlap, "feature.txt", "sibling\n");
        return yield* f.refusal();
      }),
  ],
  [
    "a merge hook",
    "post-merge hook",
    (f) =>
      Effect.gen(function* () {
        const hooks = f.path.join(f.main, ".git", "hooks");
        yield* f.fs.makeDirectory(hooks, { recursive: true });
        yield* f.fs.writeFileString(f.path.join(hooks, "post-merge"), "exit 0");
        return yield* f.refusal();
      }),
  ],
  [
    "a wrapped command that checks nothing",
    "saw no test",
    (f) => {
      f.state.command = '/bin/zsh -lc "git show --stat"';
      return f.refusal();
    },
  ],
  [
    "a hook file that guards branch updates",
    "reference-transaction hook",
    (f) =>
      Effect.gen(function* () {
        const hooks = f.path.join(f.main, ".git", "hooks");
        yield* f.fs.makeDirectory(hooks, { recursive: true });
        yield* f.fs.writeFileString(f.path.join(hooks, "reference-transaction"), "exit 0");
        return yield* f.refusal();
      }),
  ],
  [
    "a configured hook that guards branch updates",
    "reference-transaction hook",
    (f) =>
      f
        .exec(f.main, "config", "hook.guard.event", "reference-transaction")
        .pipe(
          Effect.andThen(f.exec(f.main, "config", "hook.guard.command", "true")),
          Effect.andThen(f.refusal()),
        ),
  ],
  [
    "the branch's own merge options",
    "own Git merge options",
    (f) =>
      f
        .exec(f.main, "config", "branch.main.mergeOptions", "--squash")
        .pipe(Effect.andThen(f.refusal())),
  ],
  [
    "a sibling worktree that is gone",
    "worktree of T-2",
    (f) => {
      f.state.overlap = f.path.join(f.root, "gone");
      return f.refusal();
    },
  ],
  [
    "a task without commits",
    "no commits of its own",
    (f) =>
      Effect.gen(function* () {
        yield* f.exec(f.worker, "reset", "--hard", "HEAD~1");
        f.state.base = yield* f.exec(f.worker, "rev-parse", "HEAD");
        return yield* f.refusal(undefined, { headSha: f.state.base, leadSha: f.leadSha });
      }),
  ],
  [
    "a detached Lead",
    "not on a branch",
    (f) => f.exec(f.main, "checkout", "--detach").pipe(Effect.andThen(f.refusal())),
  ],
  [
    "a worktree folder that lost its Git link",
    "Could not read",
    (f) => f.fs.remove(f.path.join(f.worker, ".git")).pipe(Effect.andThen(f.refusal())),
  ],
  [
    "a copy of the worktree",
    "not a separate worktree",
    (f) => {
      f.state.worktree = f.path.join(f.root, "copy");
      return f.fs.copy(f.worker, f.state.worktree).pipe(Effect.andThen(f.refusal()));
    },
  ],
  [
    "a commit that lands during the check",
    "changed during the merge check",
    (f) => {
      let calls = 0;
      return f.refusal(() =>
        ++calls === 3
          ? f.commit(f.main, "race.txt", "race").pipe(Effect.asVoid, Effect.orDie)
          : Effect.void,
      );
    },
  ],
  [
    "an ignored file the merge would replace",
    "Git refused",
    (f) =>
      Effect.gen(function* () {
        yield* f.fs.writeFileString(
          f.path.join(f.main, ".git", "info", "exclude"),
          "feature.txt\n",
        );
        yield* f.fs.writeFileString(f.path.join(f.main, "feature.txt"), "private");
        const refused = yield* f.refusal();
        assert.equal(yield* f.fs.readFileString(f.path.join(f.main, "feature.txt")), "private");
        return refused;
      }),
  ],
];

it.effect.each(stops)("leaves the Lead branch alone after %s", ([, message, act]) =>
  Effect.gen(function* () {
    const fixture = yield* mergeFixture();
    assert.include(yield* act(fixture), message);
    // Only a fixture's own commit can have moved the branch. The worker's work never arrived.
    const { exitCode } = yield* (yield* GitVcsDriver).execute({
      cwd: fixture.main,
      operation: "test.merged",
      args: ["merge-base", "--is-ancestor", fixture.headSha, "HEAD"],
      allowNonZeroExit: true,
    });
    assert.equal(exitCode, 1);
    assert.isFalse(yield* fixture.fs.exists(fixture.path.join(fixture.main, ".git", "MERGE_HEAD")));
  }).pipe(Effect.scoped, Effect.provide(mergeLayer)),
);
