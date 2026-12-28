#!/usr/bin/env node
// Runs CI's unused-code check as one cached Knip pass: files and dependencies
// everywhere, unused exports in the workspaces that are kept clean of them.

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Json = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeEffect(Json);
const decodeJson = Schema.decodeEffect(Json);

const EXPORT_WORKSPACES = [
  "apps/server",
  "apps/desktop",
  "apps/web",
  "packages/client-runtime",
  "packages/contracts",
  "packages/effect-acp",
  "packages/effect-codex-app-server",
  "packages/shared",
  "packages/ssh",
  "packages/tailscale",
  "packages/provider-core",
  "packages/provider-acp",
  "packages/provider-acp-registry",
  "packages/provider-testing",
  "packages/provider-pi",
  "packages/provider-muse",
  "packages/provider-opencode",
  "packages/provider-cursor",
  "packages/provider-deepseek",
  "packages/provider-fx",
  "packages/provider-kiro",
  "packages/provider-zcode",
  "packages/secret-provider-core",
  "packages/secret-provider-definitions",
  "packages/secret-provider-onepassword",
  "packages/source-control-core",
  "packages/source-control-cursor-origin",
  "packages/source-control-definitions",
  "packages/source-control-azure-devops",
  "packages/source-control-bitbucket",
  "packages/source-control-forgejo",
  "packages/source-control-gitcafe",
  "packages/source-control-github",
  "packages/source-control-gitlab",
  "packages/source-control-tanstack-source",
  "packages/source-control-testing",
];

const decodeInstalled = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);
const Dependencies = Schema.optional(Schema.Record(Schema.String, Schema.String));
const decodeDependencies = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ dependencies: Dependencies, devDependencies: Dependencies }),
  ),
);

// Node's lookup: the nearest node_modules above `from` that holds the package.
// The real folder also tells pnpm's patched and peer builds of a version apart.
const findInstalled = Effect.fn("knipCheck.findInstalled")(
  function* (from: string, name: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    let parent = from;
    let manifest = path.join(parent, "node_modules", name, "package.json");
    while (!(yield* fs.exists(manifest)) && path.dirname(parent) !== parent) {
      parent = path.dirname(parent);
      manifest = path.join(parent, "node_modules", name, "package.json");
    }
    const { version } = yield* fs.readFileString(manifest).pipe(Effect.flatMap(decodeInstalled));
    return { version, folder: path.dirname(yield* fs.realPath(manifest)) };
  },
  (effect, from, name) =>
    Effect.mapError(effect, () => `cannot read the version of ${name} installed for ${from}`),
);

// The builds on disk behind a cached result: Knip with its parser and resolver,
// and for schema verdicts TypeScript and every Effect package a workspace uses.
// The lockfile is what pnpm meant to install, not proof of what is there.
const installedTools = Effect.fn("knipCheck.installedTools")(function* (
  cwd: string,
  scriptsDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const knip = yield* findInstalled(scriptsDir, "knip");
  const workspaces = yield* Effect.forEach(
    EXPORT_WORKSPACES.map((dir) => path.join(cwd, dir)),
    Effect.fnUntraced(function* (dir) {
      const manifest = path.join(dir, "package.json");
      if (!(yield* fs.exists(manifest))) return [];
      const { dependencies, devDependencies } = yield* fs
        .readFileString(manifest)
        .pipe(Effect.flatMap(decodeDependencies));
      return Object.keys({ ...dependencies, ...devDependencies })
        .filter((name) => name === "effect" || name.startsWith("@effect/"))
        .map((name) => [dir, name] as const);
    }),
    { concurrency: 16 },
  ).pipe(Effect.mapError(() => "cannot read a workspace manifest"));
  const others = yield* Effect.forEach(
    [
      [knip.folder, "oxc-parser"] as const,
      [knip.folder, "oxc-resolver"] as const,
      [scriptsDir, "typescript-legacy"] as const,
      [scriptsDir, "effect"] as const,
      ...workspaces.flat(),
    ],
    ([from, name]) => findInstalled(from, name),
    { concurrency: 16 },
  );
  return [knip, ...others];
});

// Files that decide how an import resolves or what Knip reports, beyond the
// source file that holds the import. Vite configs set import aliases.
const RESOLUTION_FILE =
  /(^|\/)(package\.json|tsconfig[^/]*\.json|knip\.jsonc?|[^/]+\.config\.[cm]?[jt]s|\.gitignore|pnpm-lock\.yaml|pnpm-workspace\.yaml)$|^patches\//;

// Knip's cache and the schema verdicts each trust the files they read, so
// neither notices an unchanged import resolving elsewhere. A run reuses them
// only from a run with this same fingerprint. It fails with the reason when an
// input cannot be read, and the run then neither reads nor saves a cache.
const fingerprint = Effect.fn("knipCheck.fingerprint")(function* (
  cwd: string,
  scripts: ReadonlyArray<string>,
  disableRawTransfer: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // Untracked files count and ignored ones do not, as for Knip. A tracked file
  // deleted from disk is listed a second time by --deleted.
  const [files, exitCode] = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(
          "git",
          ["ls-files", "--cached", "--others", "--deleted", "--exclude-standard", "-z"],
          { cwd },
        ),
      );
      return yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
        {
          concurrency: 2,
        },
      );
    }),
  ).pipe(Effect.orElseSucceed(() => ["", 1] as const));
  if (exitCode !== 0) return yield* Effect.fail("git cannot list the files");

  const contents = yield* Effect.forEach(
    [
      ...files
        .split("\0")
        .filter((file) => RESOLUTION_FILE.test(file))
        .map((file) => path.join(cwd, file)),
      path.join(cwd, "node_modules/.pnpm/lock.yaml"),
      ...scripts,
    ],
    (file) =>
      fs.readFile(file).pipe(
        Effect.flatMap((bytes) => digest.digestHex(Digest.sha256, bytes)),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("missing")),
        Effect.mapError(() => `cannot hash ${file}`),
        Effect.map((hash) => `${file}\0${hash}`),
      ),
    { concurrency: 32 },
  );
  const inputs = yield* encodeJson({
    files,
    contents,
    tools: yield* installedTools(cwd, path.dirname(scripts[0]!)),
    node: process.version,
    disableRawTransfer,
  }).pipe(Effect.mapError(() => "cannot encode the inputs"));
  return yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(inputs));
});

// Every run works in a folder of its own, `<fingerprint>-<random>`. This file is
// added once the run may be reused, and identifies the exact contents of each file.
const SAVED = "saved";
const SavedFiles = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodeSavedFiles = Schema.decodeEffect(SavedFiles);
const encodeSavedFiles = Schema.encodeEffect(SavedFiles);
const CACHE_FOLDER = /^([0-9a-f]{64})-[A-Za-z0-9]{6}$/;
const MAX_FINGERPRINTS = 3;
// An unsaved folder is a run in progress, or one that was killed.
const ABANDONED_AFTER = Duration.toMillis("1 day");

// Deleted with the scope unless saved. `makeTempDirectoryScoped` dies when that
// fails, as it can on Windows while a scanner has a file open, and a folder left
// behind must not change the check's result.
const tempFolder = Effect.fn("knipCheck.tempFolder")(function* (options: {
  readonly directory?: string;
  readonly prefix: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* Effect.acquireRelease(fs.makeTempDirectory(options), (folder) =>
    fs.exists(path.join(folder, SAVED)).pipe(
      Effect.flatMap((saved) =>
        saved ? Effect.void : fs.remove(folder, { recursive: true, force: true }),
      ),
      Effect.ignore,
    ),
  );
});

// The cache folders here, last saved first. Links, and names this script does
// not write, are someone else's and never listed.
const listCaches = Effect.fn("knipCheck.listCaches")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const modified = (file: string) =>
    fs.stat(file).pipe(
      Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime() ?? 0),
      Effect.orElseSucceed(() => undefined),
    );
  const entries = yield* fs.readDirectoryEntries(root).pipe(Effect.orElseSucceed(() => []));
  const own = entries.flatMap(({ name, type }) => {
    const id = type === "Directory" ? CACHE_FOLDER.exec(name)?.[1] : undefined;
    return id === undefined ? [] : [{ id, folder: path.join(root, name) }];
  });
  const caches = yield* Effect.forEach(own, (cache) =>
    Effect.all({
      savedAt: modified(path.join(cache.folder, SAVED)),
      usedAt: modified(cache.folder),
      pinned: fs.exists(path.join(cache.folder, ".keep")).pipe(Effect.orElseSucceed(() => true)),
    }).pipe(Effect.map((state) => ({ ...cache, ...state }))),
  );
  return caches.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
});

const cacheDigest = Effect.fn("knipCheck.cacheDigest")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const digest = yield* Digest.Digest;
  return yield* digest.digestHex(Digest.sha256, yield* fs.readFile(file));
});

// Fails, deleting the copy, unless every saved file arrived whole.
const copyCache = Effect.fn("knipCheck.copyCache")(function* (
  root: string,
  prefix: string,
  from: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs.readDirectoryEntries(from);
  if (!entries.every(({ type }) => type === "File")) return yield* Effect.fail("not a file cache");
  const files = yield* fs
    .readFileString(path.join(from, SAVED))
    .pipe(Effect.flatMap(decodeSavedFiles));
  // Use only names read from the directory. Never construct a path from the saved JSON.
  const data = entries.filter(({ name }) => name !== SAVED);
  if (
    data.length !== Object.keys(files).length ||
    data.some(({ name }) => !Object.hasOwn(files, name))
  ) {
    return yield* Effect.fail("incomplete file list");
  }
  const folder = yield* tempFolder({ directory: root, prefix });
  yield* Effect.forEach(
    data,
    Effect.fnUntraced(function* ({ name }) {
      yield* fs.copyFile(path.join(from, name), path.join(folder, name));
      const copy = yield* cacheDigest(path.join(folder, name));
      if (copy !== files[name]) return yield* Effect.fail(`${name} is incomplete`);
    }),
    { discard: true },
  ).pipe(
    Effect.tapError(() => fs.remove(folder, { recursive: true, force: true }).pipe(Effect.ignore)),
  );
  return folder;
});

const openCache = Effect.fn("knipCheck.openCache")(function* (
  root: string,
  current: string,
  fresh: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(root, { recursive: true });
  const prefix = `${current}-`;
  const newest = fresh
    ? undefined
    : (yield* listCaches(root)).find(
        (cache) => cache.id === current && cache.savedAt !== undefined,
      );
  const copied = newest
    ? yield* copyCache(root, prefix, newest.folder).pipe(Effect.option)
    : Option.none();
  return Option.isSome(copied)
    ? { folder: copied.value, restored: true }
    : { folder: yield* tempFolder({ directory: root, prefix }), restored: false };
});

// Saves this run's folder, then deletes all but the newest one of each of the
// last few fingerprints.
const saveCache = Effect.fn("knipCheck.saveCache")(function* (root: string, folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs.readDirectoryEntries(folder);
  const digests = yield* Effect.forEach(
    entries.filter((entry) => entry.type === "File"),
    ({ name }) =>
      cacheDigest(path.join(folder, name)).pipe(Effect.map((hash) => [name, hash] as const)),
  );
  yield* fs.writeFileString(
    path.join(folder, SAVED),
    yield* encodeSavedFiles(Object.fromEntries(digests)),
  );

  const caches = yield* listCaches(root);
  const newest = new Map<string, string>();
  for (const cache of caches) {
    if (cache.savedAt === undefined || newest.has(cache.id)) continue;
    if (newest.size < MAX_FINGERPRINTS) newest.set(cache.id, cache.folder);
  }
  const kept = new Set(newest.values());
  const now = yield* Clock.currentTimeMillis;
  yield* Effect.forEach(
    caches.filter(
      (cache) =>
        !cache.pinned &&
        !kept.has(cache.folder) &&
        (cache.savedAt !== undefined || now - (cache.usedAt ?? now) > ABANDONED_AFTER),
    ),
    (cache) => fs.remove(cache.folder, { recursive: true, force: true }).pipe(Effect.ignore),
    { discard: true },
  );
});

export const knipCheck = Effect.fn("knipCheck")(function* (input: {
  readonly cwd: Option.Option<string>;
  readonly fresh: boolean;
  readonly profile: Option.Option<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const cwd = Option.isSome(input.cwd)
    ? path.resolve(input.cwd.value)
    : yield* path.fromFileUrl(new URL("..", import.meta.url));
  const preprocessor = yield* path.fromFileUrl(new URL("knip-schemas.ts", import.meta.url));
  const cli = path.join(
    path.dirname(yield* path.fromFileUrl(new URL(import.meta.resolve("knip")))),
    "cli.js",
  );

  const milliseconds: Record<string, number> = {};
  const timed = <A, E, R>(phase: string, effect: Effect.Effect<A, E, R>) =>
    Effect.timed(effect).pipe(
      Effect.map(([duration, result]) => {
        milliseconds[phase] = Duration.toMillis(duration);
        return result;
      }),
    );

  // Knip runs in a child process, which writes its own phases here.
  const knipProfile = Option.isSome(input.profile)
    ? yield* tempFolder({ prefix: "knip-profile-" }).pipe(
        Effect.map((folder) => path.join(folder, "knip.json")),
        Effect.option,
      )
    : Option.none();

  const cacheRoot = path.join(cwd, "node_modules/.cache/knip-check");
  // Oxc raw transfer reserves a 2 GiB block plus 4 GiB for alignment. Windows charges
  // the full buffer to the job while the schema workers are still allocating.
  const environment = yield* HostProcess.Environment;
  const disableRawTransfer =
    environment.KNIP_DISABLE_RAW_TRANSFER ?? ((yield* HostProcess.isWindows) ? "1" : "0");
  const inputs = fingerprint(
    cwd,
    [preprocessor, yield* path.fromFileUrl(new URL(import.meta.url))],
    disableRawTransfer,
  );
  const before = yield* timed("inputHashing", inputs).pipe(
    Effect.tapError((reason) => Console.warn(`knip-check: running uncached: ${reason}`)),
    Effect.option,
  );
  const cache = Option.isSome(before)
    ? yield* timed("restoreCaches", openCache(cacheRoot, before.value, input.fresh)).pipe(
        Effect.tapError(() =>
          Console.warn("knip-check: running uncached: cannot prepare the cache folder"),
        ),
        Effect.option,
      )
    : Option.none();

  const preprocessorOptions = yield* encodeJson({
    exportWorkspaces: EXPORT_WORKSPACES,
    ...(Option.isSome(cache) ? { verdicts: path.join(cache.value.folder, "schemas.json") } : {}),
    ...(Option.isSome(knipProfile) ? { profile: knipProfile.value } : {}),
  });
  const exitCode = yield* timed(
    "knip",
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(
            "node",
            [
              cli,
              "--include",
              "files,dependencies",
              "--exports",
              "--no-config-hints",
              "--preprocessor",
              preprocessor,
              "--preprocessor-options",
              preprocessorOptions,
              ...(Option.isSome(cache) ? ["--cache", "--cache-location", cache.value.folder] : []),
            ],
            {
              cwd,
              env: { KNIP_DISABLE_RAW_TRANSFER: disableRawTransfer },
              extendEnv: true,
              stdin: "inherit",
              stdout: "inherit",
              stderr: "inherit",
            },
          ),
        );
        return yield* handle.exitCode;
      }),
    ),
  );

  // A file added during the run can leave imports resolved to it in the cache.
  // Exit code 2 is a crash or a config that failed to load, not a finished scan.
  let saved = false;
  if (Option.isSome(before) && Option.isSome(cache) && exitCode <= 1) {
    const after = yield* timed("inputRecheck", inputs).pipe(Effect.option);
    if (Option.isSome(after) && after.value === before.value) {
      saved = yield* timed("saveCaches", saveCache(cacheRoot, cache.value.folder)).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
    }
  }

  if (Option.isSome(input.profile)) {
    const profile = path.resolve(input.profile.value);
    const knip = Option.isSome(knipProfile)
      ? yield* fs.readFileString(knipProfile.value).pipe(
          Effect.flatMap(decodeJson),
          Effect.orElseSucceed(() => null),
        )
      : null;
    yield* fs.makeDirectory(path.dirname(profile), { recursive: true }).pipe(
      Effect.andThen(
        encodeJson({
          exitCode,
          caches: { restored: Option.isSome(cache) && cache.value.restored, saved },
          milliseconds,
          knip,
        }),
      ),
      Effect.flatMap((json) => fs.writeFileString(profile, json)),
      Effect.catch((error) => Console.warn(`knip-check: profile not written: ${error.message}`)),
    );
  }
  return exitCode;
}, Effect.scoped);

const command = Command.make(
  "knip-check",
  {
    cwd: Flag.String("cwd").pipe(
      Flag.withDescription("Project to check instead of this repository."),
      Flag.optional,
    ),
    fresh: Flag.Boolean("fresh").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Scan from scratch instead of reusing caches from earlier runs."),
    ),
    profile: Flag.String("profile").pipe(
      Flag.withDescription(
        "Write time and memory per phase to this JSON file. Keep it outside the checkout.",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    knipCheck(input).pipe(
      Effect.flatMap((exitCode) =>
        Effect.sync(() => {
          process.exitCode = exitCode;
        }),
      ),
    ),
).pipe(Command.withDescription("Report unused files, dependencies and exports."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide([NodeServices.layer, NodeCrypto.layer]),
    NodeRuntime.runMain,
  );
}
