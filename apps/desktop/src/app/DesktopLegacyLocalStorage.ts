import { codeQomposer } from "@t3tools/shared/releaseResource";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";

import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import { LEGACY_PROFILE_DIRECTORY } from "./brandedProfile.ts";
import { readChromiumLocalStorage } from "./chromiumLocalStorage.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLegacyProfileMigration from "./DesktopLegacyProfileMigration.ts";

/** Reads an older app's profile without opening it in Chromium, even while that app runs. */
export class DesktopLegacyLocalStorage extends Context.Service<
  DesktopLegacyLocalStorage,
  {
    readonly load: (userDataPath: string) => Effect.Effect<void>;
    readonly take: Effect.Effect<Option.Option<Readonly<Record<string, string>>>>;
    readonly complete: Effect.Effect<void>;
  }
>()("@t3tools/desktop/app/DesktopLegacyLocalStorage") {}

interface LegacySource {
  readonly markerFileName: string;
  readonly profileNames: ReadonlyArray<string>;
  readonly origin: string;
}

const V1_SOURCE: LegacySource = {
  markerFileName: "v1-local-storage-imported",
  profileNames: ["T3 Code (Alpha)", "t3code"],
  origin: ElectronProtocol.getDesktopOrigin(false, false),
};

// Read only the migrated copy. Chromium kept these entries under the old origin.
const RENAMED_APP_SOURCE: LegacySource = {
  markerFileName: "renamed-app-local-storage-imported",
  profileNames: [codeQomposer.packageName],
  origin: `${LEGACY_PROFILE_DIRECTORY}://${ElectronProtocol.DESKTOP_HOST}`,
};

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const items = yield* Ref.make(Option.none<Readonly<Record<string, string>>>());
  const markerPath = yield* Ref.make(Option.none<string>());

  /** Newest file mtime in a directory; appending to a log leaves the directory's own mtime alone. */
  const newestFileMtime = Effect.fn("DesktopLegacyLocalStorage.newestFileMtime")(
    function* (directory: string) {
      let newest = 0;
      for (const name of yield* fs.readDirectory(directory)) {
        const info = yield* fs.stat(path.join(directory, name)).pipe(Effect.option);
        if (Option.isNone(info)) continue;
        const mtime = Option.match(info.value.mtime, {
          onNone: () => 0,
          onSome: (date) => date.getTime(),
        });
        newest = Math.max(newest, mtime);
      }
      return newest;
    },
    (effect, _directory) => effect.pipe(Effect.option),
  );

  const findLocalStorage = Effect.fn("DesktopLegacyLocalStorage.findLocalStorage")(function* (
    profileNames: ReadonlyArray<string>,
  ) {
    let newest: { readonly directory: string; readonly mtime: number } | null = null;
    for (const name of profileNames) {
      const directory = path.join(environment.appDataDirectory, name, "Local Storage", "leveldb");
      const mtime = yield* newestFileMtime(directory);
      if (Option.isNone(mtime)) continue;
      if (newest === null || mtime.value > newest.mtime) newest = { directory, mtime: mtime.value };
    }
    return newest?.directory ?? null;
  });

  const writeMarker = Effect.gen(function* () {
    const marker = yield* Ref.get(markerPath);
    if (Option.isNone(marker)) return;
    yield* fs
      .writeFileString(marker.value, "")
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not record the older app's Local Storage import", error),
        ),
      );
  });

  const load = Effect.fn("desktop.legacyLocalStorage.load")(function* (userDataPath: string) {
    if (environment.isDevelopment) return;
    if (
      environment.isCodeQomposerBuild &&
      !DesktopLegacyProfileMigration.usesDefaultProfile(environment)
    )
      return;
    const source = environment.isCodeQomposerBuild ? RENAMED_APP_SOURCE : V1_SOURCE;
    const marker = path.join(userDataPath, source.markerFileName);
    if (yield* fs.exists(marker).pipe(Effect.orElseSucceed(() => true))) return;
    yield* Ref.set(markerPath, Option.some(marker));
    const directory = yield* findLocalStorage(source.profileNames);
    if (directory === null) return yield* writeMarker;
    const read = yield* readChromiumLocalStorage(directory, source.origin).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.tapError((error) =>
        Effect.logWarning(
          "Could not read the older app's Local Storage; will retry next launch",
          error,
        ),
      ),
      Effect.option,
    );
    if (Option.isNone(read)) return;
    yield* Effect.logInfo("The older app's Local Storage is ready to import", {
      directory,
      keys: read.value.size,
    });
    yield* Ref.set(items, Option.some(Object.fromEntries(read.value)));
  });

  return DesktopLegacyLocalStorage.of({
    load,
    take: Ref.getAndSet(items, Option.none()),
    complete: writeMarker,
  });
});

export const layer = Layer.effect(DesktopLegacyLocalStorage, make);
