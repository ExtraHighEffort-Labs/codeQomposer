// oxlint-disable effecttsgo/node-builtin-import -- Builds links, held SQLite locks and byte-exact folder listings.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { migrateLegacyProfile } from "./DesktopLegacyProfileMigration.ts";

const LOCAL_STATE = '{"os_crypt":{"encrypted_key":"older-key"}}';

const MOVED_PROFILE = {
  "Local State": LOCAL_STATE,
  "Local Storage/leveldb/000003.log": "drafts",
  "Network/Cookies": "cookies",
  "Partitions/preview/Cookies": "preview cookies",
  Preferences: "older preferences",
};

const MOVED_HOME = {
  "userdata/clerk/tokens.json": "encrypted tokens",
  "userdata/connection-catalog.json": "encrypted catalog",
  "userdata/saved-environments.json": "encrypted connections",
  "userdata/statev2.sqlite": "database",
  "userdata/statev2.sqlite-wal": "unsaved pages",
};

/** Everything below a folder, without following links. */
const listing = (root: string) => {
  const files: Record<string, string> = {};
  const visit = (folder: string, prefix: string) => {
    const names = NodeFS.readdirSync(folder);
    if (names.length === 0) files[`${prefix}(empty)`] = "";
    for (const name of names) {
      const target = `${folder}/${name}`;
      const info = NodeFS.lstatSync(target);
      if (info.isSymbolicLink()) files[prefix + name] = "(link)";
      else if (info.isDirectory()) visit(target, `${prefix}${name}/`);
      else files[prefix + name] = NodeFS.readFileSync(target, "latin1");
    }
  };
  visit(root, "");
  return files;
};

const makeOlderInstall = Effect.fn("test.makeOlderInstall")(function* (
  overrides: (root: string) => {
    readonly argv?: ReadonlyArray<string>;
    readonly env?: Record<string, string>;
    readonly input?: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput>;
  } = () => ({}),
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "cq-profile-move-" });
  const appData = path.join(root, "appdata");
  const homeDirectory = path.join(root, "home");
  const write = (folder: string, files: Record<string, string>) => {
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(folder, name);
      NodeFS.mkdirSync(path.dirname(file), { recursive: true });
      NodeFS.writeFileSync(file, contents);
    }
  };
  const older = {
    profile: path.join(appData, "myharness-preview"),
    home: path.join(homeDirectory, ".myharness-preview"),
  };
  const current = {
    profile: path.join(appData, "codeqomposer"),
    home: path.join(homeDirectory, ".codeqomposer"),
  };

  write(older.profile, {
    ...MOVED_PROFILE,
    "Cache/data_0": "cache",
    "Code Cache/js/index": "cache",
    "Crashpad/settings.dat": "crash reporter",
    "GPUCache/data_0": "cache",
    "Partitions/preview/Cache/data_0": "cache",
  });
  write(older.home, {
    ...MOVED_HOME,
    "bin/t3.cmd": "launcher for the older folder",
    "logs/server.log": "log",
    "projects/app/index.html": "project",
    "scratch/thread/notes.txt": "scratch",
    "tools/git.exe": "download",
    "userdata/logs/desktop.log": "log",
    "userdata/server-owner.sqlite": "",
    "userdata/server-runtime.json": "{}",
    "userdata/settings.json": '{"theme":"dark"}',
    "worktrees/app/feature/.git": "gitdir: elsewhere",
  });
  // Codex shadow homes link back to the person's own Codex folder.
  write(path.join(root, "codex"), { "session.jsonl": "session" });
  const shadow = path.join(older.home, "userdata", "providers");
  NodeFS.mkdirSync(shadow);
  NodeFS.writeFileSync(path.join(shadow, "config.toml"), "codex");
  NodeFS.symlinkSync(path.join(root, "codex"), path.join(shadow, "sessions"), "junction");
  write(path.join(homeDirectory, ".t3", "userdata"), { "state.sqlite": "T3 Code's data" });
  // Folders this app did not create, however much they look like its own staging.
  for (const folder of [current.profile, current.home]) {
    write(`${folder}.migrating`, { "keep.txt": "someone else's" });
    write(`${folder}.migrating-abc123`, { "keep.txt": "someone else's" });
  }

  const { argv = [], env = {}, input = {} } = overrides(root);
  const environment = yield* DesktopEnvironment.DesktopEnvironment.pipe(
    Effect.provide(
      DesktopEnvironment.layer({
        dirname: path.join(root, "app"),
        homeDirectory,
        platform: "win32",
        processArch: "x64",
        appVersion: "0.1.0",
        appPath: path.join(root, "app"),
        isPackaged: true,
        resourcesPath: path.join(root, "app"),
        runningUnderArm64Translation: false,
        isCodeQomposerBuild: true,
        argv,
        ...input,
      }).pipe(Layer.provide(DesktopConfig.layerTest({ APPDATA: appData, ...env }))),
    ),
  );
  const expectedHome = {
    ...MOVED_HOME,
    "migrated-scratch": "",
    "userdata/providers/config.toml": "codex",
    "userdata/settings.json": `${JSON.stringify(
      { theme: "dark", previousWorktreesDirectories: [path.join(older.home, "worktrees")] },
      null,
      2,
    )}\n`,
  };
  return { path, root, environment, older, current, write, expectedHome };
});

type OlderInstall = Effect.Success<ReturnType<typeof makeOlderInstall>>;

/** Everything except the two folders the move creates, so stray staging shows up as a change. */
const surroundings = ({ root }: OlderInstall) =>
  Object.fromEntries(
    Object.entries(listing(root)).filter(
      ([name]) =>
        !name.startsWith("appdata/codeqomposer/") && !name.startsWith("home/.codeqomposer/"),
    ),
  );

const withServices = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof NodeServices.layer> | Scope.Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

/** The error, or nothing when the move went ahead, so that shows up as a failed assertion. */
const refusal = <A, E, R>(migration: Effect.Effect<A, E, R>) =>
  migration.pipe(Effect.match({ onSuccess: () => undefined, onFailure: (error) => error }));

const stopAt =
  ({ path }: OlderInstall, entry: string, when: "before" | "after") =>
  (from: string, to: string) => {
    const stops = path.basename(to) === entry;
    if (stops && when === "before") throw new Error("stopped");
    NodeFS.renameSync(from, to);
    if (stops) throw new Error("stopped");
  };

describe("migrateLegacyProfile", () => {
  it.effect.each<{
    readonly name: string;
    readonly prepare: (install: OlderInstall) => void;
    readonly reason: "conflict" | "incomplete" | "drafts";
    readonly folder?: (install: OlderInstall) => string;
  }>([
    {
      name: "a current profile with other data and no Local State",
      prepare: ({ current, write }) =>
        write(current.profile, {
          Preferences: "newer preferences",
          "IndexedDB/other-app/CURRENT": "other data",
        }),
      reason: "conflict",
    },
    {
      name: "a current profile without its home",
      prepare: ({ current, write }) => write(current.profile, { "Local State": "newer" }),
      reason: "conflict",
    },
    {
      name: "a current home without its profile",
      prepare: ({ current, write }) => write(current.home, { "userdata/statev2.sqlite": "newer" }),
      reason: "conflict",
    },
    {
      name: "a current profile with an empty home folder",
      prepare: ({ current, write }) => {
        write(current.profile, { "Local State": "newer" });
        NodeFS.mkdirSync(current.home);
      },
      reason: "conflict",
    },
    {
      name: "an older profile that has no Local State",
      prepare: ({ older, path }) => NodeFS.rmSync(path.join(older.profile, "Local State")),
      reason: "incomplete",
    },
    {
      name: "an encrypted catalog without its Windows storage key",
      prepare: ({ older, write }) => write(older.profile, { "Local State": "{}" }),
      reason: "incomplete",
    },
    {
      name: "an older home without its profile",
      prepare: ({ older }) => NodeFS.renameSync(older.profile, `${older.profile}-gone`),
      reason: "incomplete",
    },
    {
      name: "an older profile without its home",
      prepare: ({ older }) => NodeFS.renameSync(older.home, `${older.home}-gone`),
      reason: "incomplete",
    },
    {
      name: "older drafts stored under both names",
      prepare: ({ older, write }) =>
        write(older.profile, {
          "IndexedDB/myharness-preview_app_0.indexeddb.leveldb/CURRENT": "older drafts",
          "IndexedDB/codeqomposer_app_0.indexeddb.leveldb/CURRENT": "newer drafts",
        }),
      reason: "drafts",
      folder: ({ older, path }) =>
        path.join(older.profile, "IndexedDB", "codeqomposer_app_0.indexeddb.leveldb"),
    },
  ])("refuses to combine $name", ({ prepare, reason, folder }) =>
    withServices(
      Effect.gen(function* () {
        const install = yield* makeOlderInstall();
        const { environment, root, current, expectedHome } = install;
        prepare(install);
        const before = listing(root);

        for (const _launch of [1, 2]) {
          const error = yield* refusal(migrateLegacyProfile(environment));
          assert.equal(error?.reason, reason);
          if (folder) assert.equal(error?.folder, folder(install));
          assert.deepStrictEqual(listing(root), before);
        }

        if (reason !== "conflict") return;
        for (const existing of [current.profile, current.home]) {
          if (NodeFS.existsSync(existing)) NodeFS.renameSync(existing, `${existing}-aside`);
        }
        yield* migrateLegacyProfile(environment);
        assert.deepStrictEqual(listing(current.profile), MOVED_PROFILE);
        assert.deepStrictEqual(listing(current.home), expectedHome);
      }),
    ),
  );

  it.effect("copies the older profile and home once, before startup can yield", () =>
    withServices(
      Effect.gen(function* () {
        const install = yield* makeOlderInstall();
        const { environment, current, write, expectedHome } = install;
        write(install.older.profile, {
          "IndexedDB/myharness-preview_app_0.indexeddb.leveldb/CURRENT": "draft data",
          "IndexedDB/myharness-preview_app_0.indexeddb.blob/1": "recording",
          "IndexedDB/https_example.org_0.indexeddb.leveldb/CURRENT": "separate origin",
        });
        const before = surroundings(install);

        yield* Effect.sync(() => {
          // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests, effecttsgo/run-effect-inside-effect -- Fails if the move ever yields, which would register the Clerk scheme too late.
          Effect.runSync(migrateLegacyProfile(environment));
        });

        // Chromium also records the origin inside the database, so a renamed folder would open empty.
        assert.deepStrictEqual(listing(current.profile), {
          ...MOVED_PROFILE,
          "codeqomposer-indexeddb-pending": "",
          "IndexedDB/myharness-preview_app_0.indexeddb.leveldb/CURRENT": "draft data",
          "IndexedDB/myharness-preview_app_0.indexeddb.blob/1": "recording",
          "IndexedDB/https_example.org_0.indexeddb.leveldb/CURRENT": "separate origin",
        });
        assert.deepStrictEqual(listing(current.home), expectedHome);
        assert.deepStrictEqual(surroundings(install), before);

        write(current.profile, { "Local State": "newer" });
        write(current.home, { "userdata/statev2.sqlite": "newer" });
        const after = listing(install.root);
        yield* migrateLegacyProfile(environment);
        assert.deepStrictEqual(listing(install.root), after);
      }),
    ),
  );

  it.effect("fills a profile folder that Electron already created", () =>
    withServices(
      Effect.gen(function* () {
        const { environment, path, current, write, expectedHome } = yield* makeOlderInstall();
        write(current.profile, { lockfile: "" });
        // Startup holds its own lockfile open while the move runs.
        yield* Effect.acquireUseRelease(
          Effect.sync(() => NodeFS.openSync(path.join(current.profile, "lockfile"), "r+")),
          () => migrateLegacyProfile(environment),
          (file) => Effect.sync(() => NodeFS.closeSync(file)),
        );
        assert.deepStrictEqual(listing(current.profile), { ...MOVED_PROFILE, lockfile: "" });
        assert.deepStrictEqual(listing(current.home), expectedHome);
      }),
    ),
  );

  it.effect("keeps a profile and home that are already in use", () =>
    withServices(
      Effect.gen(function* () {
        const { environment, root, path, older, current, write } = yield* makeOlderInstall();
        write(current.profile, { "Local State": "newer" });
        write(current.home, { "userdata/settings.json": "newer" });
        NodeFS.rmSync(path.join(older.profile, "Local State"));
        write(older.profile, { lockfile: "" });
        const before = listing(root);
        yield* migrateLegacyProfile(environment);
        assert.deepStrictEqual(listing(root), before);
      }),
    ),
  );

  // The older app counts as running here, so a run that looked at its folders would fail.
  it.effect.each<{
    readonly name: string;
    readonly overrides: Parameters<typeof makeOlderInstall>[0];
    readonly isDevelopment?: boolean;
  }>([
    { name: "a development build", overrides: undefined, isDevelopment: true },
    { name: "an unpackaged build", overrides: () => ({ input: { isPackaged: false } }) },
    { name: "an upstream build", overrides: () => ({ input: { isCodeQomposerBuild: false } }) },
    { name: "another platform", overrides: () => ({ input: { platform: "linux" } }) },
    { name: "--home-dir X", overrides: (root) => ({ argv: ["--home-dir", `${root}/test`] }) },
    { name: "--home-dir=X", overrides: (root) => ({ argv: [`--home-dir=${root}/test`] }) },
    {
      name: "--user-data-dir X",
      overrides: (root) => ({ argv: ["--user-data-dir", `${root}/test`] }),
    },
    {
      name: "--user-data-dir=X",
      overrides: (root) => ({ argv: [`--user-data-dir=${root}/test`] }),
    },
    {
      name: "a T3CODE_HOME that names the default",
      overrides: (root) => ({ env: { T3CODE_HOME: `${root}/home/.codeqomposer` } }),
    },
    {
      name: "T3CODE_DESKTOP_USER_DATA_DIR",
      overrides: (root) => ({ env: { T3CODE_DESKTOP_USER_DATA_DIR: `${root}/test` } }),
    },
  ])("leaves the older folders alone for $name", ({ overrides, isDevelopment }) =>
    withServices(
      Effect.gen(function* () {
        const { environment, root, older, write } = yield* makeOlderInstall(overrides);
        write(older.profile, { lockfile: "" });
        const before = listing(root);
        yield* migrateLegacyProfile(
          isDevelopment ? { ...environment, isDevelopment } : environment,
        );
        assert.deepStrictEqual(listing(root), before);
      }),
    ),
  );

  it.effect.each<{
    readonly name: string;
    readonly linked: (install: OlderInstall) => string;
    readonly prepare?: (install: OlderInstall) => void;
  }>([
    {
      name: "the older profile while only the home is missing",
      linked: ({ older }) => older.profile,
      prepare: ({ current, write }) => write(current.profile, { "Local State": "newer" }),
    },
    {
      name: "the older home while only the profile is missing",
      linked: ({ older }) => older.home,
      prepare: ({ current, write }) => write(current.home, { "userdata/settings.json": "newer" }),
    },
    { name: "the older userdata", linked: ({ older, path }) => path.join(older.home, "userdata") },
    {
      name: "the older Local State",
      linked: ({ older, path }) => path.join(older.profile, "Local State"),
    },
    {
      name: "the older Local Storage",
      linked: ({ older, path }) => path.join(older.profile, "Local Storage"),
    },
    {
      name: "the older database",
      linked: ({ older, path }) => path.join(older.home, "userdata", "statev2.sqlite"),
    },
    {
      name: "the older connection catalog",
      linked: ({ older, path }) => path.join(older.home, "userdata", "connection-catalog.json"),
    },
    {
      name: "the older server lock",
      linked: ({ older, path }) => path.join(older.home, "userdata", "server-owner.sqlite"),
    },
    {
      name: "the new profile",
      linked: ({ current }) => current.profile,
      prepare: ({ current, write }) => write(current.profile, { Preferences: "newer" }),
    },
  ])("refuses when $name is a link", ({ linked, prepare }) =>
    withServices(
      Effect.gen(function* () {
        const install = yield* makeOlderInstall();
        const { environment, root, path } = install;
        prepare?.(install);
        const target = linked(install);
        const elsewhere = path.join(root, "elsewhere");
        NodeFS.renameSync(target, elsewhere);
        NodeFS.symlinkSync(elsewhere, target, "junction");
        const before = listing(root);

        const error = yield* refusal(migrateLegacyProfile(environment));

        assert.equal(error?.reason, "link");
        assert.equal(error?.folder, target);
        assert.deepStrictEqual(listing(root), before);
      }),
    ),
  );

  it.effect("waits for the older app to close, without touching its lockfile", () =>
    withServices(
      Effect.gen(function* () {
        const { environment, root, path, older, current, write } = yield* makeOlderInstall();
        write(older.profile, { lockfile: "held" });
        const lockfile = path.join(older.profile, "lockfile");
        const { mtimeMs } = NodeFS.lstatSync(lockfile);
        const before = listing(root);

        const error = yield* Effect.flip(migrateLegacyProfile(environment));

        assert.equal(error.reason, "in-use");
        assert.deepStrictEqual(listing(root), before);
        assert.equal(NodeFS.lstatSync(lockfile).mtimeMs, mtimeMs);

        NodeFS.rmSync(lockfile);
        yield* migrateLegacyProfile(environment);
        assert.deepStrictEqual(listing(current.profile), MOVED_PROFILE);
      }),
    ),
  );

  it.effect("waits for the older server to stop", () =>
    withServices(
      Effect.gen(function* () {
        const { environment, root, path, older, current, expectedHome } = yield* makeOlderInstall();
        const before = listing(root);
        const error = yield* Effect.acquireUseRelease(
          Effect.sync(() => {
            const db = new NodeSqlite.DatabaseSync(
              path.join(older.home, "userdata", "server-owner.sqlite"),
            );
            db.exec("BEGIN EXCLUSIVE");
            return db;
          }),
          () => Effect.flip(migrateLegacyProfile(environment)),
          (db) => Effect.sync(() => db.close()),
        );
        assert.equal(error.reason, "in-use");
        assert.deepStrictEqual(listing(root), before);

        yield* migrateLegacyProfile(environment);
        assert.deepStrictEqual(listing(current.home), expectedHome);
      }),
    ),
  );

  it.effect.each<{
    readonly name: string;
    readonly file: string;
    readonly onCopy?: (install: OlderInstall) => void;
    readonly afterCopy?: (to: string) => void;
    readonly undo?: (install: OlderInstall) => void;
    readonly reason: "in-use" | "io";
  }>([
    {
      name: "the profile cannot be copied",
      file: "Preferences",
      onCopy: () => {
        throw new Error("disk full");
      },
      reason: "io",
    },
    {
      name: "the home cannot be copied",
      file: "saved-environments.json",
      onCopy: () => {
        throw new Error("disk full");
      },
      reason: "io",
    },
    {
      name: "the older app starts during the copy",
      file: "Preferences",
      onCopy: ({ older, write }) => write(older.profile, { lockfile: "" }),
      undo: ({ older, path }) => NodeFS.rmSync(path.join(older.profile, "lockfile")),
      reason: "in-use",
    },
    {
      name: "a saved connection file is copied wrong",
      file: "connection-catalog.json",
      afterCopy: (to) => NodeFS.writeFileSync(to, "damaged catalog!!"),
      reason: "io",
    },
  ])("can try again after $name", ({ file, onCopy, afterCopy, undo, reason }) =>
    withServices(
      Effect.gen(function* () {
        const install = yield* makeOlderInstall();
        const { environment, path, current, expectedHome } = install;
        const before = surroundings(install);

        const error = yield* refusal(
          migrateLegacyProfile(environment, (from, to) => {
            const matches = path.basename(from) === file;
            if (matches) onCopy?.(install);
            NodeFS.copyFileSync(from, to);
            if (matches) afterCopy?.(to);
          }),
        );
        undo?.(install);

        assert.equal(error?.reason, reason);
        assert.isFalse(NodeFS.existsSync(current.profile));
        assert.isFalse(NodeFS.existsSync(current.home));
        assert.deepStrictEqual(surroundings(install), before);

        yield* migrateLegacyProfile(environment);
        assert.deepStrictEqual(listing(current.profile), MOVED_PROFILE);
        assert.deepStrictEqual(listing(current.home), expectedHome);
        assert.deepStrictEqual(surroundings(install), before);
      }),
    ),
  );

  it.effect.each<{
    readonly name: string;
    readonly entry: string;
    readonly when: "before" | "after";
    readonly olderGone?: boolean;
  }>([
    { name: "before Preferences", entry: "Preferences", when: "before" },
    { name: "after Local Storage", entry: "Local Storage", when: "after" },
    { name: "after the home", entry: ".codeqomposer", when: "after", olderGone: true },
    { name: "before Local State", entry: "Local State", when: "before" },
    { name: "after Local State", entry: "Local State", when: "after" },
  ])("finishes a move that stopped $name", ({ entry, when, olderGone }) =>
    withServices(
      Effect.gen(function* () {
        const install = yield* makeOlderInstall();
        const { environment, path, root, older, current, expectedHome } = install;
        const before = surroundings(install);
        const olderProfile = listing(older.profile);
        const olderHome = listing(older.home);

        const error = yield* refusal(
          migrateLegacyProfile(environment, undefined, stopAt(install, entry, when)),
        );

        assert.equal(error?.reason, "io");
        assert.equal(
          NodeFS.existsSync(path.join(current.profile, "Local State")),
          entry === "Local State" && when === "after",
        );
        assert.deepStrictEqual(listing(older.profile), olderProfile);
        assert.deepStrictEqual(listing(older.home), olderHome);
        if (olderGone) {
          NodeFS.renameSync(older.profile, `${older.profile}-aside`);
          NodeFS.renameSync(older.home, `${older.home}-aside`);
        }

        yield* migrateLegacyProfile(environment);
        assert.deepStrictEqual(listing(current.profile), MOVED_PROFILE);
        assert.deepStrictEqual(listing(current.home), expectedHome);
        const olderFolder = /^(appdata\/myharness-preview|home\/\.myharness-preview)\//;
        assert.deepStrictEqual(
          surroundings(install),
          olderGone
            ? Object.fromEntries(
                Object.entries(before).map(([name, contents]) => [
                  name.replace(olderFolder, "$1-aside/"),
                  contents,
                ]),
              )
            : before,
        );

        const finished = listing(root);
        yield* migrateLegacyProfile(environment);
        assert.deepStrictEqual(listing(root), finished);
      }),
    ),
  );

  const afterHome = { entry: ".codeqomposer", when: "after" } as const;
  const movedCatalog = ({ current, path }: OlderInstall) =>
    path.join(current.home, "userdata", "connection-catalog.json");
  // Set the time on the staged copy because copying can reset it to a fractional millisecond.
  const catalogMtimeSeconds = 1_767_225_600;

  it.effect.each<{
    readonly name: string;
    readonly stop?: { readonly entry: string; readonly when: "before" | "after" };
    readonly copyFile?: (from: string, to: string) => void;
    readonly change: (install: OlderInstall, staged: ReadonlyArray<string>) => void;
  }>([
    {
      name: "a new Preferences file appeared",
      change: ({ current, write }) => write(current.profile, { Preferences: "newer" }),
    },
    {
      name: "an unknown entry appeared",
      change: ({ current, write }) =>
        write(current.profile, { "IndexedDB/other-app/CURRENT": "newer" }),
    },
    {
      name: "a different home appeared",
      change: ({ current, write }) => write(current.home, { "userdata/statev2.sqlite": "newer" }),
    },
    {
      name: "the staged copies are gone",
      change: (_install, staged) => {
        assert.isAbove(staged.length, 0);
        for (const folder of staged) NodeFS.rmSync(folder, { recursive: true });
      },
    },
    {
      name: "the older database was used since",
      change: ({ older, path }) =>
        NodeFS.appendFileSync(path.join(older.home, "userdata", "statev2.sqlite"), " and more"),
    },
    {
      name: "the moved connection catalog was deleted",
      stop: afterHome,
      change: (install) => NodeFS.rmSync(movedCatalog(install)),
    },
    {
      name: "the moved connection catalog holds other text of the same size and time",
      stop: afterHome,
      copyFile: (from, to) => {
        NodeFS.copyFileSync(from, to);
        if (to.endsWith("connection-catalog.json")) {
          NodeFS.utimesSync(to, catalogMtimeSeconds, catalogMtimeSeconds);
        }
      },
      change: (install) => {
        const file = movedCatalog(install);
        const before = NodeFS.statSync(file, { bigint: true });
        NodeFS.writeFileSync(file, "different catalog");
        NodeFS.utimesSync(file, catalogMtimeSeconds, catalogMtimeSeconds);
        const after = NodeFS.statSync(file, { bigint: true });
        assert.equal(after.mtimeNs, before.mtimeNs);
        assert.equal(after.size, before.size);
      },
    },
    {
      name: "the moved saved connections were emptied",
      stop: afterHome,
      change: ({ current, write }) =>
        write(current.home, { "userdata/saved-environments.json": "" }),
    },
    {
      name: "a moved profile file changed",
      stop: { entry: "Local Storage", when: "after" },
      change: ({ current, write }) =>
        write(current.profile, { "Local Storage/leveldb/000003.log": "newer drafts" }),
    },
    {
      name: "a staged connection catalog was deleted",
      change: ({ path }, staged) => {
        const catalogs = staged
          .map((folder) => path.join(folder, "data", "userdata", "connection-catalog.json"))
          .filter((file) => NodeFS.existsSync(file));
        assert.equal(catalogs.length, 1);
        for (const file of catalogs) NodeFS.rmSync(file);
      },
    },
    {
      name: "something else created a profile and home",
      change: ({ current, write }) => {
        write(current.profile, { "Local State": "newer" });
        write(current.home, { "userdata/settings.json": "newer" });
      },
    },
    {
      name: "the journal names a staging folder that is not its own",
      change: ({ current, path }, staged) => {
        const prefix = `${path.basename(current.profile)}.migrating-`;
        const own = staged
          .map((folder) => path.basename(folder))
          .filter((name) => name.startsWith(prefix))
          .join();
        const journal = path.join(current.profile, "codeqomposer-migration.json");
        const text = NodeFS.readFileSync(journal, "utf8");
        assert.isNotEmpty(own);
        assert.include(text, own);
        NodeFS.writeFileSync(journal, text.replaceAll(own, `${prefix}abc123`));
      },
    },
    {
      name: "the journal is not valid JSON",
      change: ({ current, write }) =>
        write(current.profile, { "codeqomposer-migration.json": "{" }),
    },
  ])("refuses to finish a move when $name", ({ stop, copyFile, change }) =>
    withServices(
      Effect.gen(function* () {
        const install = yield* makeOlderInstall();
        const { environment, path, root, current } = install;
        const { entry, when } = stop ?? { entry: "Preferences", when: "before" };
        const stagingFolders = () =>
          [current.profile, current.home].flatMap((destination) => {
            const parent = path.dirname(destination);
            return NodeFS.readdirSync(parent)
              .filter((name) => name.includes(".migrating-"))
              .map((name) => path.join(parent, name));
          });
        const existing = new Set(stagingFolders());

        const stopped = yield* refusal(
          migrateLegacyProfile(environment, copyFile, stopAt(install, entry, when)),
        );
        assert.equal(stopped?.reason, "io");
        change(
          install,
          stagingFolders().filter((folder) => !existing.has(folder)),
        );
        const before = listing(root);

        const error = yield* refusal(migrateLegacyProfile(environment));

        assert.equal(error?.reason, "conflict");
        assert.deepStrictEqual(listing(root), before);
      }),
    ),
  );
});
