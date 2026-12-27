// oxlint-disable-next-line effecttsgo/node-builtin-import -- Windows junctions require an explicit symlink type.
import * as NodeFSP from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { KNOWLEDGE_MAX_NOTE_BYTES } from "./KnowledgeScope.ts";
import { browseVault, importVault } from "./KnowledgeTransfer.ts";

const fixture = Effect.fn("KnowledgeTransfer.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cq-transfer-" }));
  const file = (relative: string) => path.join(base, relative);
  const source = file("Source");
  const destination = file(".managed");
  yield* fs.makeDirectory(source);
  yield* fs.makeDirectory(destination);
  const root = { id: "vault", name: "Vault", path: source };
  return { fs, file, root, source, destination };
});

it.effect("lists empty folders and copies only readable notes without replacing local edits", () =>
  Effect.gen(function* () {
    const { fs, file, root, source, destination } = yield* fixture();
    const content = "\uFEFF---\r\ntitle: Café\r\n---\r\nSee [[Rules#Policy|rules]].\r\n";
    yield* fs.makeDirectory(file("Source/Team/Empty"), { recursive: true });
    yield* fs.writeFileString(file("Source/Team/Plan.MD"), content);
    yield* fs.writeFileString(file("Source/Rules.md"), "Original");
    yield* fs.writeFileString(file(".managed/Rules.md"), "Local edit");
    yield* fs.writeFileString(file("Source/Binary.md"), "a\0b");
    yield* fs.writeFileString(file("Source/Large.md"), "a".repeat(KNOWLEDGE_MAX_NOTE_BYTES + 1));
    yield* fs.writeFileString(file("Source/image.png"), "Picture");
    yield* fs.writeFileString(file("Source/.private.md"), "Hidden");
    yield* fs.writeFileString(file("Outside.md"), "Unrelated");
    yield* fs.link(file("Outside.md"), file("Source/Linked.md"));
    expect(yield* browseVault(root)).toEqual({
      folders: [".", "Team", "Team/Empty"],
      notes: ["Rules.md", "Team/Plan.MD"],
      truncated: false,
    });
    expect(yield* importVault(source, destination)).toEqual({
      imported: 1,
      skipped: 6,
      truncated: false,
    });
    expect(yield* fs.readFile(file(".managed/Team/Plan.MD"))).toEqual(
      yield* fs.readFile(file("Source/Team/Plan.MD")),
    );
    expect(yield* fs.readFileString(file(".managed/Rules.md"))).toBe("Local edit");
    expect(yield* fs.readFileString(file("Source/Rules.md"))).toBe("Original");
    expect(yield* fs.readDirectory(file(".managed/Team"))).toEqual(["Plan.MD"]);
    expect((yield* fs.readDirectory(destination)).sort()).toEqual(["Rules.md", "Team"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("publishes one complete note when two imports race", () =>
  Effect.gen(function* () {
    const { fs, file, source, destination } = yield* fixture();
    yield* fs.writeFileString(file("Source/Plan.md"), "See [[Rules]]");
    const results = yield* Effect.all(
      [importVault(source, destination), importVault(source, destination)],
      { concurrency: 2 },
    );
    expect(results.map((result) => result.imported).sort()).toEqual([0, 1]);
    expect(results.map((result) => result.skipped).sort()).toEqual([0, 1]);
    expect(yield* fs.readDirectory(destination)).toEqual(["Plan.md"]);
    expect(yield* fs.readFileString(file(".managed/Plan.md"))).toBe("See [[Rules]]");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects overlapping or aliased roots and never follows nested junctions", () =>
  Effect.gen(function* () {
    const { fs, file, root, source, destination } = yield* fixture();
    yield* fs.makeDirectory(file("Source/Team"));
    yield* fs.writeFileString(file("Source/Team/Plan.md"), "Private");
    yield* fs.makeDirectory(file("Outside"));
    yield* fs.writeFileString(file("Outside/Other.md"), "Unrelated");
    for (const name of ["Source/Redirect", ".managed/Team", "Alias"]) {
      yield* Effect.promise(() => NodeFSP.symlink(file("Outside"), file(name), "junction"));
    }
    yield* Effect.flip(importVault(source, source));
    yield* Effect.flip(importVault(source, file("Source/Team")));
    yield* Effect.flip(importVault(file("Source/Team"), source));
    yield* Effect.flip(importVault(source, file("Alias")));
    yield* Effect.flip(importVault(file("Alias"), destination));
    yield* Effect.flip(importVault(source + "/../Outside", destination));
    yield* Effect.flip(browseVault({ ...root, path: "Source" }));
    expect(yield* browseVault(root)).toEqual({
      folders: [".", "Team"],
      notes: ["Team/Plan.md"],
      truncated: false,
    });
    expect(yield* importVault(source, destination)).toEqual({
      imported: 0,
      skipped: 2,
      truncated: false,
    });
    expect(yield* fs.readDirectory(file("Outside"))).toEqual(["Other.md"]);
    expect(yield* fs.readDirectory(destination)).toEqual(["Team"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("reports truncated folder scans for both browsing and import", () =>
  Effect.gen(function* () {
    const { fs, file, root, source, destination } = yield* fixture();
    for (let i = 0; i < 128; i++) yield* fs.makeDirectory(file("Source/Folder-" + i));
    const result = yield* browseVault(root);
    expect(result.folders).toHaveLength(128);
    expect(result.truncated).toBe(true);
    expect((yield* importVault(source, destination)).truncated).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);
