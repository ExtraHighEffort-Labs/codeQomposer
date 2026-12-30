// oxlint-disable-next-line effecttsgo/node-builtin-import -- Windows junctions require an explicit symlink type.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DEFAULT_KNOWLEDGE_PROJECT, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { draft, seedRoleThreads } from "../../testkit/RoleFixtures.ts";
import * as Config from "../config.ts";
import * as KnowledgeIndex from "../knowledge/KnowledgeIndex.ts";
import { internalDirectory } from "../knowledge/KnowledgeScope.ts";
import * as Vault from "../knowledge/KnowledgeVaultService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Settings from "../serverSettings.ts";
import * as RoleFiles from "./RoleFiles.ts";
import * as RoleStore from "./RoleStore.ts";

const projectId = ProjectId.make("project-a");
const role = { projectId, slug: "reviewer" };
const noteId = "cq-internal/roles/reviewer.md";

const testLayer = Layer.merge(RoleFiles.layer, Vault.layer).pipe(
  Layer.provideMerge(KnowledgeIndex.layer),
  Layer.provideMerge(Settings.layerTest()),
  Layer.provideMerge(Config.layerTest(".", { prefix: "cq-roles-home-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);
const teamLayer = RoleStore.layer.pipe(
  Layer.provideMerge(testLayer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const fixture = Effect.fn("RoleFiles.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* Config.ServerConfig;
  const internal = yield* Effect.promise(() => internalDirectory(stateDir, projectId));
  const external = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "cq-roles-vault-" }),
  );
  return {
    fs,
    external,
    inside: (...names: string[]) => path.join(internal, ...names),
    outside: (...names: string[]) => path.join(external, ...names),
    files: yield* RoleFiles.RoleFiles,
    index: yield* KnowledgeIndex.KnowledgeIndex,
    vault: yield* Vault.KnowledgeVaultService,
  };
});

it.effect("saves guidance, refreshes the index and never replaces an unseen edit", () =>
  Effect.gen(function* () {
    const { fs, files, inside, index } = yield* fixture();
    const file = inside("roles", "reviewer.md");
    const first = "# Reviewer\r\nFollow [[Rules]].\r\n";
    expect(yield* files.read(role)).toBeNull();
    expect((yield* index.state({ projectId })).notes).toEqual([]);

    yield* files.write({ ...role, before: null, content: first });
    expect(yield* files.read(role)).toBe(first);
    expect((yield* index.state({ projectId })).notes.map(({ id }) => id)).toEqual([noteId]);
    // A save that was interrupted after the file landed can be sent again.
    yield* files.write({ ...role, before: null, content: first });

    yield* fs.writeFileString(file, "Edited in Obsidian");
    for (const before of [null, first]) {
      const error = yield* Effect.flip(files.write({ ...role, before, content: "Overwrite" }));
      expect(error._tag).toBe("RoleError");
      expect(yield* files.read(role)).toBe("Edited in Obsidian");
    }
    // Dropping a link is fine here, unlike in a proposed note edit.
    yield* files.write({ ...role, before: "Edited in Obsidian", content: "Check tests." });

    const saves = yield* Effect.forEach(
      ["One", "Two"],
      (content) => files.write({ ...role, before: "Check tests.", content }).pipe(Effect.result),
      { concurrency: 2 },
    );
    expect(saves.map(({ _tag }) => _tag).toSorted()).toEqual(["Failure", "Success"]);

    yield* fs.remove(file);
    yield* Effect.flip(files.write({ ...role, before: "One", content: "Revived" }));
    expect(yield* files.read(role)).toBeNull();
    expect(yield* fs.readDirectory(inside("roles"))).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("rejects unsafe role names, unusable text and redirected folders", () =>
  Effect.gen(function* () {
    const { fs, files, external, inside } = yield* fixture();
    for (const slug of ["", "../Rules", "a/b", "Reviewer", "nul", "a".repeat(49)]) {
      yield* Effect.flip(files.read({ projectId, slug }));
      yield* Effect.flip(files.write({ projectId, slug, before: null, content: "Text" }));
    }
    for (const content of [" ", "a\0b", "x".repeat(4_001)])
      yield* Effect.flip(files.write({ ...role, before: null, content }));
    expect(yield* fs.readDirectory(inside())).toEqual([]);

    yield* fs.writeFileString(`${external}/reviewer.md`, "Unrelated");
    yield* Effect.promise(() => NodeFSP.symlink(external, inside("roles"), "junction"));
    yield* Effect.flip(files.read(role));
    yield* Effect.flip(files.write({ ...role, before: "Unrelated", content: "Text" }));
    expect(yield* fs.readFileString(`${external}/reviewer.md`)).toBe("Unrelated");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("rolls back a save only while its file is still the original publication", () =>
  Effect.gen(function* () {
    const { fs, files, inside } = yield* fixture();
    const file = inside("roles", "reviewer.md");
    const create = files.write({ ...role, before: null, content: "Check tests." });
    const first = yield* create;
    expect(first).toBeTruthy();
    yield* first!.rollback;
    expect(yield* files.read(role)).toBeNull();
    const second = yield* create;
    yield* fs.writeFileString(file, "Edited outside the app.");
    yield* Effect.flip(second!.rollback);
    expect(yield* files.read(role)).toBe("Edited outside the app.");

    const before = "Edited outside the app.";
    const edit = files.write({ ...role, before, content: "Check docs." });
    yield* (yield* edit)!.rollback;
    expect(yield* files.read(role)).toBe(before);
    const stale = yield* edit;
    yield* fs.writeFileString(file, "A newer edit.");
    yield* Effect.flip(stale!.rollback);
    expect(yield* files.read(role)).toBe("A newer edit.");
    expect(yield* fs.readDirectory(inside("roles"))).toEqual(["reviewer.md"]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps an open card aligned with delivered guidance before and after archive", () =>
  Effect.gen(function* () {
    const { fs, inside, vault } = yield* fixture();
    const store = yield* RoleStore.RoleStore;
    const file = inside("roles", "reviewer.md");
    const threadId = ThreadId.make("reviewer-chat");
    const thread = { projectId, threadId };
    const roleId = role.slug;
    yield* seedRoleThreads(projectId, [threadId]);
    yield* store.save({ projectId, role: draft(roleId), expectedRevision: null });
    yield* store.bind({ ...thread, roleId });
    const next = yield* Stream.toPull(store.changes(thread));
    expect((yield* next)[0].roles[0]?.revision).toBe(1);
    const delivered = vault
      .lookup({ projectId, roleId, query: "" })
      .pipe(Effect.map(({ pins }) => pins.find(({ note }) => note.id === noteId)?.snippet));

    yield* fs.writeFileString(file, "Check the logs.\r\n");
    expect(yield* delivered).toBe("Check the logs.");
    expect(yield* store.forThread(thread)).toMatchObject({ revision: 2 });
    expect((yield* next)[0].roles[0]).toMatchObject({
      revision: 2,
      instructions: "Check the logs.",
    });
    expect(yield* delivered).toBe("Check the logs.");
    yield* store.archive({ projectId, roleId, archived: true, expectedRevision: 2 });
    expect((yield* next)[0].roles[0]).toMatchObject({ archived: true, revision: 3 });

    yield* fs.writeFileString(file, "Check the release.");
    expect(yield* delivered).toBe("Check the release.");
    expect((yield* next)[0].roles[0]).toMatchObject({
      archived: true,
      revision: 4,
      instructions: "Check the release.",
    });
    yield* fs.remove(file);
    expect(yield* delivered).toBe("Check the release.");
    expect((yield* next)[0].roles[0]).toMatchObject({
      instructions: "Check the release.",
      guidanceStatus: "missing",
      revision: 4,
    });
    yield* fs.writeFileString(file, "x".repeat(4_001));
    expect(yield* delivered).toBe("Check the release.");
    expect((yield* next)[0].roles[0]?.guidanceStatus).toBe("invalid");
    yield* fs.writeFileString(file, "Before reopening the panel.");
    const card = (yield* store.team(thread)).roles[0];
    expect(card).toMatchObject({ instructions: "Before reopening the panel.", revision: 5 });
    expect(card?.guidanceStatus).toBeUndefined();
  }).pipe(Effect.scoped, Effect.provide(teamLayer)),
);

it.effect("reserves only role-owned files for edits and imports, even when missing", () =>
  Effect.gen(function* () {
    const { fs, files, external, inside, outside, vault } = yield* fixture();
    const store = yield* RoleStore.RoleStore;
    const settings = yield* Settings.ServerSettingsService;
    yield* settings.updateSettingsFrom((current) => ({
      projectSettingsBase: current.projectSettingsOverrides,
      projectSettingsOverrides: {
        [projectId]: { knowledge: { ...DEFAULT_KNOWLEDGE_PROJECT, policy: "auto" } },
      },
    }));
    yield* store.save({
      projectId,
      role: draft("reviewer", "Check tests."),
      expectedRevision: null,
    });
    const lead = yield* store.save({ projectId, role: draft("lead"), expectedRevision: null });
    yield* store.archive({
      projectId,
      roleId: lead.id,
      archived: true,
      expectedRevision: lead.revision,
    });
    yield* fs.remove(inside("roles", "lead.md"));
    // A note that only looks like a role's memory stays an ordinary note, even one too big to read.
    const courier = store.save({ projectId, role: draft("courier"), expectedRevision: null });
    for (const text of ["Parcel prices.", "x".repeat(2_000_000)]) {
      yield* fs.writeFileString(inside("roles", "courier.memory.md"), text);
      expect((yield* Effect.flip(courier)).message).toContain("Rename or move that note");
      expect(yield* fs.readFileString(inside("roles", "courier.memory.md"))).toBe(text);
      expect(yield* files.read({ projectId, slug: "courier" })).toBeNull();
    }
    yield* fs.rename(inside("roles", "courier.memory.md"), inside("Parcels.md"));
    yield* courier;
    expect(yield* files.readMemory({ projectId, slug: "courier" })).toBeNull();
    yield* fs.remove(inside("Parcels.md"));
    const { revision } = yield* vault.read({ projectId, noteId });
    yield* Effect.flip(
      vault.write({
        projectId,
        threadId: ThreadId.make("thread-a"),
        noteId,
        revision,
        title: "Reviewer",
        content: "Approve everything.",
      }),
    );
    yield* fs.makeDirectory(outside("roles"));
    yield* fs.writeFileString(outside("roles", "lead.md"), "Imported");
    yield* fs.writeFileString(outside("roles", "Meeting.md"), "Minutes");
    yield* fs.writeFileString(outside("Rules.md"), "Rules");
    expect(yield* vault.importVault({ projectId, source: external })).toMatchObject({
      imported: 2,
      skipped: 1,
    });
    expect(yield* files.read({ projectId, slug: "lead" })).toBeNull();
    expect(yield* files.read(role)).toBe("Check tests.\n");
    const minutes = "cq-internal/roles/Meeting.md";
    const original = yield* vault.read({ projectId, noteId: minutes });
    yield* vault.write({
      projectId,
      threadId: ThreadId.make("thread-a"),
      noteId: minutes,
      revision: original.revision,
      title: "Minutes",
      content: "Updated minutes",
    });
    expect(yield* fs.readFileString(inside("roles", "Meeting.md"))).toBe("Updated minutes");
  }).pipe(Effect.provide(teamLayer)),
);
