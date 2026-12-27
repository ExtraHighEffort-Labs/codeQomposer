import { type CliReleaseChannel, cliReleaseChannelOf } from "./cliRelease.ts";

declare const __CODEQOMPOSER_BUILD__: boolean;

// Source, tests and upstream builds can have exactly the same version as a packaged release.
export const isCodeQomposerBuild =
  typeof __CODEQOMPOSER_BUILD__ !== "undefined" && __CODEQOMPOSER_BUILD__;

export const codeQomposer = {
  name: "codeQomposer",
  displayName: "codeQomposer",
  packageName: "codeqomposer",
  appId: "com.codeqomposer.app",
  home: ".codeqomposer",
  legacyHome: ".myharness-preview",
  migratedScratchMarker: "migrated-scratch",
} as const;

const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Only canonical stable versions from the first release under this app ID. */
export function isCodeQomposerRelease(version: string): boolean {
  if (version.length > 50 || !STABLE_VERSION.test(version)) return false;
  const parts = version.split(".").map(Number);
  return parts.every(Number.isSafeInteger) && !version.startsWith("0.0.");
}

export const codeQomposerVersionName = (version: string, branded = isCodeQomposerBuild) =>
  branded && isCodeQomposerRelease(version) ? version : undefined;

export const displayedVersion = (version: string) => version;

export const hasDesktopUpdateFeed = (build: {
  readonly branded: boolean;
  readonly version: string;
  readonly platform: string;
  readonly target: string;
  readonly arch: string | undefined;
}) =>
  build.branded &&
  isCodeQomposerRelease(build.version) &&
  build.platform === "win" &&
  build.target === "nsis" &&
  build.arch === "x64";

export const reportedVersion = (version: string, branded = isCodeQomposerBuild) =>
  branded ? version : `based on T3 Code ${version}`;

// Provider ranges are published against the upstream codebase, independent of our release cadence.
export const codeQomposerUpstreamBaseVersion = "0.1.17";
export const upstreamComparableVersion = (version: string, branded = isCodeQomposerBuild) =>
  branded ? codeQomposerUpstreamBaseVersion : version;

export type ReleaseChannel = "dev" | CliReleaseChannel;

export const releaseChannelOf = (version: string): ReleaseChannel =>
  /-pr\.\d+\.\d+$/.test(version) ? "preview" : cliReleaseChannelOf(version);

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
