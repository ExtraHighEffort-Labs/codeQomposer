// oxlint-disable-next-line effecttsgo/node-builtin-import -- Windows junctions require an explicit symlink type.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_KNOWLEDGE_PROJECT,
  type KnowledgeProject,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { parse } from "yaml";

import * as Config from "../config.ts";
import * as Settings from "../serverSettings.ts";
import * as KnowledgeIndex from "./KnowledgeIndex.ts";
import { internalDirectory } from "./KnowledgeScope.ts";
import { makeSpecMirror } from "./KnowledgeSpecMirror.ts";
import * as Vault from "./KnowledgeVaultService.ts";

const projectId = ProjectId.make("project-a");
const threadId = ThreadId.make("thread-a");
const content = "# Invoice alerts: relay\n\nNotify owners. See [[Rules]].\n";
const published = (version: number) => ({
  projectId,
  threadId,
  spec: {
    version,
    content,
    artifactId: "artifact-a",
    artifactVersion: version + 1,
    publishedSpecVersion: version,
  },
});

const testLayer = Vault.layer.pipe(
  Layer.provideMerge(KnowledgeIndex.layer),
  Layer.provideMerge(Settings.layerTest()),
  Layer.provideMerge(Config.layerTest(".", { prefix: "cq-spec-home-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const fixture = Effect.fn("KnowledgeSpecMirror.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* Settings.ServerSettingsService;
  const { stateDir } = yield* Config.ServerConfig;
  const internal = yield* Effect.promise(() => internalDirectory(stateDir, projectId));
  const external = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "cq-spec-vault-" }),
  );
  const configure = (knowledge: Partial<KnowledgeProject>) =>
    settings.updateSettingsFrom((current) => ({
      projectSettingsBase: current.projectSettingsOverrides,
      knowledgeRootsBase: current.knowledgeRoots ?? [],
      knowledgeRoots: [{ id: "vault", name: "Test", path: external }],
      projectSettingsOverrides: {
        [projectId]: { knowledge: { ...DEFAULT_KNOWLEDGE_PROJECT, ...knowledge } },
      },
    }));
  return {
    fs,
    external,
    internal,
    configure,
    inside: (...names: string[]) => path.join(internal, ...names),
    outside: (...names: string[]) => path.join(external, ...names),
    mirror: yield* makeSpecMirror,
    vault: yield* Vault.KnowledgeVaultService,
  };
});

it.effect("mirrors each spec version once and repairs a changed copy", () =>
  Effect.gen(function* () {
    const { fs, inside, mirror, vault } = yield* fixture();
    const { spec, ...board } = published(1);
    yield* mirror({ ...board, spec: { ...spec, version: 2 } });
    expect(yield* fs.readDirectory(inside())).toEqual([]);

    yield* mirror(published(1));
    const [folder] = yield* fs.readDirectory(inside("swarm"));
    const file = inside("swarm", folder!, "spec-v1.md");
    const saved = yield* fs.readFileString(file);
    const [, header, body] = /^---\n([\s\S]*?\n)---\n([\s\S]*)$/.exec(saved)!;
    expect(body).toBe(content);
    expect(parse(header!)).toEqual({
      title: "Spec v1 · Invoice alerts: relay",
      summary: "Notify owners. See [[Rules]].",
      "cq-kind": "swarm-spec",
      "cq-thread": threadId,
      "cq-spec-version": 1,
      "cq-artifact-id": "artifact-a",
      "cq-artifact-version": 2,
    });
    const noteId = `cq-internal/swarm/${folder}/spec-v1.md`;
    const { note } = yield* vault.read({ projectId, noteId });
    expect(note).toMatchObject({ title: "Spec v1 · Invoice alerts: relay", links: ["Rules"] });

    const before = yield* fs.stat(file);
    yield* mirror(published(1));
    const after = yield* fs.stat(file);
    expect([after.ino, after.mtime]).toEqual([before.ino, before.mtime]);

    yield* fs.writeFileString(file, "Changed outside the app");
    yield* mirror(published(1));
    expect(yield* fs.readFileString(file)).toBe(saved);

    yield* mirror(published(2));
    expect(yield* fs.readFileString(file)).toBe(saved);
    expect((yield* fs.readDirectory(inside("swarm", folder!))).sort()).toEqual([
      "spec-v1.md",
      "spec-v2.md",
    ]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("never writes a spec to a linked vault, a disabled vault or through a junction", () =>
  Effect.gen(function* () {
    const { fs, configure, external, inside, mirror } = yield* fixture();
    const mappings = [{ rootId: "vault", folder: ".", writable: true }];
    yield* configure({ internal: false, mappings });
    yield* mirror(published(1));
    expect(yield* fs.readDirectory(inside())).toEqual([]);
    expect(yield* fs.readDirectory(external)).toEqual([]);

    yield* configure({ internal: true, mappings });
    yield* Effect.promise(() => NodeFSP.symlink(external, inside("swarm"), "junction"));
    yield* mirror(published(1));
    expect(yield* fs.readDirectory(external)).toEqual([]);

    yield* Effect.promise(() => NodeFSP.unlink(inside("swarm")));
    yield* mirror(published(1));
    expect(yield* fs.readDirectory(inside("swarm"))).toHaveLength(1);
    expect(yield* fs.readDirectory(external)).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("refuses edits and imports under the built-in swarm folder in any letter case", () =>
  Effect.gen(function* () {
    const { fs, configure, external, inside, outside, mirror, vault } = yield* fixture();
    yield* configure({
      internal: true,
      policy: "auto",
      mappings: [{ rootId: "vault", folder: ".", writable: true }],
    });
    // The same names stay ordinary notes in a linked vault.
    yield* fs.makeDirectory(outside("Swarm"));
    yield* fs.writeFileString(outside("Swarm", "Plan.md"), "Team plan");
    yield* fs.writeFileString(outside("Rules.md"), "Rules");
    const edit = Effect.fn("KnowledgeSpecMirror.edit")(function* (noteId: string) {
      const { revision } = yield* vault.read({ projectId, noteId });
      return yield* vault.write({
        projectId,
        threadId,
        noteId,
        revision,
        title: "Edit",
        content: "Rewritten [[Rules]]",
      });
    });
    expect((yield* edit("vault/Swarm/Plan.md")).status).toBe("applied");

    expect(yield* vault.importVault({ projectId, source: external })).toMatchObject({
      imported: 1,
      skipped: 1,
    });
    expect(yield* fs.readDirectory(inside())).toEqual(["Rules.md"]);

    yield* mirror(published(1));
    const [folder] = yield* fs.readDirectory(inside("swarm"));
    const saved = yield* fs.readFileString(inside("swarm", folder!, "spec-v1.md"));
    const refused = yield* Effect.flip(edit(`cq-internal/swarm/${folder}/spec-v1.md`));
    expect(refused.message).toContain("writable project note");
    expect(yield* fs.readFileString(inside("swarm", folder!, "spec-v1.md"))).toBe(saved);

    yield* fs.remove(inside("swarm"), { recursive: true });
    yield* fs.makeDirectory(inside("SWARM"));
    yield* fs.writeFileString(inside("SWARM", "spec-v1.md"), "Older copy");
    yield* Effect.flip(edit("cq-internal/SWARM/spec-v1.md"));
    expect(yield* fs.readFileString(inside("SWARM", "spec-v1.md"))).toBe("Older copy");
  }).pipe(Effect.provide(testLayer)),
);
