import { describe, expect, it } from "vite-plus/test";

import {
  compareSemverVersions,
  myHarnessOrderingVersion,
  parseMyHarnessRelease,
  satisfiesSemverRange,
} from "./semver.ts";

describe("semver helpers", () => {
  it("matches supported range groups", () => {
    const range = "^22.16 || ^23.11 || >=24.10";

    expect(satisfiesSemverRange("22.16.0", range)).toBe(true);
    expect(satisfiesSemverRange("23.11.1", range)).toBe(true);
    expect(satisfiesSemverRange("24.10.0", range)).toBe(true);
    expect(satisfiesSemverRange("22.15.9", range)).toBe(false);
    expect(satisfiesSemverRange("23.10.9", range)).toBe(false);
    expect(satisfiesSemverRange("24.9.9", range)).toBe(false);
  });

  it("compares shorthand versions numerically instead of lexically", () => {
    expect(compareSemverVersions("20", "9")).toBeGreaterThan(0);
    expect(compareSemverVersions("18", "18.0.0")).toBe(0);
  });

  it("compares prerelease versions before stable versions", () => {
    expect(compareSemverVersions("1.0.0-Z", "1.0.0-a")).toBeLessThan(0);
    expect(compareSemverVersions("1.0.0-alpha-1", "1.0.0-alpha1")).toBeLessThan(0);
    expect(compareSemverVersions("1.0.0-9007199254740992", "1.0.0-9007199254740993")).toBeLessThan(
      0,
    );
    expect(compareSemverVersions("2.1.111-beta.1", "2.1.111")).toBeLessThan(0);
  });

  it("orders every codeQomposer release after every Preview build", () => {
    expect(
      compareSemverVersions("0.0.1-myharness-a", "0.1.11-myharness-preview.29"),
    ).toBeGreaterThan(0);
    expect(compareSemverVersions("0.1.11-myharness-preview.29", "0.0.1-myharness-a")).toBeLessThan(
      0,
    );
    expect(
      compareSemverVersions("0.0.1-myharness-a", "0.1.11-myharness-preview.1000"),
    ).toBeGreaterThan(0);
  });

  it("keeps the order within releases, within Preview builds and among upstream versions", () => {
    expect(compareSemverVersions("0.0.1-myharness-a", "0.0.1-myharness-b")).toBeLessThan(0);
    expect(compareSemverVersions("0.0.1-myharness-z", "0.0.2-myharness-a")).toBeLessThan(0);
    expect(compareSemverVersions("0.0.12-myharness-c", "0.0.9-myharness-z")).toBeGreaterThan(0);
    expect(compareSemverVersions("0.0.1-myharness-a", "v0.0.1-myharness-a+build.2")).toBe(0);
    expect(
      compareSemverVersions("0.1.11-myharness-preview.9", "0.1.11-myharness-preview.10"),
    ).toBeLessThan(0);
    expect(compareSemverVersions("0.0.43", "0.1.0")).toBeLessThan(0);
  });

  it("places a release where the Preview builds sat against upstream versions", () => {
    expect(
      [
        "0.1.12",
        "0.0.2-myharness-a",
        "0.1.11-myharness-preview.29",
        "0.1.11",
        "0.0.1-myharness-b",
        "0.1.10",
        "0.0.1-myharness-a",
        "0.1.11-nightly.20261101.1",
        "0.1.11-myharness-preview.1",
      ].toSorted(compareSemverVersions),
    ).toEqual([
      "0.1.10",
      "0.1.11-myharness-preview.1",
      "0.1.11-myharness-preview.29",
      "0.0.1-myharness-a",
      "0.0.1-myharness-b",
      "0.0.2-myharness-a",
      "0.1.11-nightly.20261101.1",
      "0.1.11",
      "0.1.12",
    ]);
  });

  it("maps only the codeQomposer release form to its ordering version", () => {
    expect(myHarnessOrderingVersion("0.0.1-myharness-a")).toBe("0.1.11-myharness-release.0.0.1.a");
    expect(myHarnessOrderingVersion("0.0.12-myharness-c+abc")).toBe(
      "0.1.11-myharness-release.0.0.12.c+abc",
    );
    expect(myHarnessOrderingVersion("0.1.11-myharness-preview.29")).toBe(
      "0.1.11-myharness-preview.29",
    );
    expect(myHarnessOrderingVersion("0.1.11")).toBe("0.1.11");
    expect(myHarnessOrderingVersion("0.0.1-myharness-aa")).toBe("0.0.1-myharness-aa");
    expect(myHarnessOrderingVersion("0.0.1-myharness-A")).toBe("0.0.1-myharness-A");
    expect(parseMyHarnessRelease("0.0.12-myharness-c")).toEqual({
      major: "0",
      minor: "0",
      patch: "12",
      letter: "c",
    });
    expect(parseMyHarnessRelease("0.0.1-myharness-a+abc")).toBeUndefined();
  });

  it("supports comparison comparators", () => {
    expect(satisfiesSemverRange("24.9.0", ">=24.0 <24.10")).toBe(true);
    expect(satisfiesSemverRange("24.10.0", ">=24.0 <24.10")).toBe(false);
    for (const gap of [" ", "\t", "\n"]) {
      const range = `>=${gap}24.0 <${gap}24.10`;
      expect(satisfiesSemverRange("24.9.0", range)).toBe(true);
      expect(satisfiesSemverRange("24.10.0", range)).toBe(false);
      expect(satisfiesSemverRange("22.16.0", `^${gap}22.16 || >=${gap}24.10`)).toBe(true);
    }
  });

  it("honors caret range upper bounds for zero-major versions", () => {
    expect(satisfiesSemverRange("0.5.0", "^0")).toBe(true);
    expect(satisfiesSemverRange("0.0.4", "^0.0")).toBe(true);
    expect(satisfiesSemverRange("1.0.0", "^0")).toBe(false);
    expect(satisfiesSemverRange("0.1.0", "^0.0")).toBe(false);
    expect(satisfiesSemverRange("0.2.3", "^0.2.3")).toBe(true);
    expect(satisfiesSemverRange("0.2.9", "^0.2.3")).toBe(true);
    expect(satisfiesSemverRange("0.3.0", "^0.2.3")).toBe(false);
    expect(satisfiesSemverRange("0.5.0", "^0.2.3")).toBe(false);
    expect(satisfiesSemverRange("0.0.3", "^0.0.3")).toBe(true);
    expect(satisfiesSemverRange("0.0.4", "^0.0.3")).toBe(false);
    expect(satisfiesSemverRange("0.0.0", "^0.0.0")).toBe(true);
    expect(satisfiesSemverRange("0.0.1", "^0.0.0")).toBe(false);
  });

  it("keeps the range checker stringifiable and executable as plain JavaScript", () => {
    const source = satisfiesSemverRange.toString();
    const recreated = Function(`return (${source});`)() as typeof satisfiesSemverRange;

    expect(source).toContain("function satisfiesSemverRange");
    expect(source).not.toContain(": string");
    expect(source).not.toContain(": boolean");
    expect(recreated("0.5.0", "^0")).toBe(true);
    expect(recreated("0.0.4", "^0.0")).toBe(true);
    expect(recreated("24.10.0", ">=24.10")).toBe(true);
    expect(recreated("24.10.0+vendor.1", ">=24.10")).toBe(true);
    expect(recreated("24.10.0+vendor..1", ">=24.10")).toBe(false);
    expect(recreated("24.9.9+vendor.1", ">=24.10")).toBe(false);
    expect(recreated("24.9.9", ">=24.10")).toBe(false);
  });
});
