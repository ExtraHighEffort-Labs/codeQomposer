import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopUserData from "./DesktopUserData.ts";

const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.22",
  appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest(env)),
    ),
  );

const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) => DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layerEnvironment(overrides, env)));

describe("DesktopEnvironment", () => {
  it.effect("uses the packaged Windows server sidecar as the backend root", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({
        platform: "win32",
        isPackaged: true,
        appPath: "/install/resources/app.asar",
        resourcesPath: "/install/resources",
      });

      assert.equal(environment.appRoot, "/install/resources/app.asar");
      assert.equal(environment.serverRoot, "/install/resources/server.asar");
      assert.equal(
        environment.backendEntryPath,
        "/install/resources/server.asar/apps/server/dist/bin.mjs",
      );
      assert.equal(
        environment.clientAssetsDir,
        "/install/resources/server.asar/apps/server/dist/client",
      );
    }),
  );

  it.effect("honours a branded build's home but not an inherited port or dev server", () =>
    Effect.gen(function* () {
      const branded = yield* makeEnvironment(
        { platform: "win32", isPackaged: true, appVersion: "0.1.0", isCodeQomposerBuild: true },
        {
          T3CODE_HOME: "/test-home",
          VITE_DEV_SERVER_URL: "http://localhost:5173",
          T3CODE_PORT: "3773",
        },
      );
      assert.isTrue(branded.isCodeQomposerBuild);
      assert.equal(branded.displayName, "codeQomposer");
      assert.equal(branded.appUserModelId, "com.codeqomposer.app");
      assert.equal(branded.stateDir, "/test-home/userdata");
      assert.equal(branded.userDataDirectoryOverride, "/test-home/electron");
      assert.isFalse(branded.isDevelopment);
      assert.equal(branded.configuredBackendPort._tag, "None");
    }),
  );

  it.effect("refuses T3 Code's home only when the branded build asks for its profile", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment(
        { platform: "win32", isPackaged: true, appVersion: "0.1.0", isCodeQomposerBuild: true },
        { T3CODE_HOME: "/Users/alice/.t3" },
      );
      const error = yield* Effect.flip(DesktopUserData.resolveUserDataPath(environment));
      assert.equal(error._tag, "DesktopProfileRefusedError");
      assert.include(error.message, "T3CODE_HOME");
      assert.include(error.message, "/Users/alice/.t3");
    }).pipe(Effect.provide(Layer.merge(FileSystem.layerNoop({}), NodePath.layerPosix))),
  );

  it.effect("keeps the upstream identity at a release version without the brand", () =>
    Effect.gen(function* () {
      const upstream = yield* makeEnvironment(
        {
          platform: "win32",
          isPackaged: true,
          appVersion: "0.1.0",
          isCodeQomposerBuild: false,
          argv: ["--home-dir=/test-home", "--user-data-dir=/test-profile"],
        },
        { T3CODE_PORT: "3773" },
      );
      assert.isFalse(upstream.isCodeQomposerBuild);
      assert.isUndefined(upstream.userDataDirectoryOverride);
      assert.equal(upstream.displayName, "codeQomposer (Beta)");
      assert.equal(upstream.appUserModelId, "com.t3tools.t3code");
      assert.equal(upstream.stateDir, "/Users/alice/.t3/userdata");
      assert.equal(upstream.configuredBackendPort._tag, "Some");
    }),
  );

  it.effect("keeps implicit development state separate from production state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(development.stateDir, "/Users/alice/.t3/dev");
      assert.equal(production.stateDir, "/Users/alice/.t3/userdata");
    }),
  );
});
