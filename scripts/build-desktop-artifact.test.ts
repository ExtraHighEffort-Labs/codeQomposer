// oxlint-disable effecttsgo/node-builtin-import -- Tests use Node's glob matcher and module resolution to inspect electron-builder.
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { createPackageWithOptions, extractFile } from "@electron/asar";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as FileSystem from "effect/FileSystem";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { fromYaml } from "@t3tools/shared/schemaYaml";
import { LOCAL_BUILD_MARK } from "@t3tools/shared/updateManifest";

import {
  buildDesktopBundles,
  BundleNotSelfContainedError,
  BuildCommandFailedError,
  readWorkspaceConfig,
  createBuildConfig,
  DESKTOP_FILE_EXCLUSIONS,
  packWindowsServerAsar,
  pruneOnnxBindings,
  renderMacPasskeyEntitlements,
  resolveMacFileExclusions,
  resolveMacWebAuthnEntitlements,
  resolveMacPasskeySigningConfiguration,
  resolveMergedStageDependencies,
  resolveBuildOptions,
  resolveDesktopBuildIconAssets,
  resolveDesktopWebAssetBrand,
  resolveElectronBuilderEnv,
  resolveMockUpdateMetadata,
  StagePackageMutationOutsideStageError,
  TrustedUpdateKeysError,
  UnbrandedDesktopBuildError,
  stageWslRuntimeArchive,
  validateLinuxPackagedPayload,
  validateMacPackagedPayload,
  validateWindowsPackagedPayload,
  verifyPackagedBundleIsSelfContained,
  WindowsPackagedPayloadValidationError,
  stageCursorSdkPlatformPackages,
  stageWindowsServerSidecar,
  preflightWindowsDesktopBuild,
  stageResourceMonitor,
  WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT,
  WINDOWS_SERVER_ASAR_IGNORE_GLOBS,
  WINDOWS_SERVER_ASAR_RESOURCE,
  WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_NAME,
  WSL_RUNTIME_ARCHIVE_NAME,
  wslRuntimeArchiveStem,
} from "./build-desktop-artifact.ts";
import {
  ReleasePackageManifestError,
  releasePackageFiles,
} from "./update-release-package-versions.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";

// Keeps pnpm from auto-installing TypeScript, a types-only peer, into the app.

const makeLinuxCliArchiveFixture = Effect.fn("test.makeLinuxCliArchiveFixture")(function* (input: {
  readonly root: string;
  readonly stem: string;
  readonly extraMembers?: ReadonlyArray<string>;
  readonly omitMembers?: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const contentRoot = path.join(input.root, "content");
  const members = [
    `${input.stem}/t3`,
    `${input.stem}/client/index.html`,
    `${input.stem}/node_modules/node-pty/package.json`,
    `${input.stem}/node_modules/node-pty/build/Release/pty.node`,
    ...(input.extraMembers ?? []),
  ].filter((member) => !(input.omitMembers ?? []).includes(member));
  for (const member of members) {
    const memberPath = path.join(contentRoot, member);
    yield* fs.makeDirectory(path.dirname(memberPath), { recursive: true });
    yield* fs.writeFileString(memberPath, member);
  }
  const archiveName = `${input.stem}.tar.gz`;
  const tar = yield* spawner.spawn(
    // GNU tar reads a drive letter in an absolute archive path as a remote host.
    ChildProcess.make("tar", ["-czf", archiveName, "-C", contentRoot, "."], {
      cwd: input.root,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    }),
  );
  assert.equal(Number(yield* tar.exitCode), 0);
  return path.join(input.root, archiveName);
});

const WINDOWS_PAYLOAD_FIXTURE_VERSION = "1.2.3";

const makeWindowsPayloadFixture = Effect.fn("test.makeWindowsPayloadFixture")(function* (input: {
  readonly copyUnpackedNatives: boolean;
  readonly serverEntrySource?: string;
  readonly wslRuntime?: "valid" | "loose-server-tree" | "missing-pty" | "bad-digest";
  readonly targetArch?: "x64" | "arm64";
  readonly ptyPrebuildArch?: "x64" | "arm64";
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* fs.makeTempDirectoryScoped({
    prefix: "t3-windows-payload-test-",
  });
  const sourceDir = path.join(tempDir, "server-source");
  const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
  const nativePath = path.join(sourceDir, "node_modules/native/addon.node");
  yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
  yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
  yield* fs.writeFileString(serverEntryPath, input.serverEntrySource ?? "console.log('server');\n");
  yield* fs.writeFileString(nativePath, "MZ native-binary");

  const generatedAsarPath = path.join(tempDir, WINDOWS_SERVER_ASAR_RESOURCE);
  yield* packWindowsServerAsar({ sourceDir, asarPath: generatedAsarPath, arch: "x64" });

  const stageDistDir = path.join(tempDir, "dist");
  const packagedAppDir = path.join(stageDistDir, "win-unpacked");
  const resourcesDir = path.join(packagedAppDir, "resources");
  yield* fs.makeDirectory(path.join(resourcesDir, "resource-monitor"), { recursive: true });
  yield* fs.copyFile(generatedAsarPath, path.join(resourcesDir, WINDOWS_SERVER_ASAR_RESOURCE));
  if (input.copyUnpackedNatives) {
    yield* fs.copy(
      `${generatedAsarPath}.unpacked`,
      path.join(resourcesDir, `${WINDOWS_SERVER_ASAR_RESOURCE}.unpacked`),
    );
  }
  yield* fs.writeFileString(
    path.join(resourcesDir, "resource-monitor/t3-resource-monitor.exe"),
    "monitor",
  );
  const appExecutableName = "t3code.exe";
  yield* fs.writeFileString(path.join(packagedAppDir, appExecutableName), "electron");
  yield* fs.writeFileString(path.join(packagedAppDir, "chrome_crashpad_handler.exe"), "crashpad");

  if (input.wslRuntime !== undefined) {
    const stem = wslRuntimeArchiveStem(WINDOWS_PAYLOAD_FIXTURE_VERSION, input.targetArch ?? "x64");
    const sourceArchivePath =
      input.wslRuntime === "loose-server-tree"
        ? yield* makeLinuxCliArchiveFixture({
            root: path.join(tempDir, "wsl-runtime"),
            stem: "apps",
            omitMembers: ["apps/t3", "apps/client/index.html"],
            extraMembers: ["apps/server/dist/bin.mjs", "node_modules/node-pty/package.json"],
          })
        : yield* makeLinuxCliArchiveFixture({
            root: path.join(tempDir, "wsl-runtime"),
            stem,
            ...(input.wslRuntime === "missing-pty" || input.ptyPrebuildArch !== undefined
              ? { omitMembers: [`${stem}/node_modules/node-pty/build/Release/pty.node`] }
              : {}),
            ...(input.ptyPrebuildArch !== undefined
              ? {
                  extraMembers: [
                    `${stem}/node_modules/node-pty/prebuilds/linux-${input.ptyPrebuildArch}/pty.node`,
                  ],
                }
              : {}),
          });
    const archivePath = path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_NAME);
    const hashPath = path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_HASH_NAME);
    yield* stageWslRuntimeArchive({ sourceArchivePath, archivePath, hashPath });
    if (input.wslRuntime === "bad-digest") {
      yield* fs.writeFileString(hashPath, `${"0".repeat(64)}\n`);
    }
  }

  return {
    stageDistDir,
    packagedAppDir,
    sourceDir,
    generatedAsarPath,
    appExecutableName,
  } as const;
});

const makePackagedAppFixture = Effect.fn("test.makePackagedAppFixture")(function* (input: {
  readonly serverEntrySource?: string;
  readonly resourcesPath?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mac-payload-test-" });
  const sourceDir = path.join(tempDir, "app-source");
  const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
  yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
  yield* fs.writeFileString(serverEntryPath, input.serverEntrySource ?? "console.log('server');\n");

  const stageDistDir = path.join(tempDir, "dist");
  const resourcesDir = path.join(
    stageDistDir,
    input.resourcesPath ?? "mac-arm64/T3 Code.app/Contents/Resources",
  );
  yield* fs.makeDirectory(resourcesDir, { recursive: true });
  yield* Effect.promise(() =>
    createPackageWithOptions(sourceDir, path.join(resourcesDir, "app.asar"), {}),
  );
  return { stageDistDir } as const;
});

// Two documents, like pnpm's own: the package manager first, then the workspace.
const SIDECAR_LOCKFILE = `---
lockfileVersion: '9.0'
importers:
  .:
    packageManagerDependencies: {}
snapshots: {}
---
lockfileVersion: '9.0'
importers:
  apps/server:
    dependencies:
      '@ff-labs/fff-node':
        specifier: 0.11.0
        version: 0.11.0(patch_hash=abc)
      transcribe-cpp:
        specifier: 0.4.1
        version: 0.4.1
snapshots:
  '@ff-labs/fff-bin-win32-x64@0.11.0': {}
  '@ff-labs/fff-node@0.11.0(patch_hash=abc)':
    optionalDependencies:
      '@ff-labs/fff-bin-win32-x64': 0.11.0
  transcribe-cpp@0.4.1:
    dependencies:
      koffi: 3.3.6
  koffi@3.3.6:
    optionalDependencies:
      '@koromix/koffi-win32-x64': 3.3.6
  '@koromix/koffi-win32-x64@3.3.6': {}
`;

const installSucceeded = ChildProcessSpawner.makeHandle({
  pid: ChildProcessSpawner.ProcessId(1),
  exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
  exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
  isRunning: Effect.succeed(false),
  kill: () => Effect.void,
  unref: Effect.succeed(Effect.void),
  stdin: Sink.drain,
  stdout: Stream.empty,
  stderr: Stream.empty,
  all: Stream.empty,
  getInputFd: () => Sink.drain,
  getOutputFd: () => Stream.empty,
});

/** Answers build tools with `reply`; git runs for real so source listings come from the temp repo. */
const buildToolSpawner = Effect.fn("test.buildToolSpawner")(function* (
  reply: (
    name: string,
    args: ReadonlyArray<string>,
  ) => Effect.Effect<{ readonly exitCode?: number; readonly stdout?: string }>,
) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return ChildProcessSpawner.make((command) => {
    if (!ChildProcess.isStandardCommand(command)) return spawner.spawn(command);
    const name = path.basename(command.command).replace(/\.(?:cmd|exe)$/iu, "");
    if (name === "git") return spawner.spawn(command);
    return reply(name, command.args.map(String)).pipe(
      Effect.map(({ exitCode = 0, stdout = "" }) => {
        const output = Stream.make(new TextEncoder().encode(stdout));
        return ChildProcessSpawner.makeHandle({
          ...installSucceeded,
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
          stdout: output,
          all: output,
        });
      }),
    );
  });
});

const makeFixtureRepo = Effect.fn("test.makeFixtureRepo")(function* (
  root: string,
  files: Record<string, string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(root, relativePath);
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, contents);
  }
  const created = yield* spawner.exitCode(
    ChildProcess.make("git", ["init", "--quiet"], { cwd: root }),
  );
  assert.equal(Number(created), 0);
});

/** Stages the sidecar with an install that only writes the given package versions. */
const stageSidecarFixture = Effect.fn("test.stageSidecarFixture")(function* (
  installed: Record<string, string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sidecar-pins-" });
  const serverDistDir = path.join(root, "dist");
  yield* fs.makeDirectory(serverDistDir);
  yield* fs.writeFileString(path.join(serverDistDir, "bin.mjs"), "");
  yield* fs.writeFileString(path.join(root, "pnpm-lock.yaml"), SIDECAR_LOCKFILE);
  const stageDir = path.join(root, "server");
  const install = Effect.gen(function* () {
    for (const [name, version] of Object.entries(installed)) {
      const packageDir = path.join(stageDir, "node_modules", name);
      yield* fs.makeDirectory(packageDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(packageDir, "package.json"),
        `{ "name": "${name}", "version": "${version}" }`,
      );
    }
    return installSucceeded;
  }).pipe(Effect.orDie);

  // The fixture has no native binaries, so packing fails after the install is checked.
  const error = yield* stageWindowsServerSidecar({
    stageRoot: root,
    repoRoot: root,
    serverDistDir,
    arch: "x64",
    appVersion: "1.2.3",
    runtimeExternalDependencies: { "@ff-labs/fff-node": "0.11.0", "transcribe-cpp": "0.4.1" },
    fffNodeVersion: "0.11.0",
    allowBuilds: {},
    patchedDependencies: {},
    overrides: {},
    asarPath: path.join(root, "out", "server.asar"),
    verbose: false,
  }).pipe(
    Effect.provideService(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make(() => install),
    ),
    Effect.flip,
  );
  const workspaceYaml = yield* fs.readFileString(path.join(stageDir, "pnpm-workspace.yaml"));
  return { error, workspaceYaml } as const;
});
const elfHeader = (machine: number) => {
  const header = new Uint8Array(64);
  header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  header[16] = 3;
  header[18] = machine & 0xff;
  header[19] = machine >> 8;
  return header;
};
const ELF_MACHINE_AARCH64 = 0xb7;

const makeLinuxPackagedAppFixture = Effect.fn("test.makeLinuxPackagedAppFixture")(
  function* (input: { readonly nativeElfMachine: number }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-linux-payload-test-" });
    const sourceDir = path.join(tempDir, "app-source");
    const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
    yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
    yield* fs.writeFileString(serverEntryPath, "console.log('server');\n");
    const nativePath = path.join(sourceDir, "node_modules/native/addon.node");
    yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
    yield* fs.writeFile(nativePath, elfHeader(input.nativeElfMachine));

    // x64 is electron-builder's default Linux arch, staged as plain linux-unpacked.
    const stageDistDir = path.join(tempDir, "dist");
    const resourcesDir = path.join(stageDistDir, "linux-unpacked/resources");
    yield* fs.makeDirectory(resourcesDir, { recursive: true });
    const asarPath = path.join(resourcesDir, "app.asar");
    yield* Effect.promise(() =>
      createPackageWithOptions(sourceDir, asarPath, { unpack: "*.node" }),
    );
    return { stageDistDir } as const;
  },
);

const services = Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer);

it.layer(services)("build-desktop-artifact", (it) => {
  it.effect("pins the sidecar's transitive dependencies to the lockfile", () =>
    Effect.gen(function* () {
      const { workspaceYaml } = yield* stageSidecarFixture({});
      const { overrides } = yield* Schema.decodeEffect(
        fromYaml(
          Schema.Struct({
            overrides: Schema.optional(Schema.Record(Schema.String, Schema.String)),
          }),
        ),
      )(workspaceYaml);
      assert.deepStrictEqual(overrides, {
        "@ff-labs/fff-bin-win32-x64": "0.11.0",
        "@ff-labs/fff-node": "0.11.0",
        "@koromix/koffi-win32-x64": "3.3.6",
        koffi: "3.3.6",
        "transcribe-cpp": "0.4.1",
      });
    }),
  );

  it.effect("fails the sidecar build when the install drifts from the lockfile", () =>
    Effect.gen(function* () {
      const { error } = yield* stageSidecarFixture({ koffi: "3.4.0", "transcribe-cpp": "0.4.1" });
      assert.include(error.message, "koffi@3.4.0 (lockfile: 3.3.6)");
      assert.notInclude(error.message, "transcribe-cpp@0.4.1 (");
    }),
  );

  it.effect(
    "builds web, server and desktop with the resolved version, restores changed manifests and preserves edits to matching ones",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-desktop-build-version-" });
        const packageJson = `{
          "name": "desktop-version-fixture",
          "version": "0.0.42",
          "scripts": { "build:desktop": "node build.cjs" }
        }`;
        yield* fs.writeFileString(path.join(root, "package.json"), packageJson);
        const version = "0.0.43-nightly.20260920.2018";
        const matchingPath = "packages/contracts/package.json";
        const originals = releasePackageFiles.map((relativePath, index) => ({
          relativePath,
          contents: `{ "version": "${relativePath === matchingPath ? version : `0.0.${index + 1}`}", "name": "${relativePath}" }\r\n`,
        }));
        const afterBuild = originals.map(({ relativePath, contents }) => ({
          relativePath,
          contents:
            relativePath === matchingPath
              ? `${JSON.stringify({ version, name: matchingPath, description: "edited during compilation" })}\n`
              : contents,
        }));
        for (const { relativePath, contents } of originals) {
          const filePath = path.join(root, relativePath);
          yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
          yield* fs.writeFileString(filePath, contents);
        }
        yield* fs.writeFileString(
          path.join(root, "build.cjs"),
          `require("node:fs").writeFileSync("version.txt", [
            process.env.APP_VERSION,
            process.env.CODEQOMPOSER_BUILD,
            require("./apps/web/package.json").version,
            require("./apps/server/package.json").version,
            require("./apps/desktop/package.json").version
          ].join("\\n"));
          const manifest = require("./${matchingPath}");
          manifest.description = "edited during compilation";
          require("node:fs").writeFileSync("${matchingPath}", JSON.stringify(manifest) + "\\n");`,
        );
        yield* buildDesktopBundles(root, version, false);
        assert.equal(
          yield* fs.readFileString(path.join(root, "version.txt")),
          [version, "1", version, version, version].join("\n"),
        );
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(yield* fs.readFileString(path.join(root, relativePath)), contents);
        }
        assert.equal(yield* fs.readFileString(path.join(root, "package.json")), packageJson);
        yield* fs.writeFileString(path.join(root, "build.cjs"), "process.exit(1);");
        const failure = yield* Effect.flip(buildDesktopBundles(root, "0.0.44", false));
        assert.instanceOf(failure, BuildCommandFailedError);
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(yield* fs.readFileString(path.join(root, relativePath)), contents);
        }
        const invalidPath = releasePackageFiles[releasePackageFiles.length - 1]!;
        yield* fs.writeFileString(path.join(root, invalidPath), "invalid manifest");
        // A successful child would leave a marker if partial alignment accidentally starts it.
        yield* fs.writeFileString(
          path.join(root, "build.cjs"),
          'require("node:fs").writeFileSync("unexpected-build.txt", "started");',
        );
        const alignmentFailure = yield* Effect.flip(buildDesktopBundles(root, "0.0.44", false));
        assert.instanceOf(alignmentFailure, ReleasePackageManifestError);
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(
            yield* fs.readFileString(path.join(root, relativePath)),
            relativePath === invalidPath ? "invalid manifest" : contents,
          );
        }
        assert.isFalse(yield* fs.exists(path.join(root, "unexpected-build.txt")));
        assert.isFalse(yield* fs.exists(path.join(root, ".desktop-build.lock")));
        assert.equal(yield* fs.readFileString(path.join(root, "package.json")), packageJson);
      }),
  );

  it.effect("reuses the local installer's web build and still builds the desktop", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-local-web-build-" });
      const manifest = `{ "version": "0.0.42" }\n`;
      yield* makeFixtureRepo(root, {
        ".gitignore": "node_modules/\napps/web/dist/\n",
        "package.json": manifest,
        "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
        "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
        "apps/web/src/main.tsx": "export {};\n",
        ...Object.fromEntries(releasePackageFiles.map((file) => [file, manifest])),
      });
      const calls: string[] = [];
      const spawner = yield* buildToolSpawner((_name, args) =>
        Effect.gen(function* () {
          if (args.some((arg) => arg.endsWith("local-web-build.ts"))) {
            calls.push("web build");
            const dist = path.join(root, "apps/web/dist");
            yield* fs.makeDirectory(dist, { recursive: true });
            yield* fs.writeFileString(path.join(dist, "index.html"), "web");
            yield* fs.writeFileString(
              args.at(-1)!,
              JSON.stringify([path.join(root, "apps/web/src/main.tsx")]),
            );
          } else if (args.includes("build:local")) {
            calls.push(args.join(" "));
          }
          return { stdout: "1.0.0\n" };
        }).pipe(Effect.orDie),
      );
      const build = buildDesktopBundles(root, "0.0.43", false, "0123456789ab").pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, {}),
      );

      yield* build;
      yield* build;

      const desktopBuild = "run --filter @t3tools/desktop --filter t3 build:local";
      assert.deepStrictEqual(calls, ["web build", desktopBuild, desktopBuild]);
      for (const file of releasePackageFiles) {
        assert.equal(yield* fs.readFileString(path.join(root, file)), manifest);
      }
    }),
  );

  it.effect("reuses the local resource monitor only while its sources match", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-local-monitor-" });
      yield* makeFixtureRepo(root, {
        ".gitignore": "node_modules/\nnative/resource-monitor/target/\nstage-*/\n",
        "native/resource-monitor/Cargo.toml": '[package]\nname = "t3-resource-monitor"\n',
        "native/resource-monitor/Cargo.lock": "version = 4\n",
        "native/resource-monitor/src/main.rs": "fn main() { 1; }\n",
      });
      const mainPath = path.join(root, "native/resource-monitor/src/main.rs");
      const modifiedAt = 1_700_000_000;
      yield* fs.utimes(mainPath, modifiedAt, modifiedAt);
      const defaultTargetDir = path.join(root, "native/resource-monitor/target");
      const calls: ReadonlyArray<string>[] = [];
      const spawner = yield* buildToolSpawner((name, args) =>
        Effect.gen(function* () {
          if (name === "cargo" && (args[0] === "build" || args[0] === "clean")) {
            calls.push(args);
          }
          if (name === "cargo" && args[0] === "build") {
            const flag = args.indexOf("--target-dir");
            const release = path.join(
              flag < 0 ? defaultTargetDir : args[flag + 1]!,
              "x86_64-pc-windows-msvc/release",
            );
            yield* fs.makeDirectory(release, { recursive: true });
            yield* fs.copyFile(mainPath, path.join(release, "t3-resource-monitor.exe"));
          }
          return { stdout: `${name} 1.90.0\nhost: x86_64-pc-windows-msvc\nrelease: 1.90.0\n` };
        }).pipe(Effect.orDie),
      );
      const stage = (folder: string, localFastCompression: boolean, reuse = false) =>
        Effect.gen(function* () {
          const stageResourcesDir = path.join(root, folder);
          yield* stageResourceMonitor({
            repoRoot: root,
            stageResourcesDir,
            platform: "win",
            arch: "x64",
            verbose: false,
            localFastCompression,
          });
          return yield* fs.readFileString(
            path.join(stageResourcesDir, "resource-monitor/t3-resource-monitor.exe"),
          );
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: reuse ? { T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR: "true" } : {},
              }),
            ),
          ),
        );

      yield* stage("stage-ordinary", false);
      assert.deepStrictEqual(calls, [
        [
          "build",
          "--locked",
          "--release",
          "--manifest-path",
          path.join(root, "native/resource-monitor/Cargo.toml"),
          "--target",
          "x86_64-pc-windows-msvc",
        ],
      ]);
      assert.isFalse(yield* fs.exists(path.join(root, "node_modules/.cache")));
      yield* stage("stage-reuse-flag", true, true);
      assert.equal(calls.length, 1);

      calls.length = 0;
      const first = yield* stage("stage-first", true);
      assert.equal(yield* stage("stage-second", true), first);
      assert.deepStrictEqual(
        calls.map((args) => args[0]),
        ["clean", "build"],
      );

      yield* fs.writeFileString(mainPath, "fn main() { 2; }\n");
      yield* fs.utimes(mainPath, modifiedAt, modifiedAt);
      assert.equal(yield* stage("stage-edited", true), "fn main() { 2; }\n");
      assert.deepStrictEqual(
        calls.map((args) => args[0]),
        ["clean", "build", "clean", "build"],
      );
    }),
  );

  it.effect("checks the Windows toolchain unless the resource monitor is supplied", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-windows-preflight-" });
      const python = path.join(root, "python");
      yield* fs.writeFileString(python, "");
      yield* fs.writeFileString(path.join(root, "libstd-fixture.rlib"), "");
      let visualStudioProbes = 0;
      const spawner = yield* buildToolSpawner((name) =>
        Effect.sync(() => {
          if (name !== "powershell") return { stdout: root };
          visualStudioProbes += 1;
          return { exitCode: 1 };
        }),
      );
      const preflight = (prebuilt: boolean) =>
        preflightWindowsDesktopBuild({
          arch: "x64",
          bundlesWslRuntime: false,
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: {
                  PYTHON: python,
                  T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR: String(prebuilt),
                },
              }),
            ),
          ),
        );

      yield* preflight(true);
      assert.equal(visualStudioProbes, 0);
      const error = yield* Effect.flip(preflight(false));
      assert.include(error.message, "Visual Studio Build Tools with C++");
      assert.equal(visualStudioProbes, 1);
    }),
  );

  it.effect("omits update feeds for pull request preview builds", () =>
    Effect.gen(function* () {
      const preview = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.33-pr.8182.1",
        false,
        false,
        undefined,
        undefined,
      );
      const release = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.33",
        false,
        false,
        undefined,
        undefined,
      );

      const previewChannel = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.41-preview.20260912.1589",
        false,
        false,
        undefined,
        undefined,
      );

      assert.isNull(preview.publish);
      assert.isNull(previewChannel.publish);
      const brandedBuild = (target: string, version: string) =>
        createBuildConfig(
          "win",
          target,
          version,
          false,
          false,
          undefined,
          undefined,
          false,
          "x64",
          [],
          { branded: true },
        );
      const fork = yield* brandedBuild("zip", "0.1.0");
      const setup = yield* brandedBuild("nsis", "0.1.0");
      const upstream = yield* createBuildConfig(
        "win",
        "zip",
        "0.1.0",
        false,
        false,
        undefined,
        undefined,
      );
      assert.equal(fork.appId, "com.codeqomposer.app");
      assert.equal(fork.productName, "codeQomposer");
      assert.equal(setup.appId, fork.appId);
      assert.notEqual(upstream.appId, fork.appId);
      assert.isNull(fork.publish);
      assert.notProperty(setup, "afterPack");
      assert.instanceOf(
        yield* Effect.flip(brandedBuild("nsis", "0.1.000a")),
        UnbrandedDesktopBuildError,
      );
      assert.include(setup.nsis, {
        perMachine: false,
        allowElevation: false,
        packElevateHelper: false,
        deleteAppDataOnUninstall: false,
        createStartMenuShortcut: true,
        runAfterFinish: false,
        shortcutName: "codeQomposer",
        uninstallDisplayName: "codeQomposer ${version}",
      });
      assert.equal(setup.artifactName, "codeQomposer-Setup-${version}-${arch}.${ext}");
      assert.equal(
        resolveDesktopBuildIconAssets("0.1.0", true).windowsIconIco,
        "assets/codeqomposer/codeqomposer-windows.ico",
      );
      assert.equal(resolveDesktopWebAssetBrand("0.1.0", true), "codeqomposer");
      assert.equal(resolveDesktopWebAssetBrand("0.1.0", false), "production");
      const patch = yield* brandedBuild("nsis", "0.1.1");
      assert.equal(patch.appId, setup.appId);
      assert.equal(patch.productName, setup.productName);
      assert.deepStrictEqual(patch.nsis, setup.nsis);
      // GITHUB_REPOSITORY is set here and must never reach a codeQomposer feed.
      const releaseFeed = (
        target: string,
        version: string,
        mockUpdates: boolean,
        ...keys: ReadonlyArray<string>
      ) =>
        createBuildConfig(
          "win",
          target,
          version,
          false,
          mockUpdates,
          4141,
          undefined,
          false,
          "x64",
          [],
          { branded: true, updateKeys: keys },
        ).pipe(Effect.map((config) => config.publish));
      const feed = (url: string) => [
        { provider: "generic", url, channel: "latest", useMultipleRangeRequest: false },
      ];
      const key = () =>
        NodeCrypto.generateKeyPairSync("ed25519")
          .publicKey.export({ type: "spki", format: "der" })
          .toString("base64");
      const current = key();
      assert.isNull(yield* releaseFeed("nsis", "0.1.0", false));
      for (const keys of [["not a key"], [current, "not a key"], [current, current]]) {
        const refused = yield* releaseFeed("nsis", "0.1.0", false, ...keys).pipe(
          Effect.asVoid,
          Effect.flip,
        );
        assert.instanceOf(refused, TrustedUpdateKeysError);
      }
      assert.deepStrictEqual(
        yield* releaseFeed("nsis", "0.1.0", false, current, key()),
        feed("https://github.com/ExtraHighEffort-Labs/codeQomposer/releases/download/update-feed"),
      );
      assert.deepStrictEqual(
        yield* releaseFeed("nsis", "0.1.0", true),
        feed("http://localhost:4141"),
      );
      assert.isNull(yield* releaseFeed("zip", "0.1.0", false, current));
      assert.isNull(yield* releaseFeed("zip", "0.1.1", true, current));
      assert.deepStrictEqual(release.publish, [
        {
          provider: "github",
          owner: "pingdotgg",
          repo: "t3code",
          releaseType: "release",
        },
      ]);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: "pingdotgg/t3code" } }),
        ),
      ),
    ),
  );

  it.effect("lets only a mock-updates build trust a development update key", () =>
    Effect.gen(function* () {
      const build = {
        version: "0.1.0",
        branded: true,
        platform: "win",
        target: "nsis",
        arch: "x64",
      };
      const resolve = (mockUpdates: boolean, mockUpdateKey: string | undefined) =>
        resolveMockUpdateMetadata(build, {
          mockUpdates,
          mockUpdateServerPort: 4141,
          mockUpdateKey,
        });
      const key = NodeCrypto.generateKeyPairSync("ed25519")
        .publicKey.export({ type: "spki", format: "der" })
        .toString("base64");

      assert.equal((yield* Effect.flip(resolve(false, key))).reason, "release-build");
      assert.equal((yield* Effect.flip(resolve(true, undefined))).reason, "missing");
      assert.equal((yield* Effect.flip(resolve(true, "not a key"))).reason, "invalid");
      assert.isUndefined(yield* resolve(false, undefined));
      assert.deepEqual(yield* resolve(true, key), {
        publicKey: key,
        url: "http://localhost:4141",
      });
    }),
  );

  it.effect("refuses a local build that could sign, publish or pass for a release", () =>
    Effect.gen(function* () {
      type BuildInput = Parameters<typeof resolveBuildOptions>[0];
      const repoRoot = NodePath.resolve(import.meta.dirname, "..");
      const resolve = (options: Partial<BuildInput>, env: Record<string, string> = {}) =>
        resolveBuildOptions({
          platform: Option.some("win"),
          target: Option.none(),
          arch: Option.some("x64"),
          buildVersion: Option.some("0.1.0"),
          outputDir: Option.none(),
          skipBuild: Option.none(),
          keepStage: Option.none(),
          signed: Option.none(),
          verbose: Option.none(),
          mockUpdates: Option.none(),
          mockUpdateServerPort: Option.none(),
          mockUpdateKey: Option.none(),
          wslRuntime: Option.none(),
          localFastCompression: Option.some(true),
          ...options,
        }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))));

      const local = yield* resolve({}, { CI: "false", GITHUB_ACTIONS: "0" });
      assert.isTrue(local.localFastCompression);
      assert.equal(NodePath.relative(repoRoot, local.outputDir), "release-local");

      const fs = yield* FileSystem.FileSystem;
      const alias = NodePath.resolve(yield* fs.makeTempDirectoryScoped());
      const redirected = yield* resolve({
        outputDir: Option.some(NodePath.join(alias, "new-output")),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          realPath: (file) =>
            file === alias ? Effect.succeed(NodePath.join(repoRoot, "release")) : fs.realPath(file),
        }),
        Effect.flip,
      );
      assert.equal(redirected._tag === "LocalBuildError" && redirected.reason, "release-folder");

      const refusals: ReadonlyArray<
        readonly [reason: string, options: Partial<BuildInput>, env?: Record<string, string>]
      > = [
        ["target", { platform: Option.some("linux") }],
        ["target", { target: Option.some("zip") }],
        ["signed", { signed: Option.some(true) }],
        ["signed", {}, { T3CODE_DESKTOP_SIGNED: "true" }],
        ["mock-updates", { mockUpdates: Option.some(true) }],
        ["mock-updates", {}, { T3CODE_DESKTOP_MOCK_UPDATE_KEY: "key" }],
        ["ci", {}, { CI: "true" }],
        ["ci", {}, { GITHUB_ACTIONS: "true" }],
        ["ci", {}, { CODEBUILD_BUILD_ID: "project:1" }],
        ["untrusted-bundle", {}, { T3CODE_DESKTOP_UNTRUSTED_BUNDLE: "true" }],
        ["release-folder", { outputDir: Option.some("release") }],
        ["release-folder", { outputDir: Option.some("release/local") }],
        [
          "release-folder",
          {},
          { T3CODE_DESKTOP_OUTPUT_DIR: NodePath.join(repoRoot, "release-mock") },
        ],
        ...(NodePath.sep === "\\"
          ? [["release-folder", { outputDir: Option.some("RELEASE") }] as const]
          : []),
      ];
      for (const [reason, options, env] of refusals) {
        const refused = yield* Effect.flip(resolve(options, env));
        assert.equal(
          refused._tag === "LocalBuildError" ? refused.reason : refused._tag,
          reason,
          JSON.stringify({ options, env }),
        );
      }

      const ordinary = yield* resolve(
        { localFastCompression: Option.none() },
        { CI: "true", T3CODE_DESKTOP_SIGNED: "true" },
      );
      assert.isFalse(ordinary.localFastCompression);
      assert.isTrue(ordinary.signed);
      assert.equal(NodePath.relative(repoRoot, ordinary.outputDir), "release");
    }),
  );

  it.effect("names and marks a local installer apart from a release, without a feed", () =>
    Effect.gen(function* () {
      const build = (options: {
        readonly local?: boolean;
        readonly branded?: boolean;
        readonly target?: string;
        readonly signed?: boolean;
        readonly mockUpdates?: boolean;
      }) =>
        createBuildConfig(
          "win",
          options.target ?? "nsis",
          "0.1.0",
          options.signed ?? false,
          options.mockUpdates ?? false,
          undefined,
          undefined,
          false,
          "x64",
          [],
          { branded: options.branded ?? true, localFastCompression: options.local ?? false },
        );

      const local = yield* build({ local: true });
      const release = yield* build({});
      assert.equal(local.artifactName, "codeQomposer-Local-Setup-${version}-${arch}.${ext}");
      assert.equal(release.artifactName, "codeQomposer-Setup-${version}-${arch}.${ext}");
      assert.isNull(local.publish);
      assert.isNotNull(release.publish);
      assert.notProperty(release.win, "legalTrademarks");
      const { artifactName, publish, win } = release;
      assert.deepStrictEqual(local.win, {
        ...(win as Record<string, unknown>),
        legalTrademarks: LOCAL_BUILD_MARK,
      });
      assert.deepStrictEqual({ ...local, artifactName, publish, win }, release);

      for (const [options, reason] of [
        [{ target: "zip" }, "target"],
        [{ branded: false }, "unbranded"],
        [{ signed: true }, "signed"],
        [{ mockUpdates: true }, "mock-updates"],
      ] as const) {
        const refused = yield* Effect.flip(build({ local: true, ...options }));
        assert.equal(refused._tag === "LocalBuildError" ? refused.reason : refused._tag, reason);
      }
    }),
  );

  it("changes electron-builder's environment only for a local build", () => {
    const ambient = {
      Path: "C:\\tools",
      ELECTRON_BUILDER_COMPRESSION_LEVEL: "5",
      Electron_Builder_Compression_Level: "9",
      CSC_LINK: "set",
      Csc_Key_Password: "set",
      CSC_IDENTITY_AUTO_DISCOVERY: "true",
      WIN_CSC_LINK: "set",
      AZURE_CLIENT_SECRET: "set",
      GH_TOKEN: "set",
      github_token: "set",
      GITLAB_TOKEN: "set",
      KEYGEN_TOKEN: "set",
      BITBUCKET_TOKEN: "set",
      BT_TOKEN: "set",
    };
    const before = { ...ambient };

    assert.deepStrictEqual(resolveElectronBuilderEnv(ambient, true), {
      Path: "C:\\tools",
      CSC_IDENTITY_AUTO_DISCOVERY: "false",
      ELECTRON_BUILDER_COMPRESSION_LEVEL: "1",
    });
    assert.deepStrictEqual(resolveElectronBuilderEnv(ambient, false), before);
  });

  it.effect("packages every platform with Node inspector flags off and run-as-Node left on", () =>
    Effect.gen(function* () {
      const fuses = (platform: "mac" | "linux" | "win", target: string, signed: boolean) =>
        createBuildConfig(platform, target, "0.0.33", signed, false, undefined, undefined).pipe(
          Effect.map((config) => config.electronFuses),
        );

      // The desktop app starts its server and the `t3` shim by running its own binary as Node.
      assert.deepEqual(yield* fuses("linux", "AppImage", false), {
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: false,
      });
      assert.deepEqual(yield* fuses("win", "nsis", false), {
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: false,
      });
      // Nothing signs an unsigned macOS build after the flip, so the flip re-signs it ad hoc.
      assert.deepEqual(yield* fuses("mac", "dmg", false), {
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: true,
      });
      assert.deepEqual(yield* fuses("mac", "dmg", true), {
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: false,
      });
    }),
  );

  it.effect("names updatable AppImages without a version and apart per channel", () =>
    Effect.gen(function* () {
      const appImageName = (version: string) =>
        createBuildConfig("linux", "AppImage", version, false, false, undefined, undefined).pipe(
          Effect.map((config) => (config.appImage as { artifactName: string }).artifactName),
        );

      const stable = yield* appImageName("0.0.37");
      const nightly = yield* appImageName("0.0.38-nightly.20261026.3740");

      assert.notInclude(stable, "${version}");
      assert.notInclude(nightly, "${version}");
      assert.notEqual(stable, nightly);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: "pingdotgg/t3code" } }),
        ),
      ),
    ),
  );

  // pnpm writes "set this to true or false" placeholders into allowBuilds when a
  // tarball changes. pnpm ignores them, but the release build decode rejects them.
  it.effect("decodes the repo allowBuilds and every file: tarball it names exists", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { allowBuilds = {} } = yield* readWorkspaceConfig();
      const repoRoot = path.join(import.meta.dirname, "..");
      for (const key of Object.keys(allowBuilds)) {
        const tarball = key.split("@file:")[1]?.replace(/\(patch_hash=[a-f0-9]+\)$/, "");
        if (tarball === undefined) continue;
        assert.isTrue(
          yield* fs.exists(path.join(repoRoot, tarball)),
          `allowBuilds names a missing tarball: ${key}`,
        );
      }
    }),
  );

  // StdUtils 1.14 frees msvcrt's argv at exit, so any installer or uninstaller that parses its
  // arguments through it dies with 0xC0000374 where heap termination is on.
  it.effect("keeps StdUtils argument parsing out of the Windows installer scripts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const requireFromDesktop = NodeModule.createRequire(
        NodePath.join(import.meta.dirname, "../apps/desktop/package.json"),
      );
      const requireFromBuilder = NodeModule.createRequire(
        requireFromDesktop.resolve("electron-builder"),
      );
      const generatorPath = requireFromBuilder.resolve(
        "app-builder-lib/out/targets/nsis/nsisScriptGenerator.js",
      );
      const { NsisScriptGenerator } = requireFromBuilder(generatorPath) as {
        NsisScriptGenerator: new () => { flags(names: string[]): void; build(): string };
      };
      const generator = new NsisScriptGenerator();
      generator.flags(["updated"]);
      const templatesDir = NodePath.join(
        NodePath.dirname(generatorPath),
        "../../../templates/nsis",
      );
      const scripts: Record<string, string> = {
        "generated flags": generator.build(),
        "our installer.nsh": yield* fs.readFileString(
          NodePath.join(import.meta.dirname, "../apps/desktop/resources/installer.nsh"),
        ),
      };
      for (const file of yield* fs.readDirectory(templatesDir, { recursive: true })) {
        if (!/\.(?:nsh|nsi)$/.test(file) || NodePath.basename(file) === "StdUtils.nsh") continue;
        scripts[file] = yield* fs.readFileString(NodePath.join(templatesDir, file));
      }
      const argvParsing = /\$\{StdUtils\.(?:Get|Test)Parameter\}|StdUtils::(?:Get|Test)Parameter\b/;
      assert.isAbove(Object.keys(scripts).length, 10);
      assert.deepStrictEqual(
        Object.keys(scripts).filter((name) => argvParsing.test(scripts[name] ?? "")),
        [],
      );
    }),
  );

  it("stages only the externals of both bundles in merged packages", () => {
    assert.deepStrictEqual(
      resolveMergedStageDependencies({
        platform: "mac",
        serverDependencies: {
          "@cursor/sdk": "1.0.22",
          "@anthropic-ai/claude-agent-sdk": "^0.3.170",
          "@ff-labs/fff-node": "0.9.4",
          "@opencode-ai/sdk": "^1.3.15",
          "@pierre/diffs": "1.3.0",
          "node-pty": "1.1.0",
        },
        desktopDependencies: {
          "@napi-rs/keyring": "1.3.0",
          "playwright-core": "1.60.0",
        },
        arch: "arm64",
        fffNodeVersion: "0.9.4",
      }),
      {
        "@cursor/sdk": "1.0.22",
        "@ff-labs/fff-node": "0.9.4",
        "node-pty": "1.1.0",
        "@napi-rs/keyring": "1.3.0",
        "playwright-core": "1.60.0",
        "@ff-labs/fff-bin-darwin-arm64": "0.9.4",
      },
    );

    assert.deepStrictEqual(
      resolveMergedStageDependencies({
        platform: "linux",
        serverDependencies: { "@ff-labs/fff-node": "0.9.4", "node-pty": "1.1.0", effect: "4.0.0" },
        desktopDependencies: { "@crowecawcaw/xa11y": "0.13.0" },
        arch: "x64",
        fffNodeVersion: "0.9.4",
      }),
      {
        "@ff-labs/fff-node": "0.9.4",
        "node-pty": "1.1.0",
        "@crowecawcaw/xa11y": "0.13.0",
        "@ff-labs/fff-bin-linux-x64-gnu": "0.9.4",
      },
    );
  });

  it.effect("ships Cursor platform assets outside asar for spawning and native loading", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cursor-helpers-" });
        const nodeModules = path.join(root, "node_modules");
        const destination = path.join(root, "resources/node_modules/@cursor");
        const cursorDirectory = symlinksSupported
          ? path.join(root, "store/@cursor")
          : path.join(nodeModules, "@cursor");
        yield* fs.makeDirectory(path.join(cursorDirectory, "sdk"), { recursive: true });
        if (symlinksSupported) {
          yield* fs.makeDirectory(path.join(nodeModules, "@cursor"), { recursive: true });
          yield* fs.symlink(
            path.join(cursorDirectory, "sdk"),
            path.join(nodeModules, "@cursor/sdk"),
          );
        }
        const helpers = [
          "sdk-darwin-arm64/bin/rg",
          "sdk-darwin-arm64/bin/cursorsandbox",
          "sdk-darwin-arm64/vendor/tree-sitter/index.js",
          "sdk-darwin-arm64/vendor/tree-sitter/binding.node",
          "sdk-darwin-arm64/vendor/tree-sitter-bash/binding.node",
          "sdk-darwin-arm64/package.json",
          "sdk-win32-x64/bin/rg.exe",
        ];
        for (const helper of helpers) {
          const source = path.join(cursorDirectory, helper);
          yield* fs.makeDirectory(path.dirname(source), { recursive: true });
          yield* fs.writeFileString(source, "fixture helper", { mode: 0o755 });
        }
        yield* stageCursorSdkPlatformPackages(nodeModules, destination);
        for (const helper of helpers) {
          assert.equal(yield* fs.readFileString(path.join(destination, helper)), "fixture helper");
          const packagedPath = `node_modules/@cursor/${helper}`;
          assert.isTrue(
            DESKTOP_FILE_EXCLUSIONS.some((glob) =>
              NodePath.matchesGlob(packagedPath, glob.slice(1)),
            ),
          );
          assert.isTrue(
            WINDOWS_SERVER_ASAR_IGNORE_GLOBS.some((glob) =>
              NodePath.matchesGlob(packagedPath, glob),
            ),
          );
        }
      }),
    ),
  );

  it.each([
    ["third-party source in pnpm patches", "patches/@cursor__sdk@1.5.5.patch"],
    ["build machine paths in pnpm's install record", "node_modules/.modules.yaml"],
    ["build machine paths in pnpm's state", "node_modules/.pnpm-workspace-state-v1.json"],
  ])("keeps %s out of the packaged app and server", (_, file) => {
    assert.isTrue(
      DESKTOP_FILE_EXCLUSIONS.some((glob) => NodePath.matchesGlob(file, glob.slice(1))),
    );
    assert.isTrue(
      WINDOWS_SERVER_ASAR_IGNORE_GLOBS.some((glob) => NodePath.matchesGlob(file, glob)),
    );
  });

  it("drops the other architecture's Darwin prebuilds from single-architecture Mac builds", () => {
    const excludes = (arch: "arm64" | "x64" | "universal", file: string) =>
      resolveMacFileExclusions(arch).some((glob) => NodePath.matchesGlob(file, glob.slice(1)));
    const x64 = [
      "node_modules/node-pty/prebuilds/darwin-x64/pty.node",
      "node_modules/objc-js/prebuilds/darwin-x64/node.napi.node",
    ];
    const arm64 = [
      "node_modules/node-pty/prebuilds/darwin-arm64/pty.node",
      "node_modules/objc-js/prebuilds/darwin-arm64/node.napi.armv8.node",
    ];

    for (const file of x64) {
      assert.isTrue(excludes("arm64", file), file);
      assert.isFalse(excludes("x64", file), file);
      assert.isFalse(excludes("universal", file), file);
    }
    for (const file of arm64) {
      assert.isTrue(excludes("x64", file), file);
      assert.isFalse(excludes("arm64", file), file);
      assert.isFalse(excludes("universal", file), file);
    }
  });

  it.effect("unpacks target Windows natives while excluding the other architecture", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-windows-architecture-test-",
        });
        const sourceDir = path.join(tempDir, "server");
        const nativeFiles = [
          "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
          "node_modules/node-pty/prebuilds/win32-arm64/conpty/OpenConsole.exe",
          "node_modules/node-pty/third_party/conpty/1.0.0/win10-x64/OpenConsole.exe",
          "node_modules/node-pty/third_party/conpty/1.0.0/win10-arm64/OpenConsole.exe",
          "node_modules/node-pty/prebuilds/win32-x64/pty.node",
          "node_modules/node-pty/prebuilds/linux-x64/pty.node",
        ];

        for (const nativeFile of nativeFiles) {
          const nativePath = path.join(sourceDir, nativeFile);
          yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
          yield* fs.writeFileString(nativePath, nativeFile.includes("linux") ? "\x7fELF" : "MZ");
        }

        const asarPath = path.join(tempDir, "server.asar");
        yield* packWindowsServerAsar({ sourceDir, asarPath, arch: "x64" });
        const unpackedRoot = `${asarPath}.unpacked`;

        assert.isTrue(
          yield* fs.exists(
            path.join(
              unpackedRoot,
              "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
            ),
          ),
        );
        assert.isTrue(
          yield* fs.exists(
            path.join(unpackedRoot, "node_modules/node-pty/prebuilds/win32-x64/pty.node"),
          ),
        );
        assert.isFalse(
          yield* fs.exists(path.join(unpackedRoot, "node_modules/node-pty/prebuilds/linux-x64")),
        );
        assert.equal(
          extractFile(
            asarPath,
            path.join("node_modules", "node-pty", "prebuilds", "linux-x64", "pty.node"),
          ).toString(),
          "\x7fELF",
        );
        assert.isFalse(
          yield* fs.exists(path.join(unpackedRoot, "node_modules/node-pty/prebuilds/win32-arm64")),
        );
        assert.isFalse(
          yield* fs.exists(
            path.join(unpackedRoot, "node_modules/node-pty/third_party/conpty/1.0.0/win10-arm64"),
          ),
        );
      }),
    ),
  );

  // The fixture's t3code.exe is a text placeholder, not an executable. These
  // cases reach the native-load probe, so pin only that host-platform check to
  // Linux. Host-native paths and the real Windows tar/archive checks still run.
  it.effect("validates every ASAR-unpacked native in the packaged Windows payload", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const result = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        });

        const secondAsarPath = path.join(path.dirname(fixture.generatedAsarPath), "second.asar");
        yield* packWindowsServerAsar({
          sourceDir: fixture.sourceDir,
          asarPath: secondAsarPath,
          arch: "x64",
        });
        const [firstAsar, secondAsar] = yield* Effect.all([
          fs.readFile(fixture.generatedAsarPath),
          fs.readFile(secondAsarPath),
        ]);

        assert.equal(result.packagedAppDir, fixture.packagedAppDir);
        assert.deepStrictEqual(result.unpackedFiles, ["node_modules/native/addon.node"]);
        assert.isBelow(result.fileCount, WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT);
        assert.deepStrictEqual(secondAsar, firstAsar);
      }),
    ).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each(["x64"] as const)(
    "accepts an embedded archive with the Linux %s node-pty prebuild",
    (targetArch) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeWindowsPayloadFixture({
            copyUnpackedNatives: true,
            wslRuntime: "valid",
            targetArch,
            ptyPrebuildArch: targetArch,
          });
          const result = yield* validateWindowsPackagedPayload({
            stageDistDir: fixture.stageDistDir,
            appExecutableName: fixture.appExecutableName,
            targetArch,
            appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
            expectWslRuntime: true,
          });

          assert.equal(result.packagedAppDir, fixture.packagedAppDir);
        }),
      ).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each(["x64"] as const)(
    "rejects a node-pty prebuild for the wrong architecture in a Linux %s archive",
    (targetArch) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeWindowsPayloadFixture({
            copyUnpackedNatives: true,
            wslRuntime: "valid",
            targetArch,
            ptyPrebuildArch: targetArch === "x64" ? "arm64" : "x64",
          });
          const error = yield* validateWindowsPackagedPayload({
            stageDistDir: fixture.stageDistDir,
            appExecutableName: fixture.appExecutableName,
            targetArch,
            appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
            expectWslRuntime: true,
          }).pipe(Effect.flip);

          assert.instanceOf(error, WindowsPackagedPayloadValidationError);
          assert.equal(error.reason, "wsl-runtime-invalid");
        }),
      ),
  );

  it.effect("rejects a Windows package missing its expected WSL runtime", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
          expectWslRuntime: true,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "wsl-runtime-missing");
      }),
    ),
  );

  it.effect("rejects an embedded archive without the Linux node-pty binary", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          wslRuntime: "missing-pty",
        });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
          expectWslRuntime: true,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "wsl-runtime-invalid");
        assert.deepStrictEqual(error.missingFiles, [
          `${wslRuntimeArchiveStem(WINDOWS_PAYLOAD_FIXTURE_VERSION, "x64")}/node_modules/node-pty/build/Release/pty.node`,
          `${wslRuntimeArchiveStem(WINDOWS_PAYLOAD_FIXTURE_VERSION, "x64")}/node_modules/node-pty/prebuilds/linux-x64/pty.node`,
        ]);
      }),
    ),
  );

  it.effect("rejects a packaged sidecar whose ASAR-unpacked native is missing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: false });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "unpacked-native-missing");
        assert.deepStrictEqual(error.missingFiles, [
          "server.asar.unpacked/node_modules/native/addon.node",
        ]);
      }),
    ),
  );

  it.effect("rejects a Windows payload that regresses above the file-count budget", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
          fileLimit: 2,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "file-limit-exceeded");
        assert.isAbove(error.fileCount ?? 0, 2);
      }),
    ),
  );

  it.effect("rejects a sidecar whose extracted server bundle cannot resolve", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          serverEntrySource: 'import "t3code-deliberately-missing-package";\n',
        });
        const error = yield* verifyPackagedBundleIsSelfContained({
          asarPath: path.join(fixture.packagedAppDir, "resources", WINDOWS_SERVER_ASAR_RESOURCE),
          verbose: false,
        }).pipe(Effect.flip);

        assert.instanceOf(error, BundleNotSelfContainedError);
        assert.include(error.output, "t3code-deliberately-missing-package");
      }),
    ),
  );

  it.effect("rejects a Linux x64 app whose unpacked native is an aarch64 ELF", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeLinuxPackagedAppFixture({
          nativeElfMachine: ELF_MACHINE_AARCH64,
        });
        const exit = yield* validateLinuxPackagedPayload({
          stageDistDir: fixture.stageDistDir,
        }).pipe(Effect.exit);

        assert.isTrue(Exit.isFailure(exit), "validation accepted an aarch64 native in the x64 app");
        if (Exit.isFailure(exit)) {
          assert.include(Cause.pretty(exit.cause), "node_modules/native/addon.node");
        }
      }),
    ),
  );

  it.effect("rejects a macOS app whose packaged server bundle cannot resolve", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makePackagedAppFixture({
          serverEntrySource: 'import "t3code-deliberately-missing-package";\n',
        });
        const error = yield* validateMacPackagedPayload({
          stageDistDir: fixture.stageDistDir,
        }).pipe(Effect.flip);

        assert.instanceOf(error, BundleNotSelfContainedError);
        assert.include(error.output, "t3code-deliberately-missing-package");
      }),
    ),
  );

  it.effect("never runs an untrusted macOS bundle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const marker = path.join(yield* fs.makeTempDirectoryScoped(), "ran");
        const fixture = yield* makePackagedAppFixture({
          serverEntrySource: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "");\n`,
        });
        yield* validateMacPackagedPayload({ stageDistDir: fixture.stageDistDir });
        assert.isFalse(yield* fs.exists(marker));
      }),
    ).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { T3CODE_DESKTOP_UNTRUSTED_BUNDLE: "true" } }),
        ),
      ),
    ),
  );

  it("derives macOS passkey signing configuration from the Clerk publishable key", () => {
    const configuration = resolveMacPasskeySigningConfiguration({
      T3CODE_APPLE_TEAM_ID: "abc1234567",
      T3CODE_MACOS_PROVISIONING_PROFILE: "/tmp/t3code.provisionprofile",
      T3CODE_CLERK_PUBLISHABLE_KEY: `pk_test_${btoa("example.clerk.accounts.dev$")}`,
    });

    assert.deepStrictEqual(configuration, {
      appId: "com.t3tools.t3code",
      teamId: "ABC1234567",
      rpDomains: ["example.clerk.accounts.dev"],
      provisioningProfilePath: "/tmp/t3code.provisionprofile",
    });
  });

  it("normalizes explicit macOS passkey RP domains and renders required entitlements", () => {
    const configuration = resolveMacPasskeySigningConfiguration({
      T3CODE_APPLE_TEAM_ID: "ABC1234567",
      T3CODE_MACOS_PROVISIONING_PROFILE: "/tmp/t3code.provisionprofile",
      T3CODE_CLERK_PASSKEY_RP_DOMAINS:
        " Clerk.Example.com,example.clerk.accounts.dev,clerk.example.com ",
    });
    const entitlements = renderMacPasskeyEntitlements(configuration, {
      touchIdKeychainAccessGroup: undefined,
      browserPasskeys: false,
    });

    assert.deepStrictEqual(configuration.rpDomains, [
      "clerk.example.com",
      "example.clerk.accounts.dev",
    ]);
    assert.include(entitlements, "<string>ABC1234567.com.t3tools.t3code</string>");
    assert.include(entitlements, "<string>webcredentials:clerk.example.com</string>");
    assert.include(entitlements, "<string>webcredentials:example.clerk.accounts.dev</string>");
    assert.include(entitlements, "<key>com.apple.security.cs.allow-jit</key>");
    assert.match(
      entitlements,
      /<key>com\.apple\.security\.automation\.apple-events<\/key>\s*<true\/>/u,
    );
    assert.match(entitlements, /<key>com\.apple\.security\.device\.camera<\/key>\s*<true\/>/u);
    assert.match(entitlements, /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/u);
    assert.notInclude(entitlements, "keychain-access-groups");
    assert.notInclude(entitlements, "com.apple.developer.web-browser.public-key-credential");
  });

  it("grants in-app browser passkey entitlements only when the provisioning profile does", () => {
    const configuration = { appId: "com.t3tools.t3code", teamId: "ABC1234567" };
    const profile = (entitlements: string, outside = "") =>
      `0\x82\x1f\x9a\x06\t*\x86H<?xml version="1.0"?><plist version="1.0"><dict>${outside}<key>Entitlements</key><dict>${entitlements}</dict></dict></plist>\x00\x01`;
    const teamWildcardGroups = `<key>keychain-access-groups</key>
      <array>
        <string>ABC1234567.*</string>
        <string>com.apple.token</string>
      </array>`;

    assert.deepStrictEqual(resolveMacWebAuthnEntitlements(profile(""), configuration), {
      touchIdKeychainAccessGroup: undefined,
      browserPasskeys: false,
    });
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile("<key>keychain-access-groups</key><array><string>OTHERTEAM1.*</string></array>"),
        configuration,
      ),
      { touchIdKeychainAccessGroup: undefined, browserPasskeys: false },
    );
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile(
          `<!-- ${teamWildcardGroups}
          <key>com.apple.developer.web-browser.public-key-credential</key><true/> -->
          <key>com.apple.developer.web-browser.public-key-credential</key><false/>`,
          teamWildcardGroups,
        ),
        configuration,
      ),
      { touchIdKeychainAccessGroup: undefined, browserPasskeys: false },
    );
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile(
          `${teamWildcardGroups}
          <key>com.apple.developer.web-browser.public-key-credential</key>
          <true/>`,
        ),
        configuration,
      ),
      {
        touchIdKeychainAccessGroup: "ABC1234567.com.t3tools.t3code.webauthn",
        browserPasskeys: true,
      },
    );

    const entitlements = renderMacPasskeyEntitlements(
      { ...configuration, rpDomains: ["clerk.example.com"], provisioningProfilePath: "" },
      resolveMacWebAuthnEntitlements(
        profile(
          `${teamWildcardGroups}<key>com.apple.developer.web-browser.public-key-credential</key><true/>`,
        ),
        configuration,
      ),
    );
    assert.match(
      entitlements,
      /<key>keychain-access-groups<\/key>\s*<array>\s*<string>ABC1234567\.com\.t3tools\.t3code\.webauthn<\/string>\s*<\/array>/u,
    );
    assert.match(
      entitlements,
      /<key>com\.apple\.developer\.web-browser\.public-key-credential<\/key>\s*<true\/>/u,
    );
  });

  it.effect("signs Windows builds with signtool on Windows and the jsign hook elsewhere", () =>
    Effect.gen(function* () {
      const signedWinConfig = (hostPlatform: string) =>
        createBuildConfig("win", "nsis", "1.2.3", true, false, undefined, undefined).pipe(
          Effect.map((config) => config.win as Record<string, unknown>),
          Effect.provideService(HostProcess.Platform, hostPlatform),
        );

      const onWindows = yield* signedWinConfig("win32");
      assert.equal((onWindows.azureSignOptions as Record<string, unknown>).publisherName, "T3");
      assert.notProperty(onWindows, "signtoolOptions");

      const onLinux = yield* signedWinConfig("linux");
      assert.notProperty(onLinux, "azureSignOptions");
      const signtoolOptions = onLinux.signtoolOptions as Record<string, unknown>;
      assert.match(signtoolOptions.sign as string, /scripts[\\/]lib[\\/]windows-jsign\.ts$/);
      assert.deepStrictEqual(signtoolOptions.signingHashAlgorithms, ["sha256"]);
      assert.deepStrictEqual(signtoolOptions.publisherName, ["T3"]);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: {
              AZURE_TRUSTED_SIGNING_PUBLISHER_NAME: "T3",
              AZURE_TRUSTED_SIGNING_ENDPOINT: "https://eus.codesigning.azure.net/",
              AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME: "profile",
              AZURE_TRUSTED_SIGNING_ACCOUNT_NAME: "account",
            },
          }),
        ),
      ),
    ),
  );

  it.effect("stages the Linux CLI archive verbatim with its SHA-256 sidecar", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-wsl-runtime-stage-" });
        const sourceArchivePath = yield* makeLinuxCliArchiveFixture({
          root,
          stem: "t3-1.2.3-linux-x64",
        });
        const stageAppDir = path.join(root, "app");
        const archivePath = path.join(stageAppDir, WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE.from);
        const hashPath = path.join(stageAppDir, WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE.from);

        yield* stageWslRuntimeArchive({ sourceArchivePath, archivePath, hashPath });

        const [source, staged] = yield* Effect.all([
          fs.readFile(sourceArchivePath),
          fs.readFile(archivePath),
        ]);
        assert.deepStrictEqual(staged, source);
        const hash = yield* fs.readFileString(hashPath);
        assert.equal(hash, `${NodeCrypto.createHash("sha256").update(source).digest("hex")}\n`);
      }),
    ),
  );

  it.effect("refuses to prune onnxruntime-node bindings that resolve outside the stage", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-stage-gvs-guard-" });
        const externalStore = path.join(root, "global-virtual-store/onnxruntime-node");
        const stageDir = path.join(root, "stage");

        yield* fs.makeDirectory(path.join(externalStore, "bin/napi-v6/linux/x64"), {
          recursive: true,
        });
        yield* fs.makeDirectory(path.join(externalStore, "bin/napi-v6/darwin/arm64"), {
          recursive: true,
        });
        yield* fs.writeFileString(
          path.join(externalStore, "bin/napi-v6/darwin/arm64/onnxruntime_binding.node"),
          "darwin-binary",
        );
        yield* fs.makeDirectory(path.join(stageDir, "node_modules"), { recursive: true });

        if (symlinksSupported) {
          yield* fs.symlink(externalStore, path.join(stageDir, "node_modules/onnxruntime-node"));

          const exit = yield* Effect.exit(pruneOnnxBindings(stageDir, "linux", "x64"));
          assert.isTrue(Exit.isFailure(exit));
          if (Exit.isFailure(exit)) {
            const err = Cause.squash(exit.cause);
            assert.instanceOf(err, StagePackageMutationOutsideStageError);
          }
          assert.isTrue(
            yield* fs.exists(
              path.join(externalStore, "bin/napi-v6/darwin/arm64/onnxruntime_binding.node"),
            ),
          );

          yield* fs.remove(path.join(stageDir, "node_modules/onnxruntime-node"));
        }

        const localStore = path.join(
          stageDir,
          "node_modules/.pnpm/onnxruntime-node@1.0.0/node_modules/onnxruntime-node",
        );
        yield* fs.makeDirectory(path.join(localStore, "bin/napi-v6/linux/x64"), {
          recursive: true,
        });
        yield* fs.makeDirectory(path.join(localStore, "bin/napi-v6/linux/arm64"), {
          recursive: true,
        });
        yield* fs.makeDirectory(path.join(localStore, "bin/napi-v6/darwin/arm64"), {
          recursive: true,
        });
        if (symlinksSupported) {
          yield* fs.symlink(localStore, path.join(stageDir, "node_modules/onnxruntime-node"));
        } else {
          yield* fs.copy(localStore, path.join(stageDir, "node_modules/onnxruntime-node"));
        }

        yield* pruneOnnxBindings(stageDir, "linux", "x64");
        assert.isTrue(
          yield* fs.exists(
            path.join(stageDir, "node_modules/onnxruntime-node/bin/napi-v6/linux/x64"),
          ),
        );
        assert.isFalse(
          yield* fs.exists(
            path.join(stageDir, "node_modules/onnxruntime-node/bin/napi-v6/linux/arm64"),
          ),
        );
        assert.isFalse(
          yield* fs.exists(path.join(stageDir, "node_modules/onnxruntime-node/bin/napi-v6/darwin")),
        );
      }),
    ),
  );

  it.effect("keeps only the ONNX dylib the macOS binding loads", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stageDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-stage-onnx-dylib-" });
        const machineDir = path.join(
          stageDir,
          "node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64",
        );
        yield* fs.makeDirectory(machineDir, { recursive: true });
        for (const file of [
          "onnxruntime_binding.node",
          "libonnxruntime.1.dylib",
          "libonnxruntime.1.31.1.dylib",
        ]) {
          yield* fs.writeFileString(path.join(machineDir, file), file);
        }

        yield* pruneOnnxBindings(stageDir, "mac", "arm64");

        assert.deepStrictEqual((yield* fs.readDirectory(machineDir)).toSorted(), [
          "libonnxruntime.1.dylib",
          "onnxruntime_binding.node",
        ]);
      }),
    ),
  );
});
