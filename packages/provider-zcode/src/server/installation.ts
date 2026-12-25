import { ProviderInstallationError } from "@t3tools/provider-core/server/installation";
import {
  type InstallContext,
  makeManagedInstallation,
  type ManagedComponent,
  type ManagedInstallation,
  type ResolvedComponent,
} from "@t3tools/provider-core/server/managedInstallation";
import { newestGitHubRelease } from "@t3tools/provider-core/server/managedInstallationRelease";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { satisfiesSemverRange } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ZCODE_DISPLAY_NAME, ZCODE_DRIVER_KIND } from "./constants.ts";
import { zcodeEnvironment, zcodeProbeEnvironment } from "./launch.ts";
import {
  ZCODE_ADAPTER_RANGE,
  ZCODE_ADAPTER_RELEASE,
  ZCODE_ADAPTER_REPOSITORY,
  ZCODE_ADAPTER_TAG,
  ZCODE_DESKTOP_RELEASE,
  type ZCodeAdapterRelease,
  zcodeAdapterAsset,
  type ZCodeDesktopRelease,
} from "./release.ts";

type ZCodeComponentId = "adapter" | "desktop";

const DESKTOP_NAME = "ZCode Desktop";
const ADAPTER_NAME = "the ZCode adapter";
const EXECUTABLE = "zcode-acp.exe";
const DESKTOP_WAIT_MS = 2 * 60_000;
/** Installer, unpacked app and the adapter's saved runtime copy. */
const DESKTOP_DISK_BYTES = 1024 ** 3;
const RECORD_MAX_BYTES = 1024 * 1024;

const Channel = Schema.fromJsonString(Schema.Struct({ current: Schema.String }));
const decodeChannel = Schema.decodeEffect(Channel);
const PackageVersion = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));
const decodePackageVersion = Schema.decodeEffect(PackageVersion);

interface ZCodeDesktop {
  /** `%LOCALAPPDATA%\Programs\ZCode`, the only place where the adapter looks. */
  readonly directory: string;
  /** The app itself, or null when only its resources are there. */
  readonly executable: string | null;
  /** Holds the runtime and the model list that the adapter needs. */
  readonly usable: boolean;
  readonly version: string | null;
}

/** One for all ZCode instances: they share the adapter, ZCode Desktop and its sign-in. */
export class ZCodeInstallation extends Context.Service<
  ZCodeInstallation,
  ManagedInstallation<ZCodeComponentId> & {
    readonly findDesktop: Effect.Effect<ZCodeDesktop | null>;
    /**
     * The folder of a ZCode Desktop that the adapter cannot use, because it was installed for all
     * users or in a folder of the user's choice. Starts PowerShell, so ask only when the usual
     * place is empty. Fails when Windows does not answer.
     */
    readonly findDesktopElsewhere: Effect.Effect<string | null, ProviderInstallationError>;
    /** Why this computer cannot run ZCode, or null. */
    readonly unsupported: string | null;
  }
>()("@t3tools/provider-zcode/server/installation/ZCodeInstallation") {
  static readonly layerFromHost = Layer.effect(
    ZCodeInstallation,
    Effect.suspend(() => makeZCodeInstallation()),
  );
}

/** The program of a resolved adapter. A path set by the user names the program itself. */
export const zcodeExecutable = (path: Path.Path, adapter: ResolvedComponent) =>
  /\.exe$/iu.test(adapter.path) ? adapter.path : path.join(adapter.path, EXECUTABLE);

const failure = (operation: string, detail: string) =>
  new ProviderInstallationError({ operation, detail });

export const desktopElsewhereText = (directory: string) =>
  `${DESKTOP_NAME} is installed in ${directory}, where the ZCode adapter does not look. codeQomposer never moves or replaces it. Uninstall it there, install ${DESKTOP_NAME} from zcode.z.ai for your Windows user only and in the suggested folder, then check again.`;

/** Prints the state of the signature and the signer's name, one field a line, as UTF-8 in base64. */
const SIGNATURE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$s = Get-AuthenticodeSignature -LiteralPath $env:CQ_SIGNED_FILE",
  "$n = if ($s.SignerCertificate) { $s.SignerCertificate.SubjectName.Decode('UseNewLines, DoNotUseQuotes') } else { '' }",
  '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$s.Status + "`n" + $n))',
].join("; ");

/**
 * Prints the folders where Z.ai's installer remembers a ZCode Desktop, the same way. The installer
 * replaces the copy it finds there, whatever its version. `reg.exe` would garble other alphabets.
 */
const DESKTOP_FOLDERS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$id = '268ce9e6-a30b-5890-ad18-d4b3ebba5377'",
  "$found = foreach ($hive in 'CurrentUser', 'LocalMachine') { foreach ($view in 'Registry64', 'Registry32') { $root = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view); foreach ($path in 'Software\\', 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\') { $key = $root.OpenSubKey($path + $id); if ($key) { [string]$key.GetValue('InstallLocation') } } } }",
  "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($found -join [char]10)))",
].join("; ");

const readScriptLines = (stdout: string) =>
  Base64.decodeString(stdout.trim()).pipe(
    Result.map((text) => text.split(/\r?\n/u).map((line) => line.trim())),
    Result.getOrNull,
  );

const POWERSHELL_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"];
const windowsPowerShell = (path: Path.Path, host: NodeJS.ProcessEnv) =>
  path.join(
    host["SystemRoot"] ?? host["SYSTEMROOT"] ?? host["windir"] ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );

/** Windows' own answer about who signed a file. Fails unless it is intact and from `publisher`. */
const requirePublisher = Effect.fn("ZCodeInstallation.requirePublisher")(function* (input: {
  readonly file: string;
  readonly publisher: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly runCommand: InstallContext<ZCodeComponentId>["runCommand"];
}) {
  const path = yield* Path.Path;
  const { stdout } = yield* input.runCommand({
    command: windowsPowerShell(path, yield* HostProcess.Environment),
    args: [...POWERSHELL_ARGS, SIGNATURE_SCRIPT],
    env: { ...input.environment, CQ_SIGNED_FILE: input.file },
    timeout: "2 minutes",
    failure: `Windows could not check who signed the ${DESKTOP_NAME} installer, so it was not run. Install ${DESKTOP_NAME} from zcode.z.ai yourself, then try again.`,
  });
  const lines = readScriptLines(stdout) ?? [];
  const organizations = lines.flatMap((line) => (line.startsWith("O=") ? [line.slice(2)] : []));
  if (lines[0] === "Valid" && organizations.length === 1 && organizations[0] === input.publisher) {
    return;
  }
  return yield* failure(
    "verify",
    `The ${DESKTOP_NAME} installer is not signed by Z.ai, so it was not run. Try again later, or install ${DESKTOP_NAME} from zcode.z.ai yourself.`,
  );
});

interface ZCodeInstallationOptions {
  readonly adapter?: ZCodeAdapterRelease;
  readonly desktop?: ZCodeDesktopRelease;
  readonly checkPublisher?: typeof requirePublisher;
  readonly desktopWaitMs?: number;
}

export const makeZCodeInstallation = Effect.fn("makeZCodeInstallation")(function* (
  options: ZCodeInstallationOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const host = yield* ProviderHost.ProviderHost;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const environment = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const adapterRelease = options.adapter ?? ZCODE_ADAPTER_RELEASE;
  const desktopRelease = options.desktop ?? ZCODE_DESKTOP_RELEASE;
  const home = environment["USERPROFILE"] || homeDirectory;
  const localAppData = environment["LOCALAPPDATA"] || path.join(home, "AppData", "Local");
  const desktopDirectory = path.join(localAppData, "Programs", "ZCode");
  const channelDirectory = path.join(home, ".zcode-acp", "installs", "stable");
  const supported = platform === "win32" && architecture === "x64";
  const unsupported = supported
    ? null
    : "ZCode needs codeQomposer to run on a Windows computer with an x64 processor.";

  const isFile = (file: string) =>
    fs.stat(file).pipe(
      Effect.map((info) => info.type === "File" && Number(info.size) > 0),
      Effect.orElseSucceed(() => false),
    );
  const readRecord = <A>(
    file: string,
    decode: (text: string) => Effect.Effect<A, Schema.SchemaError>,
  ) =>
    fs.stat(file).pipe(
      Effect.flatMap((info) =>
        info.type === "File" && Number(info.size) <= RECORD_MAX_BYTES
          ? fs.readFileString(file)
          : Effect.succeed(""),
      ),
      Effect.flatMap(decode),
      Effect.option,
    );

  const findDesktop: ZCodeInstallation["Service"]["findDesktop"] = Effect.gen(function* () {
    if (!supported) return null;
    const executable = path.join(desktopDirectory, "ZCode.exe");
    const resources = path.join(desktopDirectory, "resources");
    const catalog = (folder: string) =>
      isFile(path.join(resources, folder, "provider", "zcode-builtin.json"));
    const [hasExecutable, hasRuntime, inRuntime, inConfig] = yield* Effect.all([
      isFile(executable),
      isFile(path.join(resources, "glm", "zcode.cjs")),
      catalog("glm"),
      catalog("config"),
    ]);
    if (!hasExecutable && !hasRuntime) return null;
    const record = yield* readRecord(
      path.join(resources, "app", "package.json"),
      decodePackageVersion,
    );
    return {
      directory: desktopDirectory,
      executable: hasExecutable ? executable : null,
      usable: hasRuntime && (inRuntime || inConfig),
      version: Option.isSome(record) ? record.value.version : null,
    };
  });

  const findDesktopElsewhere: ZCodeInstallation["Service"]["findDesktopElsewhere"] = Effect.gen(
    function* () {
      if (!supported) return null;
      const command = windowsPowerShell(path, environment);
      const cannotTell = () =>
        failure(
          "install",
          `Windows did not say whether ${DESKTOP_NAME} is already installed, so codeQomposer did not install it. Restart the computer and try again, or install ${DESKTOP_NAME} from zcode.z.ai yourself.`,
        );
      const { code, stdout } = yield* spawnAndCollect(
        command,
        ChildProcess.make(command, [...POWERSHELL_ARGS, DESKTOP_FOLDERS_SCRIPT], {
          env: zcodeEnvironment(environment),
          extendEnv: false,
          shell: false,
          stdin: "ignore",
        }),
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.timeout("30 seconds"),
        Effect.mapError(cannotTell),
      );
      const folders = code === 0 ? readScriptLines(stdout) : null;
      if (folders === null) return yield* cannotTell();
      const usual = path.resolve(desktopDirectory).toLowerCase();
      const remembered = folders
        .map((line) => line.replace(/^"|"$/gu, ""))
        .find((line) => line !== "" && path.resolve(line).toLowerCase() !== usual);
      if (remembered !== undefined) return remembered;
      const programFiles = environment["ProgramW6432"] || environment["ProgramFiles"];
      const allUsers = programFiles ? path.join(programFiles, "ZCode") : null;
      return allUsers !== null && (yield* isFile(path.join(allUsers, "ZCode.exe")))
        ? allUsers
        : null;
    },
  );

  const findChannel = Effect.gen(function* () {
    if (!supported) return null;
    const channel = yield* readRecord(path.join(channelDirectory, "current.json"), decodeChannel);
    const folder = Option.isSome(channel) ? channel.value.current : "";
    const version = /^(\d+\.\d+\.\d+)-[a-f\d]{16}$/u.exec(folder)?.[1];
    if (version === undefined || !satisfiesSemverRange(version, ZCODE_ADAPTER_RANGE)) return null;
    const complete = yield* Effect.all([
      isFile(path.join(channelDirectory, EXECUTABLE)),
      isFile(path.join(channelDirectory, "launch.mjs")),
      isFile(path.join(channelDirectory, folder, "dist", "cli.js")),
    ]);
    return complete.every(Boolean) ? { version, path: channelDirectory } : null;
  });

  /** The user's folders, which both Z.ai's installer and the adapter need to find their place. */
  const withUserFolders = (base: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
    const names = [
      "USERPROFILE",
      "HOMEDRIVE",
      "HOMEPATH",
      "APPDATA",
      "LOCALAPPDATA",
      "PROGRAMDATA",
      "PROGRAMFILES",
      "PROGRAMFILES(X86)",
      "USERNAME",
      "USERDOMAIN",
    ];
    return {
      ...base,
      ...Object.fromEntries(
        Object.entries(environment).filter(([name]) => names.includes(name.toUpperCase())),
      ),
      USERPROFILE: home,
      LOCALAPPDATA: localAppData,
    };
  };

  const adapterComponent = (release: ZCodeAdapterRelease): ManagedComponent<ZCodeComponentId> => ({
    id: "adapter",
    directoryName: "a",
    displayName: ADAPTER_NAME,
    version: release.version,
    fingerprint: release.sha256,
    isCompatible: (version) => satisfiesSemverRange(version, ZCODE_ADAPTER_RANGE),
    requiredFiles: [EXECUTABLE, "dist/cli.js", "dist/zai/registry.js"],
    requiredDiskBytes: 64 * 1024 * 1024,
    existing: findChannel,
    install: Effect.fn("ZCodeInstallation.installAdapter")(function* (staging, context) {
      const archive = yield* context.download({
        url: release.url,
        sha256: release.sha256,
        bytes: release.bytes,
        maxBytes: release.bytes,
        fileName: "adapter.zip",
      });
      yield* context.extract({
        archive,
        format: "zip",
        destination: staging,
        stripComponents: 1,
      });
    }),
  });

  /** Z.ai's installer replaces what is there, so it runs only when there is nothing anywhere. */
  const requireNoDesktop = Effect.gen(function* () {
    const found = yield* findDesktop;
    if (found?.usable) return found;
    if (found !== null) {
      return yield* failure(
        "install",
        `${DESKTOP_NAME} is already on this computer, but it lacks the parts the adapter needs, and codeQomposer never replaces it. Update or repair ${DESKTOP_NAME}, then try again.`,
      );
    }
    const elsewhere = yield* findDesktopElsewhere;
    if (elsewhere !== null) return yield* failure("install", desktopElsewhereText(elsewhere));
    return null;
  });

  const desktopComponent: ManagedComponent<ZCodeComponentId> = {
    id: "desktop",
    directoryName: "d",
    displayName: DESKTOP_NAME,
    version: desktopRelease.version,
    kind: "external",
    requiredDiskBytes: DESKTOP_DISK_BYTES,
    existing: Effect.map(findDesktop, (found) =>
      found?.usable ? { version: found.version ?? "unknown", path: found.directory } : null,
    ),
    install: Effect.fn("ZCodeInstallation.installDesktop")(function* (_staging, context) {
      if ((yield* requireNoDesktop) !== null) return;
      const installer = yield* context.download({
        url: desktopRelease.url,
        sha256: desktopRelease.sha256,
        bytes: desktopRelease.bytes,
        maxBytes: desktopRelease.bytes,
        fileName: "ZCode-Setup.exe",
      });
      yield* context.progress({
        phase: "verifying",
        message: `Checking who signed the ${DESKTOP_NAME} installer.`,
      });
      yield* (options.checkPublisher ?? requirePublisher)({
        file: installer,
        publisher: desktopRelease.publisher,
        environment: context.environment,
        runCommand: context.runCommand,
      }).pipe(Effect.provideService(Path.Path, path));
      // The download takes minutes, in which the user may have installed it by hand.
      if ((yield* requireNoDesktop) !== null) return;
      yield* context.progress({
        phase: "extracting",
        message: `Installing ${DESKTOP_NAME}. This takes about a minute and can't be stopped halfway.`,
      });
      const waitMs = options.desktopWaitMs ?? DESKTOP_WAIT_MS;
      const run = Effect.gen(function* () {
        yield* context.runCommand({
          command: installer,
          // Without the second one it could update a copy for all users, and ask for an administrator.
          args: ["/S", "/currentuser"],
          env: withUserFolders(context.environment),
          timeout: "10 minutes",
          failure: `Z.ai's installer for ${DESKTOP_NAME} stopped with an error. Restart the computer and try again, or install ${DESKTOP_NAME} from zcode.z.ai yourself.`,
          timeoutFailure: `Z.ai's installer for ${DESKTOP_NAME} did not finish in 10 minutes. Restart the computer, then try again.`,
        });
        // The installer can hand over to a second process and return before the files are there.
        const deadline = (yield* Clock.currentTimeMillis) + waitMs;
        while ((yield* findDesktop)?.usable !== true) {
          if ((yield* Clock.currentTimeMillis) >= deadline) return;
          yield* Effect.sleep("1 second");
        }
      });
      // Killing it halfway would leave a broken app, so a cancel waits for it to end.
      yield* Effect.uninterruptible(
        Effect.forkScoped(Effect.interruptible(run)).pipe(Effect.flatMap(Fiber.join)),
      );
    }),
  };

  const managed = yield* makeManagedInstallation<ZCodeComponentId>({
    driver: ZCODE_DRIVER_KIND,
    displayName: ZCODE_DISPLAY_NAME,
    directory: path.join(host.paths.baseDir, "tools", "cq-zcode"),
    // The small download first: if the network is down, it says so before the large one.
    components: [adapterComponent(adapterRelease), desktopComponent],
    primary: "adapter",
    unsupported,
    executablePath: ({ components }) => zcodeExecutable(path, components.adapter),
    validate: Effect.fn("ZCodeInstallation.validate")(function* ({ components }, context) {
      const command = zcodeExecutable(path, components.adapter);
      const env = zcodeProbeEnvironment(withUserFolders(context.environment));
      const { stdout } = yield* context.runCommand({
        command,
        args: ["--version"],
        env,
        timeout: "1 minute",
        failure:
          "The ZCode adapter does not start. Antivirus may have blocked it. Check its quarantine, then try again.",
      });
      if (stdout.trim() !== components.adapter.version) {
        return yield* failure(
          "verify",
          "The ZCode adapter reports another version than the one that was installed. Try again.",
        );
      }
      yield* context.runCommand({
        command,
        args: ["--compatibility"],
        env,
        timeout: "1 minute",
        failure: `The ZCode adapter cannot use the ${DESKTOP_NAME} on this computer. Open ${DESKTOP_NAME}, let it update, then try again.`,
      });
    }),
    lookupUpdate: newestGitHubRelease({
      repository: ZCODE_ADAPTER_REPOSITORY,
      tagPattern: ZCODE_ADAPTER_TAG,
      assetName: zcodeAdapterAsset,
    }).pipe(
      Effect.map((release) => (release === null ? [] : [adapterComponent(release)])),
      Effect.provideService(HttpClient.HttpClient, http),
    ),
  });

  return ZCodeInstallation.of({ ...managed, findDesktop, findDesktopElsewhere, unsupported });
});
