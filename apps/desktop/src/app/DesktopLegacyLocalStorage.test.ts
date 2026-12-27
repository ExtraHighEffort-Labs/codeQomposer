import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLegacyLocalStorage from "./DesktopLegacyLocalStorage.ts";

const crc32c = (bytes: Uint8Array) => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0x82f63b78 : crc >>> 1;
  }
  return ~crc >>> 0;
};

/** One complete LevelDB log record. */
const logRecord = (payload: Buffer) => {
  const body = Buffer.concat([Buffer.from([1]), payload]);
  const crc = crc32c(body);
  const header = Buffer.alloc(6);
  header.writeUInt32LE((((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0, 0);
  header.writeUInt16LE(payload.length, 4);
  return Buffer.concat([header, body]);
};

const put = (origin: string, key: string, value: string) => {
  const storedKey = Buffer.from(`_${origin}\u0000\u0001${key}`, "latin1");
  const storedValue = Buffer.from(`\u0001${value}`, "latin1");
  return Buffer.concat([
    Buffer.from([1, storedKey.length]),
    storedKey,
    Buffer.from([storedValue.length]),
    storedValue,
  ]);
};

const writeLocalStorage = Effect.fn("test.writeLocalStorage")(function* (
  directory: string,
  entries: ReadonlyArray<Buffer>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(path.join(directory, "CURRENT"), "MANIFEST-000001\n");
  // Log number 3, next file 4, last sequence 5.
  yield* fs.writeFile(
    path.join(directory, "MANIFEST-000001"),
    logRecord(Buffer.from([2, 3, 3, 4, 4, 5])),
  );
  const batch = Buffer.alloc(12);
  batch.writeUInt32LE(1, 0);
  batch.writeUInt32LE(entries.length, 8);
  yield* fs.writeFile(
    path.join(directory, "000003.log"),
    logRecord(Buffer.concat([batch, ...entries])),
  );
});

const makeInstall = Effect.fn("test.makeInstall")(function* (argv: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "cq-local-storage-" });
  const appData = path.join(root, "appdata");
  yield* writeLocalStorage(path.join(appData, "myharness-preview", "Local Storage", "leveldb"), [
    put("myharness-preview://app", "theme", "changed-after-copy"),
  ]);
  const userDataPath = path.join(appData, "codeqomposer");
  yield* writeLocalStorage(path.join(userDataPath, "Local Storage", "leveldb"), [
    put("myharness-preview://app", "theme", "dark"),
    put("https://example.com", "visited", "yes"),
  ]);
  const layerEnvironment = DesktopEnvironment.layer({
    dirname: path.join(root, "app"),
    homeDirectory: path.join(root, "home"),
    platform: "win32",
    processArch: "x64",
    appVersion: "0.1.0",
    appPath: path.join(root, "app"),
    isPackaged: true,
    resourcesPath: path.join(root, "app"),
    runningUnderArm64Translation: false,
    isCodeQomposerBuild: true,
    argv,
  }).pipe(Layer.provide(DesktopConfig.layerTest({ APPDATA: appData })));
  return {
    userDataPath,
    layer: DesktopLegacyLocalStorage.layer.pipe(Layer.provide(layerEnvironment)),
  };
});

describe("DesktopLegacyLocalStorage", () => {
  it.effect(
    "imports the copied origin once without picking up later changes to the old profile",
    () =>
      Effect.gen(function* () {
        const { userDataPath, layer } = yield* makeInstall([]);
        yield* Effect.gen(function* () {
          const storage = yield* DesktopLegacyLocalStorage.DesktopLegacyLocalStorage;
          yield* storage.load(userDataPath);
          assert.deepStrictEqual(yield* storage.take, Option.some({ theme: "dark" }));
          yield* storage.complete;
          yield* storage.load(userDataPath);
          assert.isTrue(Option.isNone(yield* storage.take));
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reads nothing when the profile is redirected", () =>
    Effect.gen(function* () {
      const { userDataPath, layer } = yield* makeInstall(["--home-dir=/test-home"]);
      const unexpected = (target: string) => Effect.die(new Error(`touched ${target}`));
      const layerUntouchable = FileSystem.layerNoop({
        exists: unexpected,
        readDirectory: unexpected,
        readFile: unexpected,
        stat: unexpected,
        writeFileString: unexpected,
      });
      yield* Effect.gen(function* () {
        const storage = yield* DesktopLegacyLocalStorage.DesktopLegacyLocalStorage;
        yield* storage.load(userDataPath);
        assert.isTrue(Option.isNone(yield* storage.take));
      }).pipe(Effect.provide(layer.pipe(Layer.provide(layerUntouchable))));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
