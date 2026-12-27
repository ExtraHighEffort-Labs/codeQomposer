import { describe, expect, it } from "@effect/vitest";

import {
  codeQomposerUpstreamBaseVersion,
  codeQomposerVersionName,
  displayedVersion,
  hasDesktopUpdateFeed,
  isCodeQomposerRelease,
  releaseChannelOf,
  reportedVersion,
  upstreamComparableVersion,
} from "./releaseResource.ts";

describe("codeQomposer versions", () => {
  it("accepts canonical stable versions from the new identity onward", () => {
    for (const version of ["0.1.0", "0.1.1", "0.2.0", "1.0.0", "10.12.1234"]) {
      expect(isCodeQomposerRelease(version)).toBe(true);
      expect(codeQomposerVersionName(version, true)).toBe(version);
      expect(displayedVersion(version)).toBe(version);
      expect(releaseChannelOf(version)).toBe("stable");
    }
    for (const version of [
      "0.0.99",
      "0.1.00",
      "v0.1.0",
      "0.1",
      " 0.1.0",
      "0.1.0\n",
      "0.1.0-b",
      "0.1.0+build",
      "1.9007199254740992.0",
    ]) {
      expect(isCodeQomposerRelease(version)).toBe(false);
    }
  });

  it("distinguishes builds even when they have identical version numbers", () => {
    const version = "0.1.0";
    expect(codeQomposerVersionName(version, false)).toBeUndefined();
    expect(reportedVersion(version, true)).toBe(version);
    expect(reportedVersion(version, false)).toBe("based on T3 Code 0.1.0");
    expect(upstreamComparableVersion(version, true)).toBe(codeQomposerUpstreamBaseVersion);
    expect(upstreamComparableVersion(version, false)).toBe(version);
    const installer = { version, platform: "win", arch: "x64", target: "nsis", branded: true };
    expect(hasDesktopUpdateFeed(installer)).toBe(true);
    expect(hasDesktopUpdateFeed({ ...installer, branded: false })).toBe(false);
    expect(hasDesktopUpdateFeed({ ...installer, target: "zip" })).toBe(false);
    expect(hasDesktopUpdateFeed({ ...installer, version: "0.1.0-rc.1" })).toBe(false);
  });
});
