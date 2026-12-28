import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { linkTestDirectory } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  resourceMonitorInputs,
  webBuildEnvironment,
  webBundleInputs,
  withLocalBuildCache,
} from "./local-build-cache.ts";
import { buildWithGraph } from "./local-web-build.ts";

const services = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

const CACHE = "node_modules/.cache/local-desktop-build";
const DIST = "apps/web/dist";
const INSTALLED = "node_modules/dep/index.js";
const FILES = {
  ".gitignore": "node_modules/\napps/*/dist\n.env.local\n",
  "apps/web/src/main.ts": "export const a = 1;\n",
  "apps/server/src/index.ts": "one",
  "apps/server/src/device/deviceToolVersions.json": "{}",
  "apps/mobile/src/a.ts": "one",
  "apps/mobile/package.json": '{"version":"1"}',
  "apps/mobile/LICENSE": "one",
  "apps/mobile-nitro/Modules/x/package.json": '{"version":"1"}',
  "third-party-licenses.config.json": '{"customNotices":[{"noticeFile":"apps/mobile/LICENSE"}]}',
  "patches/dep.patch": "one",
  "pnpm-lock.yaml": "one",
  "native/resource-monitor/Cargo.lock": "one",
  "native/resource-monitor/build.rs": "one",
  "native/resource-monitor/src/main.rs": "one",
  "node_modules/.pnpm/lock.yaml": "one",
  "node_modules/.modules.yaml": "one",
  [INSTALLED]: "one",
};

const exited = (code: number, stdout: string) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
    exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(code) }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(new TextEncoder().encode(stdout)),
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

const assign = <T extends object>(target: T, values: Partial<T>) =>
  Effect.sync(() => {
    Object.assign(target, values);
  });

// A project in a real git repository. Every write leaves the same modification
// time, so only a file's content can tell two versions apart.
const makeProject = Effect.fn("test.makeLocalBuildProject")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const temp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-local-build-cache-" });
  const root = yield* fs.realPath(temp);
  const inRoot = (file: string) => path.join(root, file);
  const write = Effect.fn("test.write")(function* (file: string, content: string) {
    yield* fs.makeDirectory(path.dirname(inRoot(file)), { recursive: true });
    yield* fs.writeFileString(inRoot(file), content);
    yield* fs.utimes(inRoot(file), 1_722_000_000, 1_722_000_000);
  });
  const remove = (file: string) => fs.remove(inRoot(file), { recursive: true });
  const blank = (file: string) =>
    fs
      .readFileString(inRoot(file))
      .pipe(Effect.flatMap((content) => write(file, "x".repeat(content.length))));
  /** A detour through different content of the same length. */
  const edit = (file: keyof typeof FILES) =>
    [`edited ${file}`, blank(file), write(file, FILES[file])] as const;

  for (const [file, content] of Object.entries(FILES)) yield* write(file, content);

  // Hooks export GIT_DIR, and a user's own ignore file could hide fixture files.
  yield* write("node_modules/empty.gitconfig", "");
  const gitEnvironment = {
    ...Object.fromEntries(
      Object.entries(yield* HostProcess.Environment).flatMap(([name, value]) =>
        value === undefined || name.startsWith("GIT_") ? [] : [[name, value] as const],
      ),
    ),
    GIT_CONFIG_GLOBAL: inRoot("node_modules/empty.gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.excludesFile",
    GIT_CONFIG_VALUE_0: inRoot("node_modules/empty.gitconfig"),
  };
  const tools: Record<string, string> = { rustc: "rustc 1.90.0", cargo: "cargo 1.90.0" };
  const spawner = ChildProcessSpawner.make((command) => {
    const name = command._tag === "StandardCommand" ? command.command : "";
    if (name !== "rustc" && name !== "cargo") {
      return realSpawner.spawn(ChildProcess.setEnv(command, gitEnvironment));
    }
    const version = tools[name] ?? "";
    return Effect.succeed(exited(version === "" ? 1 : 0, version));
  });
  for (const args of [["init"], ["add", "."]]) {
    const exitCode = yield* spawner.exitCode(ChildProcess.make("git", args, { cwd: root }));
    assert.strictEqual(Number(exitCode), 0);
  }

  const host: Record<string, string | undefined> = { PATH: "one" };
  const set: Record<string, string> = {
    APP_VERSION: "1.0.0",
    VITE_CODEQOMPOSER_BUILD_COMMIT: "abc",
  };
  const dist = inRoot(DIST);
  const runWeb = Effect.fn("test.runWebBuild")(function* (
    content: string,
    during: Effect.Effect<void, PlatformError.PlatformError | string> = Effect.void,
  ) {
    const result = yield* withLocalBuildCache({
      repoRoot: root,
      kind: "web",
      outputDir: dist,
      inputs: webBundleInputs({ repoRoot: root, env: webBuildEnvironment(host, set) }),
      build: Effect.gen(function* () {
        yield* fs.remove(dist, { recursive: true, force: true });
        yield* write(`${DIST}/index.html`, content);
        yield* write(`${DIST}/assets/app.js`, content);
        yield* during;
        return [inRoot("apps/web/src/main.ts"), inRoot(INSTALLED)];
      }),
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
    const output = yield* fs.readFileString(path.join(dist, "index.html"));
    assert.strictEqual(yield* fs.readFileString(path.join(dist, "assets/app.js")), output);
    assert.sameMembers(yield* fs.readDirectory(dist, { recursive: true }), [
      "index.html",
      "assets",
      path.join("assets", "app.js"),
    ]);
    return { result, output };
  });
  const entries = fs.readDirectory(inRoot(CACHE)).pipe(Effect.orElseSucceed(() => []));
  return { blank, edit, entries, host, inRoot, remove, root, runWeb, set, spawner, tools, write };
});

it.live("reuses a web build only for the exact inputs it was made from, detours included", () =>
  Effect.gen(function* () {
    const { blank, edit, entries, host, remove, runWeb, set, write } = yield* makeProject();
    const main = "apps/web/src/main.ts";
    const manifest = "apps/mobile/package.json";
    assert.deepStrictEqual(yield* runWeb("start"), { result: "built", output: "start" });
    const reused = { result: "reused", output: "start" } as const;
    assert.deepStrictEqual(yield* runWeb("unused"), reused);

    const misses = [
      edit(main),
      ["new file", write("apps/web/src/b.ts", ""), remove("apps/web/src/b.ts")],
      ["deleted file", remove(main), write(main, FILES[main])],
      ["root .env.local", write(".env.local", "A=1"), remove(".env.local")],
      ["web .env.local", write("apps/web/.env.local", "A=1"), Effect.void],
      ["edited .env.local", write("apps/web/.env.local", "A=2"), remove("apps/web/.env.local")],
      edit("patches/dep.patch"),
      edit("pnpm-lock.yaml"),
      edit("node_modules/.pnpm/lock.yaml"),
      edit("node_modules/.modules.yaml"),
      edit("apps/server/src/device/deviceToolVersions.json"),
      edit("apps/mobile/LICENSE"),
      edit(manifest),
      edit("apps/mobile-nitro/Modules/x/package.json"),
      ["new manifest", write("infra/new/package.json", "{}"), remove("infra/new/package.json")],
      ["deleted manifest", remove(manifest), write(manifest, FILES[manifest])],
      ["variable", assign(host, { VITE_THEME: "a" }), assign(host, { VITE_THEME: undefined })],
      ["version", assign(set, { APP_VERSION: "1.0.1" }), assign(set, { APP_VERSION: "1.0.0" })],
      [
        "commit",
        assign(set, { VITE_CODEQOMPOSER_BUILD_COMMIT: "abd" }),
        assign(set, { VITE_CODEQOMPOSER_BUILD_COMMIT: "abc" }),
      ],
    ] as const;
    for (const [name, change, revert] of misses) {
      yield* change;
      assert.deepStrictEqual(yield* runWeb(name), { result: "built", output: name });
      yield* revert;
      if (name === "web .env.local") continue;
      assert.deepStrictEqual(yield* runWeb("unused"), reused, name);
    }

    const hits = [
      ["server source", blank("apps/server/src/index.ts")],
      ["mobile source", blank("apps/mobile/src/a.ts")],
      ["unlisted variable", assign(host, { T3CODE_THREAD_ID: "1" })],
      ["machine variable", assign(host, { PATH: "two" })],
    ] as const;
    for (const [name, change] of hits) {
      yield* change;
      assert.deepStrictEqual(yield* runWeb("unused"), reused, name);
    }

    const saved = yield* entries;
    const unsafe = [
      [
        "preload",
        assign(host, { NODE_OPTIONS: "--import x" }),
        assign(host, { NODE_OPTIONS: undefined }),
      ],
      [
        "unknown commit",
        assign(set, { VITE_CODEQOMPOSER_BUILD_COMMIT: "unknown" }),
        assign(set, { VITE_CODEQOMPOSER_BUILD_COMMIT: "abc" }),
      ],
    ] as const;
    for (const [name, change, revert] of unsafe) {
      yield* change;
      assert.strictEqual((yield* runWeb(name)).result, "built", name);
      assert.strictEqual((yield* runWeb(name)).result, "built", name);
      yield* revert;
    }
    assert.sameMembers(yield* entries, saved);
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it.live("restores a changed output, and rebuilds if a saved copy or installed file differs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { blank, entries, inRoot, remove, runWeb, write } = yield* makeProject();
    yield* runWeb("start");
    const outputs = [
      ["changed", blank(`${DIST}/index.html`)],
      ["extra", write(`${DIST}/extra.js`, "")],
      ["deleted", remove(`${DIST}/assets/app.js`)],
      [
        "linked",
        remove(DIST).pipe(
          Effect.andThen(
            Effect.sync(() => linkTestDirectory(inRoot("node_modules/dep"), inRoot(DIST))),
          ),
        ),
      ],
    ] as const;
    for (const [name, change] of outputs) {
      yield* change;
      const run = yield* runWeb("unused");
      assert.deepStrictEqual(run, { result: "reused", output: "start" }, name);
      assert.strictEqual((yield* fs.lstat(inRoot(DIST))).type, "Directory", name);
    }
    assert.strictEqual(yield* fs.readFileString(inRoot(INSTALLED)), "one");

    const damages = [
      ["changed copy", (entry: string) => blank(`${entry}/files/index.html`)],
      ["truncated copy", (entry: string) => fs.truncate(inRoot(`${entry}/files/index.html`), 1)],
      ["incomplete copy", (entry: string) => remove(`${entry}/files/assets/app.js`)],
      ["extra file in the copy", (entry: string) => write(`${entry}/files/extra.js`, "")],
      ["malformed receipt", (entry: string) => write(`${entry}/receipt.json`, "{")],
      [
        "empty receipt",
        (entry: string) => write(`${entry}/receipt.json`, '{"outputs":{},"dependencies":{}}'),
      ],
      ["edited installed file", () => blank(INSTALLED)],
      ["removed installed file", () => remove(INSTALLED)],
    ] as const;
    for (const [name, damage] of damages) {
      const [entry, ...others] = yield* entries;
      assert.isEmpty(others, name);
      yield* damage(`${CACHE}/${entry}`);
      yield* remove(DIST);
      assert.deepStrictEqual(yield* runWeb(name), { result: "built", output: name });
      assert.deepStrictEqual(yield* runWeb("unused"), { result: "reused", output: name });
    }
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it.live("saves nothing from a changing tree or a failed build, and builds without a cache", () =>
  Effect.gen(function* () {
    const { blank, entries, runWeb, write } = yield* makeProject();
    const changing = yield* runWeb("changing", blank("apps/web/src/main.ts"));
    assert.strictEqual(changing.result, "built");
    assert.strictEqual(yield* Effect.flip(runWeb("failed", Effect.fail("boom"))), "boom");
    assert.isEmpty(yield* entries);

    yield* write(CACHE, "a file where the cache folder belongs");
    assert.deepStrictEqual(yield* runWeb("blocked"), { result: "built", output: "blocked" });
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it.live("keeps the three builds used last and deletes only folders it made", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { entries, inRoot, runWeb, set, write } = yield* makeProject();
    const linked = `web-${"f".repeat(64)}-linked`;
    const foreign = {
      "notes.txt": "notes.txt",
      "keep-me": "keep-me/receipt.json",
      [`web-${"0".repeat(64)}-pinned`]: `web-${"0".repeat(64)}-pinned/.keep`,
      [`web-${"1".repeat(64)}-too-long`]: `web-${"1".repeat(64)}-too-long/receipt.json`,
      [`resource-monitor-${"2".repeat(64)}-others`]: `resource-monitor-${"2".repeat(64)}-others/a`,
    };
    for (const file of Object.values(foreign)) yield* write(`${CACHE}/${file}`, "{}");
    yield* write(`${CACHE}/web-${"3".repeat(64)}-killed/files/index.html`, "unfinished");
    yield* write("node_modules/outside/receipt.json", "{}");
    linkTestDirectory(inRoot("node_modules/outside"), inRoot(`${CACHE}/${linked}`));

    const runs = [
      ["1", "built"],
      ["2", "built"],
      ["3", "built"],
      ["1", "reused"],
      ["4", "built"],
      ["1", "reused"],
      ["3", "reused"],
    ] as const;
    for (const [version, result] of runs) {
      set.APP_VERSION = version;
      assert.deepStrictEqual(yield* runWeb(version), { result, output: version });
    }
    const left = yield* entries;
    assert.includeMembers(left, [...Object.keys(foreign), linked]);
    assert.lengthOf(left, Object.keys(foreign).length + 1 + 3);
    assert.isTrue(yield* fs.exists(inRoot("node_modules/outside/receipt.json")));
    set.APP_VERSION = "2";
    assert.strictEqual((yield* runWeb("2 again")).result, "built");
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it.live("identifies a resource monitor build by its sources, settings and toolchain", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { blank, edit, inRoot, remove, root, spawner, tools, write } = yield* makeProject();
    const environment: Record<string, string | undefined> = {
      Cargo_Home: inRoot("node_modules/cargo-home"),
      ProgramFiles: inRoot("node_modules/programs"),
    };
    const input = {
      repoRoot: root,
      rustTarget: "x86_64-pc-windows-msvc",
      buildArgs: ["build", "--release"],
    };
    const key = resourceMonitorInputs(input).pipe(
      Effect.map((inputs) => inputs.key),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcess.Environment, environment),
    );
    const install = (folder: string) => {
      const target = `node_modules/programs/${folder}`;
      const created = fs.makeDirectory(inRoot(target), { recursive: true });
      return [folder, created, remove(target)] as const;
    };
    const start = yield* key;
    const seen = new Set([start]);
    const added = "native/resource-monitor/src/b.rs";
    const changes = [
      edit("native/resource-monitor/src/main.rs"),
      edit("native/resource-monitor/Cargo.lock"),
      edit("native/resource-monitor/build.rs"),
      ["new file", write(added, ""), remove(added)],
      ["config", write(".cargo/config.toml", "a"), remove(".cargo/config.toml")],
      [
        "home config",
        write("node_modules/cargo-home/config.toml", "a"),
        remove("node_modules/cargo-home/config.toml"),
      ],
      [
        "target",
        assign(input, { rustTarget: "aarch64-pc-windows-msvc" }),
        assign(input, { rustTarget: "x86_64-pc-windows-msvc" }),
      ],
      [
        "build arguments",
        assign(input, { buildArgs: ["build"] }),
        assign(input, { buildArgs: ["build", "--release"] }),
      ],
      ["rustc", assign(tools, { rustc: "rustc 1.91.0" }), assign(tools, { rustc: "rustc 1.90.0" })],
      [
        "flags",
        assign(environment, { RUSTFLAGS: "-g" }),
        assign(environment, { RUSTFLAGS: undefined }),
      ],
      install("Microsoft Visual Studio/2022/BuildTools/VC/Tools/MSVC/14.50.1"),
      install("Windows Kits/10/Lib/10.0.26100.0"),
    ] as const;
    for (const [name, change, revert] of changes) {
      yield* change;
      const changed = yield* key;
      assert.isFalse(seen.has(changed), name);
      seen.add(changed);
      yield* revert;
      assert.strictEqual(yield* key, start, name);
    }
    yield* blank("apps/web/src/main.ts");
    yield* assign(environment, { CARGO_TARGET_DIR: "elsewhere", CCACHE_DIR: "elsewhere" });
    assert.strictEqual(yield* key, start);

    yield* assign(tools, { rustc: "" });
    assert.include(yield* Effect.flip(key), "rustc");
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it("gives the web build only variables that are hashed or cannot change its output", () => {
  const host = {
    Path: "bin",
    vite_theme: "dark",
    app_version: "old",
    CI: undefined,
    T3CODE_THREAD_ID: "1",
    GH_TOKEN: "secret",
  };
  assert.deepStrictEqual(webBuildEnvironment(host, { APP_VERSION: "new" }), {
    Path: "bin",
    vite_theme: "dark",
    APP_VERSION: "new",
  });
});

it.live("lists the installed and worker-only files a web build read", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-local-web-build-" }),
    );
    const files = {
      "vite.config.js": 'export default { logLevel: "silent" };\n',
      "index.html": '<script type="module" src="/src/main.js"></script>\n',
      "src/main.js": [
        'import { value } from "dep";',
        "console.log(value);",
        'new Worker(new URL("./worker.js", import.meta.url), { type: "module" });',
        "",
      ].join("\n"),
      "src/worker.js": 'import { only } from "./only-worker.js";\nself.postMessage(only);\n',
      "src/only-worker.js": 'export const only = "worker";\n',
      "node_modules/dep/index.js": 'export const value = "installed";\n',
    };
    const others = {
      "package.json": '{"type":"module"}',
      "node_modules/dep/package.json": '{"name":"dep","type":"module","exports":"./index.js"}',
    };
    for (const [file, content] of Object.entries({ ...files, ...others })) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
      yield* fs.writeFileString(path.join(root, file), content);
    }
    const graph = yield* buildWithGraph(root);
    assert.includeMembers(
      graph,
      Object.keys(files).map((file) => path.join(root, file)),
    );
    for (const file of graph) {
      assert.isTrue(path.isAbsolute(file) && !file.includes("\0") && !file.includes("?"), file);
    }
    assert.isTrue(yield* fs.exists(path.join(root, "dist/index.html")));
  }).pipe(Effect.scoped, Effect.provide(services)),
);
