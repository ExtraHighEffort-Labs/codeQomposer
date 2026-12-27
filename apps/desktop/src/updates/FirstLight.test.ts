// oxlint-disable effecttsgo/node-builtin-import -- exercise the real installer cache in a temporary directory.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { app, dialog } from "electron";
import { expect, it, vi } from "vite-plus/test";
import {
  applyFirstLightBuild,
  discardInstalledDownload,
  isThisInstallerKept,
  prepareFirstLightBuild,
  retainForRollback,
  reviewFirstLightBuild,
  takeFirstLightWelcome,
} from "./FirstLight.ts";
import { findRetainedPackage, readRetainedPackage } from "./firstLightPackages.ts";
import { packageCache, sameProfile } from "./firstLightStorage.ts";

vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  platform: () => "win32",
  userInfo: () => ({ username: "Test" }),
  hostname: () => "Fixture",
}));
vi.mock("@t3tools/shared/releaseResource", async (original) => ({
  ...(await original<typeof import("@t3tools/shared/releaseResource")>()),
  isCodeQomposerBuild: true,
}));
vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    getPath: vi.fn(),
    getVersion: () => "0.1.1",
    relaunch: vi.fn(),
    quit: vi.fn(),
  },
  dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn() },
}));

it("only launches the reviewed installer after fresh native consent, from a compatible cache", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cq-setup-"));
  try {
    vi.stubEnv("LOCALAPPDATA", root);
    vi.stubGlobal("__FIRST_LIGHT_PROFILE__", "migration-set");
    vi.mocked(app.getPath).mockReturnValue(NodePath.join(root, "codeQomposer.exe"));
    const marker = NodePath.join(root, ".first-light-welcome");
    await NodeFSP.mkdir(marker);
    expect(await takeFirstLightWelcome()).toBe(false);
    await NodeFSP.writeFile(NodePath.join(root, "Uninstall codeQomposer.exe"), "");
    expect(await takeFirstLightWelcome()).toBe(true);
    expect(await takeFirstLightWelcome()).toBe(false);

    const version = "0.1.0";
    const folder = NodePath.join(packageCache(), version);
    const name = "codeQomposer-Setup-" + version + "-x64.exe";
    const path = NodePath.join(folder, name);
    const bytes = "inert fixture";
    const checksum = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    await NodeFSP.mkdir(folder, { recursive: true });
    await NodeFSP.writeFile(path, bytes);
    await NodeFSP.writeFile(NodePath.join(folder, "SHA256SUMS.txt"), checksum + "  " + name + "\n");
    const clock = { currentTimeMillisUnsafe: () => 1000 };
    const receipt = NodePath.join(packageCache(), checksum + ".profile");
    await NodeFSP.writeFile(receipt, "incompatible");
    const blocked = await reviewFirstLightBuild("rollback");
    expect(blocked?.compatible).toBe(false);
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1, checkboxChecked: false });
    expect(await prepareFirstLightBuild(blocked!.id, clock)).toBeNull();
    await NodeFSP.writeFile(receipt, "migration-set");
    const prepare = async () => {
      const review = await reviewFirstLightBuild("rollback");
      expect(review?.compatible).toBe(true);
      expect(await applyFirstLightBuild(review!.id, clock)).toBe(false);
      return prepareFirstLightBuild(review!.id, clock);
    };
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 0, checkboxChecked: false });
    expect(await prepare()).toBeNull();
    const expired = await prepare();
    expect(await applyFirstLightBuild(expired!, { currentTimeMillisUnsafe: () => 32000 })).toBe(
      false,
    );
    const replaced = await prepare();
    await NodeFSP.writeFile(path, "other bytes");
    expect(await applyFirstLightBuild(replaced!, clock)).toBe(false);
    await NodeFSP.writeFile(path, bytes);
    expect(await applyFirstLightBuild(replaced!, clock)).toBe(false);
    expect(app.quit).not.toHaveBeenCalled();
    const ticket = await prepare();
    expect(await applyFirstLightBuild(ticket!, clock)).toBe(true);
    expect(await applyFirstLightBuild(ticket!, clock)).toBe(false);
    expect(app.relaunch).toHaveBeenCalledExactlyOnceWith({
      execPath: path,
      args: ["/S", "--cq-restart"],
    });
    expect(app.quit).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("offers Roll back to this build after an automatic update", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cq-setup-"));
  try {
    vi.stubEnv("LOCALAPPDATA", root);
    vi.stubGlobal("__FIRST_LIGHT_PROFILE__", "migration-set");
    vi.mocked(app.getPath).mockReturnValue(NodePath.join(root, "codeQomposer.exe"));
    await NodeFSP.writeFile(NodePath.join(root, "Uninstall codeQomposer.exe"), "");
    const installer = async (folder: string, version: string) => {
      const name = `codeQomposer-Setup-${version}-x64.exe`;
      const sha256 = NodeCrypto.createHash("sha256").update(version).digest("hex");
      await NodeFSP.mkdir(folder, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(folder, name), version);
      return { path: NodePath.join(folder, name), name, sha256 };
    };
    const current = "0.1.1";
    const next = "0.1.2";
    expect(await isThisInstallerKept()).toBe(false);
    const kept = await installer(NodePath.join(packageCache(), current), current);
    expect(await isThisInstallerKept()).toBe(true);
    await NodeFSP.writeFile(
      NodePath.join(NodePath.dirname(kept.path), "SHA256SUMS.txt"),
      `${kept.sha256}  ${kept.name}\n`,
    );
    const downloaded = await installer(NodePath.join(root, "updater", "pending"), next);

    await retainForRollback(downloaded.path, downloaded.sha256);

    const rollback = await findRetainedPackage(packageCache(), next, "rollback");
    expect(rollback?.version).toBe(current);
    expect(await sameProfile(rollback!)).toBe(true);
    // The update after this one finds its own installer to come back to.
    expect((await readRetainedPackage(packageCache(), next))?.sha256).toBe(downloaded.sha256);

    // The update did not apply yet, so its download stays. This build's own copies go.
    const spent = await installer(NodePath.dirname(downloaded.path), current);
    await NodeFSP.writeFile(NodePath.join(root, "updater", "installer.exe"), current);
    await discardInstalledDownload("updater");
    const pending = await NodeFSP.readdir(NodePath.dirname(downloaded.path));
    expect(pending).toContain(NodePath.basename(downloaded.path));
    expect(pending).not.toContain(spent.name);
    expect(await NodeFSP.readdir(NodePath.join(root, "updater"))).toEqual(["pending"]);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
