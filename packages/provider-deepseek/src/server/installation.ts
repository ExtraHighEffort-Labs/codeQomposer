// oxlint-disable effecttsgo/node-builtin-import -- npm lockfiles name a file by its SHA-512, computed once here.
import type { AuthStatusResponse } from "effect-acp/compat";
import {
  ProviderInstallationError,
  type ProviderInstallationController,
} from "@t3tools/provider-core/server/installation";
import { loadProviderModule } from "@t3tools/provider-core/server/lazyAdapter";
import {
  type ComponentOverrides,
  type InstallContext,
  makeManagedInstallation,
  type ManagedComponent,
  type ManagedInstallation,
} from "@t3tools/provider-core/server/managedInstallation";
import { newestGitHubRelease } from "@t3tools/provider-core/server/managedInstallationRelease";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import * as NodeCrypto from "node:crypto";

import type { DeepSeekHarnessSettings } from "../settings.ts";
import { DEEPSEEK_HARNESS_NAME, DEEPSEEK_HARNESS_PROVIDER } from "./constants.ts";
import {
  adapterEntry,
  type DeepSeekComponentId,
  type DeepSeekInstallation,
  harnessEnvironment,
  harnessSpawn,
  nodeExecutable,
} from "./environment.ts";
import {
  findExistingAdapter,
  findExistingHarness,
  isCompatibleAdapterVersion,
  isCompatibleHarnessVersion,
  readAdapterSetting,
  readHarnessSetting,
} from "./existing.ts";
import {
  ADAPTER_PACKAGE,
  ADAPTER_REPOSITORY,
  type AdapterRelease,
  adapterTarballName,
  HARNESS_PACKAGE,
  HARNESS_VERSION,
  NODE_VERSION,
  nodeAssetFor,
  nodeAssetUrl,
  PINNED_ADAPTER,
} from "./release.ts";

const MEGABYTE = 1024 * 1024;
// Raise it when harness-lock.json changes for the same Harness version.
const HARNESS_LOCK_REVISION = "1";
const ADAPTER_TARBALL = "deepseek-harness-acp.tgz";

const failure = (operation: string, detail: string, cause?: unknown) =>
  new ProviderInstallationError({ operation, detail, ...(cause === undefined ? {} : { cause }) });

const LockedDependencies = Schema.Record(Schema.String, Schema.String);
const AdapterManifest = Schema.Struct({
  name: Schema.Literal(ADAPTER_PACKAGE),
  version: Schema.String,
  dependencies: Schema.optionalKey(LockedDependencies),
});
const decodeAdapterManifest = Schema.decodeUnknownEffect(AdapterManifest);

const loadLock = (load: () => Promise<{ readonly default: unknown }>) =>
  loadProviderModule(load).pipe(
    Effect.map((module) => module.default),
    Effect.mapError((cause) =>
      failure(
        "install",
        `Could not read the ${DEEPSEEK_HARNESS_NAME} package list that comes with codeQomposer. Reinstall codeQomposer, then try again.`,
        cause,
      ),
    ),
  );
const encodeLockfile = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const loadHarnessLock = loadLock(() => import("./harness-lock.json", { with: { type: "json" } }));
const loadAdapterLock = loadLock(
  () => import("./adapter-lock.json", { with: { type: "json" } }),
).pipe(Effect.map((lock) => lock as typeof import("./adapter-lock.json")));

const ADAPTER_LOCK_ENTRY = `node_modules/${ADAPTER_PACKAGE}`;

/** The adapter's pinned dependencies with a verified release of the adapter itself put in. */
function adapterLockfile(
  lock: typeof import("./adapter-lock.json"),
  release: AdapterRelease,
  tarball: Uint8Array,
): string {
  return JSON.stringify({
    ...lock,
    packages: {
      ...lock.packages,
      [ADAPTER_LOCK_ENTRY]: {
        ...lock.packages[ADAPTER_LOCK_ENTRY],
        version: release.version,
        integrity: `sha512-${NodeCrypto.createHash("sha512").update(tarball).digest("base64")}`,
      },
    },
  });
}

const packageManifest = (name: string, dependencies: Readonly<Record<string, string>>) =>
  JSON.stringify({ name, version: "0.0.0", private: true, dependencies });

type Component = ManagedComponent<DeepSeekComponentId>;
type Installer = ManagedInstallation<DeepSeekComponentId>;
type DeepSeekOverrides = ComponentOverrides<DeepSeekComponentId>;

type ComponentVersions = Readonly<Record<DeepSeekComponentId, string>>;

/**
 * The adapter's version, plus any other part that differs from the pinned one: users then see why
 * an update is offered when the adapter itself stays the same.
 */
export function describeVersion(versions: ComponentVersions): string {
  const others = [
    ...(versions.harness === HARNESS_VERSION ? [] : [`Harness ${versions.harness}`]),
    ...(versions.node === NODE_VERSION ? [] : [`Node.js ${versions.node}`]),
  ];
  return others.length === 0 ? versions.adapter : `${versions.adapter} (${others.join(", ")})`;
}

/** The paths an instance sets for itself. */
type PathSettings = Pick<DeepSeekHarnessSettings, "binaryPath" | "harnessPath">;

export class DeepSeekHarnessInstallation extends Context.Service<
  DeepSeekHarnessInstallation,
  Omit<Installer, "startWith"> & {
    /** Reads an instance's own paths, or says what is wrong with them. */
    readonly overridesFor: (
      settings: PathSettings,
    ) => Effect.Effect<DeepSeekOverrides, ProviderInstallationError>;
    /** The installer as one instance sees it: its own paths count as installed. */
    readonly controllerFor: (settings: PathSettings) => ProviderInstallationController;
    /** The newest adapter release this version of codeQomposer can use, for copies it does not own. */
    readonly latestAdapter: Effect.Effect<AdapterRelease | null>;
    /** Why this computer cannot run Harness, or null. */
    readonly unsupported: string | null;
  }
>()("@t3tools/provider-deepseek/server/installation/DeepSeekHarnessInstallation") {
  static readonly layerFromHost = Layer.effect(
    DeepSeekHarnessInstallation,
    Effect.suspend(() => makeDeepSeekHarnessInstallation),
  );
}

const makeDeepSeekHarnessInstallation = Effect.gen(function* () {
  const { paths } = yield* ProviderHost.ProviderHost;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const libc = yield* HostProcess.LinuxLibc;
  const files = Context.make(FileSystem.FileSystem, fs).pipe(Context.add(Path.Path, path));
  const nodeAsset = nodeAssetFor(platform, architecture);
  const nodeFile = platform === "win32" ? "node.exe" : "bin/node";
  const npmFile = `${platform === "win32" ? "" : "lib/"}node_modules/npm/bin/npm-cli.js`;

  const node: Component = {
    id: "node",
    directoryName: "n",
    displayName: "Node.js",
    version: NODE_VERSION,
    ...(nodeAsset ? { fingerprint: nodeAsset.sha256 } : {}),
    requiredFiles: [nodeFile, npmFile],
    requiredDiskBytes: 400 * MEGABYTE,
    install: Effect.fn("DeepSeekHarnessInstallation.installNode")(function* (staging, context) {
      if (!nodeAsset)
        return yield* failure("install", "Node.js is not available for this computer.");
      const archive = yield* context.download({
        url: nodeAssetUrl(nodeAsset),
        sha256: nodeAsset.sha256,
        bytes: nodeAsset.bytes,
        maxBytes: nodeAsset.bytes,
        fileName: nodeAsset.fileName,
      });
      const zip = nodeAsset.fileName.endsWith(".zip");
      yield* context.extract({
        archive,
        format: zip ? "zip" : "tar.gz",
        destination: staging,
        stripComponents: 1,
        allowRelativeLinks: !zip,
      });
    }),
    verify: (component, context) =>
      context
        .runCommand({
          command: path.join(component.path, ...nodeFile.split("/")),
          args: ["--version"],
          timeout: "1 minute",
          failure: "The downloaded Node.js did not start. Antivirus may be blocking it. Try again.",
        })
        .pipe(Effect.asVoid),
  };

  // npm runs none of the packages' scripts. node-pty's only restores this bit, which macOS needs.
  const restoreSpawnHelper = Effect.fn("DeepSeekHarnessInstallation.restoreSpawnHelper")(function* (
    directory: string,
  ) {
    const helper = path.join(
      directory,
      "node_modules",
      "node-pty",
      "prebuilds",
      `${platform}-${architecture}`,
      "spawn-helper",
    );
    if (platform === "win32" || !(yield* fs.exists(helper))) return;
    yield* fs.chmod(helper, 0o755);
  });

  const requireNode = (context: InstallContext<DeepSeekComponentId>) => {
    const installed = context.components.node;
    return installed
      ? Effect.succeed(installed.path)
      : Effect.fail(failure("install", "Node.js is missing. Try installing again."));
  };

  const harness: Component = {
    id: "harness",
    directoryName: "h",
    displayName: DEEPSEEK_HARNESS_NAME,
    version: HARNESS_VERSION,
    fingerprint: HARNESS_LOCK_REVISION,
    isCompatible: isCompatibleHarnessVersion,
    requiredFiles: [
      `node_modules/${HARNESS_PACKAGE}/package.json`,
      "node_modules/@deepseek-ai/dsh-app-boot/package.json",
      "node_modules/@deepseek-ai/dsh-sdk-protocol/package.json",
    ],
    requiredDiskBytes: 1_600 * MEGABYTE,
    existing: findExistingHarness.pipe(Effect.provide(files)),
    install: Effect.fn("DeepSeekHarnessInstallation.installHarness")(function* (staging, context) {
      const lock = yield* loadHarnessLock;
      yield* context.installNpmPackages({
        nodeDirectory: yield* requireNode(context),
        destination: staging,
        packageJson: packageManifest("codeqomposer-deepseek-harness", {
          [HARNESS_PACKAGE]: HARNESS_VERSION,
        }),
        packageLockJson: yield* encodeLockfile(lock).pipe(Effect.orDie),
      });
      yield* restoreSpawnHelper(staging).pipe(
        Effect.mapError((cause) =>
          failure(
            "install",
            `Could not finish installing ${DEEPSEEK_HARNESS_NAME}. Check folder access, then try again.`,
            cause,
          ),
        ),
      );
    }),
  };

  const adapterComponent = (release: AdapterRelease): Component => ({
    id: "adapter",
    directoryName: "a",
    displayName: "the DeepSeek Harness adapter",
    version: release.version,
    fingerprint: release.sha256,
    isCompatible: isCompatibleAdapterVersion,
    requiredFiles: [
      `node_modules/${ADAPTER_PACKAGE}/src/cli.js`,
      "node_modules/@agentclientprotocol/sdk/package.json",
    ],
    requiredDiskBytes: 50 * MEGABYTE,
    existing: findExistingAdapter.pipe(Effect.provide(files)),
    install: Effect.fn("DeepSeekHarnessInstallation.installAdapter")(function* (staging, context) {
      const lock = yield* loadAdapterLock;
      const tarball = yield* context.download({
        url: release.url,
        sha256: release.sha256,
        bytes: release.bytes,
        maxBytes: 20 * MEGABYTE,
        fileName: ADAPTER_TARBALL,
      });
      const contents = yield* fs
        .readFile(tarball)
        .pipe(
          Effect.mapError((cause) =>
            failure("install", "Could not read the downloaded adapter. Try again.", cause),
          ),
        );
      yield* context.installNpmPackages({
        nodeDirectory: yield* requireNode(context),
        destination: staging,
        packageJson: packageManifest("codeqomposer-deepseek-adapter", {
          [ADAPTER_PACKAGE]: `file:${ADAPTER_TARBALL}`,
        }),
        packageLockJson: adapterLockfile(lock, release, contents),
        tarballs: [{ fileName: ADAPTER_TARBALL, path: tarball }],
      });
    }),
  });

  /**
   * A newer adapter is offered only when it needs exactly the packages pinned here. Otherwise it
   * waits for a codeQomposer release with a reviewed package list.
   */
  const latestAdapter = Effect.gen(function* () {
    const release = yield* newestGitHubRelease({
      repository: ADAPTER_REPOSITORY,
      tagPattern: /^v(0\.0\.\d+)$/u,
      assetName: adapterTarballName,
    });
    if (!release) return null;
    if (release.version === PINNED_ADAPTER.version) {
      return release.sha256 === PINNED_ADAPTER.sha256 ? PINNED_ADAPTER : null;
    }
    const manifest = yield* http
      .get(
        `https://raw.githubusercontent.com/${ADAPTER_REPOSITORY}/v${release.version}/package.json`,
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.flatMap(decodeAdapterManifest),
      );
    const pinned = (yield* loadAdapterLock).packages[ADAPTER_LOCK_ENTRY].dependencies;
    return manifest.version === release.version &&
      Equal.equals(manifest.dependencies ?? {}, { ...pinned })
      ? release
      : null;
  }).pipe(
    Effect.provideService(HttpClient.HttpClient, http),
    Effect.timeout("20 seconds"),
    Effect.orElseSucceed((): AdapterRelease | null => null),
    Effect.withSpan("DeepSeekHarnessInstallation.latestAdapter"),
  );

  /** Boots the whole set in an empty, temporary home: no sign-in, no conversation, no prompt. */
  const validate = Effect.fn("DeepSeekHarnessInstallation.validate")(function* (
    installation: DeepSeekInstallation,
    context: InstallContext<DeepSeekComponentId>,
  ) {
    const home = path.join(context.temporaryDirectory, "home");
    yield* fs
      .makeDirectory(home, { recursive: true })
      .pipe(
        Effect.mapError((cause) =>
          failure("verify", "Could not write to the temporary folder. Check disk space.", cause),
        ),
      );
    const environment: NodeJS.ProcessEnv = {
      ...harnessEnvironment({
        environment: context.environment,
        platform,
        path,
        installation,
        home: path.join(home, ".dsh"),
        allowApiKeyBilling: false,
        forSignIn: true,
      }),
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TEMP: home,
      TMP: home,
      TMPDIR: home,
    };
    const { stdout } = yield* context.runCommand({
      command: nodeExecutable(installation.components.node, path, platform),
      args: [adapterEntry(installation, path), "--version"],
      env: environment,
      timeout: "1 minute",
      failure: `The ${DEEPSEEK_HARNESS_NAME} adapter did not start. Antivirus may be blocking it. Try again.`,
    });
    if (stdout.trim() !== installation.components.adapter.version) {
      return yield* failure(
        "verify",
        "The DeepSeek Harness adapter reports an unexpected version. Try again.",
      );
    }
    const { openAcpConnection } = yield* loadProviderModule(
      () => import("@t3tools/provider-acp/server/connection"),
    ).pipe(
      Effect.mapError((cause) =>
        failure("verify", `Could not check ${DEEPSEEK_HARNESS_NAME}. Try again.`, cause),
      ),
    );
    const answered = yield* Deferred.make<AuthStatusResponse>();
    yield* Effect.gen(function* () {
      const connection = yield* openAcpConnection({
        spawn: harnessSpawn({ installation, environment, cwd: home, path, platform }),
        cwd: home,
        onSignInPage: () => Effect.succeed(false),
        onAuthStatus: (status) => Deferred.succeed(answered, status).pipe(Effect.asVoid),
      });
      // Harness itself answers this one, so it proves that Harness loads too.
      const status = yield* connection.authStatus;
      if (status.state === "unknown") {
        yield* Deferred.await(answered).pipe(
          Effect.timeoutOrElse({
            duration: "1 minute",
            orElse: () =>
              Effect.fail(
                failure(
                  "verify",
                  `${DEEPSEEK_HARNESS_NAME} did not answer after installing. Antivirus may still be checking it. Wait a minute, then try again.`,
                ),
              ),
          }),
        );
      }
    }).pipe(
      Effect.scoped,
      Effect.mapError((cause) =>
        cause._tag === "ProviderInstallationError"
          ? cause
          : failure(
              "verify",
              `${DEEPSEEK_HARNESS_NAME} did not start after installing. Try again. If it keeps happening, check the server logs in Settings.`,
              cause,
            ),
      ),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
  });

  const unsupported =
    nodeAsset === undefined
      ? "DeepSeek Harness is not available for this computer. It needs 64-bit Windows, macOS or Linux."
      : platform === "linux" && libc === "musl"
        ? "DeepSeek Harness needs a Linux with glibc, and this one uses musl. Use another computer."
        : null;
  // The installer reports its offer as one text, and an instance's own paths replace parts of it.
  const described = new Map<string, ComponentVersions>();

  const installer = yield* makeManagedInstallation<DeepSeekComponentId>({
    driver: DEEPSEEK_HARNESS_PROVIDER,
    displayName: DEEPSEEK_HARNESS_NAME,
    directory: path.join(paths.baseDir, "tools", "cq-deepseek"),
    components: [node, harness, adapterComponent(PINNED_ADAPTER)],
    primary: "adapter",
    unsupported,
    describeVersion: (versions) => {
      const text = describeVersion(versions);
      described.set(text, versions);
      return text;
    },
    executablePath: (installation) => adapterEntry(installation, path),
    validate,
    lookupUpdate: latestAdapter.pipe(
      Effect.map((release) => (release ? [adapterComponent(release)] : [])),
    ),
  });

  const overridesFor = Effect.fn("DeepSeekHarnessInstallation.overridesFor")(function* (
    settings: PathSettings,
  ) {
    return {
      ...(settings.harnessPath ? { harness: yield* readHarnessSetting(settings.harnessPath) } : {}),
      ...(settings.binaryPath ? { adapter: yield* readAdapterSetting(settings.binaryPath) } : {}),
    } satisfies DeepSeekOverrides;
  }, Effect.provide(files));

  const controllerFor = (settings: PathSettings): ProviderInstallationController => {
    if (!settings.binaryPath && !settings.harnessPath) return installer;
    const withOwnPaths = (state: Effect.Success<ProviderInstallationController["state"]>) =>
      overridesFor(settings).pipe(
        Effect.flatMap((overrides) => {
          const offered = state.version === null ? undefined : described.get(state.version);
          const own = {
            ...state,
            ...(offered === undefined
              ? {}
              : {
                  version: describeVersion({
                    ...offered,
                    ...Object.fromEntries(
                      Object.entries(overrides).map(([id, { version }]) => [id, version]),
                    ),
                  }),
                }),
          };
          return installer.resolve(overrides).pipe(
            Effect.map((installation) => ({
              ...own,
              installedVersion: installation.version,
              executablePath: adapterEntry(installation, path),
              source: "managed" as const,
            })),
            Effect.orElseSucceed(() => ({ ...own, installedVersion: null })),
          );
        }),
        Effect.orElseSucceed(() => ({ ...state, installedVersion: null })),
      );
    return {
      ...installer,
      state: installer.state.pipe(Effect.flatMap(withOwnPaths)),
      changes: installer.changes.pipe(Stream.mapEffect(withOwnPaths)),
      start: overridesFor(settings).pipe(Effect.flatMap(installer.startWith)),
      reinstall: overridesFor(settings).pipe(
        Effect.flatMap((overrides) => installer.startWith(overrides, { reinstall: true })),
      ),
      installsAroundCustomPaths: true,
    };
  };

  return DeepSeekHarnessInstallation.of({
    ...installer,
    overridesFor,
    controllerFor,
    latestAdapter,
    unsupported,
  });
});
