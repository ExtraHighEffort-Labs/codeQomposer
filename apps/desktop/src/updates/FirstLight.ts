// oxlint-disable effecttsgo/node-builtin-import -- native package selection and relaunch are owned by Electron's main process.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { app, dialog } from "electron";
import type { Clock } from "effect/Clock";
import type { DesktopFirstLightInfo, DesktopFirstLightReview } from "@t3tools/contracts";
import {
  codeQomposer,
  isCodeQomposerBuild,
  isCodeQomposerRelease,
} from "@t3tools/shared/releaseResource";
import { desktopInstallerFileName } from "@t3tools/shared/updateManifest";
import { buildDirection, matchesReview } from "./firstLightPolicy.ts";
import {
  findRetainedPackage,
  inspectPackage,
  readRetainedPackage,
  retainPackage,
  type FirstLightPackage,
} from "./firstLightPackages.ts";
import { packageCache, rememberProfile, sameProfile } from "./firstLightStorage.ts";

type Mode = "update" | "rollback";
type Pending = { id: string; mode: Mode; pkg: FirstLightPackage; kept: FirstLightPackage | null };
let pending: Pending | null = null;
let approved: { token: string; pkg: FirstLightPackage; expires: number } | null = null;
let applying = false;

export async function takeFirstLightWelcome(): Promise<boolean> {
  if (!(await getFirstLightInfo())) return false;
  const marker = NodePath.join(NodePath.dirname(app.getPath("exe")), ".first-light-welcome");
  // Only an empty directory created by interactive Setup can be consumed.
  return NodeFSP.rmdir(marker).then(
    () => true,
    () => false,
  );
}

export async function getFirstLightInfo(): Promise<DesktopFirstLightInfo | null> {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Check the native host before offering the Windows installer.
  if (!isCodeQomposerBuild || NodeOS.platform() !== "win32" || !app.isPackaged) return null;
  const current = app.getVersion();
  if (
    !isCodeQomposerRelease(current) ||
    NodePath.basename(app.getPath("exe")) !== codeQomposer.name + ".exe"
  )
    return null;
  const uninstaller = NodePath.join(
    NodePath.dirname(app.getPath("exe")),
    "Uninstall " + codeQomposer.name + ".exe",
  );
  if (!(await NodeFSP.lstat(uninstaller).catch(() => null))?.isFile()) return null;
  return { current, user: NodeOS.userInfo().username, machine: NodeOS.hostname() };
}

async function selectPackage(mode: Mode, current: string) {
  const cached = await findRetainedPackage(packageCache(), current, mode);
  if (mode === "rollback") {
    if (!cached) throw new Error("No previous installer is available.");
    return cached;
  }
  if (cached) {
    const { response } = await dialog.showMessageBox({
      type: "question",
      title: "codeQomposer Setup",
      message: "Review the saved installer for " + cached.version + "?",
      buttons: ["Use saved installer", "Choose another download", "Cancel"],
      defaultId: 0,
      cancelId: 2,
    });
    if (response !== 1) return response === 0 ? cached : null;
  }
  const result = await dialog.showOpenDialog({
    title: "Choose codeQomposer Setup beside SHA256SUMS.txt",
    properties: ["openFile"],
    filters: [{ name: "codeQomposer Windows installer", extensions: ["exe"] }],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return inspectPackage(result.filePaths[0]);
}

const longDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "numeric",
  day: "numeric",
});
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

async function releaseNotes(pkg: FirstLightPackage): Promise<DesktopFirstLightReview["notes"]> {
  const path = NodePath.join(NodePath.dirname(pkg.path), "RELEASE_NOTES.json");
  const stat = await NodeFSP.lstat(path).catch(() => null);
  if (!stat?.isFile() || stat.size > 32_768) return [];
  try {
    const data: unknown = JSON.parse(await NodeFSP.readFile(path, "utf8"));
    if (
      !data ||
      typeof data !== "object" ||
      !("version" in data) ||
      data.version !== pkg.version ||
      !("notes" in data) ||
      !Array.isArray(data.notes)
    )
      return [];
    return data.notes
      .slice(0, 8)
      .flatMap((note: unknown) =>
        note &&
        typeof note === "object" &&
        "title" in note &&
        typeof note.title === "string" &&
        "detail" in note &&
        typeof note.detail === "string"
          ? [{ title: note.title.slice(0, 120), detail: note.detail.slice(0, 500) }]
          : [],
      );
  } catch {
    return [];
  }
}

export async function reviewFirstLightBuild(mode: Mode): Promise<DesktopFirstLightReview | null> {
  const info = await getFirstLightInfo();
  if (!info || applying) return null;
  pending = null;
  approved = null;
  const current = app.getVersion();
  const pkg = await selectPackage(mode, current);
  if (!pkg) return null;
  if (buildDirection(current, pkg.version) !== mode)
    throw new Error("Choose a newer codeQomposer Setup.");
  const kept = await readRetainedPackage(packageCache(), current);
  const compatible = mode === "update" || (await sameProfile(pkg));
  const notes = mode === "update" ? await releaseNotes(pkg) : [];
  const id = NodeCrypto.randomUUID();
  pending = { id, mode, pkg, kept };
  return {
    id,
    current: info.current,
    target: pkg.version,
    date: longDate.format(mode === "update" ? pkg.timestamp : undefined),
    currentDate: kept ? shortDate.format(kept.timestamp) : null,
    targetDate: shortDate.format(pkg.timestamp),
    notes,
    verified: pkg.verified,
    retained: kept !== null,
    compatible,
  };
}

export async function prepareFirstLightBuild(
  id: string,
  clock: Pick<Clock, "currentTimeMillisUnsafe">,
): Promise<string | null> {
  if (applying || !pending || pending.id !== id) return null;
  const review = pending;
  pending = null;
  applying = true;
  try {
    const { mode, pkg, kept } = review;
    const current = app.getVersion();
    if (
      !(await getFirstLightInfo()) ||
      !pkg.verified ||
      buildDirection(current, pkg.version) !== mode
    )
      return null;
    // A matching companion checksum is not a signature. Show the local executable before permitting launch.
    const consent = await dialog.showMessageBox({
      type: "warning",
      title: "codeQomposer Setup",
      message: "Restart with codeQomposer " + pkg.version + "?",
      detail:
        "Only continue if you trust this download. The checksum checks the file against its companion, not its publisher.\n\n" +
        pkg.path +
        "\nSHA-256  " +
        pkg.sha256,
      buttons: ["Cancel", mode === "update" ? "Restart and update" : "Restart and roll back"],
      defaultId: 0,
      cancelId: 0,
    });
    if (consent.response !== 1) return null;
    const cache = packageCache();
    if (kept) {
      if (!matchesReview(kept, await readRetainedPackage(cache, current))) return null;
      await rememberProfile(kept);
    }
    if (mode === "rollback" && !(await sameProfile(pkg))) return null;
    const local =
      mode === "update"
        ? await retainPackage(cache, pkg, current)
        : await readRetainedPackage(cache, pkg.version);
    if (!local || !matchesReview(pkg, local)) return null;
    // The renderer must flush drafts and check for new work once the native prompt and file copy finish.
    const token = NodeCrypto.randomUUID();
    approved = { token, pkg: local, expires: clock.currentTimeMillisUnsafe() + 30_000 };
    return token;
  } finally {
    applying = false;
  }
}

/**
 * An automatic update skips the review above, so it keeps this build's receipt and the new installer
 * itself. The caller has already checked `path` against the signed release.
 */
export async function retainForRollback(path: string, sha256: string): Promise<void> {
  if (!(await getFirstLightInfo())) return;
  const cache = packageCache();
  const current = app.getVersion();
  const kept = await readRetainedPackage(cache, current);
  if (kept) await rememberProfile(kept);
  await NodeFSP.writeFile(
    NodePath.join(NodePath.dirname(path), "SHA256SUMS.txt"),
    `${sha256}  ${NodePath.basename(path)}\n`,
  );
  await retainPackage(cache, await inspectPackage(path), current);
}

/** Whether an update could be rolled back to this build. Files here were verified before they were kept. */
export async function isThisInstallerKept(): Promise<boolean> {
  if (!(await getFirstLightInfo())) return true;
  const version = app.getVersion();
  return NodeFSP.stat(
    NodePath.join(packageCache(), version, desktopInstallerFileName(version)),
  ).then(
    (stat) => stat.isFile(),
    () => false,
  );
}

/**
 * Removes this build's installer from the updater's cache. The downloaded copy is spent once this
 * build runs, and Setup's own `installer.exe` copy only serves differential downloads.
 */
export async function discardInstalledDownload(cacheDirName: string): Promise<void> {
  if (!(await getFirstLightInfo()) || NodePath.basename(cacheDirName) !== cacheDirName) return;
  const cache = NodePath.join(packageCache(), "..", "..", cacheDirName);
  const downloaded = NodePath.join(cache, "pending", desktopInstallerFileName(app.getVersion()));
  for (const file of [downloaded, NodePath.join(cache, "installer.exe")]) {
    await NodeFSP.rm(file, { force: true });
  }
}

export async function applyFirstLightBuild(
  token: string,
  clock: Pick<Clock, "currentTimeMillisUnsafe">,
): Promise<boolean> {
  if (applying || !approved || approved.token !== token) return false;
  const { pkg, expires } = approved;
  approved = null;
  if (clock.currentTimeMillisUnsafe() > expires) return false;
  applying = true;
  let scheduled = false;
  try {
    const local = await readRetainedPackage(packageCache(), pkg.version);
    if (!local || !matchesReview(pkg, local) || clock.currentTimeMillisUnsafe() > expires)
      return false;
    // Relaunch waits for the ordinary shutdown path to drain the backend and release the app files.
    app.relaunch({ execPath: local.path, args: ["/S", "--cq-restart"] });
    scheduled = true;
    app.quit();
    return true;
  } finally {
    if (!scheduled) applying = false;
  }
}
