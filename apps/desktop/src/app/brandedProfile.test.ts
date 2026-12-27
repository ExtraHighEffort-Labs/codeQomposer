import * as NodePath from "@effect/platform-node/NodePath";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { resolveBrandedProfile } from "./brandedProfile.ts";

interface Overrides {
  readonly argv?: ReadonlyArray<string>;
  readonly t3Home?: string;
  readonly userDataDirectory?: string;
}

const user = "C:\\Users\\Sam";
const appData = `${user}\\AppData\\Roaming`;
const defaultHome = `${user}\\.codeqomposer`;
const defaultUserData = `${appData}\\codeqomposer`;

const resolve = Effect.fn("test.resolveBrandedProfile")(function* (overrides: Overrides) {
  return resolveBrandedProfile({
    path: yield* Path.Path,
    platform: "win32",
    homeDirectory: user,
    appDataDirectory: appData,
    argv: ["codeQomposer.exe", ...(overrides.argv ?? [])],
    t3Home: Option.fromUndefinedOr(overrides.t3Home),
    userDataDirectory: Option.fromUndefinedOr(overrides.userDataDirectory),
  });
}, Effect.provide(NodePath.layerWin32));

describe("resolveBrandedProfile", () => {
  it.effect.each<{
    readonly name: string;
    readonly overrides: Overrides;
    readonly home: string;
    readonly userData: string | undefined;
  }>([
    { name: "no override", overrides: {}, home: defaultHome, userData: undefined },
    {
      name: "blank variables",
      overrides: { t3Home: " ", userDataDirectory: "" },
      home: defaultHome,
      userData: undefined,
    },
    {
      name: "--home-dir X",
      overrides: { argv: ["--home-dir", "D:\\test"] },
      home: "D:\\test",
      userData: "D:\\test\\electron",
    },
    {
      name: "--home-dir=X",
      overrides: { argv: ["--home-dir=D:\\test"] },
      home: "D:\\test",
      userData: "D:\\test\\electron",
    },
    {
      name: "T3CODE_HOME",
      overrides: { t3Home: "D:\\test" },
      home: "D:\\test",
      userData: "D:\\test\\electron",
    },
    {
      name: "--user-data-dir X",
      overrides: { argv: ["--user-data-dir", "D:\\test"] },
      home: "D:\\test\\home",
      userData: "D:\\test",
    },
    {
      name: "--user-data-dir=X",
      overrides: { argv: ["--user-data-dir=D:\\test"] },
      home: "D:\\test\\home",
      userData: "D:\\test",
    },
    {
      name: "T3CODE_DESKTOP_USER_DATA_DIR",
      overrides: { userDataDirectory: "D:\\test" },
      home: "D:\\test\\home",
      userData: "D:\\test",
    },
    {
      name: "flags over variables",
      overrides: {
        argv: ["--home-dir=D:\\flag", "--user-data-dir=D:\\flag-data"],
        t3Home: "D:\\variable",
        userDataDirectory: "D:\\variable-data",
      },
      home: "D:\\flag",
      userData: "D:\\flag-data",
    },
    {
      name: "the default home spelled differently",
      overrides: { t3Home: "c:\\users\\sam\\.CODEQOMPOSER\\" },
      home: defaultHome,
      userData: defaultUserData,
    },
    {
      name: "a folder that only starts like another app's",
      overrides: { t3Home: `${user}\\.t3-test` },
      home: `${user}\\.t3-test`,
      userData: `${user}\\.t3-test\\electron`,
    },
  ])("uses $name", ({ overrides, home, userData }) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* resolve(overrides), {
        baseDir: home,
        userDataDirectoryOverride: userData,
        hasProfileOverride: userData !== undefined,
        profileRefusal: undefined,
      });
    }),
  );

  it.effect.each<{
    readonly name: string;
    readonly overrides: Overrides;
    readonly setting: string;
    readonly folder: string;
  }>([
    {
      name: "a flag at the end without a value",
      overrides: { argv: ["--home-dir"], t3Home: "D:\\test" },
      setting: "--home-dir",
      folder: "",
    },
    {
      name: "a flag followed by another flag",
      overrides: { argv: ["--user-data-dir", "--hidden"] },
      setting: "--user-data-dir",
      folder: "",
    },
    {
      name: "a flag with an empty value",
      overrides: { argv: ["--home-dir="] },
      setting: "--home-dir",
      folder: "",
    },
    {
      name: "T3 Code's home",
      overrides: { t3Home: "c:\\users\\sam\\.T3" },
      setting: "T3CODE_HOME",
      folder: "c:\\users\\sam\\.T3",
    },
    {
      name: "a folder inside T3 Code's home",
      overrides: { argv: [`--user-data-dir=${user}\\.t3.\\userdata`] },
      setting: "--user-data-dir",
      folder: `${user}\\.t3.\\userdata`,
    },
    {
      name: "the older app's home",
      overrides: { argv: ["--home-dir", `${user}\\.myharness-preview`] },
      setting: "--home-dir",
      folder: `${user}\\.myharness-preview`,
    },
    {
      name: "the older app's profile",
      overrides: { t3Home: "D:\\test", userDataDirectory: `${appData}\\MyHarness-Preview` },
      setting: "T3CODE_DESKTOP_USER_DATA_DIR",
      folder: `${appData}\\MyHarness-Preview`,
    },
  ])("refuses $name", ({ overrides, setting, folder }) =>
    Effect.gen(function* () {
      const profile = yield* resolve(overrides);
      assert.deepStrictEqual(profile.profileRefusal, { setting, folder });
      assert.isTrue(profile.hasProfileOverride);
    }),
  );
});
