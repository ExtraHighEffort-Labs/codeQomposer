// oxlint-disable-next-line effecttsgo/node-builtin-import -- Generate Git blob identities and an independent digest of the installer.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";
import * as Tar from "tar";

import { VcsProcess } from "../vcs/VcsProcess.ts";
import { makeReleasePackage } from "./ProjectReleasePackage.ts";

const head = "a".repeat(40);
const version = "v1.2.3";
const control = Buffer.from(
  "Package: maps\nVersion: 1.2.3\nArchitecture: all\nMaintainer: Test <test@example.org>\nDescription: Maps\n",
);
const pixels = Buffer.from([0, 255, 32, 10]);
const payload = "usr/share/maps/tile.bin";

it.effect("builds only regular, pinned Debian data files and rechecks the approved bytes", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "release-test-" });
    const cwd = path.join(root, "checkout");
    yield* fs.makeDirectory(cwd);
    let name = payload;
    let mode = "100644";
    let metadata = control;
    let corrupt = false;
    let batch = Buffer.alloc(0);
    let ids = "";
    const git = (project: string, ...args: string[]) =>
      Effect.sync(() => {
        assert.equal(project, cwd);
        if (args[0] !== "ls-tree") return "";
        assert.include(args, head);
        assert.equal(args.at(-1), "packaging/deb");
        const row = (file: string, bytes: Buffer, permissions: string) => {
          const id = NodeCrypto.createHash("sha1")
            .update("blob " + bytes.length + "\0")
            .update(bytes)
            .digest("hex");
          ids += id + "\n";
          batch = Buffer.concat([
            batch,
            Buffer.from(id + " blob " + bytes.length + "\n"),
            bytes,
            Buffer.from("\n"),
          ]);
          return (
            permissions + " blob " + id + "    " + bytes.length + "\tpackaging/deb/" + file + "\0"
          );
        };
        ids = "";
        batch = Buffer.alloc(0);
        return row("DEBIAN/control", metadata, "100644") + row(name, pixels, mode);
      });
    const packages = yield* makeReleasePackage(root, git).pipe(
      Effect.provideService(VcsProcess, {
        run: (input) =>
          Effect.sync(() => {
            assert.equal(input.command, "git");
            assert.deepStrictEqual(input.args.slice(-2), ["cat-file", "--batch"]);
            assert.equal(input.stdin, ids);
            assert.equal(input.env?.GIT_NO_LAZY_FETCH, "1");
            if (corrupt) batch[batch.length - 2] = 0;
            input.onStdoutChunk?.(batch.subarray(0, 3));
            input.onStdoutChunk?.(batch.subarray(3));
            return {
              exitCode: ChildProcessSpawner.ExitCode(0),
              stdout: "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            };
          }),
      }),
    );
    const build = packages.build({ cwd, head, version });
    const detail = yield* build;
    const record = yield* packages.verify(detail);
    assert.equal(record.head, head);
    assert.equal(record.version, version);
    assert.equal(path.basename(record.file), "maps_1.2.3_all.deb");
    const bytes = Buffer.from(yield* fs.readFile(record.file));
    assert.equal(record.sha256, NodeCrypto.createHash("sha256").update(bytes).digest("hex"));
    assert.equal(bytes.toString("ascii", 0, 8), "!<arch>\n");
    let offset = 8;
    const member = (expected: string) => {
      const header = bytes.toString("ascii", offset, offset + 60);
      assert.equal(header.slice(0, 16).trim().replace(/\/$/, ""), expected);
      assert.equal(header.slice(58), "\x60\n");
      const length = Number(header.slice(48, 58));
      offset += 60;
      const start = offset;
      offset += length + (length % 2);
      return bytes.subarray(start, start + length);
    };
    assert.equal(member("debian-binary").toString(), "2.0\n");
    for (const [archive, file, content] of [
      ["control.tar", "control", control],
      ["data.tar", payload, pixels],
    ] as const) {
      const tar = member(archive);
      const entries = new Map<string, Buffer>();
      for (let i = 0; i < tar.length - 1024;) {
        const header = new Tar.Header(tar, i);
        assert.isTrue(header.cksumValid);
        const size = header.size!;
        if (header.type === "File") {
          entries.set(header.path!, tar.subarray(i + 512, i + 512 + size));
        } else assert.equal(header.type, "Directory");
        i += 512 + Math.ceil(size / 512) * 512;
      }
      assert.deepStrictEqual([...entries], [["./" + file, content]]);
      assert.isTrue(tar.subarray(-1024).equals(Buffer.alloc(1024)));
    }
    assert.equal(offset, bytes.length);
    const unrelated = path.join(root, "other.deb");
    yield* fs.writeFile(unrelated, bytes);
    yield* Effect.flip(packages.verify(JSON.stringify({ ...record, file: unrelated })));
    yield* fs.writeFileString(record.file, "changed");
    yield* Effect.flip(packages.verify(detail));
    corrupt = true;
    yield* Effect.flip(build);
    corrupt = false;
    for (const invalid of ["DEBIAN/postinst", "usr/share/maps/../other", "etc/passwd"]) {
      name = invalid;
      yield* Effect.flip(build);
    }
    name = payload;
    for (const invalid of ["120000", "100755"]) {
      mode = invalid;
      yield* Effect.flip(build);
    }
    mode = "100644";
    for (const invalid of [
      control.toString().replace("1.2.3", "1.2.4"),
      control + "Version: 1.2.3\n",
      control + "Conflicts: base-files\n",
    ]) {
      metadata = Buffer.from(invalid);
      yield* Effect.flip(build);
    }
    assert.deepStrictEqual(yield* fs.readDirectory(cwd), []);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps a verified prebuilt snapshot and falls back to the pinned npm archive", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "release-test-" });
    const cwd = path.join(root, "project");
    const dist = path.join(cwd, "dist");
    yield* fs.makeDirectory(dist, { recursive: true });
    const original = path.join(dist, "setup.exe");
    const manifest = path.join(dist, "release.json");
    yield* fs.writeFile(original, pixels);
    const sha256 = NodeCrypto.createHash("sha256").update(pixels).digest("hex");
    yield* fs.writeFileString(
      manifest,
      JSON.stringify({ head, version, sha256, file: "setup.exe" }),
    );
    const pkg = JSON.stringify({ name: "maps", version: "1.2.3" });
    const git = Effect.fn("test.archive")(function* (_cwd: string, ...args: string[]) {
      if (args[0] === "ls-tree") return "";
      if (args.includes(head + ":package.json")) return pkg;
      if (args[0] === "config") return "filter.maps.process";
      assert.include(args, "filter.maps.process=");
      assert.equal(args.at(-1), head);
      const file = args.find((arg) => arg.startsWith("--output="))!.slice(9);
      yield* Effect.promise(() =>
        Tar.create({ cwd, file, gzip: true, prefix: "package/" }, ["package.json", "index.js"]),
      );
      return "";
    });
    const packages = yield* makeReleasePackage(root, git).pipe(
      Effect.provideService(VcsProcess, { run: () => Effect.die("Unexpected blob read") }),
    );
    const build = packages.build({ cwd, head, version });
    const detail = yield* build;
    yield* fs.writeFileString(original, "replacement");
    yield* Effect.flip(build);
    const snapshot = yield* packages.verify(detail);
    assert.equal(snapshot.sha256, sha256);
    assert.notEqual(snapshot.file, original);
    yield* fs.remove(original);
    yield* fs.link(snapshot.file, original);
    yield* Effect.flip(build);
    yield* Effect.flip(packages.verify(detail));
    yield* fs.remove(manifest);
    yield* fs.writeFileString(path.join(cwd, "package.json"), pkg);
    yield* fs.writeFileString(path.join(cwd, "index.js"), "export default 42");
    const npm = yield* packages.verify(yield* build);
    assert.equal(path.basename(npm.file), version + ".tgz");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
