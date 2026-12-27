import { codeQomposer } from "@t3tools/shared/releaseResource";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";

/** The names the app used before 0.1.0. */
export const LEGACY_PROFILE_DIRECTORY = "myharness-preview";
export const LEGACY_HOME_DIRECTORY = codeQomposer.legacyHome;

/** `folder` is empty when the setting has no value. */
export interface ProfileRefusal {
  readonly setting: string;
  readonly folder: string;
}

export interface BrandedProfile {
  readonly baseDir: string;
  /** Set only when an override applies. */
  readonly userDataDirectoryOverride: string | undefined;
  /** True for any override, even one naming the default folders. */
  readonly hasProfileOverride: boolean;
  /** The folders above are then the defaults, and must not be opened. */
  readonly profileRefusal: ProfileRefusal | undefined;
}

interface ProfileOverride {
  readonly setting: string;
  readonly value: string;
}

/** The last use of a flag wins, as in Chromium, then the environment variable. */
const readOverride = (
  argv: ReadonlyArray<string>,
  flag: string,
  variable: string,
  configured: Option.Option<string>,
): ProfileOverride | undefined => {
  let value: string | undefined;
  for (const [index, arg] of argv.entries()) {
    const name = arg.toLowerCase();
    if (name.startsWith(`${flag}=`)) value = arg.slice(flag.length + 1).trim();
    else if (name === flag) {
      const next = argv[index + 1] ?? "";
      value = next.startsWith("--") ? "" : next.trim();
    }
  }
  if (value !== undefined) return { setting: flag, value };
  const fromEnvironment = Option.getOrElse(configured, () => "").trim();
  return fromEnvironment === "" ? undefined : { setting: variable, value: fromEnvironment };
};

/**
 * Where a codeQomposer build keeps its data. Redirecting one folder moves the other inside it, so
 * a redirected run never shares the default profile or its single-instance lock.
 */
export const resolveBrandedProfile = (input: {
  readonly path: Path.Path;
  readonly platform: NodeJS.Platform;
  readonly homeDirectory: string;
  readonly appDataDirectory: string;
  readonly argv: ReadonlyArray<string>;
  readonly t3Home: Option.Option<string>;
  readonly userDataDirectory: Option.Option<string>;
}): BrandedProfile => {
  const { path, platform, homeDirectory, appDataDirectory, argv } = input;
  const defaultHome = path.join(homeDirectory, codeQomposer.home);
  const defaultUserData = path.join(appDataDirectory, codeQomposer.packageName);
  const home = readOverride(argv, "--home-dir", "T3CODE_HOME", input.t3Home);
  const userData = readOverride(
    argv,
    "--user-data-dir",
    "T3CODE_DESKTOP_USER_DATA_DIR",
    input.userDataDirectory,
  );
  const defaults = {
    baseDir: defaultHome,
    userDataDirectoryOverride: undefined,
    hasProfileOverride: home !== undefined || userData !== undefined,
    profileRefusal: undefined,
  };
  if (!defaults.hasProfileOverride) return defaults;

  // Windows ignores case and trailing dots or spaces in names.
  const comparable = (folder: string) =>
    platform === "win32"
      ? path
          .resolve(folder)
          .replace(/[. ]+(?=[\\/]|$)/g, "")
          .toLowerCase()
      : path.resolve(folder);
  const otherApps = [
    path.join(homeDirectory, ".t3"),
    path.join(homeDirectory, LEGACY_HOME_DIRECTORY),
    path.join(appDataDirectory, LEGACY_PROFILE_DIRECTORY),
  ].map(comparable);
  for (const override of [home, userData]) {
    if (override === undefined) continue;
    const { setting, value } = override;
    if (value === "") return { ...defaults, profileRefusal: { setting, folder: "" } };
    const folder = comparable(value);
    if (otherApps.some((other) => folder === other || folder.startsWith(other + path.sep)))
      return { ...defaults, profileRefusal: { setting, folder: path.resolve(value) } };
  }

  const redirected = (override: ProfileOverride | undefined, defaultFolder: string) =>
    override === undefined || comparable(override.value) === comparable(defaultFolder)
      ? undefined
      : path.resolve(override.value);
  const redirectedHome = redirected(home, defaultHome);
  const redirectedUserData = redirected(userData, defaultUserData);
  const derivedHome =
    home === undefined && redirectedUserData !== undefined
      ? path.join(redirectedUserData, "home")
      : defaultHome;
  const derivedUserData =
    userData === undefined && redirectedHome !== undefined
      ? path.join(redirectedHome, "electron")
      : defaultUserData;
  return {
    ...defaults,
    baseDir: redirectedHome ?? derivedHome,
    userDataDirectoryOverride: redirectedUserData ?? derivedUserData,
  };
};
