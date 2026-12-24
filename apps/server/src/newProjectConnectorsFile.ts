/**
 * A copy of the owner's choice for new projects' connectors, beside settings.json. A build from
 * before the choice drops its key when it writes settings.json, and the default allows connectors,
 * so without the copy going back to such a build would undo an opt-out. settings.json wins whenever
 * it holds the choice.
 */
import { ServerSettingsError } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const FileContents = Schema.Struct({ newProjectsAllowConnectors: Schema.Boolean });
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(FileContents));
const encodeFile = Schema.encodeEffect(fromJsonStringPretty(FileContents));

export interface KeptChoice {
  /** Null when no choice was ever made. An unreadable copy may hold an opt-out, so it reads as off. */
  readonly value: boolean | null;
  readonly readable: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The choice a parsed settings file holds itself. */
export const storedChoice = (stored: unknown): boolean | null =>
  isRecord(stored) && typeof stored.newProjectsAllowConnectors === "boolean"
    ? stored.newProjectsAllowConnectors
    : null;

/** Fills in the kept choice where a parsed settings file has none. */
export const withKeptChoice = (stored: unknown, kept: KeptChoice): unknown =>
  kept.value === null || !isRecord(stored) || Object.hasOwn(stored, "newProjectsAllowConnectors")
    ? stored
    : { ...stored, newProjectsAllowConnectors: kept.value };

export const make = Effect.fnUntraced(function* (settingsPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(path.dirname(settingsPath), "new-project-connectors.json");

  const read: Effect.Effect<KeptChoice> = fs.readFileString(filePath).pipe(
    Effect.flatMap(decodeFile),
    Effect.map((file): KeptChoice => ({ value: file.newProjectsAllowConnectors, readable: true })),
    Effect.catch((cause) =>
      cause._tag === "PlatformError" && cause.reason._tag === "NotFound"
        ? Effect.succeed<KeptChoice>({ value: null, readable: true })
        : Effect.logWarning(
            "failed to read the kept connector choice for new projects, using off",
            {
              path: filePath,
              cause,
            },
          ).pipe(Effect.as<KeptChoice>({ value: false, readable: false })),
    ),
  );

  const write = (choice: boolean) =>
    encodeFile({ newProjectsAllowConnectors: choice }).pipe(
      Effect.flatMap((json) => writeFileStringAtomically({ filePath, contents: `${json}\n` })),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({ settingsPath: filePath, operation: "write-file", cause }),
      ),
      Effect.as<KeptChoice>({ value: choice, readable: true }),
    );

  const orLog = <A, E>(effect: Effect.Effect<A, E>, otherwise: A) =>
    effect.pipe(
      Effect.catch((cause) =>
        Effect.logWarning("failed to keep a copy of the connector choice for new projects", {
          path: filePath,
          cause,
        }).pipe(Effect.as(otherwise)),
      ),
    );

  /** Replaces `kept` and returns what is kept afterwards. */
  const writeOrLog = (choice: boolean, kept: KeptChoice) => orLog(write(choice), kept);
  const restore = (kept: KeptChoice) =>
    !kept.readable
      ? Effect.void
      : kept.value === null
        ? orLog(fs.remove(filePath, { force: true }), undefined)
        : writeOrLog(kept.value, kept);

  return { read, write, writeOrLog, restore };
});
