// oxlint-disable effecttsgo/node-builtin-import -- standalone NSIS review runs without the application, backend or profile.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { codeQomposer, isCodeQomposerBuild } from "@t3tools/shared/releaseResource";
import {
  findRetainedPackage,
  inspectPackage,
  retainPackage,
} from "./updates/firstLightPackages.ts";
import { installFolderFor, serializeChoice, validDestination } from "./updates/firstLightPolicy.ts";
import { packageCache, rememberProfile } from "./updates/firstLightStorage.ts";

const extracted = NodePath.dirname(app.getPath("exe"));
const installer = process.env.CQ_SETUP_EXE;
const original = process.env.CQ_SETUP_DESTINATION;

function abort() {
  app.exit(1);
}

async function installedSize(root: string): Promise<number> {
  let total = 0;
  for (const entry of await NodeFSP.readdir(root, { withFileTypes: true })) {
    const file = NodePath.join(root, entry.name);
    if (entry.isFile()) total += (await NodeFSP.stat(file)).size;
    else if (entry.isDirectory()) total += await installedSize(file);
  }
  return total;
}

async function location(directory: string, fixed: boolean) {
  if (!validDestination(directory)) throw new Error("Choose a local folder.");
  const local = process.env.LOCALAPPDATA;
  const relative = local ? NodePath.relative(local, directory) : "..";
  const inLocal = !relative.startsWith("..") && !NodePath.isAbsolute(relative);
  let parent = directory;
  while (!NodeFS.existsSync(parent) && parent !== NodePath.dirname(parent))
    parent = NodePath.dirname(parent);
  const stat = await NodeFSP.statfs(parent).catch(() => null);
  return {
    directory,
    fixed,
    label: inLocal ? relative.split(NodePath.sep).join(" / ") : directory,
    base: inLocal ? "%LOCALAPPDATA%" : NodePath.parse(directory).root,
    freeBytes: stat ? stat.bavail * stat.bsize : null,
  };
}

async function available(directory: string, fixed: boolean) {
  if (!NodeFS.existsSync(directory)) return !fixed;
  const stat = await NodeFSP.lstat(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
  return fixed
    ? NodeFS.existsSync(NodePath.join(directory, codeQomposer.name + ".exe"))
    : (await NodeFSP.readdir(directory)).length === 0;
}

// The app before 0.1.0 used this same default folder. Both must keep working side by side.
async function freeFolder(directory: string) {
  for (let copy = 2, candidate = directory; copy < 10; copy += 1) {
    if (await available(candidate, false)) return candidate;
    candidate = `${directory} ${copy}`;
  }
  return directory;
}

async function reviewSetup() {
  if (
    !isCodeQomposerBuild ||
    !app.isPackaged ||
    !installer ||
    !original ||
    NodePath.basename(extracted) !== "firstLight"
  )
    throw new Error("Invalid setup");
  const data = NodePath.join(NodePath.dirname(extracted), "setup-session");
  NodeFS.mkdirSync(data, { recursive: true });
  app.setPath("userData", data);
  app.setPath("sessionData", data);
  const [pkg, installedBytes] = await Promise.all([
    inspectPackage(installer),
    installedSize(extracted),
    app.whenReady(),
  ]);
  const version = app.getVersion();
  if (pkg.version !== version) throw new Error("Invalid package");
  const fixed = NodeFS.existsSync(NodePath.join(original, codeQomposer.name + ".exe"));
  let destination = await location(fixed ? original : await freeFolder(original), fixed);
  let confirming = false;
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 540,
    minHeight: 490,
    frame: false,
    backgroundColor: "#faf7ef",
    title: "codeQomposer Setup",
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      preload: NodePath.join(__dirname, "firstLightPreload.cjs"),
      partition: "first-light-setup",
    },
  });
  const trusted = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
    !window.isDestroyed() && event.senderFrame === window.webContents.mainFrame;
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, respond) =>
    respond(false),
  );
  window.on("close", (event) => {
    event.preventDefault();
    if (!confirming) abort();
  });
  window.webContents.on("render-process-gone", abort);
  ipcMain.on("setup:control", (event, action: unknown) => {
    if (!trusted(event)) return;
    if (action === "cancel" && !confirming) abort();
    if (action === "minimize") window.minimize();
    if (action === "maximize") {
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    }
  });
  ipcMain.handle("setup:inspect", (event) => {
    if (!trusted(event)) return null;
    return {
      version,
      machine: NodeOS.hostname(),
      user: NodeOS.userInfo().username,
      location: destination,
      downloadBytes: pkg.size,
      installedBytes,
      sha256: pkg.sha256,
      verified: pkg.verified,
      checksumsPresent: pkg.checksumsPresent,
      startMenu: true,
      desktop: false,
    };
  });
  ipcMain.handle("setup:browse", async (event) => {
    if (!trusted(event) || fixed || confirming) return null;
    const pick = await dialog.showOpenDialog(window, {
      title: "Choose the parent folder for codeQomposer",
      defaultPath: NodePath.dirname(destination.directory),
      properties: ["openDirectory"],
    });
    if (pick.canceled || !pick.filePaths[0]) return null;
    const selected = installFolderFor(pick.filePaths[0]);
    if (!validDestination(selected) || !(await available(selected, false)))
      throw new Error("Choose another folder.");
    destination = await location(selected, false);
    return destination;
  });
  ipcMain.handle("setup:confirm", async (event, choice: unknown) => {
    if (!trusted(event) || confirming || !pkg.verified) return false;
    const directory = destination.directory;
    const ini = serializeChoice(directory, choice);
    if (!ini) return false;
    confirming = true;
    try {
      if (!(await available(directory, fixed))) return false;
      const cache = packageCache();
      const previous =
        (await findRetainedPackage(cache, pkg.version, "rollback")) ??
        (await findRetainedPackage(cache, pkg.version, "update"));
      const retained = await retainPackage(cache, pkg, previous?.version ?? pkg.version);
      if (
        ((await location(directory, fixed)).freeBytes ?? 0) < installedBytes ||
        directory !== destination.directory
      )
        return false;
      await rememberProfile(retained);
      await NodeFSP.writeFile(NodePath.join(extracted, "choice.ini"), ini, {
        encoding: "utf16le",
        flag: "wx",
      });
      app.exit(0);
      return true;
    } finally {
      confirming = false;
    }
  });
  await window.loadFile(NodePath.join(__dirname, "first-light", "first-light.html"));
}

void reviewSetup().catch(() => {
  dialog.showErrorBox(
    "Setup could not start",
    "Run the original codeQomposer installer with SHA256SUMS.txt in the same folder on this computer.",
  );
  abort();
});
