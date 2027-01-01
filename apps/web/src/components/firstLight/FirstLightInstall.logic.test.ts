import { describe, expect, it } from "vite-plus/test";

import {
  formatBytes,
  formatSha256Lines,
  resolveInstallReadiness,
  splitLocationLabel,
} from "./FirstLightInstall.logic";

const VALID_SHA256 = "3f9a0c41d87e22b691c05ae37f14b9d206e8c37a4d51f0b98a2e61dc95b7e40c";
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [512, "512 B"],
    [284 * MIB, "284 MB"],
    [812 * MIB, "812 MB"],
    [46 * GIB, "46 GB"],
    [1.5 * GIB, "1.5 GB"],
    [10 * MIB, "10 MB"],
    [1023.99 * MIB, "1 GB"],
    [-1, null],
    [Number.NaN, null],
    [Number.POSITIVE_INFINITY, null],
  ])("formats %s as %s", (input, expected) => {
    expect(formatBytes(input)).toBe(expected);
  });
});

describe("formatSha256Lines", () => {
  it("groups valid digests into four lines of four 4-char blocks", () => {
    expect(formatSha256Lines(` ${VALID_SHA256.toUpperCase()} `)).toEqual([
      { offset: 0, text: "3f9a 0c41 d87e 22b6" },
      { offset: 16, text: "91c0 5ae3 7f14 b9d2" },
      { offset: 32, text: "06e8 c37a 4d51 f0b9" },
      { offset: 48, text: "8a2e 61dc 95b7 e40c" },
    ]);
  });

  it.each(["", "3f9a0c41", `${VALID_SHA256}0`, VALID_SHA256.replace("a", "z")])(
    "rejects invalid digest %j",
    (input) => {
      expect(formatSha256Lines(input)).toBeNull();
    },
  );
});

describe("splitLocationLabel", () => {
  it("splits slash-delimited labels onto separate lines", () => {
    expect(splitLocationLabel("Programs / codeqomposer")).toEqual([
      { offset: 0, text: "Programs /" },
      { offset: 11, text: "codeqomposer" },
    ]);
  });

  it("keeps single labels intact and drops blank input", () => {
    expect(splitLocationLabel("D:\\Apps\\codeQomposer")).toEqual([
      { offset: 0, text: "D:\\Apps\\codeQomposer" },
    ]);
    expect(splitLocationLabel("   ")).toEqual([]);
  });
});

describe("resolveInstallReadiness", () => {
  const base = {
    directory: "C:\\Users\\Alex\\AppData\\Local\\Programs\\codeqomposer",
    verified: true,
    checksumsPresent: true,
    sha256: VALID_SHA256,
    freeBytes: 46 * GIB,
    installedBytes: 812 * MIB,
  };

  it.each([
    ["verified with enough space", base, "verified", "enough", true],
    [
      "exact space boundary",
      { ...base, freeBytes: base.installedBytes },
      "verified",
      "enough",
      true,
    ],
    ["unverified with valid hash", { ...base, verified: false }, "unverified", "enough", false],
    [
      "no checksum file beside the installer",
      { ...base, verified: false, checksumsPresent: false },
      "no-file",
      "enough",
      false,
    ],
    ["verified flag without valid hash", { ...base, sha256: "" }, "missing", "enough", false],
    [
      "insufficient free space",
      { ...base, freeBytes: base.installedBytes - 1 },
      "verified",
      "insufficient",
      false,
    ],
    ["zero free space", { ...base, freeBytes: 0 }, "verified", "insufficient", false],
    ["unknown free space", { ...base, freeBytes: null }, "verified", "unknown", false],
    ["non-positive installed size", { ...base, installedBytes: 0 }, "verified", "unknown", false],
    ["blank directory", { ...base, directory: "   " }, "verified", "enough", false],
  ])("%s", (_label, input, checksum, space, canInstall) => {
    const result = resolveInstallReadiness(input);
    expect(result.checksum).toBe(checksum);
    expect(result.space).toBe(space);
    expect(result.canInstall).toBe(canInstall);
  });
});
