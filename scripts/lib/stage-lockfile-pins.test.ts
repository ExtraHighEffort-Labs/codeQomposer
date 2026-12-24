import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveStageLockfilePins, verifyStageInstallVersions } from "./stage-lockfile-pins.ts";

const lockfile = `lockfileVersion: '9.0'
importers:
  apps/server:
    dependencies:
      addon:
        specifier: ^8.0.0
        version: 8.0.0
      pty:
        specifier: 1.0.0
        version: 1.0.0(patch_hash=abc)
      aliased:
        specifier: npm:real@^2
        version: real@2.0.0(react@19.0.0)
snapshots:
  addon@7.0.0: {}
  addon@8.0.0: {}
  pty@1.0.0(patch_hash=abc):
    dependencies:
      addon: 7.0.0
  real@2.0.0(react@19.0.0):
    optionalDependencies:
      react: 19.0.0
  react@19.0.0: {}
`;

const resolve = (dependencyNames: ReadonlyArray<string>, overrides: Record<string, string> = {}) =>
  resolveStageLockfilePins({ lockfile, importers: ["apps/server"], dependencyNames, overrides });

it("scopes pins by parent when a name has several locked versions", () => {
  assert.deepStrictEqual(
    resolve(["addon", "pty", "aliased"], { "addon@^8": "8.0.0", "other>addon": "-" }).overrides,
    {
      addon: "8.0.0",
      aliased: "npm:real@2.0.0",
      pty: "1.0.0",
      "pty@1.0.0>addon": "7.0.0",
      react: "19.0.0",
    },
  );
});

it("refuses to pin what the lockfile does not settle", () => {
  assert.throws(() => resolve(["missing"]), "staged dependency 'missing' is not in it");
  assert.throws(() => resolve(["pty"], { addon: "8.0.0" }), "root override 'addon: 8.0.0'");
  assert.throws(() => resolve(["pty"], { "pty>addon": "-" }), "root override 'pty>addon: -'");
});

it.layer(NodeServices.layer)("verifyStageInstallVersions", (it) => {
  it.effect("reads pnpm's isolated store and skips bundled dependencies", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stageDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-stage-pins-" });
      const store = path.join(stageDir, "node_modules/.pnpm");
      const install = Effect.fn("test.install")(function* (dir: string, manifest: string) {
        yield* fs.makeDirectory(path.join(store, dir), { recursive: true });
        yield* fs.writeFileString(path.join(store, dir, "package.json"), manifest);
      });
      yield* install(
        "pty@1.0.0/node_modules/pty",
        '{ "name": "pty", "version": "1.0.0", "bundleDependencies": ["inner"] }',
      );
      yield* install(
        "pty@1.0.0/node_modules/pty/node_modules/inner",
        '{ "name": "inner", "version": "0.0.1" }',
      );
      yield* install("addon@9.0.0/node_modules/addon", '{ "name": "addon", "version": "9.0.0" }');
      yield* fs.writeFileString(path.join(store, "lock.yaml"), "");

      const error = yield* verifyStageInstallVersions(stageDir, resolve(["pty"])).pipe(Effect.flip);

      assert.include(error.message, "addon@9.0.0 (lockfile: 7.0.0)");
      assert.notInclude(error.message, "inner");
      assert.notInclude(error.message, "pty@");
    }),
  );
});
