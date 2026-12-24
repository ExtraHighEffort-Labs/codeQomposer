// oxlint-disable effecttsgo/node-builtin-import -- the standalone installer needs native descriptor and link identity checks.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  compareSemverVersions,
  myHarnessOrderingVersion,
  parseMyHarnessRelease,
  parseSemver,
} from "@t3tools/shared/semver";

export type FirstLightPackage = {
  path: string;
  version: string;
  sha256: string;
  size: number;
  timestamp: number;
  verified: boolean;
};

const INSTALLER_PREFIX = "codeQomposer-Setup-";
const INSTALLER_SUFFIX = "-x64.exe";
const SHA256SUMS_FILENAME = "SHA256SUMS.txt";
const CANONICAL_BUILD_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-myharness-[a-z]$/;
const CANONICAL_PREVIEW_VERSION =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-myharness-preview\.(?:0|[1-9]\d*)$/;
const SAFE_SEMVER_INPUT =
  /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const INSTALLER_BASENAME =
  /^codeQomposer-Setup-((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-myharness-[a-z])-x64\.exe$/;
const CHECKSUM_LINE = /^([0-9a-fA-F]{64}) (?: |\*)([^\r\n\0]+)$/;
const SHA256_HEX = /^[0-9a-fA-F]{64}$/;
const URL_SCHEME_PREFIX = /^[A-Za-z][A-Za-z0-9+.-]+:\/\//;
const UNC_OR_DEVICE_PREFIX = /^[\\/]{2}/;
const DRIVE_RELATIVE_PREFIX = /^[A-Za-z]:(?![\\/])/;
const DRIVE_ROOT_PREFIX = /^[A-Za-z]:[\\/]/;
const BLANK_LINE = /^[ \t]*$/;
const MAX_CHECKSUMS_BYTES = 1024 * 1024;
const STREAM_CHUNK_BYTES = 1024 * 1024;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

const O_NOFOLLOW =
  typeof NodeFS.constants.O_NOFOLLOW === "number" ? NodeFS.constants.O_NOFOLLOW : 0;
const READ_FLAGS = NodeFS.constants.O_RDONLY | O_NOFOLLOW;
const WRITE_NEW_FLAGS =
  NodeFS.constants.O_WRONLY | NodeFS.constants.O_CREAT | NodeFS.constants.O_EXCL | O_NOFOLLOW;

const realpathNative = NodeUtil.promisify(NodeFS.realpath.native);

// oxlint-disable-next-line effecttsgo/extends-native-error -- internal to the Node file reader, translated at the IPC boundary.
class UnsafePackageEntryError extends Error {}

function getErrorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function assertSafeLocalPath(
  rawPath: string,
  options?: { readonly allowTrailingSeparator?: boolean },
): string {
  if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath.includes("\0")) {
    throw new Error("Path must be a non-empty local filesystem path.");
  }
  if (
    UNC_OR_DEVICE_PREFIX.test(rawPath) ||
    DRIVE_RELATIVE_PREFIX.test(rawPath) ||
    URL_SCHEME_PREFIX.test(rawPath)
  ) {
    throw new Error(`Unsupported non-local or device path: ${rawPath}`);
  }
  // Block Windows alternate data streams without rejecting POSIX directories that contain ":".
  if (NodePath.sep === "\\") {
    const rest = DRIVE_ROOT_PREFIX.test(rawPath) ? rawPath.slice(2) : rawPath;
    if (rest.includes(":")) {
      throw new Error(`Unsupported alternate data stream path: ${rawPath}`);
    }
  }
  if (!options?.allowTrailingSeparator && /[\\/]$/.test(rawPath)) {
    throw new Error(`Path must reference a file, not a directory: ${rawPath}`);
  }
  const resolved = NodePath.resolve(rawPath);
  if (UNC_OR_DEVICE_PREFIX.test(resolved)) {
    throw new Error(`Resolved path must stay local: ${resolved}`);
  }
  return resolved;
}

function parsePackageVersion(version: string): string | null {
  if (typeof version !== "string" || !CANONICAL_BUILD_VERSION.test(version)) {
    return null;
  }
  const parsed = parseMyHarnessRelease(version);
  if (parsed === undefined) {
    return null;
  }
  if (
    !Number.isSafeInteger(Number(parsed.major)) ||
    !Number.isSafeInteger(Number(parsed.minor)) ||
    !Number.isSafeInteger(Number(parsed.patch))
  ) {
    return null;
  }
  return version;
}

function assertValidPackageVersion(version: string): string {
  const valid = parsePackageVersion(version);
  if (valid === null) {
    throw new Error(`Invalid package version "${version}".`);
  }
  return valid;
}

function assertValidKeepVersion(version: string): string {
  if (parsePackageVersion(version) !== null) {
    return version;
  }
  if (typeof version === "string" && CANONICAL_PREVIEW_VERSION.test(version)) {
    return version;
  }
  throw new Error(`Invalid keepVersion "${version}".`);
}

function assertValidCurrentVersion(version: string): string {
  if (
    typeof version !== "string" ||
    version !== version.trim() ||
    !SAFE_SEMVER_INPUT.test(version) ||
    parseSemver(myHarnessOrderingVersion(version)) === null
  ) {
    throw new Error(`Invalid current version "${version}".`);
  }
  return version;
}

function packageFileNameForVersion(version: string): string {
  return `${INSTALLER_PREFIX}${version}${INSTALLER_SUFFIX}`;
}

function parseInstallerVersionFromPath(rawPath: string): { resolved: string; version: string } {
  const resolved = assertSafeLocalPath(rawPath);
  const baseName = NodePath.basename(rawPath);
  const match = INSTALLER_BASENAME.exec(baseName);
  const version = match?.[1];
  if (version === undefined || parsePackageVersion(version) === null) {
    throw new Error(
      `Unsupported installer filename "${baseName}". Expected ${INSTALLER_PREFIX}<version>${INSTALLER_SUFFIX}.`,
    );
  }
  return { resolved, version };
}

function isDirectChildPath(parentDir: string, childPath: string): boolean {
  const resolvedParent = NodePath.resolve(parentDir);
  const resolvedChild = NodePath.resolve(childPath);
  const relative = NodePath.relative(resolvedParent, resolvedChild);
  return (
    relative.length > 0 &&
    relative !== "." &&
    relative !== ".." &&
    !relative.startsWith(`..${NodePath.sep}`) &&
    !NodePath.isAbsolute(relative) &&
    !relative.includes(NodePath.sep) &&
    !relative.includes("/")
  );
}

function sameFileIdentity(left: NodeFS.BigIntStats, right: NodeFS.BigIntStats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs
  );
}

async function lstatOrNull(targetPath: string): Promise<NodeFS.BigIntStats | null> {
  try {
    return await NodeFSP.lstat(targetPath, { bigint: true });
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function assertRealDirectory(dirPath: string): Promise<NodeFS.BigIntStats> {
  const stat = await NodeFSP.lstat(dirPath, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new UnsafePackageEntryError(`Directory must not be a symlink: ${dirPath}`);
  }
  return stat;
}

async function openRegularFileForRead(
  filePath: string,
  expectedBaseName: string,
): Promise<{
  handle: NodeFSP.FileHandle;
  stat: NodeFS.BigIntStats;
} | null> {
  const before = await lstatOrNull(filePath);
  if (before === null) {
    return null;
  }
  if (before.isSymbolicLink() || !before.isFile()) {
    throw new UnsafePackageEntryError(`Path must be a regular non-symlink file: ${filePath}`);
  }
  const realFile = await realpathNative(filePath);
  if (NodePath.basename(realFile) !== expectedBaseName) {
    return null;
  }
  const handle = await NodeFSP.open(filePath, READ_FLAGS);
  try {
    const after = await handle.stat({ bigint: true });
    if (!after.isFile() || !sameFileIdentity(before, after)) {
      throw new UnsafePackageEntryError(`File changed while opening: ${filePath}`);
    }
    return { handle, stat: after };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function parseExactChecksum(rawBytes: Buffer, expectedFileName: string): string | null {
  let decoded: string;
  try {
    decoded = UTF8_DECODER.decode(rawBytes);
  } catch {
    return null;
  }
  const withoutBom = decoded.startsWith("\uFEFF") ? decoded.slice(1) : decoded;
  const matches: string[] = [];
  for (const line of withoutBom.split(/\r?\n/)) {
    if (BLANK_LINE.test(line)) {
      continue;
    }
    const parsed = CHECKSUM_LINE.exec(line);
    if (parsed === null) {
      return null;
    }
    const digest = parsed[1];
    const entryName = parsed[2];
    if (digest === undefined || entryName === undefined) {
      return null;
    }
    if (entryName === expectedFileName) {
      matches.push(digest.toLowerCase());
    } else if (entryName.toLowerCase() === expectedFileName.toLowerCase()) {
      return null;
    }
  }
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

async function readExpectedChecksum(
  checksumsPath: string,
  expectedFileName: string,
): Promise<string | null> {
  const opened = await openRegularFileForRead(checksumsPath, SHA256SUMS_FILENAME);
  if (opened === null) {
    return null;
  }
  const { handle, stat } = opened;
  try {
    if (stat.size > BigInt(MAX_CHECKSUMS_BYTES)) {
      return null;
    }
    const buffer = Buffer.allocUnsafe(MAX_CHECKSUMS_BYTES + 1);
    let totalRead = 0;
    while (totalRead < buffer.byteLength) {
      const { bytesRead } = await handle.read(
        buffer,
        totalRead,
        buffer.byteLength - totalRead,
        null,
      );
      if (bytesRead === 0) {
        break;
      }
      totalRead += bytesRead;
    }
    if (totalRead > MAX_CHECKSUMS_BYTES) {
      return null;
    }
    const endStat = await handle.stat({ bigint: true });
    if (!sameFileIdentity(stat, endStat) || BigInt(totalRead) !== stat.size) {
      throw new UnsafePackageEntryError(`Checksum file changed while reading: ${checksumsPath}`);
    }
    return parseExactChecksum(buffer.subarray(0, totalRead), expectedFileName);
  } finally {
    await handle.close();
  }
}

async function writeAll(handle: NodeFSP.FileHandle, data: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < data.byteLength) {
    const { bytesWritten } = await handle.write(data, offset, data.byteLength - offset, null);
    if (bytesWritten <= 0) {
      throw new Error("Short write while caching package.");
    }
    offset += bytesWritten;
  }
}

async function streamFileHandle(
  handle: NodeFSP.FileHandle,
  initialStat: NodeFS.BigIntStats,
  filePath: string,
  destination?: NodeFSP.FileHandle,
): Promise<{ sha256: string; size: number; timestamp: number }> {
  const hash = NodeCrypto.createHash("sha256");
  const buffer = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
  let totalBytes = 0;
  while (true) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, null);
    if (bytesRead === 0) {
      break;
    }
    const chunk = buffer.subarray(0, bytesRead);
    hash.update(chunk);
    if (destination !== undefined) {
      await writeAll(destination, chunk);
    }
    totalBytes += bytesRead;
  }
  const endStat = await handle.stat({ bigint: true });
  if (!sameFileIdentity(initialStat, endStat) || BigInt(totalBytes) !== initialStat.size) {
    throw new UnsafePackageEntryError(`Installer file changed while reading: ${filePath}`);
  }
  return {
    sha256: hash.digest("hex"),
    size: totalBytes,
    timestamp: Number(initialStat.mtimeMs),
  };
}

async function writeNewTextFileSynced(targetPath: string, contents: string): Promise<void> {
  const handle = await NodeFSP.open(targetPath, WRITE_NEW_FLAGS, 0o600);
  try {
    await writeAll(handle, Buffer.from(contents, "utf8"));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function unlinkIfPresent(filePath: string): Promise<void> {
  try {
    await NodeFSP.unlink(filePath);
  } catch (error) {
    if (getErrorCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

async function rmdirIfEmpty(dirPath: string): Promise<void> {
  try {
    await NodeFSP.rmdir(dirPath);
  } catch (error) {
    const code = getErrorCode(error);
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") {
      throw error;
    }
  }
}

async function prepareOwnedReplaceTarget(
  targetPath: string,
  expectedBaseName: string,
): Promise<void> {
  const stat = await lstatOrNull(targetPath);
  if (stat === null) {
    return;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new UnsafePackageEntryError(
      `Cache entry must be a regular non-symlink file: ${targetPath}`,
    );
  }
  const realTarget = await realpathNative(targetPath);
  // Windows NTFS rename preserves existing filename casing; unlink wrong-cased owned file first.
  if (NodePath.basename(realTarget) !== expectedBaseName) {
    await unlinkIfPresent(targetPath);
  }
}

async function assertPackagePathReadable(
  resolvedFile: string,
  baseName: string,
): Promise<{
  handle: NodeFSP.FileHandle;
  stat: NodeFS.BigIntStats;
  parentDir: string;
}> {
  const parentDir = NodePath.dirname(resolvedFile);
  await assertRealDirectory(parentDir);
  const before = await NodeFSP.lstat(resolvedFile, { bigint: true });
  if (before.isSymbolicLink() || !before.isFile()) {
    throw new UnsafePackageEntryError(
      `Installer path must be a regular non-symlink file: ${resolvedFile}`,
    );
  }
  const realFile = await realpathNative(resolvedFile);
  if (NodePath.basename(realFile) !== baseName) {
    throw new Error(`Installer filename casing mismatch: expected "${baseName}".`);
  }
  const handle = await NodeFSP.open(resolvedFile, READ_FLAGS);
  try {
    const after = await handle.stat({ bigint: true });
    if (!after.isFile() || !sameFileIdentity(before, after)) {
      throw new UnsafePackageEntryError(`Installer file changed while opening: ${resolvedFile}`);
    }
    return { handle, stat: after, parentDir };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function inspectPackage(file: string): Promise<FirstLightPackage> {
  const { resolved, version } = parseInstallerVersionFromPath(file);
  const fileName = packageFileNameForVersion(version);
  const { handle, stat, parentDir } = await assertPackagePathReadable(resolved, fileName);
  try {
    const { sha256, size, timestamp } = await streamFileHandle(handle, stat, resolved);
    const expected = await readExpectedChecksum(
      NodePath.join(parentDir, SHA256SUMS_FILENAME),
      fileName,
    );
    return {
      path: resolved,
      version,
      sha256,
      size,
      timestamp,
      verified: expected !== null && expected === sha256,
    };
  } finally {
    await handle.close();
  }
}

async function ensureCacheRoot(cache: string): Promise<string> {
  const resolvedCache = assertSafeLocalPath(cache, { allowTrailingSeparator: true });
  const existing = await lstatOrNull(resolvedCache);
  if (existing === null) {
    await NodeFSP.mkdir(resolvedCache, { recursive: true, mode: 0o700 });
  }
  await assertRealDirectory(resolvedCache);
  return resolvedCache;
}

async function readRetainedPackageFromResolvedCache(
  resolvedCache: string,
  version: string,
): Promise<FirstLightPackage | null> {
  const validVersion = assertValidPackageVersion(version);
  const cacheStat = await lstatOrNull(resolvedCache);
  if (cacheStat === null) {
    return null;
  }
  if (cacheStat.isSymbolicLink() || !cacheStat.isDirectory()) {
    throw new UnsafePackageEntryError(
      `Cache path must be a non-symlink directory: ${resolvedCache}`,
    );
  }
  const versionDir = NodePath.join(resolvedCache, validVersion);
  if (!isDirectChildPath(resolvedCache, versionDir)) {
    throw new Error(`Resolved cache directory escapes cache root: ${versionDir}`);
  }
  const versionStat = await lstatOrNull(versionDir);
  if (versionStat === null) {
    return null;
  }
  if (versionStat.isSymbolicLink() || !versionStat.isDirectory()) {
    throw new UnsafePackageEntryError(
      `Cached version path must be a non-symlink directory: ${versionDir}`,
    );
  }
  const realVersionDir = await realpathNative(versionDir);
  if (NodePath.basename(realVersionDir) !== validVersion) {
    return null;
  }
  const fileName = packageFileNameForVersion(validVersion);
  const packagePath = NodePath.join(versionDir, fileName);
  const packageStat = await lstatOrNull(packagePath);
  if (packageStat === null) {
    return null;
  }
  if (packageStat.isSymbolicLink() || !packageStat.isFile()) {
    throw new UnsafePackageEntryError(
      `Cached package must be a regular non-symlink file: ${packagePath}`,
    );
  }
  const realPackagePath = await realpathNative(packagePath);
  if (NodePath.basename(realPackagePath) !== fileName) {
    return null;
  }
  const inspected = await inspectPackage(packagePath);
  return inspected.verified && inspected.version === validVersion ? inspected : null;
}

export async function readRetainedPackage(
  cache: string,
  version: string,
): Promise<FirstLightPackage | null> {
  const resolvedCache = assertSafeLocalPath(cache, { allowTrailingSeparator: true });
  return await readRetainedPackageFromResolvedCache(resolvedCache, version);
}

async function pruneOwnedCacheEntries(
  resolvedCache: string,
  keepIncoming: string,
  keepVersion: string,
): Promise<void> {
  const entries = await NodeFSP.readdir(resolvedCache, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === keepIncoming || entry.name === keepVersion) {
      continue;
    }
    if (parsePackageVersion(entry.name) === null) {
      continue;
    }
    const versionDir = NodePath.join(resolvedCache, entry.name);
    if (!isDirectChildPath(resolvedCache, versionDir)) {
      continue;
    }
    const stat = await lstatOrNull(versionDir);
    if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) {
      continue;
    }
    const ownedFiles = new Set([packageFileNameForVersion(entry.name), SHA256SUMS_FILENAME]);
    const children = await NodeFSP.readdir(versionDir, { withFileTypes: true });
    // Avoid recursive deletion so unexpected user files inside a version dir survive pruning.
    for (const child of children) {
      if (!ownedFiles.has(child.name)) {
        continue;
      }
      const childPath = NodePath.join(versionDir, child.name);
      const childStat = await lstatOrNull(childPath);
      if (childStat !== null && !childStat.isSymbolicLink() && childStat.isFile()) {
        await unlinkIfPresent(childPath);
      }
    }
    await rmdirIfEmpty(versionDir);
  }
}

async function replaceInExistingVersionDir(
  sourceHandle: NodeFSP.FileHandle,
  sourceStat: NodeFS.BigIntStats,
  sourcePath: string,
  versionDir: string,
  fileName: string,
  expectedSha256: string,
  expectedSize: number,
  expectedChecksumText: string,
): Promise<void> {
  const id = NodeCrypto.randomUUID();
  const tempPackagePath = NodePath.join(versionDir, `.${fileName}.${id}.tmp`);
  const tempChecksumsPath = NodePath.join(versionDir, `.${SHA256SUMS_FILENAME}.${id}.tmp`);
  const targetPackagePath = NodePath.join(versionDir, fileName);
  const targetChecksumsPath = NodePath.join(versionDir, SHA256SUMS_FILENAME);
  let createdPackageTemp = false;
  let createdChecksumsTemp = false;
  try {
    const destHandle = await NodeFSP.open(tempPackagePath, WRITE_NEW_FLAGS, 0o600);
    createdPackageTemp = true;
    try {
      const streamed = await streamFileHandle(sourceHandle, sourceStat, sourcePath, destHandle);
      if (streamed.sha256 !== expectedSha256 || streamed.size !== expectedSize) {
        throw new Error("Installer digest or size no longer matches the verified package.");
      }
      await destHandle.sync();
    } finally {
      await destHandle.close();
    }
    await writeNewTextFileSynced(tempChecksumsPath, expectedChecksumText);
    createdChecksumsTemp = true;

    await prepareOwnedReplaceTarget(targetPackagePath, fileName);
    await prepareOwnedReplaceTarget(targetChecksumsPath, SHA256SUMS_FILENAME);
    await NodeFSP.rename(tempPackagePath, targetPackagePath);
    createdPackageTemp = false;
    await NodeFSP.rename(tempChecksumsPath, targetChecksumsPath);
    createdChecksumsTemp = false;
  } finally {
    if (createdPackageTemp) {
      await unlinkIfPresent(tempPackagePath);
    }
    if (createdChecksumsTemp) {
      await unlinkIfPresent(tempChecksumsPath);
    }
  }
}

export async function retainPackage(
  cache: string,
  pkg: FirstLightPackage,
  keepVersion: string,
): Promise<FirstLightPackage> {
  if (!pkg.verified) {
    throw new Error("Only verified packages can be retained.");
  }
  const version = assertValidPackageVersion(pkg.version);
  const validKeepVersion = assertValidKeepVersion(keepVersion);
  if (typeof pkg.sha256 !== "string" || !SHA256_HEX.test(pkg.sha256)) {
    throw new Error(`Invalid package sha256 "${pkg.sha256}".`);
  }
  if (!Number.isSafeInteger(pkg.size) || pkg.size < 0 || !Number.isFinite(pkg.timestamp)) {
    throw new Error("Invalid package metadata.");
  }
  const { resolved: sourcePath, version: pathVersion } = parseInstallerVersionFromPath(pkg.path);
  if (pathVersion !== version) {
    throw new Error(`Package path version "${pathVersion}" does not match "${version}".`);
  }
  const expectedSha256 = pkg.sha256.toLowerCase();
  const fileName = packageFileNameForVersion(version);
  const checksumText = `${expectedSha256}  ${fileName}\n`;

  const {
    handle: sourceHandle,
    stat: sourceStat,
    parentDir: sourceDir,
  } = await assertPackagePathReadable(sourcePath, fileName);
  let resolvedCache: string;
  try {
    if (Number(sourceStat.size) !== pkg.size) {
      throw new Error("Installer size no longer matches the verified package.");
    }
    const sourceExpected = await readExpectedChecksum(
      NodePath.join(sourceDir, SHA256SUMS_FILENAME),
      fileName,
    );
    if (sourceExpected !== expectedSha256) {
      throw new Error("Installer checksum manifest is missing, malformed, or does not match.");
    }

    resolvedCache = await ensureCacheRoot(cache);
    const versionDir = NodePath.join(resolvedCache, version);
    if (!isDirectChildPath(resolvedCache, versionDir)) {
      throw new Error(`Resolved cache directory escapes cache root: ${versionDir}`);
    }

    const existingDirStat = await lstatOrNull(versionDir);
    if (existingDirStat !== null) {
      if (existingDirStat.isSymbolicLink() || !existingDirStat.isDirectory()) {
        throw new UnsafePackageEntryError(
          `Cached version path must be a non-symlink directory: ${versionDir}`,
        );
      }
      const realExistingDir = await realpathNative(versionDir);
      if (NodePath.basename(realExistingDir) !== version) {
        throw new UnsafePackageEntryError(
          `Cached version directory casing mismatch: ${versionDir}`,
        );
      }
      const existing = await readRetainedPackageFromResolvedCache(resolvedCache, version);
      if (existing !== null && existing.sha256 === expectedSha256 && existing.size === pkg.size) {
        const rechecked = await streamFileHandle(sourceHandle, sourceStat, sourcePath);
        if (rechecked.sha256 !== expectedSha256 || rechecked.size !== pkg.size) {
          throw new Error("Installer digest or size no longer matches the verified package.");
        }
      } else {
        await replaceInExistingVersionDir(
          sourceHandle,
          sourceStat,
          sourcePath,
          versionDir,
          fileName,
          expectedSha256,
          pkg.size,
          checksumText,
        );
      }
    } else {
      const stagingDir = NodePath.join(
        resolvedCache,
        `.staging-${version}-${NodeCrypto.randomUUID()}`,
      );
      const stagingPackagePath = NodePath.join(stagingDir, fileName);
      const stagingChecksumsPath = NodePath.join(stagingDir, SHA256SUMS_FILENAME);
      await NodeFSP.mkdir(stagingDir, { mode: 0o700 });
      let stagedPackage = false;
      let stagedChecksums = false;
      let renamedDir = false;
      try {
        const destHandle = await NodeFSP.open(stagingPackagePath, WRITE_NEW_FLAGS, 0o600);
        stagedPackage = true;
        try {
          const streamed = await streamFileHandle(sourceHandle, sourceStat, sourcePath, destHandle);
          if (streamed.sha256 !== expectedSha256 || streamed.size !== pkg.size) {
            throw new Error("Installer digest or size no longer matches the verified package.");
          }
          await destHandle.sync();
        } finally {
          await destHandle.close();
        }
        await writeNewTextFileSynced(stagingChecksumsPath, checksumText);
        stagedChecksums = true;

        try {
          await NodeFSP.rename(stagingDir, versionDir);
          renamedDir = true;
          stagedPackage = false;
          stagedChecksums = false;
        } catch (error) {
          const code = getErrorCode(error);
          // Windows refuses directory rename onto an existing directory created by a concurrent writer.
          if (code !== "EEXIST" && code !== "ENOTEMPTY" && code !== "EPERM") {
            throw error;
          }
          await assertRealDirectory(versionDir);
          const targetPackagePath = NodePath.join(versionDir, fileName);
          const targetChecksumsPath = NodePath.join(versionDir, SHA256SUMS_FILENAME);
          await prepareOwnedReplaceTarget(targetPackagePath, fileName);
          await prepareOwnedReplaceTarget(targetChecksumsPath, SHA256SUMS_FILENAME);
          await NodeFSP.rename(stagingPackagePath, targetPackagePath);
          stagedPackage = false;
          await NodeFSP.rename(stagingChecksumsPath, targetChecksumsPath);
          stagedChecksums = false;
        }
      } finally {
        if (stagedPackage) {
          await unlinkIfPresent(stagingPackagePath);
        }
        if (stagedChecksums) {
          await unlinkIfPresent(stagingChecksumsPath);
        }
        if (!renamedDir) {
          await rmdirIfEmpty(stagingDir);
        }
      }
    }
  } finally {
    await sourceHandle.close();
  }

  const verified = await readRetainedPackageFromResolvedCache(resolvedCache, version);
  if (verified === null || verified.sha256 !== expectedSha256 || verified.size !== pkg.size) {
    throw new Error(`Retained package failed post-cache verification for version "${version}".`);
  }
  await pruneOwnedCacheEntries(resolvedCache, version, validKeepVersion);
  return verified;
}

export async function findRetainedPackage(
  cache: string,
  current: string,
  mode: "update" | "rollback",
): Promise<FirstLightPackage | null> {
  const resolvedCache = assertSafeLocalPath(cache, { allowTrailingSeparator: true });
  const validCurrent = assertValidCurrentVersion(current);
  if (mode !== "update" && mode !== "rollback") {
    throw new Error(`Invalid package lookup mode "${String(mode)}".`);
  }
  const cacheStat = await lstatOrNull(resolvedCache);
  if (cacheStat === null) {
    return null;
  }
  if (cacheStat.isSymbolicLink() || !cacheStat.isDirectory()) {
    throw new UnsafePackageEntryError(
      `Cache path must be a non-symlink directory: ${resolvedCache}`,
    );
  }

  const entries = await NodeFSP.readdir(resolvedCache, { withFileTypes: true });
  const candidates = entries
    .filter((entry) => {
      if (entry.isSymbolicLink() || parsePackageVersion(entry.name) === null) {
        return false;
      }
      const comparison = compareSemverVersions(entry.name, validCurrent);
      return mode === "update" ? comparison > 0 : comparison < 0;
    })
    .map((entry) => entry.name)
    .toSorted((left, right) => compareSemverVersions(right, left));

  for (const version of candidates) {
    try {
      const candidate = await readRetainedPackageFromResolvedCache(resolvedCache, version);
      if (candidate !== null) {
        return candidate;
      }
    } catch (error) {
      if (
        error instanceof UnsafePackageEntryError ||
        getErrorCode(error) === "ENOENT" ||
        getErrorCode(error) === "ENOTDIR"
      ) {
        continue;
      }
      throw error;
    }
  }
  return null;
}
