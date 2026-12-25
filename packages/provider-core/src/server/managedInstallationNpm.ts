import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ProviderInstallationError } from "./installation.ts";
import {
  describeFailureCause,
  describeFailureCode,
  runInstallCommand,
  systemEnvironment,
} from "./managedInstallationCommand.ts";
import {
  describeHttpStatus,
  npmNetworkEnvironment,
  readNpmNetworkConfig,
} from "./managedInstallationNetwork.ts";

const PROGRESS_INTERVAL_MS = 250;
const NPM_REGISTRY = "https://registry.npmjs.org/";

// Lockfiles copy a package's own spelling, which is sometimes a bare string.
const PlatformList = Schema.Union([Schema.String, Schema.Array(Schema.String)]);
const decodeLockfile = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      packages: Schema.Record(
        Schema.String,
        Schema.Struct({
          resolved: Schema.optionalKey(Schema.String),
          os: Schema.optionalKey(PlatformList),
          cpu: Schema.optionalKey(PlatformList),
          libc: Schema.optionalKey(PlatformList),
        }),
      ),
    }),
  ),
);

const allows = (allowed: string | ReadonlyArray<string> | undefined, value: string) => {
  if (allowed === undefined) return true;
  const list = typeof allowed === "string" ? [allowed] : allowed;
  return (
    !list.includes(`!${value}`) &&
    (list.includes(value) || list.every((entry) => entry.startsWith("!")))
  );
};

/** How many packages npm downloads for this machine, or null when the lockfile cannot say. */
export function countLockedDownloads(
  packageLockJson: string,
  host: { readonly platform: string; readonly architecture: string; readonly libc: string },
): number | null {
  const lock = decodeLockfile(packageLockJson);
  if (Option.isNone(lock)) return null;
  const urls = new Set<string>();
  for (const entry of Object.values(lock.value.packages)) {
    if (
      entry.resolved?.startsWith("https:") &&
      allows(entry.os, host.platform) &&
      allows(entry.cpu, host.architecture) &&
      (host.platform !== "linux" || allows(entry.libc, host.libc))
    ) {
      urls.add(entry.resolved);
    }
  }
  return urls.size;
}

export interface NpmInstallation {
  readonly displayName: string;
  /** The folder of a private Node.js, which also supplies npm. */
  readonly nodeDirectory: string;
  /** Receives `package.json`, `package-lock.json`, the tarballs and `node_modules`. */
  readonly destination: string;
  readonly packageJson: string;
  readonly packageLockJson: string;
  /** Verified archives that `package.json` names as `file:<fileName>`. */
  readonly tarballs?: ReadonlyArray<{ readonly fileName: string; readonly path: string }>;
  /** Defaults to 30 minutes. */
  readonly timeout?: Duration.Input;
}

const nodeExecutable = (path: Path.Path, platform: NodeJS.Platform, nodeDirectory: string) =>
  path.join(nodeDirectory, ...(platform === "win32" ? ["node.exe"] : ["bin", "node"]));

const npmCli = (path: Path.Path, platform: NodeJS.Platform, nodeDirectory: string) =>
  path.join(
    nodeDirectory,
    ...(platform === "win32" ? [] : ["lib"]),
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  );

function describeNpmFailure(output: string, displayName: string, platform: NodeJS.Platform) {
  if (/\bEINTEGRITY\b/u.test(output)) {
    return `A ${displayName} package did not match its published checksum, so nothing was installed. Try again. If it keeps happening, a proxy or antivirus may be changing downloads.`;
  }
  const status = /\bnpm (?:error|ERR!) code E(\d{3})\b/u.exec(output)?.[1];
  if (status !== undefined) return describeHttpStatus(displayName, Number(status));
  if (
    /\bcode (?:ENOTFOUND|EAI_AGAIN|ECONN\w+|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ERR_SOCKET_TIMEOUT|FETCH_ERROR)\b/u.test(
      output,
    )
  ) {
    return `The ${displayName} download was interrupted. Check your internet connection, then try again.`;
  }
  const code = /\bcode (E\w+|\w+_\w+)/u.exec(output)?.[1];
  return describeFailureCode(code ?? output, displayName, platform);
}

/**
 * Installs an exact lockfile with a private Node.js. No package script runs, and npm sees none of
 * the user's settings except how to reach the internet from this network.
 */
export const installNpmPackages = Effect.fn("managedInstallation.installNpmPackages")(function* (
  input: NpmInstallation & {
    /** An empty folder for npm's cache, settings and home. The caller deletes it. */
    readonly workDirectory: string;
    readonly onProgress?: (packages: number, total: number | null) => Effect.Effect<void>;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const environment = yield* HostProcess.Environment;
  const libc = platform === "linux" && (yield* HostProcess.LinuxLibc) === "musl" ? "musl" : "glibc";
  const { displayName, destination, workDirectory } = input;

  const network = yield* readNpmNetworkConfig();
  const home = path.join(workDirectory, "home");
  const temporary = path.join(workDirectory, "tmp");
  const globalConfig = path.join(workDirectory, "global.npmrc");
  const userConfig = path.join(workDirectory, "user.npmrc");
  yield* Effect.gen(function* () {
    yield* fs.makeDirectory(home, { recursive: true });
    yield* fs.makeDirectory(temporary, { recursive: true });
    // These can hold a proxy password.
    yield* fs.writeFileString(globalConfig, network.global, { mode: 0o600 });
    yield* fs.writeFileString(userConfig, network.user, { mode: 0o600 });
    yield* fs.writeFileString(path.join(destination, "package.json"), input.packageJson);
    yield* fs.writeFileString(path.join(destination, "package-lock.json"), input.packageLockJson);
    for (const tarball of input.tarballs ?? []) {
      yield* fs.copyFile(tarball.path, path.join(destination, tarball.fileName));
    }
  }).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.fail(
          new ProviderInstallationError({
            operation: "install",
            detail:
              describeFailureCause(cause, displayName, platform) ??
              `Could not write the ${displayName} files. Check disk space and folder access, then try again.`,
            cause,
          }),
        ),
    }),
  );

  const system = systemEnvironment(environment, platform);
  const pathKey = platform === "win32" ? "Path" : "PATH";
  const total = countLockedDownloads(input.packageLockJson, { platform, architecture, libc });
  let packages = 0;
  let reportedAt = 0;
  yield* input.onProgress?.(0, total) ?? Effect.void;
  yield* runInstallCommand({
    operation: "install",
    command: nodeExecutable(path, platform, input.nodeDirectory),
    args: [
      npmCli(path, platform, input.nodeDirectory),
      "ci",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-update-notifier",
      "--no-progress",
      "--loglevel=http",
      // npm's own delays make an offline computer wait more than a minute for the news.
      "--fetch-retries=3",
      "--fetch-retry-mintimeout=2000",
      "--fetch-retry-maxtimeout=10000",
      `--registry=${NPM_REGISTRY}`,
      `--cache=${path.join(workDirectory, "cache")}`,
      `--userconfig=${userConfig}`,
      `--globalconfig=${globalConfig}`,
    ],
    cwd: destination,
    env: {
      ...system,
      // The operating system's certificates too, which is where companies install theirs.
      NODE_USE_SYSTEM_CA: "1",
      ...npmNetworkEnvironment(environment),
      [pathKey]: [
        path.dirname(nodeExecutable(path, platform, input.nodeDirectory)),
        system[pathKey],
      ].join(platform === "win32" ? ";" : ":"),
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TEMP: temporary,
      TMP: temporary,
      TMPDIR: temporary,
    },
    timeout: input.timeout ?? "30 minutes",
    failure: `Could not install the ${displayName} packages. Try again. If it keeps happening, check the server logs in Settings.`,
    timeoutFailure: `Installing ${displayName} took too long. Check your internet connection, then try again.`,
    describeFailure: (output) => describeNpmFailure(output, displayName, platform),
    // Per line of output, so it shares the installation's span.
    onErrorLine: Effect.fnUntraced(function* (line) {
      if (!/\bhttp fetch GET 200 \S+\.tgz\b/u.test(line)) return;
      packages += 1;
      const now = yield* Clock.currentTimeMillis;
      if (now - reportedAt < PROGRESS_INTERVAL_MS && packages !== total) return;
      reportedAt = now;
      yield* input.onProgress?.(packages, total) ?? Effect.void;
    }),
  });
});
