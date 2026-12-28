import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export interface LocalBuildInputs {
  /** SHA-256 over every input known before the build. */
  readonly key: string;
  /** Absolute paths whose contents `key` already covers. */
  readonly files: ReadonlySet<string>;
}

type Variables = Readonly<Record<string, string | undefined>>;
type OutputDigests = Readonly<Record<string, string>>;

/** Path and digest of each file, in order. The reason for a failure names the file. */
const digestFiles = Effect.fn("localBuildCache.digestFiles")(function* (
  files: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const digest = yield* Digest.Digest;
  return yield* Effect.forEach(
    files,
    (file) =>
      fs.readFile(file).pipe(
        Effect.flatMap((bytes) => digest.digestHex(Digest.sha256, bytes)),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("missing")),
        Effect.map((hash) => [file, hash] as const),
        Effect.mapError(() => `cannot read ${file}`),
      ),
    { concurrency: 32 },
  );
});

const encodeInputs = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const makeInputs = Effect.fn("localBuildCache.makeInputs")(function* (
  files: ReadonlyArray<string>,
  values: Readonly<Record<string, string | ReadonlyArray<string>>>,
) {
  const digest = yield* Digest.Digest;
  const unique = new Set(files);
  // Sorted, because staging a file moves it within Git's listing.
  const digests = yield* digestFiles([...unique].sort());
  const encoded = yield* encodeInputs({ values, digests }).pipe(
    Effect.mapError(() => "cannot encode the inputs"),
  );
  const key = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(encoded));
  const inputs: LocalBuildInputs = { key, files: unique };
  return inputs;
});

const readOutput = Effect.fn("localBuildCache.readOutput")(
  function* (command: string, args: ReadonlyArray<string>, cwd: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(command, args, { cwd, stderr: "ignore" }),
    );
    const [stdout, exitCode] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
      { concurrency: 2 },
    );
    if (exitCode !== 0) return yield* Effect.fail(`exit code ${exitCode}`);
    return stdout;
  },
  (effect, command) =>
    effect.pipe(
      Effect.scoped,
      Effect.mapError((error) => `cannot run ${command}: ${String(error)}`),
    ),
);

/** Tracked, untracked and new files, without ignored ones. */
const listFiles = Effect.fn("localBuildCache.listFiles")(function* (
  repoRoot: string,
  pathspecs: ReadonlyArray<string>,
) {
  const path = yield* Path.Path;
  const listed = yield* readOutput(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...pathspecs],
    repoRoot,
  );
  return listed
    .split("\0")
    .filter((file) => file !== "")
    .map((file) => path.resolve(repoRoot, file));
});

const findVariable = (variables: Variables, name: string) =>
  Object.entries(variables).find(([key]) => key.toUpperCase() === name)?.[1] ?? "";

const listVariables = (variables: Variables, included: (name: string) => boolean) =>
  Object.entries(variables)
    .filter(([name, value]) => value !== undefined && included(name.toUpperCase()))
    .map(([name, value]) => `${name.toUpperCase()}=${value}`)
    .sort();

// Passed to the web build but not hashed, because they do not change its output.
const MACHINE_VARIABLES = new Set(
  (
    "PATH PATHEXT SYSTEMROOT SYSTEMDRIVE WINDIR COMSPEC TEMP TMP TMPDIR USERPROFILE HOME " +
    "HOMEDRIVE HOMEPATH APPDATA LOCALAPPDATA PROGRAMDATA NUMBER_OF_PROCESSORS " +
    "PROCESSOR_ARCHITECTURE OS GOMAXPROCS GOMEMLIMIT RAYON_NUM_THREADS"
  ).split(" "),
);
// T3CODE_BUILT_DEV is left out because it turns a build into a watcher that never ends.
const BUILD_VARIABLE =
  /^(?:(?:VITE_|GT_|BROWSERSLIST).*|APP_VERSION|CODEQOMPOSER_BUILD|GITHUB_REPOSITORY|NODE_ENV|NODE_OPTIONS|CI|TZ|T3CODE_(?:DESKTOP_UPDATE_REPOSITORY|WEB_SOURCEMAP|SINGLE_ORIGIN_DEV))$/;
const MEMORY_OPTIONS = /^(?:\s*--max[-_](?:old|semi)[-_]space[-_]size(?:=|\s+)\d+(?=\s|$))*\s*$/;

/** The whole environment of the local web build: allowed host variables, then `set` on top. */
export function webBuildEnvironment(
  host: Variables,
  set: Readonly<Record<string, string>>,
): Record<string, string> {
  const replaced = new Set(Object.keys(set).map((name) => name.toUpperCase()));
  const kept = Object.entries(host).flatMap(([name, value]) => {
    const upper = name.toUpperCase();
    const allowed = MACHINE_VARIABLES.has(upper) || BUILD_VARIABLE.test(upper);
    return value !== undefined && allowed && !replaced.has(upper) ? [[name, value] as const] : [];
  });
  return { ...Object.fromEntries(kept), ...set };
}

// Exclusions only, so that a new folder counts until someone lists it here.
const WEB_SOURCES = [
  ".",
  ":(exclude,glob).*/**",
  ...[
    "docs",
    "evals",
    "infra",
    "native",
    "apps/docs",
    "apps/marketing",
    "apps/mobile",
    "apps/mobile-nitro",
    "apps/server/src",
    "apps/desktop/src",
  ].map((folder) => `:(exclude)${folder}`),
];
// Every workspace takes part in resolution, including those whose sources are excluded.
const WORKSPACE_MANIFESTS = [":(glob)**/package.json", ":(exclude,glob).*/**"];

const Notices = Schema.optional(
  Schema.Array(
    Schema.Struct({
      noticeFile: Schema.optional(Schema.String),
      noticeFiles: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
);
const decodeLicenseConfig = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ customNotices: Notices, packageOverrides: Notices })),
);

/** Files the license plugin copies into the bundle. Some are in folders WEB_SOURCES excludes. */
const listNoticeFiles = Effect.fn("localBuildCache.listNoticeFiles")(function* (repoRoot: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { customNotices = [], packageOverrides = [] } = yield* fs
    .readFileString(path.join(repoRoot, "third-party-licenses.config.json"))
    .pipe(
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("{}")),
      Effect.flatMap(decodeLicenseConfig),
      Effect.mapError(() => "cannot read the third-party license config"),
    );
  return [...customNotices, ...packageOverrides]
    .flatMap(({ noticeFile, noticeFiles = [] }) =>
      noticeFile === undefined ? noticeFiles : [noticeFile, ...noticeFiles],
    )
    .map((file) => path.resolve(repoRoot, file));
});

/** Git ignores these, but Vite and loadRepoEnv read them. */
const listEnvFiles = Effect.fn("localBuildCache.listEnvFiles")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs
    .readDirectoryEntries(folder)
    .pipe(Effect.mapError(() => `cannot list ${folder}`));
  return entries
    .filter(({ name, type }) => type !== "Directory" && name.toLowerCase().startsWith(".env"))
    .map(({ name }) => path.join(folder, name));
});

/** Fails with a reason when an input cannot be read or reuse would be unsafe. */
export const webBundleInputs = Effect.fn("localBuildCache.webBundleInputs")(function* (input: {
  readonly repoRoot: string;
  readonly env: Readonly<Record<string, string>>;
}) {
  const path = yield* Path.Path;
  const commit = findVariable(input.env, "VITE_CODEQOMPOSER_BUILD_COMMIT").trim();
  if (commit === "" || commit === "unknown") {
    return yield* Effect.fail("the commit it is built from is unknown");
  }
  if (!MEMORY_OPTIONS.test(findVariable(input.env, "NODE_OPTIONS"))) {
    return yield* Effect.fail("NODE_OPTIONS holds more than memory limits");
  }
  const listed = yield* Effect.all(
    [
      listFiles(input.repoRoot, WEB_SOURCES),
      listFiles(input.repoRoot, WORKSPACE_MANIFESTS),
      listNoticeFiles(input.repoRoot),
      listEnvFiles(path.resolve(input.repoRoot)),
      listEnvFiles(path.resolve(input.repoRoot, "apps/web")),
    ],
    { concurrency: "unbounded" },
  );
  const others = [
    // Read by the license plugin, although no module imports it.
    "apps/server/src/device/deviceToolVersions.json",
    "node_modules/.pnpm/lock.yaml",
    "node_modules/.modules.yaml",
  ].map((file) => path.resolve(input.repoRoot, file));
  return yield* makeInputs([...listed.flat(), ...others], {
    kind: "web",
    node: process.version,
    platform: yield* HostProcess.Platform,
    architecture: yield* HostProcess.Architecture,
    variables: listVariables(input.env, (name) => !MACHINE_VARIABLES.has(name)),
  });
});

// CARGO_TARGET_DIR is left out because the caller passes --target-dir.
const RUST_VARIABLE =
  /^(?!CARGO_TARGET_DIR$)(?:(?:CARGO|RUST).*|(?:(?:HOST|TARGET)_)?(?:CC|CXX|AR|CFLAGS|CXXFLAGS|ARFLAGS)(?:_.*)?|LDFLAGS|LINK|_LINK_|CL|_CL_|INCLUDE|LIB|LIBPATH|VCTOOLSVERSION|VCINSTALLDIR|WINDOWSSDKDIR|WINDOWSSDKVERSION)$/;

/** Installed MSVC toolsets and Windows SDKs. The build uses the newest and does not name it. */
const listNativeToolchains = Effect.fn("localBuildCache.listNativeToolchains")(function* (
  programFolders: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const listAll = (folders: ReadonlyArray<string>) =>
    Effect.forEach(folders, (folder) =>
      fs.readDirectory(folder).pipe(
        Effect.map((names) => names.map((name) => path.join(folder, name))),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      ),
    ).pipe(Effect.map((children) => children.flat()));
  const years = yield* listAll(
    programFolders.map((folder) => path.join(folder, "Microsoft Visual Studio")),
  );
  const editions = yield* listAll(years);
  return yield* listAll([
    ...editions.map((edition) => path.join(edition, "VC/Tools/MSVC")),
    ...programFolders.map((folder) => path.join(folder, "Windows Kits/10/Lib")),
  ]);
});

const withAncestors = (path: Path.Path, folder: string): ReadonlyArray<string> => {
  const parent = path.dirname(folder);
  return parent === folder ? [folder] : [folder, ...withAncestors(path, parent)];
};

/** Fails with a reason when an input cannot be read. */
export const resourceMonitorInputs = Effect.fn("localBuildCache.resourceMonitorInputs")(
  function* (input: {
    readonly repoRoot: string;
    readonly rustTarget: string;
    readonly buildArgs: ReadonlyArray<string>;
  }) {
    const path = yield* Path.Path;
    const environment = yield* HostProcess.Environment;
    const cargoHome =
      findVariable(environment, "CARGO_HOME") ||
      path.join(yield* HostProcess.HomeDirectory, ".cargo");
    const programFolders = ["PROGRAMFILES", "PROGRAMFILES(X86)"]
      .map((name) => findVariable(environment, name))
      .filter((folder) => folder !== "");
    const [sources, rustc, cargo, toolchains] = yield* Effect.all(
      [
        listFiles(input.repoRoot, ["native/resource-monitor"]),
        readOutput("rustc", ["-vV"], input.repoRoot),
        readOutput("cargo", ["-V"], input.repoRoot),
        listNativeToolchains(programFolders),
      ],
      { concurrency: "unbounded" },
    );
    const configs = [
      ...withAncestors(path, path.resolve(input.repoRoot)).map((folder) =>
        path.join(folder, ".cargo"),
      ),
      path.resolve(input.repoRoot, cargoHome),
    ].flatMap((folder) => [path.join(folder, "config.toml"), path.join(folder, "config")]);
    return yield* makeInputs([...sources, ...configs], {
      kind: "resource-monitor",
      target: input.rustTarget,
      buildArgs: input.buildArgs,
      rustc,
      cargo,
      toolchains,
      variables: listVariables(environment, (name) => RUST_VARIABLE.test(name)),
    });
  },
);

const decodeGraph = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

/** The files a local web build read, as written by local-web-build.ts. */
export const readBuildGraph = Effect.fn("localBuildCache.readBuildGraph")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(Effect.flatMap(decodeGraph));
});

const CACHE = "node_modules/.cache/local-desktop-build";
const ENTRY = /^(web|resource-monitor)-([0-9a-f]{64})-[A-Za-z0-9]{6}$/;
const KEPT = 3;
// Written last, so an entry without it is unfinished. Its time is when the entry was last used.
const RECEIPT = "receipt.json";
const Receipt = Schema.fromJsonString(
  Schema.Struct({
    outputs: Schema.Record(Schema.String, Schema.String),
    dependencies: Schema.Record(Schema.String, Schema.String),
  }),
);
const decodeReceipt = Schema.decodeEffect(Receipt);
const encodeReceipt = Schema.encodeEffect(Receipt);

const listOutput = Effect.fn("localBuildCache.listOutput")(function* (
  folder: string,
): Effect.fn.Return<
  Array<string>,
  PlatformError.PlatformError | string,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs.readDirectoryEntries(folder);
  const other = entries.find(({ type }) => type !== "File" && type !== "Directory");
  if (other) return yield* Effect.fail(`${path.join(folder, other.name)} is not a regular file`);
  const nested = yield* Effect.forEach(
    entries.filter(({ type }) => type === "Directory"),
    ({ name }) => listOutput(path.join(folder, name)),
  );
  return [
    ...entries.filter(({ type }) => type === "File").map(({ name }) => path.join(folder, name)),
    ...nested.flat(),
  ];
});

/** Digests by relative posix path. Fails on links, which a copy would not make independent. */
const inventory = Effect.fn("localBuildCache.inventory")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { type } = yield* fs.lstat(folder);
  if (type !== "Directory") return yield* Effect.fail(`${folder} is not a regular folder`);
  const digests = yield* digestFiles(yield* listOutput(folder));
  return Object.fromEntries(
    digests.map(([file, hash]) => [path.relative(folder, file).split(path.sep).join("/"), hash]),
  );
});

const sameOutputs = (actual: OutputDigests, expected: OutputDigests) => {
  const names = Object.keys(actual);
  return (
    names.length > 0 &&
    names.length === Object.keys(expected).length &&
    names.every((name) => Object.hasOwn(expected, name) && actual[name] === expected[name])
  );
};

/** Cache trouble only costs time, so it is logged and the build goes on. */
const tolerate = <A, E, R>(effect: Effect.Effect<A, E, R>, problem: string) =>
  effect.pipe(
    Effect.asSome,
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.logWarning(`${problem}: ${String(Cause.squash(cause))}`).pipe(
            Effect.as(Option.none<A>()),
          ),
    ),
  );

/** This kind's entries, last used first. Links and names not written here are never listed. */
const listEntries = Effect.fn("localBuildCache.listEntries")(function* (
  root: string,
  kind: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs
    .readDirectoryEntries(root)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])));
  const own = names.flatMap(({ name, type }) => {
    const match = type === "Directory" ? ENTRY.exec(name) : null;
    return match?.[1] === kind ? [{ key: match[2], folder: path.join(root, name) }] : [];
  });
  const entries = yield* Effect.forEach(own, (entry) =>
    Effect.all({
      usedAt: fs.stat(path.join(entry.folder, RECEIPT)).pipe(
        Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime() ?? 0),
        Effect.orElseSucceed(() => undefined),
      ),
      pinned: fs.exists(path.join(entry.folder, ".keep")).pipe(Effect.orElseSucceed(() => true)),
    }).pipe(Effect.map((state) => ({ ...entry, ...state }))),
  );
  return entries.sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0));
});

/** Makes outputDir match the saved entry, or fails and leaves no unverified copy behind. */
const restoreEntry = Effect.fn("localBuildCache.restoreEntry")(function* (
  folder: string,
  outputDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { outputs, dependencies } = yield* fs
    .readFileString(path.join(folder, RECEIPT))
    .pipe(Effect.flatMap(decodeReceipt));
  const current = yield* digestFiles(Object.keys(dependencies));
  const changed = current.find(([file, hash]) => dependencies[file] !== hash);
  if (changed) return yield* Effect.fail(`${changed[0]} has changed`);

  const present = yield* inventory(outputDir).pipe(Effect.option);
  if (Option.isSome(present) && sameOutputs(present.value, outputs)) return;
  const removeOutput = fs.remove(outputDir, { recursive: true, force: true });
  yield* removeOutput.pipe(
    Effect.andThen(fs.copy(path.join(folder, "files"), outputDir)),
    Effect.andThen(inventory(outputDir)),
    Effect.filterOrFail(
      (restored) => sameOutputs(restored, outputs),
      () => "the saved copy is damaged",
    ),
    Effect.onError(() => removeOutput.pipe(Effect.ignore)),
  );
});

const saveEntry = Effect.fn("localBuildCache.saveEntry")(function* (input: {
  readonly root: string;
  readonly kind: string;
  readonly inputs: LocalBuildInputs;
  readonly outputDir: string;
  readonly read: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const outputs = yield* inventory(input.outputDir);
  const read = input.read.filter((file) => path.isAbsolute(file)).map((file) => path.resolve(file));
  const dependencies = yield* digestFiles(
    [...new Set(read)].filter((file) => !input.inputs.files.has(file)),
  );
  yield* fs.makeDirectory(input.root, { recursive: true });
  yield* Effect.acquireUseRelease(
    fs.makeTempDirectory({
      directory: input.root,
      prefix: `${input.kind}-${input.inputs.key}-`,
    }),
    Effect.fnUntraced(function* (folder: string) {
      const files = path.join(folder, "files");
      yield* fs.copy(input.outputDir, files);
      if (!sameOutputs(yield* inventory(files), outputs)) {
        return yield* Effect.fail("the output is empty or its copy is incomplete");
      }
      const unfinished = path.join(folder, `${RECEIPT}.tmp`);
      yield* fs.writeFileString(
        unfinished,
        yield* encodeReceipt({ outputs, dependencies: Object.fromEntries(dependencies) }),
      );
      yield* fs.rename(unfinished, path.join(folder, RECEIPT));
    }),
    (folder, exit) =>
      Exit.isSuccess(exit)
        ? Effect.void
        : fs.remove(folder, { recursive: true, force: true }).pipe(Effect.ignore),
  );
});

// The desktop build lock makes this the only writer, so an entry without a receipt is a leftover.
const pruneEntries = Effect.fn("localBuildCache.pruneEntries")(function* (
  root: string,
  kind: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const entries = (yield* listEntries(root, kind)).filter((entry) => !entry.pinned);
  const kept = new Set(entries.filter((entry) => entry.usedAt !== undefined).slice(0, KEPT));
  yield* Effect.forEach(
    entries.filter((entry) => !kept.has(entry)),
    ({ folder }) =>
      tolerate(fs.remove(folder, { recursive: true, force: true }), `cannot delete ${folder}`),
    { discard: true },
  );
});

/** Reuses a verified earlier output when every input matches. Otherwise builds, then saves. */
export const withLocalBuildCache = Effect.fn("localBuildCache.withLocalBuildCache")(function* <
  E,
  R,
  R2,
>(options: {
  readonly repoRoot: string;
  readonly kind: "web" | "resource-monitor";
  /** Its whole content is the output. */
  readonly outputDir: string;
  readonly inputs: Effect.Effect<LocalBuildInputs, string, R2>;
  /** Fills outputDir and returns the absolute paths it read. */
  readonly build: Effect.Effect<ReadonlyArray<string>, E, R>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { kind, outputDir } = options;
  const label = `[desktop-artifact] Local ${kind} build`;
  const root = path.join(options.repoRoot, CACHE);

  const before = yield* tolerate(options.inputs, `${label} runs without the cache`);
  if (Option.isNone(before)) {
    yield* options.build;
    return "built" as const;
  }
  const { key } = before.value;

  const entries = yield* tolerate(listEntries(root, kind), `${label} cannot list saved copies`);
  for (const entry of Option.getOrElse(entries, () => [])) {
    if (entry.key !== key || entry.usedAt === undefined) continue;
    const restored = yield* tolerate(
      restoreEntry(entry.folder, outputDir),
      `${label} does not reuse a saved copy`,
    );
    if (Option.isSome(restored)) {
      const now = (yield* Clock.currentTimeMillis) / 1000;
      yield* tolerate(
        fs.utimes(path.join(entry.folder, RECEIPT), now, now),
        `${label} cannot mark a saved copy as used`,
      );
      yield* Effect.log(`${label} reused after verifying its inputs and output.`);
      return "reused" as const;
    }
    if (!entry.pinned) {
      yield* tolerate(
        fs.remove(entry.folder, { recursive: true, force: true }),
        `${label} cannot delete a saved copy`,
      );
    }
  }

  const read = yield* options.build;
  const after = yield* tolerate(options.inputs, `${label} is not saved`);
  if (Option.isNone(after)) return "built" as const;
  if (after.value.key !== key) {
    yield* Effect.logWarning(`${label} is not saved: its inputs changed while it ran`);
    return "built" as const;
  }
  yield* tolerate(
    saveEntry({ root, kind, inputs: after.value, outputDir, read }),
    `${label} is not saved`,
  );
  yield* tolerate(pruneEntries(root, kind), `${label} cannot delete old copies`);
  return "built" as const;
});
