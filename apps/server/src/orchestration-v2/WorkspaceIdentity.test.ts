import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { compare } from "./WorkspaceIdentity.ts";

const REF = "refs/t3/checkpoints/attempt";

/** A repository as an attempt left it, with the checkpoint the server captures: no parent before the first commit. */
const finishedAttempt = Effect.fn("test.finishedAttempt")(function* (commits: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { run } = yield* ProcessRunner.make();
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "cq-identity-git-" });
  const git = Effect.fn("test.git")(function* (...args: string[]) {
    const result = yield* run({
      command: "git",
      args: ["-c", "user.name=Fixture", "-c", "user.email=test@localhost", ...args],
      cwd,
    });
    expect(result.code).toBe(0);
    return result.stdout.trim();
  });
  const write = (name: string, text: string) => fs.writeFileString(path.join(cwd, name), text);
  yield* git("init", "-q");
  yield* write(".gitignore", "*.log\n");
  yield* write("app.js", "one\n");
  if (commits) {
    yield* git("add", "-A");
    yield* git("commit", "-qm", "base");
  }
  yield* write("app.js", "two\n");
  yield* git("add", "-A");
  const tree = yield* git("write-tree");
  const commit = yield* git(
    "commit-tree",
    tree,
    ...(commits ? ["-p", "HEAD"] : []),
    "-m",
    "Recorded",
  );
  yield* git("update-ref", REF, commit);
  return { git, write, compare: compare({ fs, path, run }, cwd, { kind: "git", ref: REF }) };
});
type Attempt = Effect.Success<ReturnType<typeof finishedAttempt>>;

it.live.each([
  { since: "nothing happened", commits: true, act: () => Effect.void },
  { since: "nothing happened before the first commit", commits: false, act: () => Effect.void },
  {
    since: "a tool wrote ignored files before the first commit",
    commits: false,
    act: ({ write }: Attempt) => write("server.log", "started"),
  },
])("recognizes the files an attempt left when $since", ({ commits, act }) =>
  Effect.gen(function* () {
    const attempt = yield* finishedAttempt(commits);
    yield* act(attempt);
    expect(yield* attempt.compare).toMatchObject({
      matches: true,
      state: expect.stringMatching(/^Matched · /),
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live.each([
  {
    since: "a file was edited before the first commit",
    commits: false,
    act: ({ write }: Attempt) => write("app.js", "three\n"),
    detail: /^1 file changed since this attempt: app\.js\.$/,
  },
  {
    since: "files were edited and added",
    commits: true,
    act: ({ write }: Attempt) =>
      write("app.js", "three\n").pipe(Effect.andThen(write("generated.json", "{}"))),
    detail: /^2 files changed since this attempt: app\.js, generated\.json\.$/,
  },
  {
    since: "the same files became the first commit",
    commits: false,
    act: ({ git }: Attempt) => git("commit", "-qm", "first"),
    detail:
      /^No file changed since this attempt, but the current commit did: none → [0-9a-f]{10}\.$/,
  },
  {
    since: "another commit was made of the same files",
    commits: true,
    act: ({ git }: Attempt) => git("commit", "-qm", "next"),
    detail:
      /^No file changed since this attempt, but the current commit did: [0-9a-f]{10} → [0-9a-f]{10}\.$/,
  },
  {
    since: "the branch was left for one without commits",
    commits: true,
    act: ({ git }: Attempt) => git("checkout", "-q", "--orphan", "empty"),
    detail:
      /^No file changed since this attempt, but the current commit did: [0-9a-f]{10} → none\.$/,
  },
])("refuses the workspace and says why when $since", ({ commits, act, detail }) =>
  Effect.gen(function* () {
    const attempt = yield* finishedAttempt(commits);
    yield* act(attempt);
    expect(yield* attempt.compare).toMatchObject({
      matches: false,
      code: "workspace_changed",
      detail: expect.stringMatching(detail),
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
