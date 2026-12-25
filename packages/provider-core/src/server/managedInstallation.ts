// oxlint-disable effecttsgo/node-builtin-import -- Effect cannot read free disk space.
import type { ProviderDriverKind, ProviderInstallState } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import * as NodeFSP from "node:fs/promises";

import { ProviderInstallationError, type ProviderInstallationController } from "./installation.ts";
import {
  describeFailureCause,
  type InstallCommand,
  type InstallCommandResult,
  isLockedFileError,
  runInstallCommand,
  systemEnvironment,
} from "./managedInstallationCommand.ts";
import { withInstallLock } from "./managedInstallationLock.ts";
import { readDownloadProxy, withDownloadProxy } from "./managedInstallationNetwork.ts";
import { installNpmPackages, type NpmInstallation } from "./managedInstallationNpm.ts";
import {
  type ArchiveExtraction,
  downloadVerified,
  extractArchive,
  type VerifiedDownload,
} from "./verifiedDownload.ts";

const UPDATE_CHECK_INTERVAL_MS = 60 * 60_000;
// Only read while holding the install lock, so this only spares another process whose lock was lost.
const STAGING_STALE_AFTER_MS = 60 * 60_000;
const LEASE_HEARTBEAT = "1 minute";
const LEASE_STALE_AFTER_MS = 10 * 60_000;
const RECORD_MAX_BYTES = 64 * 1024;

// Short names: Windows tools still trip over long paths, and npm trees nest deeply.
const ACTIVE_FILE = "active.json";
const RECORD_FILE = ".cq-install.json";
const LEASE_DIRECTORY = ".l";
const STAGING_PREFIX = ".s-";
const REMOVED_PREFIX = ".r-";

const ComponentRecord = Schema.Struct({
  id: Schema.String,
  version: Schema.String,
  fingerprint: Schema.optionalKey(Schema.String),
});
const ActiveComponent = Schema.Struct({
  version: Schema.String,
  /** `<component folder>/<version folder>` below the managed folder. */
  directory: Schema.String.check(Schema.isPattern(/^[\w-][\w.+-]*\/[\w-][\w.+-]*$/u)),
  fingerprint: Schema.optionalKey(Schema.String),
});
type ActiveComponent = typeof ActiveComponent.Type;
const ActiveSet = Schema.Struct({
  schema: Schema.Literal(1),
  components: Schema.Record(Schema.String, ActiveComponent),
  /** Folders an earlier set used. A chat can keep them on disk, but nothing may pick them again. */
  retired: Schema.optionalKey(Schema.Array(Schema.String)),
});
const Lease = Schema.Struct({ pid: Schema.Int, directories: Schema.Array(Schema.String) });

const recordJson = Schema.fromJsonString(ComponentRecord);
const activeJson = Schema.fromJsonString(ActiveSet);
const leaseJson = Schema.fromJsonString(Lease);
const encodeRecord = Schema.encodeEffect(recordJson);
const encodeActive = Schema.encodeEffect(activeJson);
const encodeLease = Schema.encodeEffect(leaseJson);

/** Something usable that codeQomposer did not install and never changes. */
export interface ExistingComponent {
  readonly version: string;
  readonly path: string;
}

export interface ResolvedComponent {
  readonly id: string;
  readonly version: string;
  /** The version folder of a managed component, or the path its `existing` effect returned. */
  readonly path: string;
  readonly source: "managed" | "external";
}

type InstallProgress = {
  readonly phase: "downloading" | "extracting" | "verifying";
  readonly message: string;
  readonly downloadedBytes?: number;
  readonly totalBytes?: number | null;
};

/** What a component's own steps may use. Everything here stops when the user cancels. */
export interface InstallContext<Id extends string> {
  /** Deleted afterwards. Never part of what is installed. */
  readonly temporaryDirectory: string;
  /** Components settled earlier in the same operation, or all of them in `validate`. */
  readonly components: Readonly<Partial<Record<Id, ResolvedComponent>>>;
  /** The minimal environment for a child process: system variables and PATH, no user keys. */
  readonly environment: NodeJS.ProcessEnv;
  /** Downloads into the temporary folder, reports progress and returns the file's path. */
  readonly download: (
    input: Pick<
      VerifiedDownload,
      "url" | "sha256" | "maxBytes" | "bytes" | "timeout" | "idleTimeout"
    > & { readonly fileName: string },
  ) => Effect.Effect<string, ProviderInstallationError>;
  readonly extract: (
    input: Omit<ArchiveExtraction, "displayName">,
  ) => Effect.Effect<void, ProviderInstallationError>;
  readonly runCommand: (
    input: Omit<InstallCommand, "operation" | "env" | "timeoutFailure"> &
      Partial<Pick<InstallCommand, "operation" | "env" | "timeoutFailure">>,
  ) => Effect.Effect<InstallCommandResult, ProviderInstallationError>;
  readonly installNpmPackages: (
    input: Omit<NpmInstallation, "displayName">,
  ) => Effect.Effect<void, ProviderInstallationError>;
  readonly progress: (progress: InstallProgress) => Effect.Effect<void>;
}

export interface ManagedComponent<Id extends string> {
  readonly id: Id;
  /** The folder name below the managed folder. Keep it to a letter or two. Defaults to `id`. */
  readonly directoryName?: string;
  readonly displayName: string;
  readonly version: string;
  /** What this exact build is, such as its SHA-256. A different one replaces the same version. */
  readonly fingerprint?: string;
  /** Whether an installed version may stay when it is not this one. Defaults to any version. */
  readonly isCompatible?: (version: string) => boolean;
  /** Files below the version folder that must exist. Checked on every use, so list only a few. */
  readonly requiredFiles?: ReadonlyArray<string>;
  /** Free space to ask for before downloading. */
  readonly requiredDiskBytes?: number;
  /** A compatible copy to use in place. It always wins, so keep it cheap: every launch asks. */
  readonly existing?: Effect.Effect<ExistingComponent | null>;
  /**
   * `managed` fills `staging`, which becomes the version folder. `external` runs another
   * vendor's installer, after which `existing` must find the result. It is then an existing
   * installation like any other: used in place, never updated and never removed.
   */
  readonly kind?: "managed" | "external";
  readonly install: (
    staging: string,
    context: InstallContext<Id>,
  ) => Effect.Effect<void, ProviderInstallationError, Scope.Scope>;
  /** Checks a finished folder before it is published, and again when the user repairs. */
  readonly verify?: (
    component: ResolvedComponent,
    context: InstallContext<Id>,
  ) => Effect.Effect<void, ProviderInstallationError, Scope.Scope>;
}

export interface ResolvedInstallation<Id extends string> {
  readonly version: string;
  readonly components: Readonly<Record<Id, ResolvedComponent>>;
}

/** Paths one provider instance sets for itself, used instead of a managed or existing copy. */
export type ComponentOverrides<Id extends string> = Readonly<
  Partial<Record<Id, ExistingComponent>>
>;

export interface ManagedInstallationOptions<Id extends string> {
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
  /** This installation's own folder. Nothing outside it is ever changed or removed. */
  readonly directory: string;
  /** Installed in this order. */
  readonly components: ReadonlyArray<ManagedComponent<Id>>;
  /** The component whose version users see, unless `describeVersion` says otherwise. */
  readonly primary: Id;
  /** Why this computer cannot run the provider, or null. */
  readonly unsupported?: string | null;
  /** One text for the whole set. An update is offered only when it differs. */
  readonly describeVersion?: (versions: Readonly<Record<Id, string>>) => string;
  /** The path shown in Settings. */
  readonly executablePath?: (installation: ResolvedInstallation<Id>) => string;
  /** Tries the complete set before it replaces the previous one. Never send a prompt here. */
  readonly validate?: (
    installation: ResolvedInstallation<Id>,
    context: InstallContext<Id>,
  ) => Effect.Effect<void, ProviderInstallationError, Scope.Scope>;
  /** Defaults to 3 minutes: a first start can wait for antivirus to scan every file. */
  readonly validationTimeout?: Duration.Input;
  /** Newer replacements for some components. Runs at most hourly, and failures are quiet. */
  readonly lookupUpdate?: Effect.Effect<
    ReadonlyArray<ManagedComponent<Id>>,
    ProviderInstallationError
  >;
}

export interface ManagedInstallation<Id extends string> extends ProviderInstallationController {
  readonly directory: string;
  /** What would run now, or an error that asks the user to install. */
  readonly resolve: (
    overrides?: ComponentOverrides<Id>,
  ) => Effect.Effect<ResolvedInstallation<Id>, ProviderInstallationError>;
  /** `resolve`, but updates keep these versions on disk until the scope closes. */
  readonly acquire: (
    overrides?: ComponentOverrides<Id>,
  ) => Effect.Effect<ResolvedInstallation<Id>, ProviderInstallationError, Scope.Scope>;
  /** `start`, or `reinstall`, for an instance with its own paths, which are not downloaded. */
  readonly startWith: (
    overrides: ComponentOverrides<Id>,
    options?: { readonly reinstall?: boolean },
  ) => Effect.Effect<ProviderInstallState, ProviderInstallationError>;
  readonly reinstall: NonNullable<ProviderInstallationController["reinstall"]>;
  readonly remove: NonNullable<ProviderInstallationController["remove"]>;
}

const isRunning = (state: ProviderInstallState) =>
  state.phase === "downloading" || state.phase === "extracting" || state.phase === "verifying";

const isNewer = (candidate: string, current: string) =>
  parseSemver(candidate) && parseSemver(current)
    ? compareSemverVersions(candidate, current) > 0
    : candidate !== current;

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "EPERM";
  }
}

const isInstallationError = Schema.is(ProviderInstallationError);

export const makeManagedInstallation = Effect.fn("makeManagedInstallation")(function* <
  const Id extends string,
>(options: ManagedInstallationOptions<Id>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serviceScope = yield* Effect.scope;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const { displayName, components } = options;
  const root = path.resolve(options.directory);
  const parent = path.dirname(root);
  const activePath = path.join(root, ACTIVE_FILE);
  const removedRootPrefix = `${path.basename(root)}${REMOVED_PREFIX}`;
  const gate = yield* Semaphore.make(1);
  const updateCheckGate = yield* Semaphore.make(1);
  const noOverrides = {} as ComponentOverrides<Id>;
  const upstream = new Map<string, ManagedComponent<Id>>();
  /** Version folders that did not work, which are then replaced instead of reused. */
  const broken = new Set<string>();
  /** Failed start checks that new copies of the files did not change. */
  const unhelped = new Set<string>();
  let updateCheckedAt: number | null = null;
  let running: { readonly operationId: string; readonly fiber: Fiber.Fiber<void> } | undefined;
  let startupCleanup: Fiber.Fiber<void> | undefined;
  // Held here too, in case a lease file could not be written.
  const localLeases = new Map<string, number>();

  // Every host service is captured once, so component steps need nothing but a scope.
  const provideHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcess.Environment, environment),
      Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
    );

  const failure = (operation: string, detail: string, cause?: unknown) =>
    new ProviderInstallationError({ operation, detail, ...(cause === undefined ? {} : { cause }) });
  const wrapFailure = (operation: string, detail: string) => (cause: unknown) =>
    isInstallationError(cause)
      ? cause
      : failure(operation, describeFailureCause(cause, displayName, platform) ?? detail, cause);

  // Antivirus scanners and exiting processes keep fresh files open for a moment on Windows.
  const retryLocked = <A, R>(effect: Effect.Effect<A, PlatformError.PlatformError, R>) =>
    platform === "win32"
      ? effect.pipe(
          Effect.retry({
            while: isLockedFileError,
            schedule: Schedule.spaced("250 millis"),
            times: 60,
          }),
        )
      : effect;

  const readJson = Effect.fn("ManagedInstallation.readJson")(
    function* <A>(file: string, schema: Schema.Codec<A, string>) {
      const info = yield* fs.stat(file);
      if (info.type !== "File" || Number(info.size) > RECORD_MAX_BYTES) return null;
      return yield* Schema.decodeEffect(schema)(yield* fs.readFileString(file));
    },
    Effect.orElseSucceed(() => null),
  );

  const readActiveSet = readJson(activePath, activeJson).pipe(
    Effect.map((active) => ({
      components: active?.components ?? {},
      retired: active?.retired ?? [],
    })),
  );
  const readActive = readActiveSet.pipe(Effect.map(({ components: active }) => active));
  const activeOf = (
    active: Readonly<Record<string, ActiveComponent>>,
    component: ManagedComponent<Id>,
  ) => {
    const entry = active[component.id];
    return entry && (component.isCompatible?.(entry.version) ?? true) ? entry : undefined;
  };

  const listDirectory = (directory: string) =>
    fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));

  /** Asks antivirus and disk cleaners' question: is everything we published still there? */
  const isComplete = Effect.fn("ManagedInstallation.isComplete")(function* (
    component: ManagedComponent<Id>,
    directory: string,
    expected: { readonly version: string; readonly fingerprint?: string },
  ) {
    const record = yield* readJson(path.join(directory, RECORD_FILE), recordJson);
    if (
      record?.id !== component.id ||
      record.version !== expected.version ||
      record.fingerprint !== expected.fingerprint
    ) {
      return false;
    }
    for (const file of component.requiredFiles ?? []) {
      const info = yield* fs.stat(path.join(directory, file)).pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== "File" || Number(info.value.size) === 0) {
        return false;
      }
    }
    return true;
  });

  const managedComponent = (component: ManagedComponent<Id>, version: string, directory: string) =>
    ({ id: component.id, version, path: directory, source: "managed" }) satisfies ResolvedComponent;
  const externalComponent = (component: ManagedComponent<Id>, existing: ExistingComponent) =>
    ({ id: component.id, ...existing, source: "external" }) satisfies ResolvedComponent;

  const resolveExternal = Effect.fn("ManagedInstallation.resolveExternal")(function* (
    component: ManagedComponent<Id>,
    overrides: ComponentOverrides<Id>,
  ) {
    const existing = overrides[component.id] ?? (yield* component.existing ?? Effect.succeed(null));
    return existing ? externalComponent(component, existing) : null;
  });

  const resolveComponents = Effect.fn("ManagedInstallation.resolveComponents")(function* (
    overrides: ComponentOverrides<Id>,
  ) {
    const active = yield* readActive;
    const resolved: Partial<Record<Id, ResolvedComponent>> = {};
    const missing: Array<ManagedComponent<Id>> = [];
    for (const component of components) {
      const external = yield* resolveExternal(component, overrides);
      const entry = activeOf(active, component);
      if (external) resolved[component.id] = external;
      else if (entry && (yield* isComplete(component, path.join(root, entry.directory), entry))) {
        resolved[component.id] = managedComponent(
          component,
          entry.version,
          path.join(root, entry.directory),
        );
      } else missing.push(component);
    }
    return { active, resolved, missing };
  });

  const describeVersion = (versions: Readonly<Record<Id, string>>) =>
    options.describeVersion?.(versions) ?? versions[options.primary];
  const toInstallation = (
    resolved: Readonly<Partial<Record<Id, ResolvedComponent>>>,
  ): ResolvedInstallation<Id> => {
    const complete = resolved as Readonly<Record<Id, ResolvedComponent>>;
    const versions = Object.fromEntries(
      components.map(({ id }) => [id, complete[id].version]),
    ) as Record<Id, string>;
    return { version: describeVersion(versions), components: complete };
  };

  /**
   * A new install gets the pinned release. An existing one only moves forward, or is replaced
   * when this codeQomposer pins another build of the same version. Undefined keeps what is there.
   */
  const selectRelease = (
    component: ManagedComponent<Id>,
    entry: ActiveComponent | undefined,
  ): ManagedComponent<Id> | undefined => {
    if (!entry) return component;
    const newer = upstream.get(component.id);
    const candidates = newer ? [component, newer] : [component];
    let selected: ManagedComponent<Id> | undefined;
    for (const candidate of candidates) {
      if (isNewer(candidate.version, selected?.version ?? entry.version)) selected = candidate;
    }
    if (selected) return selected;
    return component.version === entry.version && component.fingerprint !== entry.fingerprint
      ? component
      : undefined;
  };
  /** The release an installed version came from, when it can still be downloaded. */
  const releaseOf = (component: ManagedComponent<Id>, entry: ActiveComponent) =>
    [component, upstream.get(component.id)].find(
      (release) => release?.version === entry.version && release.fingerprint === entry.fingerprint,
    );

  const lookUpReleases = Effect.fn("ManagedInstallation.lookUpReleases")(function* () {
    if (!options.lookupUpdate) return;
    updateCheckedAt = yield* Clock.currentTimeMillis;
    const proxy = yield* provideHost(readDownloadProxy());
    const found = yield* withDownloadProxy(options.lookupUpdate, proxy).pipe(
      Effect.timeout("30 seconds"),
      Effect.orElseSucceed((): ReadonlyArray<ManagedComponent<Id>> => []),
    );
    for (const release of found) {
      const pinned = components.find(({ id }) => id === release.id);
      // A replaced download of the pinned version must not get around its reviewed checksum.
      if (pinned && pinned.version !== release.version) upstream.set(release.id, release);
    }
  });

  /** The state fields that follow from what is on disk and which releases are known. */
  const describeDisk = Effect.fn("ManagedInstallation.describeDisk")(function* () {
    const { active, resolved, missing } = yield* resolveComponents(noOverrides);
    const offered = Object.fromEntries(
      components.map((component) => {
        const current = resolved[component.id];
        const version =
          current?.source === "external"
            ? current.version
            : (selectRelease(component, activeOf(active, component))?.version ??
              current?.version ??
              component.version);
        return [component.id, version];
      }),
    ) as Record<Id, string>;
    const entries = yield* listDirectory(root);
    const installation = missing.length === 0 ? toInstallation(resolved) : null;
    const isManaged = Object.values<ResolvedComponent | undefined>(resolved).some(
      (component) => component?.source === "managed",
    );
    return {
      version: options.unsupported ? null : describeVersion(offered),
      installedVersion: installation?.version ?? null,
      executablePath: installation ? (options.executablePath?.(installation) ?? null) : null,
      source: installation ? (isManaged ? "managed" : "local") : null,
      canRemove: entries.some((entry) => !entry.startsWith(".")),
    } satisfies Partial<ProviderInstallState>;
  });

  const state = yield* SubscriptionRef.make<ProviderInstallState>({
    driver: options.driver,
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    message: null,
    ...(yield* describeDisk()),
  });

  /** Picks up what another process, the user or an update check changed. */
  const syncState = describeDisk().pipe(
    Effect.flatMap((disk) =>
      SubscriptionRef.updateSome(state, (current) =>
        isRunning(current) ||
        Object.entries(disk).every(
          ([key, value]) => current[key as keyof ProviderInstallState] === value,
        )
          ? Option.none()
          : Option.some({ ...current, ...disk }),
      ),
    ),
  );

  const lockTexts = {
    lostDetail: `codeQomposer paused for too long while changing ${displayName}. Nothing was replaced. Try again.`,
    unavailableDetail: `codeQomposer cannot write to its tools folder, so ${displayName} was not changed. Check the folder's permissions, then try again.`,
    busyDetail: `Another codeQomposer window is installing ${displayName}. Wait for it to finish, then try again.`,
  };
  /** Held for a whole install, removal or cleanup. */
  const withInstallationLock = <A, E, R>(
    operation: string,
    wait: "fail" | "briefly" | "patiently",
    use: (ensureHeld: Effect.Effect<void, ProviderInstallationError>) => Effect.Effect<A, E, R>,
    onWaiting?: Effect.Effect<void>,
  ) =>
    fs.makeDirectory(parent, { recursive: true }).pipe(
      Effect.mapError(wrapFailure(operation, lockTexts.unavailableDetail)),
      Effect.andThen(
        withInstallLock(
          {
            ...lockTexts,
            lockDirectory: `${root}.install.lock`,
            operation,
            wait,
            ...(onWaiting ? { onWaiting } : {}),
          },
          use,
        ),
      ),
    );
  /** Held for the moments when the active set changes or a session takes a lease on it. */
  const withActiveLock = <A, E, R>(
    operation: string,
    use: (ensureHeld: Effect.Effect<void, ProviderInstallationError>) => Effect.Effect<A, E, R>,
  ) =>
    withInstallLock(
      { ...lockTexts, lockDirectory: `${root}.active.lock`, operation, wait: "briefly" },
      use,
    );

  const leaseDirectory = path.join(root, LEASE_DIRECTORY);
  /** Version folders that a session of any server process is using. Call under the active lock. */
  const leasedDirectories = Effect.fn("ManagedInstallation.leasedDirectories")(function* () {
    const leased = new Set(localLeases.keys());
    const now = yield* Clock.currentTimeMillis;
    for (const name of yield* listDirectory(leaseDirectory)) {
      const file = path.join(leaseDirectory, name);
      const lease = yield* readJson(file, leaseJson);
      const info = yield* fs.stat(file).pipe(Effect.option);
      const touchedAt = Option.isSome(info)
        ? Option.getOrUndefined(info.value.mtime)?.getTime()
        : undefined;
      // Both, since a crashed server's process id can be reused.
      if (
        lease &&
        touchedAt !== undefined &&
        now - touchedAt < LEASE_STALE_AFTER_MS &&
        isProcessAlive(lease.pid)
      ) {
        for (const directory of lease.directories) leased.add(directory);
      } else yield* fs.remove(file, { force: true }).pipe(Effect.ignore);
    }
    return leased;
  });

  const takeLease = Effect.fn("ManagedInstallation.takeLease")(function* (
    installation: ResolvedInstallation<Id>,
  ) {
    const directories = Object.values<ResolvedComponent>(installation.components)
      .filter((component) => component.source === "managed")
      .map((component) => path.relative(root, component.path).split(path.sep).join("/"));
    for (const directory of directories) {
      localLeases.set(directory, (localLeases.get(directory) ?? 0) + 1);
    }
    const file = path.join(leaseDirectory, `${process.pid}-${yield* random.uuidV4()}.json`);
    // Another server could then remove these files early, which is no reason to refuse a session.
    yield* fs.makeDirectory(leaseDirectory, { recursive: true }).pipe(
      Effect.andThen(encodeLease({ pid: process.pid, directories })),
      Effect.flatMap((contents) => fs.writeFileString(file, contents, { mode: 0o600 })),
      Effect.ignore({ log: true }),
    );
    return { file, directories };
  });
  const releaseLease = (lease: {
    readonly file: string;
    readonly directories: ReadonlyArray<string>;
  }) =>
    Effect.suspend(() => {
      for (const directory of lease.directories) {
        const remaining = (localLeases.get(directory) ?? 1) - 1;
        if (remaining > 0) localLeases.set(directory, remaining);
        else localLeases.delete(directory);
      }
      return fs.remove(lease.file, { force: true }).pipe(Effect.ignore);
    });

  const resolve = Effect.fn("ManagedInstallation.resolve")(function* (
    overrides: ComponentOverrides<Id> = noOverrides,
  ) {
    const { active, resolved, missing } = yield* resolveComponents(overrides);
    if (missing.length === 0) return toInstallation(resolved);
    const wasInstalled = missing.some(({ id }) => active[id] !== undefined);
    return yield* failure(
      "resolve",
      wasInstalled
        ? `${displayName} is incomplete or out of date. Update or reinstall it in Settings > Providers to continue.`
        : `${displayName} is not installed. Install it in Settings > Providers to continue.`,
    );
  });

  const acquire = Effect.fn("ManagedInstallation.acquire")(function* (
    overrides: ComponentOverrides<Id> = noOverrides,
  ) {
    const usesManaged = (installation: ResolvedInstallation<Id>) =>
      Object.values<ResolvedComponent>(installation.components).some(
        (component) => component.source === "managed",
      );
    const first = yield* resolve(overrides);
    if (!usesManaged(first)) return first;
    const { installation, lease } = yield* Effect.acquireRelease(
      withActiveLock("resolve", () =>
        Effect.gen(function* () {
          const current = yield* resolve(overrides);
          return { installation: current, lease: yield* takeLease(current) };
        }),
      ),
      ({ lease: held }) => releaseLease(held),
    );
    yield* Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => fs.utimes(lease.file, now / 1000, now / 1000)),
      Effect.ignore,
      Effect.delay(LEASE_HEARTBEAT),
      Effect.forever,
      Effect.forkScoped,
    );
    return installation;
  });

  const removeTree = (directory: string) =>
    retryLocked(fs.remove(directory, { recursive: true, force: true })).pipe(
      Effect.ignore({ log: true }),
    );
  /** Moves a folder aside so its name is free at once, and returns what is left to delete. */
  const detach = Effect.fn("ManagedInstallation.detach")(function* (directory: string) {
    const detached = path.join(root, `${REMOVED_PREFIX}${(yield* random.uuidV4()).slice(0, 8)}`);
    yield* fs.rename(directory, detached);
    return detached;
  });
  /** Deletes in the background. A cleanup finishes what a restart interrupts. */
  const discard = (directory: string) =>
    retryLocked(detach(directory)).pipe(
      Effect.flatMap((detached) => Effect.forkIn(removeTree(detached), serviceScope)),
      Effect.ignore({ log: true }),
    );

  /** Detaches versions nobody uses. Call under both locks, then delete what it returns. */
  const detachUnused = Effect.fn("ManagedInstallation.detachUnused")(function* () {
    const active = yield* readActive;
    const keep = yield* leasedDirectories();
    for (const entry of Object.values(active)) keep.add(entry.directory);
    const detached: Array<string> = [];
    for (const component of components) {
      const name = component.directoryName ?? component.id;
      for (const version of yield* listDirectory(path.join(root, name))) {
        if (keep.has(`${name}/${version}`)) continue;
        // Windows refuses to move a folder with a running program. A later cleanup gets it.
        yield* detach(path.join(root, name, version)).pipe(
          Effect.map((target) => detached.push(target)),
          Effect.ignore,
        );
      }
    }
    return detached;
  });

  /** Deletes what a crash left behind. Call under the installation lock. */
  const removeLeftovers = Effect.fn("ManagedInstallation.removeLeftovers")(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const name of yield* listDirectory(root)) {
      const target = path.join(root, name);
      if (name.startsWith(STAGING_PREFIX)) {
        const info = yield* fs.stat(target).pipe(Effect.option);
        const modifiedAt = Option.isSome(info)
          ? Option.getOrUndefined(info.value.mtime)?.getTime()
          : undefined;
        if (modifiedAt === undefined || now - modifiedAt < STAGING_STALE_AFTER_MS) continue;
      } else if (!name.startsWith(REMOVED_PREFIX)) continue;
      yield* fs.remove(target, { recursive: true, force: true }).pipe(Effect.ignore);
    }
    for (const name of yield* listDirectory(parent)) {
      if (!name.startsWith(removedRootPrefix)) continue;
      yield* fs
        .remove(path.join(parent, name), { recursive: true, force: true })
        .pipe(Effect.ignore);
    }
  });

  const requireDiskSpace = Effect.fn("ManagedInstallation.requireDiskSpace")(function* (
    component: ManagedComponent<Id>,
  ) {
    const required = component.requiredDiskBytes;
    if (required === undefined) return;
    const available = yield* Effect.tryPromise({
      try: () => NodeFSP.statfs(parent),
      catch: (cause) => failure("install", "Could not read the free disk space.", cause),
    }).pipe(
      Effect.map((volume) => volume.bavail * volume.bsize),
      Effect.orElseSucceed(() => Number.POSITIVE_INFINITY),
    );
    if (available >= required) return;
    return yield* failure(
      "install",
      `${component.displayName} needs about ${formatBytes(required)} of free disk space, but only ${formatBytes(available)} is available. Free some space, then try again.`,
    );
  });

  const install = Effect.fn("ManagedInstallation.install")(
    function* (operationId: string, overrides: ComponentOverrides<Id>, reinstall: boolean) {
      // Read before waiting for the lock: what another process installs meanwhile is fresh.
      const replaced = reinstall ? yield* readActive : {};
      const update = (change: Partial<ProviderInstallState>) =>
        SubscriptionRef.update(state, (current) =>
          current.operationId === operationId && isRunning(current)
            ? { ...current, ...change }
            : current,
        );
      const resolved: Partial<Record<Id, ResolvedComponent>> = {};
      const published: Array<string> = [];
      const retired = new Set<string>();
      /** What to install again if a part that was already there turns out to be broken. */
      const reusedFrom: Partial<Record<Id, ManagedComponent<Id>>> = {};
      const progress = (input: InstallProgress) =>
        update({
          phase: input.phase,
          message: input.message,
          downloadedBytes: input.downloadedBytes ?? 0,
          totalBytes: input.totalBytes ?? null,
        });
      const childEnvironment = systemEnvironment(environment, platform);
      const makeContext = (name: string, temporaryDirectory: string): InstallContext<Id> => ({
        temporaryDirectory,
        components: { ...resolved },
        environment: childEnvironment,
        progress,
        download: ({ fileName, ...input }) => {
          const destination = path.join(temporaryDirectory, fileName);
          const onProgress = (downloadedBytes: number) =>
            progress({
              phase: "downloading",
              message: `Downloading ${name}.`,
              downloadedBytes,
              totalBytes: input.bytes ?? null,
            });
          return onProgress(0).pipe(
            Effect.andThen(
              downloadVerified({ ...input, displayName: name, destination, onProgress }),
            ),
            Effect.as(destination),
            provideHost,
          );
        },
        extract: (input) =>
          progress({ phase: "extracting", message: `Unpacking ${name}.` }).pipe(
            Effect.andThen(extractArchive({ ...input, displayName: name })),
            provideHost,
          ),
        runCommand: (input) =>
          runInstallCommand({
            operation: "install",
            env: childEnvironment,
            timeoutFailure: `${name} took too long to respond. Try again.`,
            ...input,
          }).pipe(provideHost),
        installNpmPackages: (input) =>
          installNpmPackages({
            ...input,
            displayName: name,
            workDirectory: path.join(temporaryDirectory, "npm"),
            onProgress: (packages, total) =>
              total !== null && packages >= total
                ? progress({ phase: "extracting", message: `Unpacking ${name}.` })
                : progress({
                    phase: "downloading",
                    message:
                      total === null
                        ? `Downloading ${name}: ${packages} packages so far.`
                        : `Downloading ${name}: ${packages} of ${total} packages.`,
                  }),
          }).pipe(provideHost),
      });
      const makeStaging = Effect.acquireRelease(
        fs
          .makeDirectory(root, { recursive: true })
          .pipe(Effect.andThen(fs.makeTempDirectory({ directory: root, prefix: STAGING_PREFIX }))),
        removeTree,
      );
      const withTemporaryContext = <A>(
        name: string,
        use: (
          context: InstallContext<Id>,
        ) => Effect.Effect<A, ProviderInstallationError, Scope.Scope>,
      ) =>
        fs.makeTempDirectoryScoped({ prefix: "cq-install-" }).pipe(
          Effect.flatMap((directory) => use(makeContext(name, directory))),
          Effect.scoped,
        );

      const verifyPublished = Effect.fn("ManagedInstallation.verifyPublished")(function* (
        component: ManagedComponent<Id>,
        directory: string,
        expected: { readonly version: string; readonly fingerprint?: string },
      ) {
        if (!(yield* isComplete(component, directory, expected))) return null;
        yield* progress({ phase: "verifying", message: `Checking ${component.displayName}.` });
        const candidate = managedComponent(component, expected.version, directory);
        return yield* withTemporaryContext(
          component.displayName,
          (context) => component.verify?.(candidate, context) ?? Effect.void,
        ).pipe(
          Effect.as(candidate),
          // Damaged on disk, so the caller installs it again.
          Effect.catchTags({ ProviderInstallationError: () => Effect.succeed(null) }),
        );
      });

      /** An earlier attempt may have finished this component before another one failed. */
      const findPublished = Effect.fn("ManagedInstallation.findPublished")(function* (
        component: ManagedComponent<Id>,
        skip: string | undefined,
      ) {
        const name = component.directoryName ?? component.id;
        for (const version of yield* listDirectory(path.join(root, name))) {
          const directory = `${name}/${version}`;
          if (directory === skip || broken.has(directory) || retired.has(directory)) continue;
          const found = yield* verifyPublished(
            component,
            path.join(root, name, version),
            component,
          );
          if (found) return found;
        }
        return null;
      });

      const stageAndPublish = Effect.fn("ManagedInstallation.stageAndPublish")(function* (
        component: ManagedComponent<Id>,
      ) {
        yield* requireDiskSpace(component);
        const staging = yield* makeStaging;
        const payload = path.join(staging, "p");
        const temporary = path.join(staging, "t");
        yield* fs.makeDirectory(payload);
        yield* fs.makeDirectory(temporary);
        const context = makeContext(component.displayName, temporary);
        yield* progress({
          phase: "downloading",
          message: `Getting ${component.displayName} ready.`,
        });
        yield* component.install(payload, context).pipe(Effect.scoped);
        if (component.kind === "external") {
          const installed = yield* component.existing ?? Effect.succeed(null);
          if (installed) return externalComponent(component, installed);
          return yield* failure(
            "install",
            `The ${component.displayName} installer finished, but codeQomposer cannot find ${component.displayName}. Open ${component.displayName} once, then try again.`,
          );
        }
        yield* fs.writeFileString(
          path.join(payload, RECORD_FILE),
          yield* encodeRecord({
            id: component.id,
            version: component.version,
            ...(component.fingerprint === undefined ? {} : { fingerprint: component.fingerprint }),
          }),
          { flag: "wx", mode: 0o600 },
        );
        yield* progress({ phase: "verifying", message: `Checking ${component.displayName}.` });
        if (!(yield* isComplete(component, payload, component))) {
          return yield* failure(
            "verify",
            `The downloaded ${component.displayName} is missing files. Antivirus may have removed them. Check its quarantine, then try again.`,
          );
        }
        yield* (
          component.verify?.(managedComponent(component, component.version, payload), context) ??
          Effect.void
        ).pipe(Effect.scoped);
        const family = path.join(root, component.directoryName ?? component.id);
        yield* fs.makeDirectory(family, { recursive: true });
        // A folder in use is never changed: a repaired or rebuilt version gets its own name.
        let name = component.version;
        for (
          let copy = 2;
          retired.has(`${path.basename(family)}/${name}`) ||
          (yield* fs.exists(path.join(family, name)));
          copy++
        ) {
          name = `${component.version}_${copy}`;
        }
        const destination = path.join(family, name);
        yield* retryLocked(fs.rename(payload, destination));
        published.push(destination);
        broken.delete(`${path.basename(family)}/${name}`);
        return managedComponent(component, component.version, destination);
      }, Effect.scoped);

      const installComponent = Effect.fn("ManagedInstallation.installComponent")(function* (
        component: ManagedComponent<Id>,
        entry: ActiveComponent | undefined,
      ) {
        const external = yield* resolveExternal(component, overrides);
        if (external) return external;
        if (entry && !selectRelease(component, entry)) {
          const usable = broken.has(entry.directory)
            ? null
            : yield* verifyPublished(component, path.join(root, entry.directory), entry);
          const isReplaced = replaced[component.id]?.directory === entry.directory;
          // After a restart only the pinned releases are known, and this one may be newer.
          if ((!usable || isReplaced) && !releaseOf(component, entry)) yield* lookUpReleases();
          const canReplace =
            selectRelease(component, entry) !== undefined ||
            releaseOf(component, entry) !== undefined;
          if (usable && !(isReplaced && canReplace)) {
            reusedFrom[component.id] = releaseOf(component, entry) ?? component;
            return usable;
          }
        }
        const target =
          selectRelease(component, entry) ?? (entry && releaseOf(component, entry)) ?? component;
        if (target.kind !== "external") {
          const found = yield* findPublished(target, entry?.directory);
          if (found) {
            reusedFrom[component.id] = target;
            return found;
          }
        }
        return yield* stageAndPublish(target);
      });

      /** Tries a set. A slow computer proves nothing about the files, so that is an answer too. */
      const check = Effect.fn("ManagedInstallation.check")(function* (
        installation: ResolvedInstallation<Id>,
      ) {
        const validate = options.validate;
        if (!validate) return "works" as const;
        yield* progress({ phase: "verifying", message: `Checking ${displayName}.` });
        return yield* withTemporaryContext(displayName, (context) =>
          validate(installation, context),
        ).pipe(
          Effect.as("works" as const),
          Effect.timeoutOrElse({
            duration: options.validationTimeout ?? "3 minutes",
            orElse: () => Effect.succeed("timed out" as const),
          }),
        );
      });
      const discardPublished = Effect.suspend(() =>
        Effect.forEach(published, discard, { discard: true }),
      );

      /** Whether the set that is in use works, so that only a new part can be at fault. */
      const previousWorks = Effect.fn("ManagedInstallation.previousWorks")(function* () {
        if (published.length === 0) return false;
        const previous = yield* resolveComponents(overrides);
        if (previous.missing.length > 0) return false;
        return yield* check(toInstallation(previous.resolved)).pipe(
          Effect.map((answer) => answer === "works"),
          Effect.orElseSucceed(() => false),
        );
      });

      const notTheFiles = (error: ProviderInstallationError) =>
        failure(
          error.operation,
          `${error.detail} Downloading the files again did not help, so something else on this computer is probably stopping it, such as a security policy or antivirus. To download them once more anyway, remove ${displayName} in Settings > Providers first.`,
          error,
        );

      /**
       * The quick checks see only a few files, so a part that was already there can be damaged. It
       * is installed again, once: when new files fail the same way, the files are not the cause.
       */
      const repairSet = Effect.fn("ManagedInstallation.repairSet")(function* (
        error: ProviderInstallationError,
      ) {
        const reused = components.filter(({ id }) => reusedFrom[id] !== undefined);
        // New files that the user asked for, or that a working set beats: the next attempt gets others.
        if ((reinstall && reused.length === 0) || (yield* previousWorks())) {
          yield* discardPublished;
          return yield* error;
        }
        if (reused.length === 0) return yield* error;
        const symptom = [
          error.detail,
          // An instance's own copy can be what fails, which says nothing about the other sets.
          ...components.flatMap(({ id }) =>
            resolved[id]?.source === "external" ? [resolved[id].path] : [],
          ),
        ].join("\n");
        if (!reinstall && unhelped.has(symptom)) return yield* notTheFiles(error);
        const suspects = reused.flatMap(({ id }) => {
          const directory = resolved[id]?.path;
          return directory ? [path.relative(root, directory).split(path.sep).join("/")] : [];
        });
        for (const directory of suspects) broken.add(directory);
        const alreadyPublished = reinstall ? 0 : published.length;
        for (const { id } of reused) {
          const release = reusedFrom[id];
          if (release) resolved[id] = yield* stageAndPublish(release);
        }
        return yield* check(toInstallation(resolved)).pipe(
          Effect.catchTags({
            ProviderInstallationError: Effect.fnUntraced(function* (again) {
              // Another problem than before, so the new copies are the better ones to go on with.
              if (again.detail !== error.detail) {
                const inUse = yield* leasedDirectories();
                for (const entry of Object.values(yield* readActive)) inUse.add(entry.directory);
                yield* Effect.forEach(
                  suspects.filter((directory) => !inUse.has(directory)),
                  (directory) => discard(path.join(root, directory)),
                  { discard: true },
                );
                return yield* again;
              }
              unhelped.add(symptom);
              for (const directory of suspects) broken.delete(directory);
              yield* Effect.forEach(published.slice(alreadyPublished), discard, { discard: true });
              return yield* notTheFiles(again);
            }),
          }),
        );
      });

      /** Proves that the set starts. */
      const settleSet = Effect.fn("ManagedInstallation.settleSet")(function* () {
        const answer = yield* check(toInstallation(resolved)).pipe(
          Effect.catchTags({ ProviderInstallationError: repairSet }),
        );
        if (answer === "works") {
          unhelped.clear();
          return toInstallation(resolved);
        }
        return yield* failure(
          "verify",
          `${displayName} did not start in time, so the previous version stays in use. Antivirus may still be checking the new files. Wait a minute, then try again.`,
        );
      });

      const activate = Effect.fn("ManagedInstallation.activate")(function* (
        installation: ResolvedInstallation<Id>,
        ensureHeld: Effect.Effect<void, ProviderInstallationError>,
      ) {
        const previous = yield* readActiveSet;
        const next: Record<string, ActiveComponent> = { ...previous.components };
        let changed = false;
        for (const component of components) {
          const current = installation.components[component.id];
          if (current.source === "external") continue;
          const record = yield* readJson(path.join(current.path, RECORD_FILE), recordJson);
          next[component.id] = {
            version: current.version,
            directory: path.relative(root, current.path).split(path.sep).join("/"),
            ...(record?.fingerprint === undefined ? {} : { fingerprint: record.fingerprint }),
          };
          changed = true;
        }
        if (!changed) return [];
        const inUse = new Set(Object.values(next).map(({ directory }) => directory));
        const left = new Set([
          ...previous.retired,
          ...Object.values(previous.components).map(({ directory }) => directory),
        ]);
        const stillThere = yield* Effect.filter([...left], (directory) =>
          inUse.has(directory)
            ? Effect.succeed(false)
            : fs.exists(path.join(root, directory)).pipe(Effect.orElseSucceed(() => true)),
        );
        const pointer = path.join(root, `${STAGING_PREFIX}${yield* random.uuidV4()}`);
        yield* fs.writeFileString(
          pointer,
          yield* encodeActive({ schema: 1, components: next, retired: stillThere }),
          {
            flag: "wx",
            mode: 0o600,
          },
        );
        yield* ensureHeld;
        yield* retryLocked(fs.rename(pointer, activePath)).pipe(
          Effect.onError(() => fs.remove(pointer, { force: true }).pipe(Effect.ignore)),
        );
        return yield* detachUnused();
      });

      yield* withInstallationLock(
        "install",
        "patiently",
        Effect.fnUntraced(function* (ensureHeld) {
          yield* removeLeftovers();
          const { components: active, retired: folders } = yield* readActiveSet;
          for (const directory of folders) retired.add(directory);
          for (const component of components) {
            resolved[component.id] = yield* installComponent(
              component,
              activeOf(active, component),
            );
          }
          const installation = yield* settleSet();
          // Once the new set is active, a late cancel must not report the previous one.
          const unused = yield* withActiveLock("activate", (ensureActiveHeld) =>
            activate(installation, Effect.andThen(ensureHeld, ensureActiveHeld)),
          ).pipe(
            Effect.tap(() =>
              describeDisk().pipe(
                Effect.flatMap((disk) =>
                  update({
                    ...disk,
                    phase: "succeeded",
                    message: null,
                    downloadedBytes: 0,
                    totalBytes: null,
                  }),
                ),
              ),
            ),
            Effect.uninterruptible,
          );
          yield* Effect.forEach(unused, removeTree, { discard: true });
        }),
        progress({
          phase: "verifying",
          message: `Another codeQomposer window is installing ${displayName}. Waiting for it to finish.`,
        }),
      );
    },
    Effect.mapError(
      wrapFailure(
        "install",
        `Could not install ${displayName}. Check disk space and folder access, then try again.`,
      ),
    ),
  );

  const startWith: ManagedInstallation<Id>["startWith"] = (overrides, { reinstall = false } = {}) =>
    gate.withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (isRunning(current)) return current;
        if (options.unsupported) return yield* failure("start", options.unsupported);
        const operationId = yield* random.uuidV4();
        const next: ProviderInstallState = {
          ...current,
          operationId,
          phase: "verifying",
          downloadedBytes: 0,
          totalBytes: null,
          message: `Checking what ${displayName} needs.`,
        };
        yield* SubscriptionRef.set(state, next);
        // A finished operation may still hold the lock while it deletes its temporary files.
        const previous = running?.fiber ?? startupCleanup;
        const work = (previous ? Fiber.await(previous) : Effect.void).pipe(
          Effect.andThen(install(operationId, overrides, reinstall)),
          Effect.onError((cause) =>
            Effect.gen(function* () {
              const cancelled = Cause.hasInterruptsOnly(cause);
              const error = Cause.findErrorOption(cause);
              if (!cancelled) {
                yield* Effect.logWarning(`Could not install ${displayName}`, cause);
              }
              const disk = yield* describeDisk();
              yield* SubscriptionRef.update(state, (value) =>
                value.operationId !== operationId || !isRunning(value)
                  ? value
                  : {
                      ...value,
                      ...disk,
                      phase: cancelled ? ("cancelled" as const) : ("failed" as const),
                      downloadedBytes: 0,
                      totalBytes: null,
                      message: cancelled
                        ? value.installedVersion === null
                          ? "Installation cancelled."
                          : "Installation cancelled. The previous version is unchanged."
                        : Option.isSome(error)
                          ? error.value.detail
                          : `Could not finish installing ${displayName}. Check disk space and folder access, then try again.`,
                    },
              );
            }),
          ),
          Effect.ignoreCause,
          Effect.ensuring(
            Effect.sync(() => {
              if (running?.operationId === operationId) running = undefined;
            }),
          ),
        );
        const fiber = yield* Effect.forkIn(Effect.interruptible(work), serviceScope);
        running = { operationId, fiber };
        return next;
      }).pipe(Effect.uninterruptible),
    );

  const cancel = Effect.fn("ManagedInstallation.cancel")(function* (operationId: string) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (current.operationId !== operationId) {
          return yield* failure(
            "cancel",
            "This installation is no longer current. Refresh its status before cancelling.",
          );
        }
        if (running?.operationId === operationId && isRunning(current)) {
          yield* Fiber.interrupt(running.fiber);
        }
        return yield* SubscriptionRef.get(state);
      }),
    );
  });

  const checkForUpdate = updateCheckGate
    .withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        // A first install uses the pinned releases, so there is nothing to look up before it.
        if (Object.keys(yield* readActive).length > 0) {
          const now = yield* Clock.currentTimeMillis;
          if (updateCheckedAt === null || now - updateCheckedAt >= UPDATE_CHECK_INTERVAL_MS) {
            yield* lookUpReleases();
          }
        }
        yield* syncState;
      }),
    )
    .pipe(Effect.asVoid);

  const remove = Effect.fn("ManagedInstallation.remove")(
    function* (protectedPaths: ReadonlyArray<string> = []) {
      const isInsideRoot = Effect.fnUntraced(function* (candidate: string) {
        const realRoot = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => root));
        const real = yield* fs
          .realPath(candidate)
          .pipe(Effect.orElseSucceed(() => path.resolve(candidate)));
        const relative = path.relative(realRoot, real);
        return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
      });
      const removeRoot = Effect.fnUntraced(function* (
        ensureHeld: Effect.Effect<void, ProviderInstallationError>,
      ) {
        if (!(yield* fs.exists(root))) return null;
        if ((yield* leasedDirectories()).size > 0) {
          return yield* failure(
            "remove",
            `${displayName} is in use. Stop its chats and sign-in, then remove it again.`,
          );
        }
        yield* ensureHeld;
        const detached = path.join(
          parent,
          `${removedRootPrefix}${(yield* random.uuidV4()).slice(0, 8)}`,
        );
        yield* fs.rename(root, detached);
        return detached;
      });
      yield* gate.withPermit(
        Effect.gen(function* () {
          if (isRunning(yield* SubscriptionRef.get(state))) {
            return yield* failure(
              "remove",
              `${displayName} is being installed. Cancel that first, then remove it.`,
            );
          }
          for (const candidate of protectedPaths) {
            if (yield* isInsideRoot(candidate)) {
              return yield* failure(
                "remove",
                `A provider instance uses a custom path inside the ${displayName} folder. Clear that path, then remove it again.`,
              );
            }
          }
          const previous = running?.fiber ?? startupCleanup;
          if (previous) yield* Fiber.await(previous);
          yield* withInstallationLock("remove", "briefly", (ensureHeld) =>
            withActiveLock("remove", (ensureActiveHeld) =>
              removeRoot(Effect.andThen(ensureHeld, ensureActiveHeld)),
            ).pipe(Effect.flatMap((detached) => (detached ? removeTree(detached) : Effect.void))),
          );
          upstream.clear();
          broken.clear();
          unhelped.clear();
          updateCheckedAt = null;
          const disk = yield* describeDisk();
          yield* SubscriptionRef.update(state, (current) => ({
            ...current,
            ...disk,
            operationId: null,
            phase: "idle" as const,
            downloadedBytes: 0,
            totalBytes: null,
            message: null,
          }));
        }).pipe(Effect.uninterruptible),
      );
    },
    Effect.mapError(
      wrapFailure(
        "remove",
        `Could not remove ${displayName}. Close programs that use it, then try again.`,
      ),
    ),
  );

  // Skipped while another process installs: it cleans up when it finishes.
  if (
    (yield* listDirectory(parent)).some(
      (name) => name === path.basename(root) || name.startsWith(removedRootPrefix),
    )
  ) {
    startupCleanup = yield* withInstallationLock(
      "cleanup",
      "fail",
      Effect.fnUntraced(function* () {
        yield* removeLeftovers();
        // Without an active set these are the finished parts of a first install, which resumes.
        if (Object.keys(yield* readActive).length === 0) return;
        const detached = yield* withActiveLock("cleanup", () => detachUnused());
        yield* Effect.forEach(detached, removeTree, { discard: true });
      }),
    ).pipe(Effect.ignore, Effect.forkIn(serviceScope));
  }

  const installation: ManagedInstallation<Id> = {
    directory: root,
    state: SubscriptionRef.get(state),
    // A watcher first sees what another process or the user changed.
    changes: Stream.unwrap(syncState.pipe(Effect.as(SubscriptionRef.changes(state)))),
    start: startWith(noOverrides),
    reinstall: startWith(noOverrides, { reinstall: true }),
    startWith,
    cancel,
    checkForUpdate,
    remove,
    resolve,
    acquire,
  };
  return installation;
});
