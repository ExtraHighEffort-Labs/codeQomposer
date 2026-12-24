// oxlint-disable effecttsgo/node-builtin-import -- Save conflicts and short reads need the native file calls replaced.
import * as NodeFSP from "node:fs/promises";

import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./WorkspaceFileSystem.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { vi } from "vite-plus/test";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFSP>();
  return {
    ...actual,
    realpath: vi.fn(actual.realpath),
    open: vi.fn(actual.open),
    rename: vi.fn(actual.rename),
    writeFile: vi.fn(actual.writeFile),
  };
});

const injectShortReads = Effect.fn("injectShortReads")(function* (target: string) {
  const native = yield* Effect.promise(() => vi.importActual<typeof NodeFSP>("node:fs/promises"));
  const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
    const handle = await native.open(path, flags, mode);
    if (path === target) {
      const read = handle.read.bind(handle);
      Object.defineProperty(handle, "read", {
        value: (buffer: Uint8Array, offset: number, length: number, position: number) =>
          read(buffer, offset, Math.min(length, 2), position),
      });
    }
    return handle;
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => open.mockImplementation(native.open)));
});

const whitespaceFilePaths =
  HostProcess.Platform.defaultValue() === "win32"
    ? [" report.txt"]
    : [" report.txt", "report.txt ", "\treport.txt\t", " "];

const UNKNOWN_WORKSPACE_PREFIX = "t3code-unknown-workspace-";
const layerKnownWorkspacesTest = Layer.succeed(
  KnownWorkspaces.KnownWorkspaces,
  KnownWorkspaces.KnownWorkspaces.of({
    contains: (realPath) => Effect.succeed(!realPath.includes(UNKNOWN_WORKSPACE_PREFIX)),
    assertContains: (cwd) =>
      cwd.includes(UNKNOWN_WORKSPACE_PREFIX)
        ? Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd }))
        : Effect.void,
  }),
);

const layerTest = WorkspaceFileSystem.layer.pipe(
  Layer.provide(layerKnownWorkspacesTest),
  Layer.provideMerge(WorkspaceEntries.layer),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-workspace-files-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-workspace-files-",
  });
});

const writeTextFile = Effect.fn("writeTextFile")(function* (
  cwd: string,
  relativePath: string,
  contents = "",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const absolutePath = path.join(cwd, relativePath);
  yield* fileSystem
    .makeDirectory(path.dirname(absolutePath), { recursive: true })
    .pipe(Effect.orDie);
  yield* fileSystem.writeFileString(absolutePath, contents).pipe(Effect.orDie);
});

it.layer(layerTest, { excludeTestServices: true })("WorkspaceFileSystemLive", (it) => {
  describe("getMetadata", () => {
    it.effect(
      "reports actual kinds for extensionless files, dotfiles, and dotted directories",
      () =>
        Effect.gen(function* () {
          const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          yield* writeTextFile(cwd, "custom-name", "hello");
          yield* writeTextFile(cwd, ".npmrc", "registry=test");
          yield* fs.makeDirectory(path.join(cwd, "folder.ts"));
          const file = path.join(cwd, "custom-name");
          const result = yield* service.getMetadata({
            paths: [
              file,
              path.join(cwd, ".npmrc"),
              path.join(cwd, "folder.ts"),
              file,
              path.join(cwd, "missing"),
              "relative-path",
            ],
          });
          expect(result.entries).toEqual([
            { kind: "file", byteLength: 5 },
            { kind: "file", byteLength: 13 },
            { kind: "directory" },
            { kind: "file", byteLength: 5 },
            null,
            null,
          ]);
        }),
    );

    it.effect("classifies extensionless shell scripts with CRLF shebangs", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const fixtures = {
          lf: "#!/bin/dash\nexit 0\n",
          crlf: "#!/bin/dash\r\nexit 0\r\n",
          other: "#!/usr/bin/run-dash\r\nexit 0\r\n",
        };
        for (const [name, contents] of Object.entries(fixtures)) {
          yield* writeTextFile(cwd, name, contents);
        }
        const result = yield* service.getMetadata({
          paths: Object.keys(fixtures).map((name) => path.join(cwd, name)),
        });
        expect(result.entries).toEqual([
          { kind: "file", byteLength: 19, mimeType: "text/x-shellscript" },
          { kind: "file", byteLength: 21, mimeType: "text/x-shellscript" },
          { kind: "file", byteLength: 29 },
        ]);
      }),
    );

    it.effect("classifies extensionless scripts with versioned Ruby shebangs", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const fixtures = {
          direct: "#!/usr/bin/ruby3.3\nputs 1\n",
          env: "#!/usr/bin/env ruby3.2\nputs 1\n",
          other: "#!/usr/bin/env rubyist\nputs 1\n",
        };
        for (const [name, contents] of Object.entries(fixtures)) {
          yield* writeTextFile(cwd, name, contents);
        }
        const result = yield* service.getMetadata({
          paths: Object.keys(fixtures).map((name) => path.join(cwd, name)),
        });
        expect(result.entries).toEqual([
          { kind: "file", byteLength: fixtures.direct.length, mimeType: "text/x-ruby" },
          { kind: "file", byteLength: fixtures.env.length, mimeType: "text/x-ruby" },
          { kind: "file", byteLength: fixtures.other.length },
        ]);
      }),
    );

    // A file chip for `file://attacker.test/s/a.ts` in an agent's message sent
    // the Windows user's NTLM credentials to attacker.test as it rendered.
    it.effect("never stats a network path", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const statted: Array<string> = [];
        const service = yield* WorkspaceFileSystem.make.pipe(
          Effect.provideService(
            FileSystem.FileSystem,
            FileSystem.FileSystem.of({
              ...fs,
              stat: (requestedPath) => {
                statted.push(requestedPath);
                return fs.stat(requestedPath);
              },
            }),
          ),
          Effect.provide(layerKnownWorkspacesTest),
        );
        const paths = [
          "\\\\attacker.test\\s\\a.ts",
          "//attacker.test/s/a.ts",
          "/\\attacker.test\\s",
        ];
        expect((yield* service.getMetadata({ paths })).entries).toEqual([null, null, null]);
        expect(statted).toEqual([]);
      }),
    );
  });

  describe("readFile", () => {
    it.effect("reads UTF-8 files relative to the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "src/index.ts", "export const answer = 42;\n");

        const result = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: "src/index.ts",
        });

        expect(result).toEqual({
          relativePath: "src/index.ts",
          contents: "export const answer = 42;\n",
          byteLength: 26,
          truncated: false,
        });

        const bomContents = "\uFEFFexport const answer = 42;\n";
        yield* writeTextFile(cwd, "bom.ts", bomContents);
        const bomRead = yield* workspaceFileSystem.readFile({ cwd, relativePath: "bom.ts" });
        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "bom.ts",
          contents: bomRead.contents.replace("42", "43"),
        });
        const fs = yield* FileSystem.FileSystem;
        const saved = yield* fs.readFile(`${cwd}/bom.ts`);
        expect([...saved]).toEqual([...new TextEncoder().encode(bomContents.replace("42", "43"))]);
        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "bom.ts",
          expectedContents: bomRead.contents.replace("42", "43"),
          contents: " \t€\r\n",
        });
        expect([...(yield* fs.readFile(`${cwd}/bom.ts`))]).toEqual([
          ...new TextEncoder().encode("\uFEFF \t€\r\n"),
        ]);
        const signed = "\uFEFF\uFEFFtext\r\n";
        yield* writeTextFile(cwd, "bom.ts", signed);
        const content = yield* workspaceFileSystem.readFile({ cwd, relativePath: "bom.ts" });
        expect(content.contents).toBe("\uFEFFtext\r\n");
        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "bom.ts",
          expectedContents: content.contents,
          contents: content.contents + "!",
        });
        expect([...(yield* fs.readFile(`${cwd}/bom.ts`))]).toEqual([
          ...new TextEncoder().encode(signed + "!"),
        ]);

        yield* writeTextFile(cwd, "report.txt", "ordinary file");
        for (const relativePath of whitespaceFilePaths) {
          yield* writeTextFile(cwd, relativePath, "whitespace file");
          const read = yield* workspaceFileSystem.readFile({ cwd, relativePath });
          expect(read.contents).toBe("whitespace file");
          expect(read.relativePath).toBe(relativePath);
        }
      }),
    );

    it.effect("finishes short reads before decoding UTF-8 text", () =>
      Effect.gen(function* () {
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* makeTempDir;
        const contents = "A café 🐈\n";
        yield* writeTextFile(cwd, "short.txt", contents);
        const target = yield* fs.realPath(`${cwd}/short.txt`);
        yield* injectShortReads(target);
        expect(yield* files.readFile({ cwd, relativePath: "short.txt" })).toEqual({
          relativePath: "short.txt",
          contents,
          byteLength: Buffer.byteLength(contents),
          truncated: false,
        });
        yield* files.writeFile({
          cwd,
          relativePath: "short.txt",
          expectedContents: contents,
          contents: "café",
        });
        expect(yield* fs.readFileString(target)).toBe("café");
      }),
    );

    it.effect("reads host files outside the workspace root by absolute path", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        yield* writeTextFile(outsideDir, "cleanup-report.md", "# Report\n");
        const absolutePath = path.join(outsideDir, "cleanup-report.md");

        const result = yield* workspaceFileSystem.readFile({
          cwd,
          relativePath: absolutePath,
        });

        expect(result).toEqual({
          relativePath: absolutePath,
          contents: "# Report\n",
          byteLength: 9,
          truncated: false,
        });

        for (const relativePath of whitespaceFilePaths) {
          yield* writeTextFile(outsideDir, relativePath, "whitespace file");
          const requestedPath = path.join(outsideDir, relativePath);
          const read = yield* workspaceFileSystem.readFile({ cwd, relativePath: requestedPath });
          expect(read.contents).toBe("whitespace file");
          expect(read.relativePath).toBe(requestedPath);
        }
      }),
    );

    it.effect("reads ~/.claude/CLAUDE.md from the server home outside the workspace", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const home = yield* makeTempDir;
        const relativePath = "~/.claude/CLAUDE.md";
        yield* writeTextFile(home, ".claude/CLAUDE.md", "# Notes\n");
        yield* writeTextFile(cwd, "~/.claude/CLAUDE.md", "Workspace decoy\n");

        const result = yield* workspaceFileSystem
          .readFile({ cwd, relativePath })
          .pipe(Effect.provideService(HostProcess.HomeDirectory, home));

        expect(result).toEqual({
          relativePath,
          contents: "# Notes\n",
          byteLength: 8,
          truncated: false,
        });
      }),
    );

    it.effect("does not read server state files", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const config = yield* ServerConfig.ServerConfig;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(config.secretsDir, "example.bin", "example\n");
        yield* writeTextFile(config.stateDir, "statev2.sqlite", "example\n");

        for (const input of [
          { cwd, relativePath: path.join(config.secretsDir, "example.bin") },
          { cwd: config.stateDir, relativePath: "statev2.sqlite" },
        ]) {
          const error = yield* workspaceFileSystem.readFile(input).pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
          const denied = yield* workspaceFileSystem
            .writeFile({ ...input, expectedContents: "example\n", contents: "" })
            .pipe(Effect.flip);
          expect(denied).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
        }
        const metadata = yield* workspaceFileSystem.getMetadata({
          paths: [
            path.join(config.secretsDir, "example.bin"),
            path.join(config.stateDir, "statev2.sqlite"),
            config.stateDir,
          ],
        });
        expect(metadata.entries).toEqual([null, null, { kind: "directory" }]);
      }),
    );

    // Agents on Windows copy paths from Git Bash, which prints `C:\x` as `/c/x`.
    it.effect.runIf(HostProcess.Platform.defaultValue() === "win32")(
      "reads a Git Bash drive path on Windows",
      () =>
        Effect.gen(function* () {
          const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const filePath = path.join(yield* fs.realPath(yield* makeTempDir), "notes.md");
          yield* fs.writeFileString(filePath, "# Notes\n");
          const gitBashPath = `/${filePath[0]!.toLowerCase()}${filePath.slice(2).replaceAll("\\", "/")}`;

          expect((yield* service.getMetadata({ paths: [gitBashPath] })).entries).toEqual([
            { kind: "file", byteLength: 8 },
          ]);
          const result = yield* service.readFile({ cwd, relativePath: gitBashPath });
          expect(result).toMatchObject({ contents: "# Notes\n", truncated: false });
        }),
    );

    it.effect("refuses a network path outside the workspace", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;

        const error = yield* workspaceFileSystem
          .readFile({ cwd: "//nas.test/share/project", relativePath: "//attacker.test/s/a.md" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
      }),
    );

    // This resolves inside the project, but Windows reads `\\?\` paths as
    // written, so realpath on the raw string signed in to attacker.test.
    it.effect("reads the network path it checked", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.make.pipe(
          Effect.provide(Layer.merge(layerKnownWorkspacesTest, NodePath.layerWin32)),
        );
        const targets: Array<string> = [];
        // Rejects without touching the filesystem, so a Windows runner never looks the share up.
        yield* workspaceFileSystem
          .readFile({
            cwd: "\\\\?\\UNC\\nas.test\\share\\project",
            relativePath: "\\\\?\\UNC\\attacker.test\\s\\..\\..\\nas.test\\share\\project\\a.md",
          })
          .pipe(
            Effect.provideService(WorkspaceFileSystem.Realpath, (target) => {
              targets.push(target);
              return Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
            }),
            Effect.exit,
          );

        expect(targets).toEqual(["\\\\?\\UNC\\nas.test\\share\\project\\a.md"]);
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "reads through symlinks that resolve outside the workspace root as read-only",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          yield* writeTextFile(outsideDir, "specs/design.md", "outside\n");
          yield* writeTextFile(cwd, "inside.md", "inside\n");
          yield* fileSystem.symlink(outsideDir, path.join(cwd, "_files"));

          const result = yield* workspaceFileSystem.readFile({
            cwd,
            relativePath: "_files/specs/design.md",
          });
          expect(result).toMatchObject({
            relativePath: "_files/specs/design.md",
            contents: "outside\n",
            readOnly: true,
          });

          const inside = yield* workspaceFileSystem.readFile({ cwd, relativePath: "inside.md" });
          expect(inside.readOnly).toBeUndefined();

          const missing = yield* workspaceFileSystem.readFile({
            cwd,
            relativePath: "_files/missing/t3.json",
            allowMissing: true,
          });
          expect(missing.exists).toBe(false);
        }),
    );

    it.effect("drops a multibyte character split by the read limit", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const limit = 1024 * 1024;
        const euro = new TextEncoder().encode("€");
        const bytes = new Uint8Array(limit - 1 + euro.length).fill(0x61);
        bytes.set(euro, limit - 1);
        yield* fileSystem.writeFile(path.join(cwd, "large.txt"), bytes);

        const result = yield* workspaceFileSystem.readFile({ cwd, relativePath: "large.txt" });

        expect(result.truncated).toBe(true);
        expect(result.byteLength).toBe(bytes.length);
        expect(result.contents).toBe("a".repeat(limit - 1));
        const error = yield* workspaceFileSystem
          .writeFile({
            cwd,
            relativePath: "large.txt",
            expectedContents: result.contents,
            contents: "",
          })
          .pipe(Effect.flip);
        expect(error._tag).toBe("WorkspaceFileChangedError");
        expect((yield* fileSystem.stat(path.join(cwd, "large.txt"))).size).toBe(
          BigInt(bytes.length),
        );
      }),
    );

    it.effect.each([
      { name: "a NUL byte", bytes: [0x61, 0, 0x62] },
      { name: "invalid UTF-8", bytes: [0x63, 0x61, 0x66, 0xe9] },
    ])("rejects files with $name without leaking their contents", ({ bytes }) =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const absolutePath = path.join(cwd, "asset.bin");
        yield* fileSystem.writeFile(absolutePath, Uint8Array.from(bytes));

        const error = yield* workspaceFileSystem
          .readFile({ cwd, relativePath: "asset.bin" })
          .pipe(Effect.flip);
        const resolvedPath = yield* fileSystem.realPath(absolutePath);

        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceBinaryFileError);
        expect(error).toMatchObject({
          workspaceRoot: cwd,
          relativePath: "asset.bin",
          resolvedPath,
        });
        expect("cause" in error).toBe(false);
        expect("contents" in error).toBe(false);
      }),
    );
  });

  describe("writeFile", () => {
    it.effect("preserves external edits and deletions without exposing file text", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const relativePath = " report.txt";
        const file = path.join(cwd, relativePath);
        const contents = "private draft";
        yield* writeTextFile(cwd, relativePath, "private base\r\n");
        const { contents: expectedContents } = yield* service.readFile({ cwd, relativePath });
        for (const changed of ["private base\n", "private base\r\n ", "external edit"]) {
          yield* writeTextFile(cwd, relativePath, changed);
          const error = yield* service
            .writeFile({ cwd, relativePath, expectedContents, contents })
            .pipe(Effect.flip);
          expect(error._tag).toBe("WorkspaceFileChangedError");
          expect(JSON.stringify(error) + error.message).not.toMatch(/private|external edit/);
          expect(yield* fs.readFileString(file)).toBe(changed);
        }
        yield* fs.remove(file);
        const missing = yield* service
          .writeFile({ cwd, relativePath, expectedContents: "", contents })
          .pipe(Effect.flip);
        expect(missing._tag).toBe("WorkspaceFileChangedError");
        expect(yield* fs.exists(file)).toBe(false);
      }),
    );

    it.effect.each([
      "replace after open",
      "replace before write",
      "replace with identical bytes before write",
      "edit before write",
      "edit during close",
      "append before write",
      "delete before write",
      "replace after write",
      "edit after write",
    ])("reports a save conflict when external editors %s", (race) =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* makeTempDir;
        const relativePath = "note.txt";
        const expectedContents = "original";
        const contents = "my draft";
        yield* writeTextFile(cwd, relativePath, expectedContents);
        const file = yield* fs.realPath(`${cwd}/${relativePath}`);
        const native = yield* Effect.promise(() =>
          vi.importActual<typeof NodeFSP>("node:fs/promises"),
        );
        const replace = async () => {
          await native.rename(file, `${file}.old`);
          await native.writeFile(file, race.includes("identical") ? expectedContents : "external");
        };
        const afterWrite = async () => {
          if (race === "replace after write") await replace();
          if (race === "edit after write") await native.writeFile(file, "external");
        };
        const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
          const handle = await native.open(path, flags, mode);
          if (race === "replace after open" && path === file) {
            await replace();
          } else if (race === "edit during close" && path === file) {
            const close = handle.close.bind(handle);
            vi.spyOn(handle, "close").mockImplementationOnce(async () => {
              await close();
              await native.writeFile(file, "external");
              await native.utimes(file, 1, 1);
            });
          } else {
            const write = handle.writeFile.bind(handle);
            vi.spyOn(handle, "writeFile").mockImplementationOnce(async (data, options) => {
              if (race.startsWith("replace") && race.endsWith("before write")) await replace();
              if (race === "edit before write") await native.writeFile(file, "external");
              if (race === "append before write") await native.appendFile(file, " extra");
              if (race === "delete before write") await native.unlink(file);
              await write(data, options);
              if (path === file) await afterWrite();
            });
          }
          return handle;
        });
        const rename = vi.mocked(NodeFSP.rename).mockImplementation(async (from, to) => {
          await native.rename(from, to);
          if (to === file) await afterWrite();
        });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            open.mockImplementation(native.open);
            rename.mockImplementation(native.rename);
          }),
        );
        const error = yield* service
          .writeFile({ cwd, relativePath, expectedContents, contents })
          .pipe(Effect.flip);
        expect(error._tag).toBe("WorkspaceFileChangedError");
        expect(JSON.stringify(error) + error.message).not.toMatch(/original|my draft|external/);
        if (race === "delete before write") {
          expect(yield* fs.exists(file)).toBe(false);
        } else if (race === "append before write") {
          expect(yield* fs.readFileString(file)).toBe("original extra");
        } else {
          expect(yield* fs.readFileString(file)).toBe(
            race.includes("identical") ? expectedContents : "external",
          );
        }
        if (race.startsWith("replace") && race !== "replace after write") {
          expect(yield* fs.readFileString(`${file}.old`)).toBe(expectedContents);
        }
        expect((yield* fs.readDirectory(cwd)).filter((name) => name.startsWith(".t3-"))).toEqual(
          [],
        );
      }),
    );

    it.effect("leaves the original intact after a partial write failure", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* makeTempDir;
        const input = { cwd, relativePath: "note.txt", expectedContents: "base", contents: "mine" };
        yield* writeTextFile(cwd, input.relativePath, input.expectedContents);
        const native = yield* Effect.promise(() =>
          vi.importActual<typeof NodeFSP>("node:fs/promises"),
        );
        const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
          const handle = await native.open(path, flags, mode);
          vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => {
            await handle.write("mi");
            throw Object.assign(new Error("out of space"), { code: "ENOSPC" });
          });
          return handle;
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => open.mockImplementation(native.open)));
        const error = yield* service.writeFile(input).pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "WorkspaceFileSystemOperationError",
          operation: "write-file",
        });
        expect(yield* fs.readFileString(`${cwd}/note.txt`)).toBe("base");
        expect(yield* fs.readDirectory(cwd)).toEqual(["note.txt"]);
      }),
    );

    it.effect("accepts only one overlapping save across independent services", () =>
      Effect.gen(function* () {
        const first = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const second = yield* WorkspaceFileSystem.make.pipe(
          Effect.provide(layerKnownWorkspacesTest),
        );
        const cwd = yield* makeTempDir;
        const input = { cwd, relativePath: "note.txt", expectedContents: "base" };
        yield* writeTextFile(cwd, input.relativePath, input.expectedContents);
        const fs = yield* FileSystem.FileSystem;
        const file = yield* fs.realPath(`${cwd}/note.txt`);
        const native = yield* Effect.promise(() =>
          vi.importActual<typeof NodeFSP>("node:fs/promises"),
        );
        const readBase = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        let captured = false;
        const open = vi.mocked(NodeFSP.open).mockImplementation(async (path, flags, mode) => {
          const handle = await native.open(path, flags, mode);
          if (path !== file || captured) return handle;
          captured = true;
          const read = handle.read.bind(handle);
          Object.defineProperty(handle, "read", {
            value: async (buffer: Uint8Array, offset: number, length: number, position: number) => {
              const result = await read(buffer, offset, length, position);
              readBase.resolve();
              await resume.promise;
              return result;
            },
          });
          return handle;
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => open.mockImplementation(native.open)));
        const save = (
          service: WorkspaceFileSystem.WorkspaceFileSystem["Service"],
          contents: string,
        ) =>
          service
            .writeFile({ ...input, contents })
            .pipe(Effect.match({ onFailure: (error) => error._tag, onSuccess: () => contents }));
        const pending = yield* Effect.forkChild(save(first, "mine"));
        yield* Effect.promise(() => readBase.promise);
        const peer = yield* save(second, "peer").pipe(Effect.ensuring(Effect.sync(resume.resolve)));
        const results = [yield* Fiber.join(pending), peer];
        expect(results.toSorted()).toEqual(
          [yield* fs.readFileString(file), "WorkspaceFileChangedError"].toSorted(),
        );
      }),
    );

    it.effect("accepts only one concurrent save against the same empty file", () =>
      Effect.gen(function* () {
        const service = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "note.txt");
        const results = yield* Effect.forEach(
          [" \tfirst\r\n", " second \n"],
          (contents, index) =>
            service
              .writeFile({
                cwd,
                relativePath: index === 0 ? "note.txt" : "./note.txt",
                expectedContents: "",
                contents,
              })
              .pipe(Effect.match({ onFailure: (error) => error._tag, onSuccess: () => contents })),
          { concurrency: "unbounded" },
        );
        const saved = yield* service.readFile({ cwd, relativePath: "note.txt" });
        expect(results.toSorted()).toEqual(
          [saved.contents, "WorkspaceFileChangedError"].toSorted(),
        );
      }),
    );

    it.effect("rejects writes outside a known workspace", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const cwd = yield* fileSystem.makeTempDirectoryScoped({
          prefix: UNKNOWN_WORKSPACE_PREFIX,
        });

        const error = yield* workspaceFileSystem
          .writeFile({ cwd, relativePath: "plan.md", contents: "# nope\n" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(KnownWorkspaces.UnknownWorkspaceError);
        expect(yield* fileSystem.readDirectory(cwd)).toEqual([]);
      }),
    );

    it.effect("rejects writes by absolute path", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const outsideDir = yield* makeTempDir;
        const absolutePath = path.join(outsideDir, "cleanup-report.md");

        const error = yield* workspaceFileSystem
          .writeFile({ cwd, relativePath: absolutePath, contents: "# Edited\n" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
      }),
    );

    it.effect("saves over an existing file without rescanning the workspace", () =>
      Effect.gen(function* () {
        const baseEntries = yield* WorkspaceEntries.WorkspaceEntries;
        let refreshCalls = 0;
        const workspaceFileSystem = yield* WorkspaceFileSystem.make.pipe(
          Effect.provide(layerKnownWorkspacesTest),
          Effect.provideService(
            WorkspaceEntries.WorkspaceEntries,
            WorkspaceEntries.WorkspaceEntries.of({
              ...baseEntries,
              refresh: (cwd, mode) => {
                refreshCalls += 1;
                return baseEntries.refresh(cwd, mode);
              },
            }),
          ),
        );
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "src/main.ts", "export {};\n");

        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "src/main.ts",
          contents: "export const edited = true;\n",
        });

        expect(yield* fileSystem.readFileString(path.join(cwd, "src/main.ts"))).toBe(
          "export const edited = true;\n",
        );

        yield* writeTextFile(cwd, "report.txt", "ordinary file");
        for (const relativePath of whitespaceFilePaths) {
          yield* writeTextFile(cwd, relativePath, "whitespace file");
          const written = yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath,
            contents: "edited",
          });
          expect(yield* fileSystem.readFileString(path.join(cwd, "report.txt"))).toBe(
            "ordinary file",
          );
          expect(yield* fileSystem.readFileString(path.join(cwd, relativePath))).toBe("edited");
          expect(written.relativePath).toBe(relativePath);
        }
        expect(refreshCalls).toBe(0);
      }),
    );

    it.effect("replaces only the text that a save was made from", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const file = path.join(cwd, "notes.md");
        const save = (contents: string, madeFrom: string) =>
          workspaceFileSystem.writeFile({
            cwd,
            relativePath: "notes.md",
            contents,
            ifRevisions: [fileContentRevision(madeFrom)],
          });

        yield* writeTextFile(cwd, "notes.md", "\uFEFFone\n");
        const read = yield* workspaceFileSystem.readFile({ cwd, relativePath: "notes.md" });
        yield* save("two\n", read.contents);
        expect(yield* fileSystem.readFileString(file)).toBe("two\n");

        yield* writeTextFile(cwd, "notes.md", "from an agent\n");
        const changed = yield* Effect.flip(save("three\n", "two\n"));
        expect(changed._tag).toBe("WorkspaceFileChangedError");
        expect(yield* fileSystem.readFileString(file)).toBe("from an agent\n");

        // Somebody else, or a save whose answer got lost, already wrote this text.
        yield* save("from an agent\n", "two\n");

        // Two clients save at once, both from the text on disk.
        const saves = yield* Effect.forEach(
          ["a\n", "b\n"],
          (contents) => Effect.exit(save(contents, "from an agent\n")),
          { concurrency: "unbounded" },
        );
        expect(saves.filter(Exit.isSuccess)).toHaveLength(1);
        expect(yield* fileSystem.readFileString(file)).toBe(
          Exit.isSuccess(saves[0]!) ? "a\n" : "b\n",
        );

        // The editor opens at most 1 MiB, but a file can grow over that while somebody types.
        const large = "x".repeat(1024 * 1024 + 1);
        yield* writeTextFile(cwd, "notes.md", large);
        yield* save(`${large}y`, large);
        expect(yield* fileSystem.readFileString(file)).toBe(`${large}y`);

        // A deleted file reads as empty, which is not the same as an empty file.
        yield* fileSystem.remove(file);
        const deleted = yield* Effect.flip(save("three\n", ""));
        expect(deleted._tag).toBe("WorkspaceFileChangedError");
        expect(yield* fileSystem.exists(file)).toBe(false);
      }),
    );

    it.effect("lets a client leave while the disk hangs, and keeps the next save waiting", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "notes.md", "one\n");
        yield* writeTextFile(cwd, "other.md", "one\n");
        const save = (relativePath: string, contents: string) =>
          workspaceFileSystem.writeFile({
            cwd,
            relativePath,
            contents,
            ifRevisions: [fileContentRevision("one\n")],
          });

        const native = yield* Effect.promise(() =>
          vi.importActual<typeof NodeFSP>("node:fs/promises"),
        );
        const writes: unknown[] = [];
        const started = Promise.withResolvers<void>();
        const disk = Promise.withResolvers<void>();
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            vi.mocked(NodeFSP.writeFile).mockImplementation(async (target, contents, options) => {
              writes.push(contents);
              if (contents === "first\n") {
                started.resolve();
                await disk.promise;
              }
              await native.writeFile(target, contents, options);
            }),
          ),
          (writeFile) =>
            Effect.sync(() => {
              disk.resolve();
              writeFile.mockImplementation(native.writeFile);
            }),
        );

        const first = yield* Effect.forkChild(save("notes.md", "first\n"));
        yield* Effect.promise(() => started.promise);
        yield* Fiber.interrupt(first);
        const next = yield* Effect.forkChild(Effect.flip(save("notes.md", "next\n")));
        // Two whole saves of another file take longer than the way to the disk that `next` has.
        yield* save("other.md", "two\n");
        yield* save("other.md", "two\n");
        expect(writes).toEqual(["first\n", "two\n", "two\n"]);

        disk.resolve();
        expect((yield* Fiber.join(next))._tag).toBe("WorkspaceFileChangedError");
        expect(yield* fileSystem.readFileString(path.join(cwd, "notes.md"))).toBe("first\n");
      }),
    );

    it.effect("rejects writes outside the workspace root", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const cwd = yield* makeTempDir;
        const path = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;

        for (const relativePath of ["../escape.md", "../escape.md ", " folder/../../escape.md"]) {
          const error = yield* workspaceFileSystem
            .writeFile({ cwd, relativePath, contents: "# nope\n" })
            .pipe(Effect.flip);

          expect(error).toBeInstanceOf(WorkspacePaths.WorkspacePathOutsideRootError);
        }

        const escapedPath = path.resolve(cwd, "..", "escape.md");
        const escapedStat = yield* fileSystem
          .stat(escapedPath)
          .pipe(Effect.orElseSucceed(() => null));
        expect(escapedStat).toBeNull();
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "rejects writes through symlinks that resolve outside the workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* makeTempDir;
          const outsideDir = yield* makeTempDir;
          yield* writeTextFile(outsideDir, "existing.md", "outside\n");
          yield* fileSystem.symlink(outsideDir, path.join(cwd, "linked-dir"));
          yield* fileSystem.symlink(
            path.join(outsideDir, "existing.md"),
            path.join(cwd, "linked-file.md"),
          );
          yield* fileSystem.symlink(
            path.join(outsideDir, "missing.md"),
            path.join(cwd, "dangling.md"),
          );

          for (const relativePath of [
            "linked-dir/new.md",
            "linked-dir/nested/new.md",
            "linked-file.md",
          ]) {
            const error = yield* workspaceFileSystem
              .writeFile({ cwd, relativePath, contents: "# nope\n" })
              .pipe(Effect.flip);
            expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
          }
          const danglingError = yield* workspaceFileSystem
            .writeFile({ cwd, relativePath: "dangling.md", contents: "# nope\n" })
            .pipe(Effect.flip);
          expect(danglingError).toBeInstanceOf(
            WorkspaceFileSystem.WorkspaceFileSystemOperationError,
          );
          expect(danglingError).toMatchObject({ operation: "realpath-target" });

          expect((yield* fileSystem.readDirectory(outsideDir)).toSorted()).toEqual(["existing.md"]);
          expect(yield* fileSystem.readFileString(path.join(outsideDir, "existing.md"))).toBe(
            "outside\n",
          );
        }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "writes through symlinks that stay inside the workspace root",
      () =>
        Effect.gen(function* () {
          const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const parentDir = yield* makeTempDir;
          const cwd = path.join(parentDir, "workspace");
          const cwdAlias = path.join(parentDir, "workspace-alias");
          yield* writeTextFile(cwd, "docs/README.md", "old\n");
          yield* fileSystem.symlink(path.join(cwd, "docs"), path.join(cwd, "docs-alias"));
          yield* fileSystem.symlink("docs/README.md", path.join(cwd, "README.md"));
          yield* fileSystem.symlink(cwd, cwdAlias);

          yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath: "docs-alias/plans/plan.md",
            contents: "# Plan\n",
          });
          yield* workspaceFileSystem.writeFile({
            cwd,
            relativePath: "README.md",
            contents: "new\n",
          });
          yield* workspaceFileSystem.writeFile({
            cwd: cwdAlias,
            relativePath: "notes.md",
            contents: "notes\n",
          });
          // `..` after a link in cwd is resolved by name, as for the relative path.
          yield* fileSystem.symlink(path.join(cwd, "docs/plans"), path.join(cwd, "plans-alias"));
          yield* workspaceFileSystem.writeFile({
            cwd: `${path.join(cwd, "plans-alias")}${path.sep}..`,
            relativePath: "dotdot.md",
            contents: "dotdot\n",
          });

          expect(yield* fileSystem.readFileString(path.join(cwd, "docs/plans/plan.md"))).toBe(
            "# Plan\n",
          );
          expect(yield* fileSystem.readFileString(path.join(cwd, "docs/README.md"))).toBe("new\n");
          expect(yield* fileSystem.readLink(path.join(cwd, "README.md"))).toBe("docs/README.md");
          expect(yield* fileSystem.readFileString(path.join(cwd, "notes.md"))).toBe("notes\n");
          expect(yield* fileSystem.readFileString(path.join(cwd, "dotdot.md"))).toBe("dotdot\n");
        }),
    );

    it.effect("refuses writes into git's own folders", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, ".git/config", "[core]\n");
        yield* writeTextFile(cwd, ".bare/HEAD", "ref: refs/heads/main\n");
        yield* writeTextFile(cwd, ".bare/objects/info/packs");
        yield* writeTextFile(cwd, ".bare/refs/heads/main");
        yield* writeTextFile(cwd, ".bare/hooks/pre-push.sample");
        // Only a linked worktree's `.git` file ends the upward check, not any `.git` folder.
        yield* fileSystem.makeDirectory(path.join(cwd, ".bare/hooks/.git"));
        yield* writeTextFile(cwd, ".bare/worktrees/main/HEAD", "ref: refs/heads/main\n");
        yield* writeTextFile(cwd, ".bare/worktrees/main/commondir", "../..\n");
        if (symlinksSupported) yield* fileSystem.symlink(".git", path.join(cwd, "docs"));

        for (const [folder, relativePath] of [
          [cwd, ".git/config"],
          [cwd, ".git/hooks/pre-commit"],
          [cwd, "sub/.git"],
          [cwd, ".GIT/config"],
          [cwd, ".gıt/config"],
          [cwd, ".git. /config"],
          [cwd, ".git::$INDEX_ALLOCATION/config"],
          [cwd, "GIT~1/config"],
          [path.join(cwd, ".git"), "config"],
          [cwd, ".bare/config"],
          [path.join(cwd, ".bare"), "hooks/post-checkout"],
          [path.join(cwd, ".bare/hooks"), "post-checkout"],
          [path.join(cwd, ".bare/worktrees/main"), "commondir"],
          ...(symlinksSupported ? [[cwd, "docs/config"] as const] : []),
        ] as const) {
          const error = yield* workspaceFileSystem
            .writeFile({ cwd: folder, relativePath, contents: "[core]\n\tfsmonitor = x\n" })
            .pipe(Effect.flip);
          expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
        }

        expect(yield* fileSystem.readFileString(path.join(cwd, ".git/config"))).toBe("[core]\n");
        expect(yield* fileSystem.exists(path.join(cwd, ".bare/config"))).toBe(false);
        expect((yield* fileSystem.readDirectory(path.join(cwd, ".bare/hooks"))).toSorted()).toEqual(
          [".git", "pre-push.sample"],
        );
        expect(yield* fileSystem.exists(path.join(cwd, "sub"))).toBe(false);
        expect(
          yield* fileSystem.readFileString(path.join(cwd, ".bare/worktrees/main/commondir")),
        ).toBe("../..\n");
      }),
    );

    it.effect("writes files that sit beside git's folders", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parentDir = yield* makeTempDir;
        const bare = path.join(parentDir, "repo.git");
        yield* writeTextFile(bare, "HEAD", "ref: refs/heads/main\n");
        yield* writeTextFile(bare, "objects/info/packs");
        yield* writeTextFile(bare, "refs/heads/main");
        yield* writeTextFile(bare, "main/.git", `gitdir: ${path.join(bare, "worktrees/main")}\n`);

        for (const [cwd, relativePath] of [
          [path.join(bare, "main"), ".gitignore"],
          [path.join(bare, "main"), ".gitattributes"],
          [path.join(bare, "main"), ".github/workflows/ci.yml"],
          [path.join(bare, "main"), "vendor/lib.git/README.md"],
          [path.join(bare, "main/.github"), "CODEOWNERS"],
          [bare, "main/plan.md"],
        ] as const) {
          yield* workspaceFileSystem.writeFile({ cwd, relativePath, contents: "ok\n" });
          expect(yield* fileSystem.readFileString(path.join(cwd, relativePath))).toBe("ok\n");
        }
      }),
    );
  });
});
