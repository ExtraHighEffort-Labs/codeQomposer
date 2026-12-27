// oxlint-disable effecttsgo/node-builtin-import -- Effect's Node FileSystem is async, and pre-ready startup must not yield before the Clerk bridge registers its privileged scheme.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import { codeQomposer } from "@t3tools/shared/releaseResource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { isHomeOwnershipLockHeld } from "../backend/homeOwnershipLock.ts";
import { m } from "../i18n/messages.ts";
import { LEGACY_HOME_DIRECTORY, LEGACY_PROFILE_DIRECTORY } from "./brandedProfile.ts";
import type * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { GPU_CACHE_DIRECTORIES } from "./DesktopUserData.ts";

export const INDEXED_DB_PENDING = "codeqomposer-indexeddb-pending";
const LOCAL_STATE = "Local State";
/** In the current profile while a move is unfinished. */
const JOURNAL = "codeqomposer-migration.json";

const PROFILE_CACHES: ReadonlySet<string> = new Set([
  ...GPU_CACHE_DIRECTORIES,
  "Cache",
  "Code Cache",
  "Shared Dictionary",
  "blob_storage",
]);

// Local State is excluded because it is copied by itself, last.
const PROFILE_EXCLUDED: ReadonlySet<string> = new Set([
  LOCAL_STATE,
  JOURNAL,
  "Crashpad",
  "component_crx_cache",
  "extensions_crx_cache",
  "gpu-cache-electron-version",
  "lockfile",
  "logs",
]);

const HOME_EXCLUDED: ReadonlySet<string> = new Set([
  // The database and git's worktree records name these by absolute path, so copies would be twins.
  "projects",
  "scratch",
  "worktrees",
  // Downloaded or generated again when needed.
  "caches",
  "source",
  "tools",
  "userdata/antigravity-tmp",
  "userdata/wsl-server-tree",
  // Launchers and PATH records for the old folder.
  "bin",
  "userdata/cli-command-path-entry",
  "userdata/cli-command-path-entry-pending",
  "userdata/device/bin",
  // Locks, logs and records of running processes.
  "logs",
  "runtime",
  "ssh-launch",
  "userdata/device/agent-device",
  "userdata/device/hub",
  "userdata/device/targets",
  "userdata/logs",
  "userdata/provider-processes",
  "userdata/server-owner-machines",
  "userdata/server-runtime.json",
]);

const HOME_DATABASE_FILES = [
  "statev2.sqlite",
  "statev2.sqlite-wal",
  "state.sqlite",
  "state.sqlite-wal",
];

/** Encrypted with the key in Local State. */
const HOME_ENCRYPTED_FILES = ["saved-environments.json", "connection-catalog.json"];

const readStorageKey = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ os_crypt: Schema.Struct({ encrypted_key: Schema.NonEmptyString }) }),
  ),
);

const HASHED_FILES: ReadonlySet<string> = new Set([LOCAL_STATE, ...HOME_ENCRYPTED_FILES]);

const isExcludedFromProfile = (entry: string) =>
  PROFILE_EXCLUDED.has(entry) ||
  PROFILE_CACHES.has(/^Partitions\/[^/]+\/([^/]+)$/.exec(entry)?.[1] ?? entry);

/** Whether startup may already have put this in the current profile, where the move never does. */
const isDisposable = (name: string) => isExcludedFromProfile(name) && name !== LOCAL_STATE;

const isExcludedFromHome = (entry: string) =>
  HOME_EXCLUDED.has(entry) || entry.startsWith("userdata/server-owner.sqlite");

const stagingName = (destination: string) =>
  Schema.String.check(
    Schema.isPattern(
      new RegExp(`^${destination.replaceAll(".", "\\.")}\\.migrating-[A-Za-z0-9]{6}$`),
    ),
  );
const Fingerprint = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));

// Its names become paths that are moved and deleted, so each must be a single plain name.
const MigrationJournal = Schema.fromJsonString(
  Schema.Struct({
    profileStaging: stagingName(codeQomposer.packageName),
    homeStaging: stagingName(codeQomposer.home),
    snapshot: Schema.String,
    /** Local State is the last one. */
    entries: Schema.Array(
      Schema.Struct({
        name: Schema.String.check(Schema.isPattern(/^(?!\.{1,2}$)[^\\/:]+$/)),
        evidence: Fingerprint,
      }),
    ),
    homeEvidence: Fingerprint,
  }),
);
const encodeJournal = Schema.encodeSync(MigrationJournal);
const decodeJournal = Schema.decodeUnknownOption(MigrationJournal);

export class DesktopLegacyProfileMigrationError extends Schema.TaggedError<DesktopLegacyProfileMigrationError>()(
  "DesktopLegacyProfileMigrationError",
  {
    reason: Schema.Literals([
      "in-use",
      "link",
      "io",
      "conflict",
      "incomplete",
      "drafts",
      "browser",
    ]),
    folder: Schema.String,
    /** The profile and home to rename, for "conflict" and "incomplete". */
    rename: Schema.optional(Schema.Tuple([Schema.String, Schema.String])),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const { folder, rename: [profile, home] = ["", ""] } = this;
    switch (this.reason) {
      case "in-use":
        return m(
          msg(
            "An older version of codeQomposer is still running, so your data could not be brought over. Close it, and stop its background server if you set one up, then open codeQomposer again. If it is already closed, open and close the older version once first. Nothing in the older version was changed.",
          ),
        );
      case "link":
        return m(
          msg`codeQomposer could not bring over your data because ${{ folder }} is a link to another place. Replace the link with the real file or folder, then open codeQomposer again. Nothing in the older version was changed.`,
        );
      case "io":
        return m(
          msg`codeQomposer could not bring over your data from ${{ folder }}. Check that the disk has free space and that you can open that folder, then open codeQomposer again. Nothing in that folder was changed.`,
        );
      case "conflict":
        return m(
          msg`codeQomposer stopped to protect your drafts and saved connections. Keep ${{ profile }}, ${{ home }} and any migration folders intact. Restore both folders from the same backup or contact support before retrying.`,
        );
      case "incomplete":
        return m(
          msg`The earlier profile is incomplete at ${{ folder }}. Restore ${{ profile }} and ${{ home }} from the same backup before retrying. Creating a new encryption key will leave saved connections unreadable.`,
        );
      case "browser":
        return m(
          msg(
            "Could not restore drafts and attachments. Close codeQomposer and reopen it to retry. The earlier profile is unchanged.",
          ),
        );
      case "drafts":
        return m(
          msg`Two sets of drafts were found, including ${{ folder }}. Keep both copies and contact support before retrying. Neither set was changed.`,
        );
    }
  }
}

const isMigrationError = Schema.is(DesktopLegacyProfileMigrationError);

type LegacyProfileEnvironment = Pick<
  DesktopEnvironment.DesktopEnvironment["Service"],
  | "appDataDirectory"
  | "hasProfileOverride"
  | "homeDirectory"
  | "isCodeQomposerBuild"
  | "isDevelopment"
  | "isPackaged"
  | "path"
  | "platform"
>;

/**
 * Whether this is an installed codeQomposer for Windows on its default folders. Nothing may look
 * at the older app's folders otherwise.
 */
export const usesDefaultProfile = (
  environment: Pick<
    LegacyProfileEnvironment,
    "hasProfileOverride" | "isCodeQomposerBuild" | "isDevelopment" | "isPackaged" | "platform"
  >,
) =>
  environment.isCodeQomposerBuild &&
  environment.isPackaged &&
  !environment.isDevelopment &&
  environment.platform === "win32" &&
  !environment.hasProfileOverride;

const errorCode = (cause: unknown) => (cause as NodeJS.ErrnoException | undefined)?.code;

const lstat = (target: string) => NodeFS.lstatSync(target, { throwIfNoEntry: false });

const stat = (target: string) => NodeFS.statSync(target, { throwIfNoEntry: false });

/** The bytes of a real file, never of one behind a link. */
const readRealFile = (target: string) =>
  lstat(target)?.isFile() ? NodeFS.readFileSync(target) : undefined;

const removeIfPossible = (target: string) => {
  try {
    NodeFS.rmSync(target, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // A leftover is harmless, and must not fail the move or hide why it failed.
  }
};

const rejectLinks = (...targets: ReadonlyArray<string>) => {
  for (const folder of targets) {
    if (lstat(folder)?.isSymbolicLink())
      throw new DesktopLegacyProfileMigrationError({ reason: "link", folder });
  }
};

// Windows refuses to rename a folder while a virus scanner still has one of its new files open.
const renameDirectory = (from: string, to: string) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return NodeFS.renameSync(from, to);
    } catch (cause) {
      const retryable = ["EBUSY", "EPERM", "EACCES"].includes(errorCode(cause) ?? "");
      if (!retryable || attempt === 20) throw cause;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
};

/**
 * Hard links, unlike a rename, refuse to replace a file that is already there. A drive without them
 * gets a rename, because a copy cut short would leave a partial file that looks finished.
 */
const moveNew = (from: string, to: string) => {
  if (NodeFS.lstatSync(from).isDirectory()) return renameDirectory(from, to);
  try {
    NodeFS.linkSync(from, to);
  } catch (cause) {
    if (lstat(to)) throw cause;
    return NodeFS.renameSync(from, to);
  }
  removeIfPossible(from);
};

const copyNewFile = (from: string, to: string) =>
  NodeFS.copyFileSync(from, to, NodeFS.constants.COPYFILE_EXCL | NodeFS.constants.COPYFILE_FICLONE);

/** Keeps the worktrees left in the older home known to the server, for cleanup and diffs. */
const rememberWorktrees = (settingsPath: string, worktrees: string) => {
  const raw = lstat(settingsPath) ? NodeFS.readFileSync(settingsPath, "utf8") : "{}";
  let settings: unknown;
  try {
    settings = JSON.parse(raw);
  } catch {
    return;
  }
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return;
  const previous: unknown =
    "previousWorktreesDirectories" in settings ? settings.previousWorktreesDirectories : [];
  if (!Array.isArray(previous) || previous.includes(worktrees)) return;
  const next = { ...settings, previousWorktreesDirectories: [...previous, worktrees] };
  NodeFS.rmSync(settingsPath, { force: true });
  NodeFS.writeFileSync(settingsPath, `${JSON.stringify(next, null, 2)}\n`, { flag: "wx" });
};

// Hold the single-instance lock until both staged copies have been published. Chromium must
// never start on an incomplete pair or it can generate a new key for old connections.
export const migrateLegacyProfile = Effect.fn("DesktopLegacyProfileMigration.migrate")(function* (
  environment: LegacyProfileEnvironment,
  copyFile: (from: string, to: string) => void = copyNewFile,
  moveIntoPlace: (from: string, to: string) => void = moveNew,
) {
  if (!usesDefaultProfile(environment)) return;
  const { path, appDataDirectory, homeDirectory } = environment;
  const profile = {
    source: path.join(appDataDirectory, LEGACY_PROFILE_DIRECTORY),
    destination: path.join(appDataDirectory, codeQomposer.packageName),
  };
  const home = {
    source: path.join(homeDirectory, LEGACY_HOME_DIRECTORY),
    destination: path.join(homeDirectory, codeQomposer.home),
  };
  const sourceState = path.join(profile.source, LOCAL_STATE);
  const lockfile = path.join(profile.source, "lockfile");
  const userdata = path.join(home.source, "userdata");
  const serverLock = path.join(userdata, "server-owner.sqlite");
  const encryptedFiles = HOME_ENCRYPTED_FILES.map((name) => path.join(userdata, name));
  const homeFiles = [
    ...HOME_DATABASE_FILES.map((name) => path.join(userdata, name)),
    ...encryptedFiles,
  ];
  const journalPath = path.join(profile.destination, JOURNAL);
  const skipped: Array<string> = [];

  const inUse = () =>
    new DesktopLegacyProfileMigrationError({ reason: "in-use", folder: home.source });
  const conflict = () =>
    new DesktopLegacyProfileMigrationError({
      reason: "conflict",
      folder: profile.destination,
      rename: [profile.destination, home.destination],
    });

  const assertNotRunning = () => {
    // The server probe would follow a link out of the older folders.
    rejectLinks(profile.source, lockfile, home.source, userdata, serverLock);
    // Chromium removes its lockfile on exit, so its presence is enough and nothing opens it.
    if (lstat(lockfile) || isHomeOwnershipLockHeld(serverLock)) throw inUse();
  };

  const assertDestinationsFree = () => {
    const info = lstat(profile.destination);
    const isProfileFree =
      !info || (info.isDirectory() && NodeFS.readdirSync(profile.destination).every(isDisposable));
    if (!isProfileFree || lstat(home.destination)) throw conflict();
  };

  const assertPresent = (...targets: ReadonlyArray<string>) => {
    const missing = targets.find((target) => {
      const info = lstat(target);
      return !(target === sourceState ? info?.isFile() : info?.isDirectory());
    });
    if (missing !== undefined)
      throw new DesktopLegacyProfileMigrationError({
        reason: "incomplete",
        folder: missing,
        rename: [profile.source, home.source],
      });
  };

  const assertOneSetOfDrafts = () => {
    const findDrafts = (app: string) =>
      ["leveldb", "blob"]
        .map((kind) => path.join(profile.source, "IndexedDB", `${app}_app_0.indexeddb.${kind}`))
        .find((folder) => lstat(folder));
    const folder = findDrafts(codeQomposer.packageName);
    if (folder !== undefined && findDrafts(LEGACY_PROFILE_DIRECTORY) !== undefined)
      throw new DesktopLegacyProfileMigrationError({ reason: "drafts", folder });
  };

  /** Changes whenever the older app has run, even if it has closed again. */
  const snapshot = () =>
    [sourceState, path.join(profile.source, "Local Storage", "leveldb", "LOG"), ...homeFiles]
      .map((file) => {
        const info = NodeFS.lstatSync(file, { bigint: true, throwIfNoEntry: false });
        return info ? `${info.size}:${info.mtimeNs}` : "missing";
      })
      .join(",");

  /**
   * Stays the same through a rename or a hard link, and changes with any file inside. A folder's
   * own time is left out, because Windows may update it late.
   */
  const fingerprint = (root: string) => {
    if (!lstat(root)) return "missing";
    const hash = NodeCrypto.createHash("sha256");
    const visit = (target: string, entry: string) => {
      const info = NodeFS.lstatSync(target, { bigint: true });
      if (info.isDirectory()) {
        hash.update(`${entry}\tfolder\t${info.ino}\n`);
        for (const name of NodeFS.readdirSync(target).toSorted())
          visit(path.join(target, name), `${entry}/${name}`);
        return;
      }
      const kind = info.isFile() ? "file" : "other";
      hash.update(`${entry}\t${kind}\t${info.size}\t${info.mtimeNs}\t${info.ino}\n`);
      if (info.isFile() && HASHED_FILES.has(path.basename(target)))
        hash.update(NodeFS.readFileSync(target));
    };
    visit(root, "");
    return hash.digest("hex");
  };

  const copyDirectory = (
    from: string,
    to: string,
    isExcluded: (entry: string) => boolean,
    parent = "",
  ) => {
    NodeFS.mkdirSync(to);
    for (const name of NodeFS.readdirSync(from)) {
      const entry = `${parent}${name}`;
      if (isExcluded(entry)) continue;
      const source = path.join(from, name);
      const target = path.join(to, name);
      const info = NodeFS.lstatSync(source);
      if (info.isDirectory()) copyDirectory(source, target, isExcluded, `${entry}/`);
      else if (info.isFile()) copyFile(source, target);
      else skipped.push(source);
    }
  };

  const stageProfile = (staging: string) => {
    copyDirectory(profile.source, staging, isExcludedFromProfile);
    // Only the home has links of its own, to Codex. Here one would mean drafts or settings left out.
    rejectLinks(...skipped);
    copyFile(sourceState, path.join(staging, LOCAL_STATE));
    const older = path.join(
      staging,
      "IndexedDB",
      `${LEGACY_PROFILE_DIRECTORY}_app_0.indexeddb.leveldb`,
    );
    if (lstat(older)?.isDirectory())
      NodeFS.writeFileSync(path.join(staging, INDEXED_DB_PENDING), "", { flag: "wx" });
  };

  const stageHome = (staging: string) => {
    copyDirectory(home.source, staging, isExcludedFromHome);
    if (lstat(path.join(home.source, "scratch"))?.isDirectory()) {
      NodeFS.writeFileSync(path.join(staging, codeQomposer.migratedScratchMarker), "", {
        flag: "wx",
      });
    }
    const worktrees = path.join(home.source, "worktrees");
    if (lstat(worktrees))
      rememberWorktrees(path.join(staging, "userdata", "settings.json"), worktrees);
  };

  const assertCopied = (from: string, to: string) => {
    if (lstat(from) && !NodeFS.readFileSync(from).equals(NodeFS.readFileSync(to)))
      throw new DesktopLegacyProfileMigrationError({ reason: "io", folder: path.dirname(from) });
  };

  let failedFolder = profile.source;

  /** Copies both folders beside their destinations and records them in the journal. */
  const stagePair = () => {
    const owned: Array<string> = [];
    const makeStaging = (destination: string) => {
      const folder = NodeFS.mkdtempSync(`${destination}.migrating-`);
      owned.push(folder);
      return folder;
    };
    try {
      const before = snapshot();
      const profileStaging = makeStaging(profile.destination);
      const stagedProfile = path.join(profileStaging, "data");
      stageProfile(stagedProfile);
      failedFolder = home.source;
      const homeStaging = makeStaging(home.destination);
      const stagedHome = path.join(homeStaging, "data");
      stageHome(stagedHome);
      failedFolder = profile.source;
      assertNotRunning();
      if (snapshot() !== before) throw inUse();
      assertCopied(sourceState, path.join(stagedProfile, LOCAL_STATE));
      for (const file of encryptedFiles)
        assertCopied(file, path.join(stagedHome, "userdata", path.basename(file)));
      assertDestinationsFree();

      const names = NodeFS.readdirSync(stagedProfile).filter((name) => name !== LOCAL_STATE);
      const journal: typeof MigrationJournal.Type = {
        profileStaging: path.basename(profileStaging),
        homeStaging: path.basename(homeStaging),
        snapshot: before,
        entries: [...names, LOCAL_STATE].map((name) => ({
          name,
          evidence: fingerprint(path.join(stagedProfile, name)),
        })),
        homeEvidence: fingerprint(stagedHome),
      };
      const contents = encodeJournal(journal);
      // Moved into the profile once written, so that the journal there is never a partial one.
      const ready = path.join(profileStaging, `${JOURNAL}.ready`);
      // The copies that stay behind prove that this move made the two folders.
      for (const file of [...owned.map((folder) => path.join(folder, JOURNAL)), ready])
        NodeFS.writeFileSync(file, contents, { flag: "wx", flush: true });
      NodeFS.mkdirSync(profile.destination, { recursive: true });
      moveNew(ready, journalPath);
      return journal;
    } catch (cause) {
      // Once the journal is in place, the next launch needs these to finish.
      if (!lstat(journalPath)) owned.forEach(removeIfPossible);
      throw cause;
    }
  };

  const stagingFolders = (journal: typeof MigrationJournal.Type) =>
    [
      path.join(appDataDirectory, journal.profileStaging),
      path.join(homeDirectory, journal.homeStaging),
    ] as const;

  const readJournal = () => {
    const contents = readRealFile(journalPath);
    if (!contents) throw conflict();
    const journal = Option.getOrUndefined(decodeJournal(contents.toString("utf8")));
    if (journal?.entries.at(-1)?.name !== LOCAL_STATE) throw conflict();
    const isOwned = stagingFolders(journal).every(
      (folder) =>
        lstat(folder)?.isDirectory() && readRealFile(path.join(folder, JOURNAL))?.equals(contents),
    );
    if (!isOwned) throw conflict();
    if (lstat(sourceState) && snapshot() !== journal.snapshot) throw conflict();
    return journal;
  };

  const finish = (journal: typeof MigrationJournal.Type) => {
    const [profileStaging, homeStaging] = stagingFolders(journal);
    const moves = journal.entries.map(({ name, evidence }) => ({
      evidence,
      from: path.join(profileStaging, "data", name),
      to: path.join(profile.destination, name),
    }));
    // The key goes last, so that the profile never looks usable without its home.
    moves.splice(-1, 0, {
      evidence: journal.homeEvidence,
      from: path.join(homeStaging, "data"),
      to: home.destination,
    });

    const recorded = new Set(journal.entries.map(({ name }) => name));
    const current = NodeFS.readdirSync(profile.destination);
    if (!current.every((name) => recorded.has(name) || isDisposable(name))) throw conflict();
    const pending = moves.filter(({ evidence, from, to }) => {
      const placed = fingerprint(to);
      if (placed === evidence) return false;
      if (placed !== "missing" || fingerprint(from) !== evidence) throw conflict();
      return true;
    });

    for (const { from, to } of pending) moveIntoPlace(from, to);
    // Must succeed before the app may start, so that a journal always means it never ran on these.
    NodeFS.unlinkSync(journalPath);
    // Never delete files someone else added to staging while the app was closed.
    for (const folder of [profileStaging, homeStaging]) {
      try {
        if (folder === profileStaging) NodeFS.rmdirSync(path.join(folder, "data"));
        NodeFS.unlinkSync(path.join(folder, JOURNAL));
        NodeFS.rmdirSync(folder);
      } catch {
        // Leaving a staging directory does not invalidate a finished pair.
      }
    }
  };

  const migrate = () => {
    // Links are followed here, because a finished pair is the person's own to arrange.
    const isFinished =
      !lstat(journalPath) &&
      stat(path.join(profile.destination, LOCAL_STATE))?.isFile() &&
      stat(path.join(home.destination, "userdata"))?.isDirectory();
    if (isFinished) return;
    const isUnfinished = !lstat(profile.destination)?.isSymbolicLink() && lstat(journalPath);
    if (!isUnfinished && !lstat(profile.source) && !lstat(home.source)) return;
    // Parents come before their contents, so no check looks through a link.
    rejectLinks(profile.destination, home.destination, profile.source, lockfile, sourceState);
    rejectLinks(home.source, userdata, serverLock, ...homeFiles);
    if (isUnfinished) {
      assertNotRunning();
      return finish(readJournal());
    }
    assertDestinationsFree();
    // Goes first, because the in-use message has people open the older app, which makes a new key.
    assertPresent(profile.source, sourceState);
    assertNotRunning();
    assertPresent(home.source, userdata);
    // Chromium silently generates a replacement key when Local State lacks the original.
    const protectedData =
      lstat(path.join(userdata, "connection-catalog.json")) ||
      readRealFile(path.join(userdata, "saved-environments.json"))?.includes(
        '"encryptedBearerToken"',
      );
    if (protectedData && Option.isNone(readStorageKey(NodeFS.readFileSync(sourceState, "utf8")))) {
      throw new DesktopLegacyProfileMigrationError({
        reason: "incomplete",
        folder: sourceState,
        rename: [profile.source, home.source],
      });
    }
    assertOneSetOfDrafts();
    finish(stagePair());
  };

  yield* Effect.try({
    try: migrate,
    catch: (cause) =>
      isMigrationError(cause)
        ? cause
        : new DesktopLegacyProfileMigrationError({ reason: "io", folder: failedFolder, cause }),
  });
  if (skipped.length > 0) {
    yield* Effect.logWarning("Left out links and special files of the older profile", { skipped });
  }
});
