import { describe, expect, it } from "vite-plus/test";
import {
  buildDirection,
  installFolderFor,
  matchesReview,
  serializeChoice,
} from "./firstLightPolicy.ts";

describe("Windows setup", () => {
  it("returns the exact picked or existing install folder to NSIS", () => {
    const directory = installFolderFor("D:\\Mes programmes\\Édition");
    const choice = { directory, desktop: false, startMenu: true };
    expect(serializeChoice(directory, choice)).toBe(
      "\ufeff[install]\r\ndirectory=D:\\Mes programmes\\Édition\\codeQomposer\r\nstartMenu=1\r\ndesktop=0\r\n",
    );
    const existing = "C:\\Users\\x\\AppData\\Local\\Programs\\Existing";
    expect(serializeChoice(existing, { ...choice, directory: existing })).toContain(
      "directory=" + existing + "\r\n",
    );
    expect(serializeChoice(existing, choice)).toBeNull();
    for (const unsafe of [
      "D:\\",
      "C:\\Programs\\..\\Other",
      "\\\\nas\\share\\app",
      "C:\\con",
      "C:\\a:b",
      "C:\\setup.\x20",
      "C:\\app\r\ndesktop=1",
    ]) {
      expect(serializeChoice(unsafe, { ...choice, directory: unsafe })).toBeNull();
    }
  });

  it("refuses older identities, a replay and a changed package at confirmation", () => {
    const version = "0.1.1";
    expect(buildDirection(version, "0.10.0")).toBe("update");
    expect(buildDirection(version, "0.1.0")).toBe("rollback");
    expect(buildDirection(version, version)).toBeNull();
    for (const legacy of [
      "0.0.34-myharness-d",
      "0.1.11-myharness-preview.29",
      "0.0.99",
      "0.2.0-beta.1",
    ]) {
      expect(buildDirection("0.1.0", legacy), legacy).toBeNull();
      expect(buildDirection(legacy, "0.1.0"), legacy).toBeNull();
    }
    const first = { version, sha256: "a".repeat(64), verified: true };
    expect(matchesReview(first, first)).toBe(true);
    expect(matchesReview(first, { ...first, sha256: "b".repeat(64) })).toBe(false);
    expect(matchesReview(first, { ...first, verified: false })).toBe(false);
    expect(matchesReview(first, null)).toBe(false);
  });
});
