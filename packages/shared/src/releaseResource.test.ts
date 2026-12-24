import { describe, expect, it } from "@effect/vitest";

import {
  isMyHarnessVersion,
  myHarnessReleaseName,
  myHarnessVersionName,
  myHarnessUpstreamBaseVersion,
  releaseChannelOf,
  upstreamComparableVersion,
} from "./releaseResource.ts";

describe("codeQomposer versions", () => {
  it.each([
    ["0.1.11-myharness-preview.29", true],
    ["0.0.1-myharness-a", true],
    ["0.0.12-myharness-z", true],
    ["0.0.1-myharness-aa", false],
    ["0.0.1-myharness-A", false],
    ["0.0.1-myharness", false],
    ["0.0.1-a", false],
    ["0.0.1", false],
    ["0.1.2-preview.20261025.1", false],
  ] as const)("%s is a codeQomposer build: %s", (version, expected) => {
    expect(isMyHarnessVersion(version)).toBe(expected);
  });

  it.each([
    ["0.0.1-myharness-a", "0.0.001a"],
    ["0.0.1-myharness-b", "0.0.001b"],
    ["0.0.2-myharness-a", "0.0.002a"],
    ["0.0.42-myharness-c", "0.0.042c"],
    ["0.0.1234-myharness-d", "0.0.1234d"],
    ["0.1.11-myharness-preview.29", undefined],
    ["0.0.1", undefined],
  ] as const)("names release %s as %s", (version, name) => {
    expect(myHarnessReleaseName(version)).toBe(name);
  });

  it("gives an upstream-numbered source build no codeQomposer version name", () => {
    expect(myHarnessVersionName("0.0.33-myharness-c")).toBe("0.0.033c");
    expect(myHarnessVersionName("0.1.11-myharness-preview.29")).toBe("0.1.11-myharness-preview.29");
    expect(myHarnessVersionName(myHarnessUpstreamBaseVersion)).toBeUndefined();
  });

  it("reads codeQomposer builds as their upstream base in upstream version checks", () => {
    expect(upstreamComparableVersion("0.0.1-myharness-a")).toBe(myHarnessUpstreamBaseVersion);
    expect(upstreamComparableVersion("0.1.11-myharness-preview.29")).toBe(
      myHarnessUpstreamBaseVersion,
    );
    expect(upstreamComparableVersion("0.1.2")).toBe("0.1.2");
  });

  it.each(["0.1.11-myharness-preview.1", "0.0.1-myharness-a"])(
    "reports %s on the preview channel",
    (version) => {
      expect(releaseChannelOf(version)).toBe("preview");
    },
  );
});
