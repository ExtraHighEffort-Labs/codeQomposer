// oxlint-disable effecttsgo/node-builtin-import -- these tests exercise real symlinks, checksums and Windows file handles.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { describe, expect, it } from "vite-plus/test";

import {
  findRetainedPackage,
  inspectPackage,
  readRetainedPackage,
  retainPackage,
  type FirstLightPackage,
} from "./firstLightPackages.ts";

const SHA256SUMS = "SHA256SUMS.txt";
const isWindows = NodePath.sep === "\\";

function installerName(version: string): string {
  return `codeQomposer-Setup-${version}-x64.exe`;
}

function sha256Hex(content: string | Buffer): string {
  return NodeCrypto.createHash("sha256").update(content).digest("hex");
}

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cq-first-light-pkg-"));
  try {
    return await run(dir);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
}

async function writeFixturePackage(
  dir: string,
  version: string,
  content: string | Buffer,
  options?: {
    readonly checksumContent?: string | Buffer | null;
    readonly checksumFileName?: string;
    readonly fileName?: string;
    readonly binaryMarker?: boolean;
  },
): Promise<{ filePath: string; digest: string; size: number }> {
  await NodeFSP.mkdir(dir, { recursive: true });
  const fileName = options?.fileName ?? installerName(version);
  const filePath = NodePath.join(dir, fileName);
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  await NodeFSP.writeFile(filePath, bytes);
  const digest = sha256Hex(bytes);
  if (options?.checksumContent !== null) {
    const marker = options?.binaryMarker ? "*" : " ";
    const defaultSums = `${digest} ${marker}${fileName}\n`;
    await NodeFSP.writeFile(
      NodePath.join(dir, options?.checksumFileName ?? SHA256SUMS),
      options?.checksumContent ?? defaultSums,
    );
  }
  return { filePath, digest, size: bytes.byteLength };
}

async function createDirLink(targetDir: string, linkPath: string): Promise<void> {
  await NodeFSP.symlink(targetDir, linkPath, isWindows ? "junction" : "dir");
}

describe("firstLightPackages", () => {
  it("verifies standard, GNU binary, uppercase hex, and CRLF BOM SHA256SUMS entries", async () => {
    await withTempDir(async (root) => {
      const version = "0.1.2";
      const fileName = installerName(version);
      const otherLine = `${"0".repeat(64)}  myHarness-Preview-Setup-0.1.11-myharness-preview.29-x64.exe`;
      const payload = Buffer.alloc(1024 * 1024 + 37, 0x5a);
      const digest = sha256Hex(payload);

      const cases = [
        { name: "standard", sums: `${digest}  ${fileName}\n${otherLine}\n` },
        {
          name: "crlf-bom-gnu-upper",
          sums: `\uFEFF${otherLine}\r\n${digest.toUpperCase()} *${fileName}\r\n\r\n`,
        },
        {
          name: "empty-installer",
          payload: Buffer.alloc(0),
          sums: `${sha256Hex(Buffer.alloc(0))}  ${fileName}\n`,
        },
      ];

      for (const entry of cases) {
        const fixture = await writeFixturePackage(
          NodePath.join(root, entry.name),
          version,
          entry.payload ?? payload,
          { checksumContent: entry.sums },
        );
        const result = await inspectPackage(fixture.filePath);
        expect(result).toMatchObject({
          path: NodePath.resolve(fixture.filePath),
          version,
          sha256: fixture.digest,
          size: fixture.size,
          verified: true,
        });
        expect(Number.isFinite(result.timestamp)).toBe(true);
      }
    });
  });

  it("marks missing, malformed, duplicate, mismatched, case-mismatched, or oversized manifests unverified", async () => {
    await withTempDir(async (root) => {
      const version = "0.1.2";
      const fileName = installerName(version);
      const body = "synthetic-installer-bytes";
      const digest = sha256Hex(body);
      const otherDigest = "f".repeat(64);

      const cases: ReadonlyArray<{
        name: string;
        sums: string | Buffer | null;
      }> = [
        { name: "missing-file", sums: null },
        { name: "empty-sums", sums: "" },
        { name: "missing-entry", sums: `${otherDigest}  other.exe\n` },
        { name: "digest-mismatch", sums: `${otherDigest}  ${fileName}\n` },
        { name: "duplicate-identical", sums: `${digest}  ${fileName}\n${digest} *${fileName}\n` },
        {
          name: "duplicate-conflicting",
          sums: `${digest}  ${fileName}\n${otherDigest}  ${fileName}\n`,
        },
        { name: "single-space", sums: `${digest} ${fileName}\n` },
        { name: "dot-slash-prefix", sums: `${digest}  ./${fileName}\n` },
        { name: "garbage-line", sums: `not a checksum\n${digest}  ${fileName}\n` },
        { name: "bare-cr", sums: `${digest}  ${fileName}\rgarbage\n` },
        { name: "case-mismatched-entry", sums: `${digest}  ${fileName.toLowerCase()}\n` },
        { name: "invalid-utf8", sums: Buffer.from([0xff, 0xfe, 0x00]) },
        { name: "oversized", sums: `${digest}  ${fileName}\n${" ".repeat(1024 * 1024 + 16)}` },
      ];

      if (isWindows) {
        const lowerSums = await writeFixturePackage(
          NodePath.join(root, "lower-sums"),
          version,
          body,
          { checksumFileName: "sha256sums.txt" },
        );
        expect((await inspectPackage(lowerSums.filePath)).verified).toBe(false);
      }

      for (const entry of cases) {
        const fixture = await writeFixturePackage(NodePath.join(root, entry.name), version, body, {
          checksumContent: entry.sums,
        });
        const result = await inspectPackage(fixture.filePath);
        expect(result.verified, entry.name).toBe(false);
        expect(result.checksumsPresent, entry.name).toBe(entry.sums !== null);
        expect(result.sha256, entry.name).toBe(digest);
        expect(result.size, entry.name).toBe(fixture.size);
      }
    });
  });

  it("rejects invalid filenames, unsafe local paths, wrong casing, and symlinks or junctions", async () => {
    await withTempDir(async (root) => {
      const version = "0.1.2";
      const realDir = NodePath.join(root, "real");
      const fixture = await writeFixturePackage(realDir, version, "ok");

      const badPaths = [
        "",
        "\\\\server\\share\\codeQomposer-Setup-0.1.2-x64.exe",
        "//server/share/codeQomposer-Setup-0.1.2-x64.exe",
        "\\\\?\\C:\\codeQomposer-Setup-0.1.2-x64.exe",
        "file:///C:/codeQomposer-Setup-0.1.2-x64.exe",
        "C:codeQomposer-Setup-0.1.2-x64.exe",
        `${fixture.filePath}/`,
        NodePath.join(realDir, "codeQomposer-Setup-0.1.2-x64.exe\0.txt"),
        NodePath.join(realDir, "myHarness-Preview-Setup-0.1.11-myharness-preview.29-x64.exe"),
        NodePath.join(realDir, "codeQomposer-Setup-0.0.34-myharness-d-x64.exe"),
        NodePath.join(realDir, "codeQomposer-Setup-0.0.99-x64.exe"),
        NodePath.join(realDir, "codeQomposer-Setup-0.01.2-x64.exe"),
        NodePath.join(realDir, "codeQomposer-Setup-v0.1.2-x64.exe"),
        NodePath.join(realDir, "codeQomposer-Setup-0.1.2-beta.1-x64.exe"),
        NodePath.join(realDir, "codeQomposer-Setup-0.1.2-arm64.exe"),
      ];

      if (isWindows) {
        badPaths.push(`${fixture.filePath}:stream`);
      }

      for (const badPath of badPaths) {
        await expect(inspectPackage(badPath), badPath).rejects.toThrow();
      }

      if (isWindows) {
        const lowerDir = NodePath.join(root, "lower");
        await writeFixturePackage(lowerDir, version, "ok", {
          fileName: installerName(version).toLowerCase(),
          checksumContent: `${sha256Hex("ok")}  ${installerName(version)}\n`,
        });
        await expect(
          inspectPackage(NodePath.join(lowerDir, installerName(version))),
        ).rejects.toThrow();
      }

      const dirAsPackage = NodePath.join(root, installerName(version));
      await NodeFSP.mkdir(dirAsPackage);
      await expect(inspectPackage(dirAsPackage)).rejects.toThrow();

      const junctionDir = NodePath.join(root, "junction-dir");
      await createDirLink(realDir, junctionDir);
      await expect(
        inspectPackage(NodePath.join(junctionDir, installerName(version))),
      ).rejects.toThrow();

      const sumsDirPkg = await writeFixturePackage(NodePath.join(root, "sums-dir"), version, "ok", {
        checksumContent: null,
      });
      await NodeFSP.mkdir(NodePath.join(NodePath.dirname(sumsDirPkg.filePath), SHA256SUMS));
      await expect(inspectPackage(sumsDirPkg.filePath)).rejects.toThrow();

      if (symlinksSupported) {
        const linkDir = NodePath.join(root, "file-link");
        await NodeFSP.mkdir(linkDir);
        const linkedPkg = NodePath.join(linkDir, installerName(version));
        await NodeFSP.symlink(fixture.filePath, linkedPkg);
        await NodeFSP.writeFile(
          NodePath.join(linkDir, SHA256SUMS),
          `${fixture.digest}  ${installerName(version)}\n`,
        );
        await expect(inspectPackage(linkedPkg)).rejects.toThrow();

        const linkedSumsDir = NodePath.join(root, "sums-link");
        const linkedSumsPkg = await writeFixturePackage(linkedSumsDir, version, "ok", {
          checksumContent: null,
        });
        await NodeFSP.symlink(
          NodePath.join(realDir, SHA256SUMS),
          NodePath.join(linkedSumsDir, SHA256SUMS),
        );
        await expect(inspectPackage(linkedSumsPkg.filePath)).rejects.toThrow();
      }
    });
  });

  it("retains verified packages atomically and idempotently, rechecks source digest, and prunes only owned files", async () => {
    await withTempDir(async (root) => {
      const cache = NodePath.join(root, "cache");
      const vOld = await writeFixturePackage(NodePath.join(root, "src-old"), "0.1.0", "old");
      const vKeep = await writeFixturePackage(NodePath.join(root, "src-keep"), "0.1.1", "keep");
      const vNew = await writeFixturePackage(NodePath.join(root, "src-new"), "0.1.2", "new");

      const pkgOld = await inspectPackage(vOld.filePath);
      const pkgKeep = await inspectPackage(vKeep.filePath);
      const pkgNew = await inspectPackage(vNew.filePath);

      await expect(retainPackage(cache, { ...pkgNew, verified: false }, "0.1.1")).rejects.toThrow();
      await expect(NodeFSP.access(cache)).rejects.toThrow();

      await expect(retainPackage(cache, pkgNew, "../0.1.1")).rejects.toThrow();
      await expect(
        retainPackage(cache, { ...pkgNew, sha256: "a".repeat(64) }, "0.1.1"),
      ).rejects.toThrow();

      await retainPackage(cache, pkgOld, "0.1.0");
      const retainedKeep = await retainPackage(cache, pkgKeep, "0.1.0");

      // Non-owned files, unrelated dirs, extra files inside owned dirs, and linked dirs must survive pruning.
      const unrelatedFile = NodePath.join(cache, "notes.txt");
      const unrelatedDir = NodePath.join(cache, "other-folder");
      const extraFileInOld = NodePath.join(cache, "0.1.0", "keep-me.txt");
      const externalTarget = NodePath.join(root, "external");
      await NodeFSP.mkdir(unrelatedDir, { recursive: true });
      await NodeFSP.mkdir(externalTarget, { recursive: true });
      await NodeFSP.writeFile(unrelatedFile, "do not delete");
      await NodeFSP.writeFile(NodePath.join(unrelatedDir, installerName("0.2.0")), "keep");
      await NodeFSP.writeFile(extraFileInOld, "user note");
      await NodeFSP.writeFile(NodePath.join(externalTarget, installerName("0.3.0")), "keep");
      await createDirLink(externalTarget, NodePath.join(cache, "0.3.0"));

      // A copy cut off by a quit leaves its staging folder. A recent one may still be in use.
      const staging = async (uuid: string, ageHours: number) => {
        const dir = NodePath.join(cache, `.staging-0.1.0-${uuid}`);
        await writeFixturePackage(dir, "0.1.0", "partial");
        const seconds = Number((await NodeFSP.stat(dir)).mtimeMs) / 1000 - ageHours * 60 * 60;
        await NodeFSP.utimes(dir, seconds, seconds);
        return dir;
      };
      const abandoned = await staging("00000000-0000-4000-8000-000000000001", 25);
      const copying = await staging("00000000-0000-4000-8000-000000000002", 1);

      const retainedNew = await retainPackage(cache, pkgNew, "0.1.1");
      await expect(NodeFSP.access(abandoned)).rejects.toThrow();
      expect(await NodeFSP.readdir(copying)).toHaveLength(2);
      expect(retainedNew).toMatchObject({
        path: NodePath.join(cache, "0.1.2", installerName("0.1.2")),
        version: "0.1.2",
        sha256: pkgNew.sha256,
        size: pkgNew.size,
        verified: true,
      });

      const companion = await NodeFSP.readFile(NodePath.join(cache, "0.1.2", SHA256SUMS), "utf8");
      expect(companion).toBe(`${pkgNew.sha256}  ${installerName("0.1.2")}\n`);

      expect(await readRetainedPackage(cache, "0.1.2")).toEqual(retainedNew);
      expect(await readRetainedPackage(cache, "0.1.1")).toEqual(retainedKeep);
      expect(await readRetainedPackage(cache, "0.1.0")).toBeNull();
      expect(await NodeFSP.readFile(extraFileInOld, "utf8")).toBe("user note");
      expect(await NodeFSP.readFile(unrelatedFile, "utf8")).toBe("do not delete");
      expect(
        await NodeFSP.readFile(NodePath.join(unrelatedDir, installerName("0.2.0")), "utf8"),
      ).toBe("keep");
      expect(
        await NodeFSP.readFile(NodePath.join(externalTarget, installerName("0.3.0")), "utf8"),
      ).toBe("keep");

      // Idempotent call using the already-retained package itself leaves cache intact.
      expect(await retainPackage(cache, retainedNew, "0.1.1")).toEqual(retainedNew);

      // Corrupt cached bytes are repaired atomically on retain.
      await NodeFSP.writeFile(retainedNew.path, "corrupt");
      expect(await readRetainedPackage(cache, "0.1.2")).toBeNull();
      const repaired = await retainPackage(cache, pkgNew, "0.1.1");
      expect(repaired.sha256).toBe(pkgNew.sha256);
      expect(await readRetainedPackage(cache, "0.1.2")).toEqual(repaired);

      // Tampering with source bytes or manifest after inspect must fail before altering the cache.
      await NodeFSP.writeFile(vNew.filePath, "tampered");
      await expect(retainPackage(cache, pkgNew, "0.1.1")).rejects.toThrow();
      expect((await readRetainedPackage(cache, "0.1.2"))?.sha256).toBe(pkgNew.sha256);
      await NodeFSP.unlink(NodePath.join(NodePath.dirname(vKeep.filePath), SHA256SUMS));
      await expect(retainPackage(cache, pkgKeep, "0.1.2")).rejects.toThrow();

      await expect(retainPackage(cache, pkgOld, "0.0.34-myharness-d")).rejects.toThrow();
      expect((await retainPackage(cache, pkgOld, "0.1.0")).sha256).toBe(pkgOld.sha256);
      expect(await readRetainedPackage(cache, "0.1.2")).toBeNull();
    });
  });

  it("rejects unsafe cache roots, versions, and linked retained entries on read", async () => {
    await withTempDir(async (root) => {
      const cache = NodePath.join(root, "cache");
      const target = NodePath.join(root, "target");
      await NodeFSP.mkdir(cache, { recursive: true });
      await writeFixturePackage(target, "0.1.2", "ok");

      expect(await readRetainedPackage(NodePath.join(root, "missing"), "0.1.2")).toBeNull();
      await expect(readRetainedPackage(cache, "../0.1.2")).rejects.toThrow();
      await expect(readRetainedPackage(cache, "0.0.34-myharness-d")).rejects.toThrow();
      await expect(readRetainedPackage(cache, "0.0.99")).rejects.toThrow();
      await expect(readRetainedPackage("\\\\server\\share\\cache", "0.1.2")).rejects.toThrow();

      await createDirLink(target, NodePath.join(cache, "0.1.2"));
      await expect(readRetainedPackage(cache, "0.1.2")).rejects.toThrow();

      const linkedCache = NodePath.join(root, "linked-cache");
      await createDirLink(cache, linkedCache);
      await expect(readRetainedPackage(linkedCache, "0.1.2")).rejects.toThrow();
      await expect(findRetainedPackage(linkedCache, "0.1.0", "update")).rejects.toThrow();
    });
  });

  it("offers no package of the older app and leaves its files alone", async () => {
    await withTempDir(async (root) => {
      const cache = NodePath.join(root, "cache");
      const legacy: ReadonlyArray<readonly [version: string, fileName: string]> = [
        ["0.0.34-myharness-d", "codeQomposer-Setup-0.0.34-myharness-d-x64.exe"],
        [
          "0.1.11-myharness-preview.29",
          "myHarness-Preview-Setup-0.1.11-myharness-preview.29-x64.exe",
        ],
        ["0.0.99", "codeQomposer-Setup-0.0.99-x64.exe"],
      ];
      for (const [version, fileName] of legacy) {
        await writeFixturePackage(NodePath.join(cache, version), version, version, { fileName });
      }
      const first = await writeFixturePackage(NodePath.join(root, "0.1.0"), "0.1.0", "first");
      await retainPackage(cache, await inspectPackage(first.filePath), "0.1.0");

      expect(await findRetainedPackage(cache, "0.1.0", "rollback")).toBeNull();
      expect(await findRetainedPackage(cache, "0.1.0", "update")).toBeNull();
      expect((await findRetainedPackage(cache, "0.1.1", "rollback"))?.version).toBe("0.1.0");
      for (const [version, fileName] of legacy) {
        const kept = await NodeFSP.readdir(NodePath.join(cache, version));
        expect(kept.toSorted()).toEqual([SHA256SUMS, fileName].toSorted());
      }
    });
  });

  it("finds the latest verified update or rollback using semver ordering", async () => {
    await withTempDir(async (root) => {
      const cache = NodePath.join(root, "cache");
      expect(
        await findRetainedPackage(NodePath.join(root, "missing"), "0.1.0", "update"),
      ).toBeNull();

      const versions = ["0.1.0", "0.1.1", "0.1.10", "0.2.0", "0.10.0", "0.12.0"];
      for (const version of versions) {
        const fixture = await writeFixturePackage(
          NodePath.join(cache, version),
          version,
          `pkg-${version}`,
        );
        const inspected: FirstLightPackage = await inspectPackage(fixture.filePath);
        expect(inspected.verified).toBe(true);
      }

      // Corrupt the newest update and link an even newer version so lookup skips both.
      await NodeFSP.writeFile(NodePath.join(cache, "0.12.0", installerName("0.12.0")), "bad");
      const outside = NodePath.join(root, "outside");
      await writeFixturePackage(outside, "0.13.0", "outside");
      await createDirLink(outside, NodePath.join(cache, "0.13.0"));
      await NodeFSP.writeFile(NodePath.join(cache, "0.14.0"), "not a dir");

      expect((await findRetainedPackage(cache, "0.2.0", "update"))?.version).toBe("0.10.0");
      expect((await findRetainedPackage(cache, "0.2.0", "rollback"))?.version).toBe("0.1.10");
      expect(await findRetainedPackage(cache, "0.1.0", "rollback")).toBeNull();
      for (const current of ["not-a-version", "0.1.0/..", "0.0.34-myharness-d"]) {
        await expect(findRetainedPackage(cache, current, "update"), current).rejects.toThrow();
      }
    });
  });
});
