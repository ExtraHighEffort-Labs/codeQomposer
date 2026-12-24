import { type CliReleaseChannel, cliReleaseChannelOf } from "./cliRelease.ts";
import { parseMyHarnessRelease } from "./semver.ts";

// A separate Windows distribution. The packaged version selects its identity before Electron locks its profile.
export const myHarnessPreview = {
  // The installed product and executable name. Installs from Preview.29 upgrade in place only while it stays.
  name: "myHarness Preview",
  displayName: "codeQomposer",
  packageName: "myharness-preview",
  appId: "com.myharness.preview",
  home: ".myharness-preview",
} as const;
// Preview builds are `0.1.11-myharness-preview.N`. Releases are `0.0.N-myharness-x`: release
// name 0.0.001a is build version 0.0.1-myharness-a and tag v0.0.1-myharness-a. Both use the
// identity above. A version this misses builds upstream T3 Code's identity instead.
export const isMyHarnessVersion = (version: string) =>
  /-myharness(?:-preview\.\d+|-[a-z])$/.test(version);

/** The release name for a codeQomposer release version, such as 0.0.001a; otherwise undefined. */
export const myHarnessReleaseName = (version: string) => {
  const release = parseMyHarnessRelease(version);
  if (release === undefined) return undefined;
  return `${release.major}.${release.minor}.${release.patch.padStart(3, "0")}${release.letter}`;
};

/**
 * A version as codeQomposer names it: the release name, or a preview build's own version.
 * Undefined for a source build, whose number is upstream T3 Code's.
 */
export const myHarnessVersionName = (version: string) =>
  myHarnessReleaseName(version) ?? (isMyHarnessVersion(version) ? version : undefined);

/** The version in untranslated support reports, which keep the exact build. */
export const reportedVersion = (version: string) =>
  isMyHarnessVersion(version) ? version : `based on T3 Code ${version}`;

// The upstream T3 Code release the fork is built on. codeQomposer numbering restarted at 0.0.x,
// so checks against upstream version ranges read a codeQomposer build as this version.
export const myHarnessUpstreamBaseVersion = "0.1.17";
export const upstreamComparableVersion = (version: string) =>
  isMyHarnessVersion(version) ? myHarnessUpstreamBaseVersion : version;

export type ReleaseChannel = "dev" | CliReleaseChannel;

// Desktop PR preview builds are stamped `X.Y.Z-pr.<number>.<run>`; the CLI updater must not see them as preview.
export const releaseChannelOf = (version: string): ReleaseChannel =>
  isMyHarnessVersion(version) || /-pr\.\d+\.\d+$/.test(version)
    ? "preview"
    : cliReleaseChannelOf(version);

// Effect lets code attributes beat OTEL_RESOURCE_ATTRIBUTES, so the operator value is applied here.
export const releaseResourceAttributes = (
  channel: ReleaseChannel,
  operatorAttributes: Readonly<Record<string, unknown>> = {},
) => {
  const operatorValue = (key: string) => {
    const value = operatorAttributes[key];
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  return {
    "t3code.release.channel": operatorValue("t3code.release.channel") ?? channel,
    "deployment.environment.name":
      operatorValue("deployment.environment.name") ??
      (channel === "dev" ? "development" : channel === "preview" ? "staging" : "production"),
  };
};
