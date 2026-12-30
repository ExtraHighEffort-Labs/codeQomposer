import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { unsetInheritedGitRepositoryEnv } from "@t3tools/shared/testing/gitRepositoryEnv";

class ReplayFixtureGitCommandError extends Schema.TaggedError<ReplayFixtureGitCommandError>()(
  "ReplayFixtureGitCommandError",
  {
    command: Schema.String,
    exitCode: Schema.Number,
  },
) {
  override get message(): string {
    return `${this.command} failed with exit ${this.exitCode}.`;
  }
}

// `git commit` otherwise leaves a detached `git maintenance run --auto` behind, which can still
// be writing into `.git` when a test removes the workspace (ENOTEMPTY).
const NO_BACKGROUND_MAINTENANCE = ["-c", "maintenance.auto=false", "-c", "gc.auto=0"];

function runGit(
  cwd: string,
  args: ReadonlyArray<string>,
): Effect.Effect<
  void,
  ReplayFixtureGitCommandError | PlatformError.PlatformError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  return Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const env = unsetInheritedGitRepositoryEnv(process.env, yield* HostProcess.Platform);
    const exitCode = yield* spawner.exitCode(
      ChildProcess.make("git", [...NO_BACKGROUND_MAINTENANCE, ...args], {
        cwd,
        env,
        extendEnv: true,
      }),
    );
    if (Number(exitCode) !== 0) {
      return yield* new ReplayFixtureGitCommandError({
        command: `git ${args.join(" ")}`,
        exitCode: Number(exitCode),
      });
    }
  });
}

export type ReplayWorkspaceFiles = Readonly<Record<string, string>>;

const initializeCheckpointWorkspace = Effect.fn("initializeCheckpointWorkspace")(function* (
  cwd: string,
  fixtureName: string,
  files: ReplayWorkspaceFiles,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* runGit(cwd, ["init"]);
  const config = path.join(cwd, ".git", "config");
  const info = yield* fs.lstat(config);
  if (info.type !== "File" || !Option.contains(info.nlink, 1n)) {
    return yield* PlatformError.systemError({
      _tag: "BadResource",
      module: "FileSystem",
      method: "lstat",
      description: "Expected a private Git config in the new replay workspace.",
    });
  }
  const name = "T3 Code Test";
  const email = "t3code-test@example.com";
  // Only append to Git's fresh core-only config. Let Git replace or reject existing template values.
  if (/^\[core\]\n(?:\t[a-z]+ = (?:0|true|false)\n)+$/i.test(yield* fs.readFileString(config))) {
    yield* fs.writeFileString(config, `[user]\n\tname = ${name}\n\temail = ${email}\n`, {
      flag: "a",
    });
  } else {
    yield* runGit(cwd, ["config", "--file", config, "user.name", name]);
    yield* runGit(cwd, ["config", "--file", config, "user.email", email]);
  }
  yield* fs.writeFileString(path.join(cwd, "README.md"), `# ${fixtureName}\n`);
  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(cwd, relativePath);
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, contents);
  }
  yield* runGit(cwd, ["add", "README.md", ...Object.keys(files)]);
  yield* runGit(cwd, ["commit", "-m", "initial"]);
  return cwd;
});

const removeCheckpointWorkspaceEffect = Effect.fn("removeCheckpointWorkspace")(function* (
  cwd: string,
  created?: FileSystem.File.Info,
) {
  const fs = yield* FileSystem.FileSystem;
  if (created !== undefined) {
    // Detect a reused path after setup fails. The check and removal are not atomic.
    const current = (yield* fs.lstat(cwd).pipe(Effect.option)).valueOrUndefined;
    if (
      created.type !== "Directory" ||
      current?.type !== "Directory" ||
      current.dev !== created.dev ||
      !Option.exists(created.ino, (ino) => ino > 0n && Option.contains(current.ino, ino))
    ) {
      return yield* Effect.logWarning(
        "Skipped replay cleanup because the directory identity could not be verified.",
      );
    }
  }
  yield* fs.remove(cwd, { recursive: true });
});

const makeCheckpointWorkspaceEffect = Effect.fn("makeCheckpointWorkspace")(function* (
  fixtureName: string,
  files: ReplayWorkspaceFiles = {},
) {
  const fs = yield* FileSystem.FileSystem;
  // Ownership passes to the caller or its scope only after setup succeeds.
  return yield* Effect.acquireUseRelease(
    Effect.gen(function* () {
      const cwd = yield* fs.makeTempDirectory({ prefix: `t3-orchestrator-v2-${fixtureName}-` });
      return { cwd, created: yield* fs.lstat(cwd) };
    }),
    ({ cwd }) => initializeCheckpointWorkspace(cwd, fixtureName, files),
    ({ cwd, created }, exit) =>
      Exit.isFailure(exit) ? removeCheckpointWorkspaceEffect(cwd, created) : Effect.void,
  );
});

export const checkpointWorkspace = (fixtureName: string, files?: ReplayWorkspaceFiles) =>
  Effect.acquireRelease(makeCheckpointWorkspaceEffect(fixtureName, files), (cwd) =>
    removeCheckpointWorkspaceEffect(cwd).pipe(Effect.orDie),
  ).pipe(Effect.provide(NodeServices.layer));

export async function makeCheckpointWorkspace(
  fixtureName: string,
  files?: ReplayWorkspaceFiles,
): Promise<string> {
  return await Effect.runPromise(
    makeCheckpointWorkspaceEffect(fixtureName, files).pipe(Effect.provide(NodeServices.layer)),
  );
}
