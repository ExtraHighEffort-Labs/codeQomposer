// oxlint-disable effecttsgo/node-builtin-import -- fixtures create a symlink the walk must not follow.
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

import { snapshotWorkspace, type Snapshot } from "./WorkspaceSnapshot.ts";

const ready = (snapshot: Snapshot) => {
  assert.strictEqual(snapshot.state, "ready");
  return snapshot as Extract<Snapshot, { state: "ready" }>;
};

const withFolder = <A, E>(
  files: Record<string, string>,
  use: (
    root: string,
    fs: FileSystem.FileSystem,
    path: Path.Path,
  ) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "cq-snapshot-" });
    for (const [name, text] of Object.entries(files)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, name)), { recursive: true });
      yield* fs.writeFileString(path.join(root, name), text);
    }
    return yield* use(root, fs, path);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("identifies a folder by its content and leaves default build output out", () =>
  withFolder({ "src/app.js": "one", "package.json": "{}" }, (root, fs, path) =>
    Effect.gen(function* () {
      const first = ready(yield* snapshotWorkspace(root));
      assert.deepStrictEqual(first.rules.source, "default");
      yield* fs.makeDirectory(path.join(root, "dist"), { recursive: true });
      yield* fs.writeFileString(path.join(root, "dist", "bundle.js"), "built");
      yield* fs.makeDirectory(path.join(root, "node_modules", "x"), { recursive: true });
      yield* fs.writeFileString(path.join(root, "node_modules", "x", "i.js"), "dep");
      assert.strictEqual(ready(yield* snapshotWorkspace(root)).id, first.id);
      yield* fs.writeFileString(path.join(root, "src", "app.js"), "two");
      assert.notStrictEqual(ready(yield* snapshotWorkspace(root)).id, first.id);
    }),
  ),
);

it.effect(
  "reads the folder's own .gitignore, with negation and nested files, and writes nothing",
  () =>
    withFolder(
      {
        ".gitignore": "*.log\n!keep.log\ngenerated/\n",
        "a.txt": "a",
        "keep.log": "kept",
        "src/.gitignore": "local.txt\n",
        "src/code.ts": "x",
      },
      (root, fs, path) =>
        Effect.gen(function* () {
          const before = (yield* fs.readDirectory(root, { recursive: true })).toSorted();
          const first = ready(yield* snapshotWorkspace(root));
          assert.strictEqual(first.rules.source, "gitignore");
          assert.deepStrictEqual(
            first.entries.map((e) => e.p),
            [".gitignore", "a.txt", "keep.log", "src/.gitignore", "src/code.ts"],
          );
          yield* fs.writeFileString(path.join(root, "debug.log"), "noise");
          yield* fs.makeDirectory(path.join(root, "generated"), { recursive: true });
          yield* fs.writeFileString(path.join(root, "generated", "out.js"), "noise");
          yield* fs.writeFileString(path.join(root, "src", "local.txt"), "noise");
          assert.strictEqual(ready(yield* snapshotWorkspace(root)).id, first.id);
          yield* fs.remove(path.join(root, "debug.log"));
          yield* fs.remove(path.join(root, "generated"), { recursive: true });
          yield* fs.remove(path.join(root, "src", "local.txt"));
          assert.deepStrictEqual(
            (yield* fs.readDirectory(root, { recursive: true })).toSorted(),
            before,
          );
        }),
    ),
);

it.effect("records a link by name and never follows it", () =>
  withFolder({ "a.txt": "a" }, (root, fs, path) =>
    Effect.gen(function* () {
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: "cq-snapshot-outside-" });
      yield* fs.writeFileString(path.join(outside, "far.txt"), "one");
      NodeFS.symlinkSync(outside, path.join(root, "linked"), "junction");
      const first = ready(yield* snapshotWorkspace(root));
      assert.deepStrictEqual(
        first.entries.map((e) => [e.p, e.t]),
        [
          ["a.txt", "f"],
          ["linked", "l"],
        ],
      );
      yield* fs.writeFileString(path.join(outside, "far.txt"), "two");
      assert.strictEqual(ready(yield* snapshotWorkspace(root)).id, first.id);
    }),
  ),
);

it.effect("is unavailable, never a partial identity, over the file or size limit", () =>
  withFolder({ "a.txt": "aaaa", "b.txt": "bbbb", "c.txt": "cccc" }, (root) =>
    Effect.gen(function* () {
      const files = yield* snapshotWorkspace(root, { files: 2, bytes: 1000 });
      assert.deepStrictEqual(
        [files.state, files.state === "unavailable" && files.code],
        ["unavailable", "too_large"],
      );
      const bytes = yield* snapshotWorkspace(root, { files: 10, bytes: 6 });
      assert.strictEqual(bytes.state, "unavailable");
      const missing = yield* snapshotWorkspace(root + "-gone");
      assert.deepStrictEqual(
        [missing.state, missing.state === "unavailable" && missing.code],
        ["unavailable", "unreadable"],
      );
    }),
  ),
);
