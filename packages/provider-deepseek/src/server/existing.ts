import type { ExistingComponent } from "@t3tools/provider-core/server/managedInstallation";
import { ProviderInstallationError } from "@t3tools/provider-core/server/installation";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  ADAPTER_MINIMUM_VERSION,
  ADAPTER_PACKAGE,
  ADAPTER_VERSION_PATTERN,
  HARNESS_MINIMUM_VERSION,
  HARNESS_PACKAGE,
  HARNESS_VERSION,
  HARNESS_VERSION_CEILING,
} from "./release.ts";

const PackageManifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    version: Schema.String,
    repository: Schema.optional(
      Schema.Union([Schema.String, Schema.Struct({ url: Schema.String })]),
    ),
  }),
);
type PackageManifest = typeof PackageManifest.Type;
const decodeManifest = Schema.decodeUnknownOption(PackageManifest);

export const isCompatibleHarnessVersion = (version: string) =>
  parseSemver(version) !== null &&
  compareSemverVersions(version, HARNESS_MINIMUM_VERSION) >= 0 &&
  compareSemverVersions(version, HARNESS_VERSION_CEILING) < 0;

export const isCompatibleAdapterVersion = (version: string) =>
  ADAPTER_VERSION_PATTERN.test(version) &&
  compareSemverVersions(version, ADAPTER_MINIMUM_VERSION) >= 0;

const GENUINE_ADAPTER =
  /^(?:(?:git\+)?(?:https|ssh|git):\/\/(?:git@)?github\.com\/|git@github\.com:|github:)?ExtraHighEffort(?:-Labs)?\/deepseek-harness-acp(?:\.git)?\/?$/iu;

/** npm's package of the same name comes from someone else, so the name alone proves nothing. */
export const isGenuineAdapter = (manifest: Pick<PackageManifest, "name" | "repository">) => {
  const { repository } = manifest;
  const url = typeof repository === "string" ? repository : repository?.url;
  return manifest.name === ADAPTER_PACKAGE && url !== undefined && GENUINE_ADAPTER.test(url.trim());
};

const readManifest = Effect.fn("DeepSeekHarness.readManifest")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.readFileString(path.join(directory, "package.json")).pipe(
    Effect.map((contents) => Option.getOrNull(decodeManifest(contents))),
    Effect.orElseSucceed(() => null),
  );
});

/** npm nests a global package's dependencies, while a project install puts them beside it. */
const hasPackages = Effect.fn("DeepSeekHarness.hasPackages")(function* (
  directory: string,
  modules: string,
  names: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const name of names) {
    const found = yield* Effect.forEach([path.join(directory, "node_modules"), modules], (root) =>
      fs
        .exists(path.join(root, ...name.split("/"), "package.json"))
        .pipe(Effect.orElseSucceed(() => false)),
    );
    if (!found.includes(true)) return false;
  }
  return true;
});

// A few of the packages the adapter loads from Harness, to skip an install that stopped halfway.
const HARNESS_PARTS = [
  "@deepseek-ai/dsh-app-boot",
  "@deepseek-ai/dsh-sdk-protocol",
  "@deepseek-ai/dsh-session-store",
  "@deepseek-ai/dsh-credentials-local",
];

const readHarness = Effect.fn("DeepSeekHarness.readHarness")(function* (directory: string) {
  const path = yield* Path.Path;
  const manifest = yield* readManifest(directory);
  if (manifest?.name !== HARNESS_PACKAGE) return null;
  const complete = yield* hasPackages(
    directory,
    path.resolve(directory, "..", ".."),
    HARNESS_PARTS,
  );
  return { version: manifest.version, path: directory, complete };
});

const readAdapter = Effect.fn("DeepSeekHarness.readAdapter")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const manifest = yield* readManifest(directory);
  if (manifest?.name !== ADAPTER_PACKAGE) return null;
  const complete =
    (yield* fs
      .exists(path.join(directory, "src", "cli.js"))
      .pipe(Effect.orElseSucceed(() => false))) &&
    (yield* hasPackages(directory, path.dirname(directory), ["@agentclientprotocol/sdk"]));
  return {
    version: manifest.version,
    path: directory,
    complete,
    genuine: isGenuineAdapter(manifest),
  };
});

/** Where npm puts a global package: its own prefix, and the prefix of every folder on PATH. */
const globalPackageDirectories = Effect.fn("DeepSeekHarness.globalPackageDirectories")(function* (
  packageName: string,
  command: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const parts = packageName.split("/");
  const windows = platform === "win32";
  const directories = new Set<string>();
  const appData = environment["APPDATA"];
  if (windows && appData) directories.add(path.join(appData, "npm", "node_modules", ...parts));
  const searchPath = Object.entries(environment).find(
    ([name]) => (windows ? name.toUpperCase() : name) === "PATH",
  )?.[1];
  for (const entry of (searchPath ?? "").split(windows ? ";" : ":")) {
    if (!path.isAbsolute(entry)) continue;
    if (windows) {
      directories.add(path.join(entry, "node_modules", ...parts));
      continue;
    }
    // npm links `<prefix>/bin/<command>` to a file inside the package.
    const target = yield* fs
      .realPath(path.join(entry, command))
      .pipe(Effect.orElseSucceed(() => null));
    const marker = `${path.sep}node_modules${path.sep}${parts.join(path.sep)}${path.sep}`;
    const at = target?.lastIndexOf(marker) ?? -1;
    if (target && at >= 0) directories.add(target.slice(0, at + marker.length - 1));
  }
  return directories;
});

/** A Harness that npm installed for this user. Cheap, since every launch asks. */
export const findExistingHarness: Effect.Effect<
  ExistingComponent | null,
  never,
  FileSystem.FileSystem | Path.Path
> = Effect.gen(function* () {
  for (const directory of yield* globalPackageDirectories(HARNESS_PACKAGE, "dsh")) {
    const found = yield* readHarness(directory);
    if (found?.complete && isCompatibleHarnessVersion(found.version)) {
      return { version: found.version, path: found.path };
    }
  }
  return null;
}).pipe(Effect.withSpan("DeepSeekHarness.findExistingHarness"));

export const findExistingAdapter: Effect.Effect<
  ExistingComponent | null,
  never,
  FileSystem.FileSystem | Path.Path
> = Effect.gen(function* () {
  for (const directory of yield* globalPackageDirectories(ADAPTER_PACKAGE, ADAPTER_PACKAGE)) {
    const found = yield* readAdapter(directory);
    if (found?.complete && found.genuine && isCompatibleAdapterVersion(found.version)) {
      return { version: found.version, path: found.path };
    }
  }
  return null;
}).pipe(Effect.withSpan("DeepSeekHarness.findExistingAdapter"));

const pathError = (detail: string) =>
  new ProviderInstallationError({ operation: "resolve", detail });

const absoluteSetting = Effect.fn("DeepSeekHarness.absoluteSetting")(function* (
  value: string,
  label: string,
) {
  const path = yield* Path.Path;
  const expanded = expandHomePath(value, yield* HostProcess.HomeDirectory);
  return path.isAbsolute(expanded)
    ? expanded
    : yield* pathError(`${label} must be a full path. Correct it in this provider's settings.`);
});

/** The "DeepSeek Harness folder" setting: the package folder, or a folder it is installed in. */
export const readHarnessSetting = Effect.fn("DeepSeekHarness.readHarnessSetting")(function* (
  value: string,
): Effect.fn.Return<
  ExistingComponent,
  ProviderInstallationError,
  FileSystem.FileSystem | Path.Path
> {
  const path = yield* Path.Path;
  const directory = yield* absoluteSetting(value, "The DeepSeek Harness folder");
  const found =
    (yield* readHarness(directory)) ??
    (yield* readHarness(path.join(directory, "node_modules", ...HARNESS_PACKAGE.split("/"))));
  if (!found) {
    return yield* pathError(
      "DeepSeek Harness is not in the folder set for it. Correct the folder in this provider's settings, or clear it.",
    );
  }
  if (!isCompatibleHarnessVersion(found.version)) {
    return yield* pathError(
      `The DeepSeek Harness folder holds version ${found.version}, which does not work here. Install ${HARNESS_VERSION} there, or clear the folder in this provider's settings.`,
    );
  }
  if (!found.complete) {
    return yield* pathError(
      "The DeepSeek Harness folder is missing files. Reinstall Harness there, or clear the folder in this provider's settings.",
    );
  }
  return { version: found.version, path: found.path };
});

/** The "Adapter path" setting: the package folder, its `src/cli.js`, or npm's command beside it. */
export const readAdapterSetting = Effect.fn("DeepSeekHarness.readAdapterSetting")(function* (
  value: string,
): Effect.fn.Return<
  ExistingComponent,
  ProviderInstallationError,
  FileSystem.FileSystem | Path.Path
> {
  const path = yield* Path.Path;
  const target = yield* absoluteSetting(value, "The adapter path");
  let found: Effect.Success<ReturnType<typeof readAdapter>> = null;
  for (const directory of [
    target,
    path.join(target, "node_modules", ADAPTER_PACKAGE),
    path.resolve(target, "..", ".."),
    path.join(path.dirname(target), "node_modules", ADAPTER_PACKAGE),
    path.resolve(target, "..", "..", "lib", "node_modules", ADAPTER_PACKAGE),
  ]) {
    found = yield* readAdapter(directory);
    if (found) break;
  }
  if (!found) {
    return yield* pathError(
      "The adapter path does not point to the deepseek-harness-acp adapter. Correct it in this provider's settings, or clear it.",
    );
  }
  if (!found.genuine) {
    return yield* pathError(
      "The adapter path points to a different project that has the same name, so it was not started. Clear the path in this provider's settings to use the official adapter.",
    );
  }
  if (!isCompatibleAdapterVersion(found.version)) {
    return yield* pathError(
      `The adapter path holds version ${found.version}, but ${ADAPTER_MINIMUM_VERSION} or a later 0.0 release is needed. Update it, or clear the path in this provider's settings.`,
    );
  }
  if (!found.complete) {
    return yield* pathError(
      "The adapter path is missing files. Reinstall the adapter there, or clear the path in this provider's settings.",
    );
  }
  return { version: found.version, path: found.path };
});
