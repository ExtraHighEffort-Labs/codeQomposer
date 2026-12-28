import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { linkTestDirectory } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { knipCheck } from "./knip-check.ts";

const services = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

it.live("spots an unused export even if an editor restores the file's size and timestamp", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "knip-edit-" });
    const cli = path.join(
      path.dirname(yield* path.fromFileUrl(new URL(import.meta.resolve("knip")))),
      "cli.js",
    );
    yield* fs.writeFileString(path.join(cwd, "package.json"), "{}");
    yield* fs.writeFileString(
      path.join(cwd, "index.ts"),
      'import { a } from "./lib"; console.log(a);',
    );
    const source = path.join(cwd, "lib.ts");
    const check = Effect.fn("test.editKnipSource")(function* (exported: boolean) {
      yield* fs.writeFileString(
        source,
        `export const a = 1; ${exported ? "export" : "      "} const spare = 2;`,
      );
      const time = 1_722_000_000;
      yield* fs.utimes(source, time, time);
      const child = yield* spawner.spawn(
        ChildProcess.make("node", [cli, "--cache", "--include", "exports", "--no-config-hints"], {
          cwd,
          env: { KNIP_DISABLE_RAW_TRANSFER: "1" },
          extendEnv: true,
        }),
      );
      const [status, output] = yield* Effect.all(
        [child.exitCode, Stream.mkString(Stream.decodeText(child.stdout))],
        { concurrency: 2 },
      );
      return { status: Number(status), output };
    });
    assert.strictEqual((yield* check(false)).status, 0);
    const changed = yield* check(true);
    assert.strictEqual(changed.status, 1);
    assert.include(changed.output, "spare");
    assert.strictEqual((yield* check(false)).status, 0);
  }).pipe(Effect.scoped, Effect.provide(services)),
);

const exited = (code: number) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
    exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(code) }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

const CACHES = "node_modules/.cache/knip-check";
const EFFECT = "apps/server/node_modules/effect/package.json";

// A project in a real git repository, checked by a stand-in for Knip that
// writes two cache files, names the first after its run, and reports the name
// it was given.
const makeProject = Effect.fn("test.makeKnipProject")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const temp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-knip-check-" });
  const root = yield* fs.realPath(temp);
  const inRoot = (file: string) => path.join(root, file);
  const write = Effect.fn("test.write")(function* (file: string, content: string) {
    yield* fs.makeDirectory(path.dirname(inRoot(file)), { recursive: true });
    yield* fs.writeFileString(inRoot(file), content);
  });
  const remove = (file: string) => fs.remove(inRoot(file));

  yield* write(".gitignore", "node_modules/\n");
  yield* write("package.json", "{}");
  yield* write("tsconfig.json", "{}");
  yield* write("vite.config.ts", "export default {};\n");
  yield* write("src/a.ts", "export const a = 1;\n");
  yield* write("apps/server/package.json", '{"dependencies":{"effect":"catalog:"}}');
  yield* write(EFFECT, '{"version":"1.0.0"}');
  yield* write("node_modules/.pnpm/lock.yaml", "one");
  // Hooks export GIT_DIR, and a user's own ignore file could hide fixture files.
  yield* write("node_modules/empty.gitconfig", "");
  const environment: Record<string, string> = Object.fromEntries(
    Object.entries(yield* HostProcess.Environment).flatMap(([name, value]) =>
      value === undefined || name.startsWith("GIT_") || name === "KNIP_DISABLE_RAW_TRANSFER"
        ? []
        : [[name, value] as const],
    ),
  );
  const gitEnvironment = {
    ...environment,
    GIT_CONFIG_GLOBAL: inRoot("node_modules/empty.gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.excludesFile",
    GIT_CONFIG_VALUE_0: inRoot("node_modules/empty.gitconfig"),
  };
  const created = yield* spawner.exitCode(
    ChildProcess.make("git", ["init"], { cwd: root, env: gitEnvironment }),
  );
  assert.strictEqual(Number(created), 0);

  // What each run asked Knip to scan, without its cache and profile paths.
  const scans: Array<string> = [];
  const check = Effect.fn("test.knipCheck")(function* (
    run: string,
    options: {
      readonly exitCode?: number;
      readonly fresh?: boolean;
      readonly profile?: string;
      readonly during?: Effect.Effect<void, PlatformError.PlatformError>;
    } = {},
  ) {
    let restored: string | undefined;
    let knipProfile: string | undefined;
    const fakeKnip = ChildProcessSpawner.make((command) => {
      if (command._tag !== "StandardCommand" || command.command !== "node") {
        return spawner.spawn(ChildProcess.setEnv(command, gitEnvironment));
      }
      const args = command.args.map(String);
      const split = args.indexOf("--preprocessor-options");
      const { exportWorkspaces, profile } = JSON.parse(args[split + 1]!);
      const [cached, , folder, ...rest] = args.slice(split + 2);
      scans.push(JSON.stringify([args.slice(0, split), exportWorkspaces, rest]));
      knipProfile = profile;
      return Effect.gen(function* () {
        if (cached !== undefined && folder !== undefined) {
          const cache = path.join(folder, "root");
          restored = yield* fs.readFileString(cache).pipe(Effect.orElseSucceed(() => undefined));
          yield* fs.writeFileString(cache, run);
          yield* fs.writeFileString(path.join(folder, "globs"), run);
        }
        if (options.during) yield* options.during;
        if (profile) yield* fs.writeFileString(profile, '["phases"]');
        return exited(options.exitCode ?? 0);
      });
    });
    const exitCode = yield* knipCheck({
      cwd: Option.some(root),
      fresh: options.fresh ?? false,
      profile: Option.fromUndefinedOr(options.profile),
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fakeKnip),
      Effect.provideService(HostProcess.Environment, environment),
    );
    if (knipProfile !== undefined) {
      assert.isFalse(yield* fs.exists(path.dirname(knipProfile)), "its folder is deleted");
    }
    return { exitCode: Number(exitCode), restored };
  });
  const caches = fs.readDirectory(inRoot(CACHES));
  return { caches, check, environment, inRoot, remove, scans, write };
});

it.live("reuses a cache only for the exact inputs it was made from, detours included", () =>
  Effect.gen(function* () {
    const { check, environment, remove, scans, write } = yield* makeProject();
    const otherTransferMode = (yield* HostProcess.isWindows) ? "0" : "1";
    assert.isUndefined((yield* check("start")).restored);
    let last = "start";
    const lock = "node_modules/.pnpm/lock.yaml";
    const effect = '{"version":"1.0.0"}';
    const detours = [
      ["added file", write("src/b.ts", ""), remove("src/b.ts")],
      ["deleted file", remove("src/a.ts"), write("src/a.ts", "export const a = 1;\n")],
      ["manifest", write("package.json", '{"name":"x"}'), write("package.json", "{}")],
      ["tsconfig", write("tsconfig.json", '{"files":[]}'), write("tsconfig.json", "{}")],
      [
        "import alias",
        write("vite.config.ts", 'export default { resolve: { alias: { "~": "/src" } } };\n'),
        write("vite.config.ts", "export default {};\n"),
      ],
      ["install", write(lock, "two"), write(lock, "one")],
      ["Effect build", write(EFFECT, '{"version":"1.0.1"}'), write(EFFECT, effect)],
      ["unreadable Effect build", write(EFFECT, "{"), write(EFFECT, effect)],
      [
        "raw transfer",
        Effect.sync(() => {
          environment.KNIP_DISABLE_RAW_TRANSFER = otherTransferMode;
        }),
        Effect.sync(() => {
          delete environment.KNIP_DISABLE_RAW_TRANSFER;
        }),
      ],
    ] as const;
    for (const [name, change, revert] of detours) {
      yield* change;
      assert.isUndefined((yield* check(name)).restored, name);
      yield* revert;
      assert.strictEqual((yield* check(`after ${name}`)).restored, last, name);
      last = `after ${name}`;
    }
    assert.lengthOf(new Set(scans), 1, "every run scans the whole project");
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it.live("saves no cache from a crash or a changing tree, and uses none that is incomplete", () =>
  Effect.gen(function* () {
    const { caches, check, remove, write } = yield* makeProject();
    yield* check("changed", { during: write("src/b.ts", "") });
    yield* remove("src/b.ts");
    assert.isUndefined((yield* check("clean")).restored);

    assert.deepStrictEqual(yield* check("crashed", { exitCode: 2 }), {
      exitCode: 2,
      restored: "clean",
    });
    // Unused code is a finished scan, so its cache is good and its exit code still fails.
    assert.deepStrictEqual(yield* check("issues", { exitCode: 1 }), {
      exitCode: 1,
      restored: "clean",
    });
    assert.isUndefined((yield* check("fresh", { fresh: true })).restored);
    assert.strictEqual((yield* check("last")).restored, "fresh");

    const [only, ...others] = yield* caches;
    assert.isEmpty(others);
    yield* remove(`${CACHES}/${only}/globs`);
    assert.isUndefined((yield* check("incomplete")).restored);
    assert.strictEqual((yield* check("repaired")).restored, "incomplete");
    const [current] = yield* caches;
    yield* write(`${CACHES}/${current}/root`, "x".repeat("repaired".length));
    assert.isUndefined((yield* check("same-length corruption")).restored);
    assert.strictEqual((yield* check("verified")).restored, "same-length corruption");
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it.live("keeps three caches and deletes only folders it made", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { caches, check, inRoot, write } = yield* makeProject();
    const linked = `${"f".repeat(64)}-linked`;
    const foreign = {
      "notes.txt": "notes.txt",
      ".keep": ".keep",
      "keep-me": "keep-me/saved",
      // Right name, but no cache yet: another run may be using it.
      [`${"0".repeat(64)}-active`]: `${"0".repeat(64)}-active/root`,
      [`${"1".repeat(64)}-pinned`]: `${"1".repeat(64)}-pinned/.keep`,
      [`${"2".repeat(64)}-too-long`]: `${"2".repeat(64)}-too-long/saved`,
    };
    for (const file of Object.values(foreign)) yield* write(`${CACHES}/${file}`, "{}");
    yield* write(`${CACHES}/${"1".repeat(64)}-pinned/saved`, "{}");
    yield* write("node_modules/outside/saved", "{}");
    linkTestDirectory(inRoot("node_modules/outside"), inRoot(`${CACHES}/${linked}`));

    for (const run of ["1", "2", "3", "4"]) {
      yield* write("package.json", `{"version":"${run}"}`);
      yield* check(run);
    }
    const left = yield* caches;
    assert.includeMembers(left, [...Object.keys(foreign), linked]);
    assert.lengthOf(left, Object.keys(foreign).length + 1 + 3);
    assert.isTrue(yield* fs.exists(inRoot("node_modules/outside/saved")));

    yield* write("package.json", '{"version":"2"}');
    assert.strictEqual((yield* check("2 again")).restored, "2");
    yield* write("package.json", '{"version":"1"}');
    assert.isUndefined((yield* check("1 again")).restored);
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it.live("writes only the profile it was given, and a failed write leaves the result alone", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { check, inRoot, write } = yield* makeProject();
    const profile = inRoot("node_modules/profiles/run.json");
    yield* write("node_modules/profiles/run.json.knip", "not ours");
    assert.strictEqual((yield* check("profiled", { exitCode: 1, profile })).exitCode, 1);
    const written = JSON.parse(yield* fs.readFileString(profile));
    assert.strictEqual(written.exitCode, 1);
    assert.deepStrictEqual(written.caches, { restored: false, saved: true });
    assert.deepStrictEqual(written.knip, ["phases"]);
    const folder = yield* fs.readDirectory(inRoot("node_modules/profiles"));
    assert.sameMembers(folder, ["run.json", "run.json.knip"]);
    assert.strictEqual(yield* fs.readFileString(`${profile}.knip`), "not ours");

    const blocked = inRoot("package.json/run.json");
    assert.deepStrictEqual(yield* check("blocked", { profile: blocked }), {
      exitCode: 0,
      restored: "profiled",
    });
  }).pipe(Effect.scoped, Effect.provide(services)),
);
