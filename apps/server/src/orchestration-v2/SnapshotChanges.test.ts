import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";

import { changesFor, saveEvidence } from "./SnapshotChanges.ts";
import { snapshotWorkspace } from "./WorkspaceSnapshot.ts";

const THREAD = "thread:snapshots";
const RUN = "run:snapshots";

/** A folder, its snapshot before and after `change`, and the patch between them. */
const run = (
  files: Record<string, string | Uint8Array>,
  change: (
    root: string,
    fs: FileSystem.FileSystem,
    path: Path.Path,
  ) => Effect.Effect<void, PlatformError.PlatformError>,
  options: { before?: boolean; limits?: { files: number; bytes: number } } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "cq-changes-" });
    const identityDir = yield* fs.makeTempDirectoryScoped({ prefix: "cq-changes-state-" });
    const host = { fs, path, identityDir };
    const write = (name: string, data: string | Uint8Array) =>
      fs
        .makeDirectory(path.dirname(path.join(root, name)), { recursive: true })
        .pipe(
          Effect.andThen(
            typeof data === "string"
              ? fs.writeFileString(path.join(root, name), data)
              : fs.writeFile(path.join(root, name), data),
          ),
        );
    for (const [name, data] of Object.entries(files)) yield* write(name, data);
    if (options.before !== false)
      yield* saveEvidence(host, {
        threadId: THREAD,
        runId: RUN,
        which: "before",
        snapshot: yield* snapshotWorkspace(root, options.limits, { contents: true }),
      });
    yield* change(root, fs, path);
    yield* saveEvidence(host, {
      threadId: THREAD,
      runId: RUN,
      which: "after",
      snapshot: yield* snapshotWorkspace(root, undefined, { contents: true }),
    });
    return yield* changesFor(host, THREAD, RUN);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const available = (result: Effect.Success<ReturnType<typeof run>>) => {
  assert.strictEqual(result.kind, "available");
  return result as Extract<typeof result, { kind: "available" }>;
};

it.effect("shows added, modified and deleted text files as a labeled unified patch", () =>
  Effect.gen(function* () {
    const result = available(
      yield* run(
        { "keep.txt": "same\n", "edit.js": "a\nb\nc\nd\ne\nf\ng\nh\n", "gone.txt": "bye\n" },
        (root, fs, path) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(path.join(root, "edit.js"), "a\nb\nc\nD\ne\nf\ng\nh\n");
            yield* fs.remove(path.join(root, "gone.txt"));
            yield* fs.writeFileString(path.join(root, "new.txt"), "hello\nworld\n");
          }),
      ),
    );
    const lines = result.patch.split("\n");
    assert.strictEqual(lines[0], "# Snapshot-based change evidence, not a Git diff");
    assert.deepStrictEqual(
      lines.filter((l) => l.startsWith("diff --git")),
      [
        "diff --git a/edit.js b/edit.js",
        "diff --git a/gone.txt b/gone.txt",
        "diff --git a/new.txt b/new.txt",
      ],
    );
    assert.include(result.patch, "-d\n+D\n");
    assert.include(result.patch, "@@ -1,7 +1,7 @@");
    assert.include(result.patch, "deleted file mode 100644");
    assert.include(result.patch, "-bye");
    assert.include(result.patch, "new file mode 100644");
    assert.include(result.patch, "@@ -0,0 +1,2 @@\n+hello\n+world");
    assert.notInclude(result.patch, "keep.txt");
    assert.deepStrictEqual([result.files, result.truncated], [3, false]);
  }),
);

it.effect("lists a binary, an oversize and a secret-looking file without their content", () =>
  Effect.gen(function* () {
    const secret = "API_TOKEN=hunter2-never-in-a-patch\n";
    const result = available(
      yield* run(
        { ".env": secret, "key.pem": "-----BEGIN-----", "notes.txt": "ok\n" },
        (root, fs, path) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(path.join(root, ".env"), secret + "MORE=1\n");
            yield* fs.writeFileString(path.join(root, "key.pem"), "-----BEGIN-----changed");
            yield* fs.writeFile(path.join(root, "logo.png"), new Uint8Array([137, 80, 0, 71, 13]));
            yield* fs.writeFileString(path.join(root, "big.txt"), "x".repeat(20_000));
          }),
      ),
    );
    assert.include(result.patch, "diff --git a/.env b/.env");
    assert.include(result.patch, "# modified; content not shown (the name looks like a secret)");
    assert.include(result.patch, "diff --git a/key.pem b/key.pem");
    assert.include(
      result.patch,
      "# added; content not shown (binary, or over the snapshot budget)",
    );
    assert.include(result.patch, "# added; content not shown (larger than 16 KB)");
    assert.notInclude(result.patch, "hunter2");
    assert.notInclude(result.patch, "MORE=1");
    assert.notInclude(result.patch, "BEGIN");
  }),
);

it.effect("gives an empty patch, not a bare heading, when nothing changed", () =>
  Effect.gen(function* () {
    const result = available(yield* run({ "a.txt": "same\n" }, () => Effect.void));
    assert.deepStrictEqual([result.patch, result.files], ["", 0]);
  }),
);

it.effect("is unavailable, never a partial patch, when a snapshot is missing or over its cap", () =>
  Effect.gen(function* () {
    const none = yield* run({ "a.txt": "a" }, () => Effect.void, { before: false });
    assert.deepStrictEqual(none, {
      kind: "unavailable",
      detail: "No snapshot was taken when the run started.",
    });
    const capped = yield* run({ "a.txt": "a", "b.txt": "b", "c.txt": "c" }, () => Effect.void, {
      limits: { files: 2, bytes: 1000 },
    });
    assert.strictEqual(capped.kind, "unavailable");
    assert.include(capped.kind === "unavailable" ? capped.detail : "", "before the run");
  }),
);

it.effect("says plainly when the snapshot budget left some contents out", () =>
  Effect.gen(function* () {
    const many = Object.fromEntries(
      Array.from({ length: 45 }, (_, i) => [`f${i}.txt`, `old ${i}\n`]),
    );
    const result = available(
      yield* run(many, (root, fs, path) =>
        Effect.forEach(Object.keys(many), (name) =>
          fs.writeFileString(path.join(root, name), "new\n"),
        ),
      ),
    );
    assert.strictEqual(result.truncated, true);
    assert.include(result.patch.split("\n")[1], "Some file contents were not kept");
    assert.include(result.patch, "# modified; content not shown");
  }),
);
