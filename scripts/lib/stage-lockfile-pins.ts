// Staged installs run without the repo lockfile, so its versions are carried over as overrides.
import { fromYaml } from "@t3tools/shared/schemaYaml";
import { satisfiesSemverRange } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const ImporterDependencies = Schema.optional(
  Schema.Record(Schema.String, Schema.Struct({ version: Schema.String })),
);
const SnapshotDependencies = Schema.optional(Schema.Record(Schema.String, Schema.String));
const LockfileDocument = Schema.Struct({
  importers: Schema.Record(
    Schema.String,
    Schema.Struct({
      dependencies: ImporterDependencies,
      optionalDependencies: ImporterDependencies,
    }),
  ),
  snapshots: Schema.Record(
    Schema.String,
    Schema.Struct({
      dependencies: SnapshotDependencies,
      optionalDependencies: SnapshotDependencies,
    }),
  ),
});
const decodeLockfileDocument = Schema.decodeUnknownSync(fromYaml(LockfileDocument));

export class StageLockfilePinError extends Schema.TaggedError<StageLockfilePinError>()(
  "StageLockfilePinError",
  { reason: Schema.String },
) {
  override get message(): string {
    return `Unable to pin the staged install to pnpm-lock.yaml: ${this.reason}`;
  }
}

export class StageDependencyDriftError extends Schema.TaggedError<StageDependencyDriftError>()(
  "StageDependencyDriftError",
  { stageDir: Schema.String, drifted: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `The staged install in ${this.stageDir} differs from pnpm-lock.yaml: ${this.drifted.join(", ")}`;
  }
}

export interface StageLockfilePins {
  readonly overrides: Record<string, string>;
  /** Every locked version of every package in the closure, by real package name. */
  readonly versions: ReadonlyMap<string, ReadonlySet<string>>;
}

interface LockedDependency {
  /** The name the dependent declares, which differs from packageName for npm: aliases. */
  readonly name: string;
  readonly packageName: string;
  readonly version: string;
  readonly snapshotKey: string;
}

interface DependencyEdge {
  readonly parent: LockedDependency | undefined;
  readonly child: LockedDependency;
}

function fail(reason: string): never {
  throw new StageLockfilePinError({ reason });
}

function readLockedDependency(name: string, reference: string): LockedDependency {
  // The peer and patch suffix starts at the first "(".
  const bare = reference.split("(", 1)[0] ?? reference;
  if (bare.includes(":")) {
    return fail(`'${name}' is locked to '${reference}', which a staged install cannot reproduce`);
  }
  const separator = bare.lastIndexOf("@");
  return separator > 0
    ? {
        name,
        packageName: bare.slice(0, separator),
        version: bare.slice(separator + 1),
        snapshotKey: reference,
      }
    : { name, packageName: name, version: bare, snapshotKey: `${name}@${reference}` };
}

function overrideValue(dependency: LockedDependency): string {
  return dependency.name === dependency.packageName
    ? dependency.version
    : `npm:${dependency.packageName}@${dependency.version}`;
}

function parseSelector(selector: string): { readonly name: string; readonly range?: string } {
  const separator = selector.lastIndexOf("@");
  return separator > 0
    ? { name: selector.slice(0, separator), range: selector.slice(separator + 1) }
    : { name: selector };
}

function matchesRange(version: string, range: string): boolean {
  return version === range || satisfiesSemverRange(version, range);
}

/** The root override pnpm would apply to this edge: parent-scoped first, then version-qualified. */
function findRootOverride(
  rootOverrides: ReadonlyArray<readonly [string, string]>,
  { parent, child }: DependencyEdge,
): readonly [string, string] | undefined {
  let winner: readonly [string, string] | undefined;
  let winnerRank = -1;
  for (const entry of rootOverrides) {
    // A ">" after a space, "|" or "@" belongs to a version range, not to a parent selector.
    const parts = entry[0].split(/(?<![ |@])>/);
    const target = parseSelector(parts.at(-1) ?? "");
    const scope = parts.length > 1 ? parseSelector(parts[0] ?? "") : undefined;
    if (target.name !== child.name) continue;
    if (target.range !== undefined && !matchesRange(child.version, target.range)) continue;
    if (scope !== undefined) {
      if (parent === undefined || scope.name !== parent.packageName) continue;
      if (scope.range !== undefined && !matchesRange(parent.version, scope.range)) continue;
    }
    const rank = (scope === undefined ? 0 : 2) + (target.range === undefined ? 0 : 1);
    if (rank > winnerRank) {
      winner = entry;
      winnerRank = rank;
    }
  }
  return winner;
}

/**
 * Overrides pinning the staged dependencies and everything below them to the
 * versions pnpm-lock.yaml records for the given importers.
 */
export function resolveStageLockfilePins(input: {
  readonly lockfile: string;
  readonly importers: ReadonlyArray<string>;
  readonly dependencyNames: ReadonlyArray<string>;
  readonly overrides: Record<string, string>;
}): StageLockfilePins {
  // pnpm writes its own package-manager lock as a separate document ahead of the workspace's.
  const document = input.lockfile
    .split(/^---$/m)
    .filter((source) => source.trim().length > 0)
    .map((source) => decodeLockfileDocument(source))
    .find((candidate) => input.importers.every((importer) => importer in candidate.importers));
  if (document === undefined) {
    return fail(`it has no importers ${input.importers.join(", ")}`);
  }

  const edges: Array<DependencyEdge> = [];
  const pending: Array<LockedDependency> = [];
  const unlisted: Array<string> = [];
  for (const name of input.dependencyNames) {
    const direct = input.importers.flatMap((importer) => {
      const entry = document.importers[importer];
      const reference = (entry?.dependencies?.[name] ?? entry?.optionalDependencies?.[name])
        ?.version;
      return reference === undefined ? [] : [readLockedDependency(name, reference)];
    });
    const [first] = direct;
    if (first === undefined) {
      unlisted.push(name);
      continue;
    }
    if (direct.some((other) => overrideValue(other) !== overrideValue(first))) {
      fail(`${input.importers.join(" and ")} lock different versions of '${name}'`);
    }
    edges.push({ parent: undefined, child: first });
    pending.push(first);
  }

  const visited = new Set<string>();
  for (let parent = pending.pop(); parent !== undefined; parent = pending.pop()) {
    if (visited.has(parent.snapshotKey)) continue;
    visited.add(parent.snapshotKey);
    const snapshot = document.snapshots[parent.snapshotKey];
    if (snapshot === undefined) {
      fail(`it has no snapshot for '${parent.snapshotKey}'`);
    }
    for (const [name, reference] of Object.entries({
      ...snapshot.dependencies,
      ...snapshot.optionalDependencies,
    })) {
      const child = readLockedDependency(name, reference);
      edges.push({ parent, child });
      pending.push(child);
    }
  }

  const rootOverrides = Object.entries(input.overrides);
  const valuesByName = new Map<string, Set<string>>();
  const versions = new Map<string, Set<string>>();
  for (const edge of edges) {
    const { child } = edge;
    const applied = findRootOverride(rootOverrides, edge);
    if (applied !== undefined) {
      const [selector, value] = applied;
      if (value !== overrideValue(child) && !satisfiesSemverRange(child.version, value)) {
        fail(
          `root override '${selector}: ${value}' conflicts with the locked ${child.packageName}@${child.version}`,
        );
      }
    }
    const values = valuesByName.get(child.name) ?? new Set();
    valuesByName.set(child.name, values.add(overrideValue(child)));
    const packageVersions = versions.get(child.packageName) ?? new Set();
    versions.set(child.packageName, packageVersions.add(child.version));
  }

  const pins = new Map<string, string>();
  const addPin = (selector: string, value: string) => {
    if ((pins.get(selector) ?? value) !== value) {
      fail(`'${selector}' is locked to both ${pins.get(selector)} and ${value}`);
    }
    pins.set(selector, value);
  };
  for (const { parent, child } of edges) {
    if (valuesByName.get(child.name)?.size === 1) {
      addPin(child.name, overrideValue(child));
    } else if (parent === undefined) {
      // The staged package.json's own dependency; parent-scoped pins below outrank it.
      addPin(child.name, overrideValue(child));
    } else {
      addPin(`${parent.packageName}@${parent.version}>${child.name}`, overrideValue(child));
    }
  }

  // Platform packages the stage adds itself, such as fff's binaries, hang off another dependency.
  for (const name of unlisted) {
    const values = [...(valuesByName.get(name) ?? [])];
    if (values.length !== 1) {
      fail(
        values.length === 0
          ? `staged dependency '${name}' is not in it`
          : `staged dependency '${name}' has several locked versions`,
      );
    }
  }

  return {
    overrides: Object.fromEntries([...pins].sort(([left], [right]) => left.localeCompare(right))),
    versions,
  };
}

const decodeInstalledManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      version: Schema.optional(Schema.String),
      bundleDependencies: Schema.optional(Schema.Unknown),
      bundledDependencies: Schema.optional(Schema.Unknown),
    }),
  ),
);

/** Fails when any package under the stage's node_modules is not at a locked version. */
export const verifyStageInstallVersions = Effect.fn("desktopArtifact.verifyStageInstallVersions")(
  function* (stageDir: string, pins: StageLockfilePins) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const visited = new Set<string>();
    const drifted = new Set<string>();
    const pending = [path.join(stageDir, "node_modules")];

    for (let modules = pending.pop(); modules !== undefined; modules = pending.pop()) {
      if (!(yield* fs.exists(modules))) continue;
      const packageDirs: Array<string> = [];
      for (const entry of yield* fs.readDirectory(modules)) {
        const entryPath = path.join(modules, entry);
        if (entry === ".pnpm") {
          for (const stored of yield* fs.readDirectory(entryPath)) {
            // pnpm keeps files such as lock.yaml beside the stored packages.
            if ((yield* fs.stat(path.join(entryPath, stored))).type !== "Directory") continue;
            pending.push(
              stored === "node_modules"
                ? path.join(entryPath, stored)
                : path.join(entryPath, stored, "node_modules"),
            );
          }
        } else if (entry.startsWith("@")) {
          for (const scoped of yield* fs.readDirectory(entryPath)) {
            packageDirs.push(path.join(entryPath, scoped));
          }
        } else if (!entry.startsWith(".")) {
          packageDirs.push(entryPath);
        }
      }

      for (const packageDir of packageDirs) {
        const manifestPath = path.join(packageDir, "package.json");
        if (!(yield* fs.exists(manifestPath))) continue;
        // pnpm links one stored package from many places.
        const realDir = yield* fs.realPath(packageDir);
        if (visited.has(realDir)) continue;
        visited.add(realDir);
        const manifest = yield* decodeInstalledManifest(yield* fs.readFileString(manifestPath));
        if (manifest.name !== undefined && manifest.version !== undefined) {
          const locked = pins.versions.get(manifest.name);
          if (!locked?.has(manifest.version)) {
            drifted.add(
              `${manifest.name}@${manifest.version} (lockfile: ${locked ? [...locked].join(" or ") : "not locked"})`,
            );
          }
        }
        // Bundled dependencies ship inside the tarball, so the lockfile has no versions for them.
        if (!manifest.bundleDependencies && !manifest.bundledDependencies) {
          pending.push(path.join(realDir, "node_modules"));
        }
      }
    }

    if (drifted.size > 0) {
      return yield* new StageDependencyDriftError({ stageDir, drifted: [...drifted].sort() });
    }
  },
);
