// oxlint-disable-next-line effecttsgo/node-builtin-import -- Windows junctions require an explicit symlink type.
import * as NodeFSP from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { type KnowledgeLookupInput, type KnowledgeProject, ProjectId } from "@t3tools/contracts";
import { estimateTextTokens } from "@t3tools/provider-core/server/handoffBudget";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { draft, setup } from "../../testkit/RoleFixtures.ts";
import * as Config from "../config.ts";
import * as RoleStore from "../roles/RoleStore.ts";
import * as Settings from "../serverSettings.ts";
import * as KnowledgeIndex from "./KnowledgeIndex.ts";
import { internalDirectory } from "./KnowledgeScope.ts";

const projectId = ProjectId.make("test-project");
const other = ProjectId.make("other");
const pin = "vault/Client/Rules.md";
const noteId = "vault/Client/Session.md";
const config: KnowledgeProject = {
  internal: false,
  mappings: [
    { rootId: "vault", folder: "Client/Inbox", writable: true },
    { rootId: "vault", folder: "Client", writable: false },
  ],
  policy: "balanced",
  pins: [pin],
  budget: 300,
};

const fixture = Effect.fn("KnowledgeIndex.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cq-knowledge-" }));
  const file = (name: string) => path.join(root, name);
  yield* fs.makeDirectory(file("Client/Inbox"), { recursive: true });
  yield* fs.makeDirectory(file("ClientB"));
  yield* fs.writeFileString(file("ClientB/private.md"), "Unrelated");
  yield* fs.writeFileString(file("Client/Rules.md"), "# Rules\nAlways verify.");
  const content =
    "---\r\ntitle: Sign in\r\nsummary: Identity flow\r\n---\r\nSee [[Rules#Section|policy]] in src/auth/passkey.ts";
  yield* fs.writeFileString(file("Client/Session.md"), content);
  const settings = yield* Settings.ServerSettingsService;
  const configure = (knowledge: KnowledgeProject, location = root) =>
    settings.updateSettingsFrom((current) => ({
      projectSettingsBase: current.projectSettingsOverrides,
      knowledgeRootsBase: current.knowledgeRoots ?? [],
      knowledgeRoots: [{ id: "vault", name: "Test", path: location }],
      projectSettingsOverrides: { [projectId]: { knowledge } },
    }));
  yield* configure(config);
  return { index: yield* KnowledgeIndex.KnowledgeIndex, configure, fs, file, root, content };
});

const testLayer = KnowledgeIndex.layer.pipe(
  Layer.provideMerge(Settings.ServerSettingsService.layerTest()),
  Layer.provideMerge(Config.layerTest(".", { prefix: "cq-index-" })),
  Layer.provideMerge(NodeServices.layer),
);
const roleLayer = () => testLayer.pipe(Layer.provideMerge(setup()));

it.effect("isolates mappings, rejects aliases and enforces the writable capture destination", () =>
  Effect.gen(function* () {
    const { index, file, configure, root } = yield* fixture();
    yield* Effect.promise(() =>
      NodeFSP.symlink(file("ClientB"), file("Client/redirect"), "junction"),
    );
    yield* Effect.promise(() => NodeFSP.link(file("ClientB/private.md"), file("Client/copy.md")));
    expect(yield* index.state({ projectId: other })).toMatchObject({ connected: true, notes: [] });
    expect((yield* index.state({ projectId })).notes.map((note) => note.id)).toEqual([pin, noteId]);
    for (const id of [
      "vault/ClientB/private.md",
      "vault/Client/../ClientB/private.md",
      "vault/Client/redirect/private.md",
      "vault/Client/copy.md",
      "vault/Client\\Session.md",
      "vault/Client/Session.md:stream.md",
    ]) {
      yield* Effect.flip(index.read({ projectId, noteId: id }));
    }
    for (const filename of [
      "NUL.md",
      "x:y.md",
      "../x.md",
      "bad.md.",
      "sub/name.md",
      "COM1.log.md",
    ]) {
      yield* Effect.flip(index.resolve({ projectId, mode: "capture", filename }));
    }
    yield* Effect.flip(index.resolve({ projectId, mode: "write", noteId }));
    const target = yield* index.resolve({ projectId, mode: "capture", filename: "New.md" });
    expect(target.path).toBe(file("Client/Inbox/New.md"));
    expect(yield* index.resolve({ projectId, mode: "create", noteId: target.noteId })).toEqual(
      target,
    );
    yield* configure({
      ...config,
      mappings: [{ rootId: "vault", folder: "Client/redirect", writable: true }],
    });
    yield* Effect.flip(index.resolve({ projectId, mode: "capture", filename: "New.md" }));
    yield* Effect.flip(configure(config, (yield* Path.Path).parse(root).root));
    expect((yield* index.state({ projectId })).connected).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "ranks paths and wikilinks, bounds the map, and honors exclusions and scope removal",
  () =>
    Effect.gen(function* () {
      const { index, file, configure, fs, content } = yield* fixture();
      yield* fs.writeFileString(
        file("Client/Long.md"),
        "A long note\n".repeat(220) + "checkpoints-last",
      );
      for (let i = 0; i < 40; i++) {
        yield* fs.writeFileString(
          file("Client/Example-" + i + ".md"),
          "# Example\nRésumé of deployment.",
        );
      }
      const document = yield* index.read({ projectId, noteId });
      const picker = yield* index.lookup({ projectId, query: "Example-", mode: "picker" });
      expect(picker.matches).toHaveLength(40);
      expect(picker.matches.every(({ snippet }) => !snippet)).toBe(true);
      expect(picker.pins).toEqual([]);
      expect(
        (yield* index.lookup({ projectId, query: "ClientB/private.md", mode: "picker" })).matches,
      ).toEqual([]);
      expect(document.content).toBe(content);
      expect(document.note).toMatchObject({
        title: "Sign in",
        summary: "Identity flow",
        links: ["Rules"],
      });
      const query = "Check src/auth/passkey.ts";
      const result = yield* index.lookup({ projectId, query });
      expect(result.pins.map((match) => match.note.id)).toEqual([pin]);
      expect(result.matches[0]?.note.id).toBe(noteId);
      const passage = yield* index.lookup({
        projectId,
        query: "checkpoints-last",
        selection: { include: ["vault/Client/Long.md"], exclude: [] },
      });
      expect(passage.matches[0]?.snippet).toContain("checkpoints-last");
      expect((yield* index.lookup({ projectId, query: "Draw a kite in the sky" })).matches).toEqual(
        [],
      );
      expect(
        (yield* index.search({ projectId, query: "in" })).some(({ note }) => note.id === noteId),
      ).toBe(true);
      expect(result.mapTokens).toBe(estimateTextTokens(result.map));
      expect(result.mapTokens).toBeLessThanOrEqual(config.budget);
      expect(result.mapTokens).toBeGreaterThan(200);
      expect((yield* index.state({ projectId })).mapTokens).toBe(result.mapTokens);
      expect(
        (yield* index.search({ projectId, query: "Rules" })).map((match) => match.note.id),
      ).toContain(noteId);
      const removed = yield* index.lookup({
        projectId,
        query,
        selection: { include: [pin, "vault/ClientB/private.md"], exclude: [pin, noteId] },
      });
      expect(removed.pins).toEqual([]);
      expect(removed.matches).toEqual([]);
      expect(removed.map).not.toContain(pin);
      expect(removed.map).not.toContain(noteId);
      const request = { projectId, query: "deployment" };
      const offered = (yield* index.lookup(request)).matches.map((match) => match.note.id);
      expect(offered).toHaveLength(3);
      const chosen = yield* index.lookup({
        ...request,
        selection: { include: [offered[0]!], exclude: [offered[1]!] },
      });
      expect(chosen.matches.map((match) => match.note.id)).toEqual([offered[0], offered[2]]);
      // A duplicate beyond the display page must still disambiguate links on it.
      yield* Effect.forEach(
        Array.from({ length: 260 }, (_, i) => i),
        (i) => fs.writeFileString(file("Client/Extra-" + i + ".md"), "Archive"),
        { concurrency: 8, discard: true },
      );
      yield* fs.writeFileString(file("Client/Inbox/Rules.md"), "# Payment policy");
      yield* Effect.promise(() => NodeFSP.utimes(file("Client/Inbox/Rules.md"), 1, 1));
      yield* index.invalidate({ projectId });
      const input = { projectId, includeLinkTargets: true };
      const page = yield* index.state(input);
      expect(page.notes).toHaveLength(300);
      expect(page.notes.map(({ id }) => id)).toContain(pin);
      expect(page.notes.map(({ id }) => id)).not.toContain("vault/Client/Inbox/Rules.md");
      expect(page.moreLinkTargets).toContainEqual({
        id: "vault/Client/Inbox/Rules.md",
        title: "Payment policy",
      });
      expect((yield* index.state({ projectId })).moreLinkTargets).toBeUndefined();
      yield* configure({ ...config, mappings: [] });
      expect(yield* index.search({ projectId, query: "" })).toEqual([]);
      yield* Effect.flip(index.read({ projectId, noteId }));
    }).pipe(Effect.provide(testLayer)),
);

it.effect("applies role scope only for a role and trusts only managed Swarm metadata", () =>
  Effect.gen(function* () {
    const { index, file, configure, fs } = yield* fixture();
    const path = yield* Path.Path;
    const { stateDir } = yield* Config.ServerConfig;
    const internal = yield* Effect.promise(() => internalDirectory(stateDir, projectId));
    const guidance = "cq-internal/roles/reviewer.md";
    const meeting = "cq-internal/roles/meeting.md";
    const store = yield* RoleStore.RoleStore;
    yield* store.save({ projectId, role: draft("reviewer"), expectedRevision: null });
    yield* store.save({ projectId: other, role: draft("meeting"), expectedRevision: null });
    const deploy = "vault/Client/Deploy.md";
    const spec = "cq-internal/swarm/lead/spec-v2.md";
    const specText =
      "---\ntitle: Spec v2\ncq-kind: swarm-spec\ncq-thread: lead-1\ncq-spec-version: 2\n---\nGoal";
    yield* fs.makeDirectory(path.join(internal, "roles"));
    yield* fs.makeDirectory(path.join(internal, "swarm", "lead"), { recursive: true });
    yield* fs.writeFileString(path.join(internal, "roles", "reviewer.md"), "Check the canary.");
    yield* fs.writeFileString(path.join(internal, "roles", "meeting.md"), "Orchard minutes.");
    yield* fs.writeFileString(path.join(internal, "swarm", "lead", "spec-v2.md"), specText);
    yield* fs.writeFileString(path.join(internal, "Forged.md"), specText);
    yield* fs.writeFileString(
      file("Client/Deploy.md"),
      "---\ncq-roles: [Implementer]\n---\nRun the canary.",
    );
    yield* configure({ ...config, internal: true });

    const { notes, mapTokens } = yield* index.state({ projectId });
    expect(
      notes
        .filter((note) => note.swarmThreadId !== undefined || note.swarmSpecVersion !== undefined)
        .map((note) => [note.id, note.swarmThreadId, note.swarmSpecVersion]),
    ).toEqual([[spec, "lead-1", 2]]);

    const ids = (input: Pick<KnowledgeLookupInput, "roleId" | "selection">) =>
      index.lookup({ projectId, query: "canary", ...input }).pipe(
        Effect.map(({ pins, matches }) => ({
          pins: pins.map(({ note }) => note.id),
          matches: matches.map(({ note }) => note.id).toSorted(),
        })),
      );
    expect(yield* ids({})).toEqual({ pins: [pin], matches: [deploy] });
    const ordinary = yield* index.lookup({ projectId, query: "canary" });
    expect(ordinary.map).not.toContain("[[reviewer]]");
    expect(ordinary.mapTokens).toBe(mapTokens);
    expect(yield* ids({ selection: { include: [guidance], exclude: [] } })).toEqual({
      pins: [pin],
      matches: [guidance, deploy],
    });
    expect(yield* ids({ roleId: "Reviewer" })).toEqual({ pins: [pin, guidance], matches: [] });
    expect(yield* ids({ roleId: "implementer" })).toEqual({
      pins: [pin],
      matches: [deploy],
    });
    expect(
      yield* ids({ roleId: "reviewer", selection: { include: [deploy], exclude: [] } }),
    ).toEqual({ pins: [pin, guidance], matches: [deploy] });

    const [match] = ordinary.matches;
    const document = yield* index.read({ projectId, noteId: match!.note.id });
    expect(match!.revision).toBe(document.revision);
    const minutes = yield* index.lookup({ projectId, query: "Orchard", roleId: "meeting" });
    expect(minutes.matches.map(({ note }) => note.id)).toEqual([meeting]);
    expect(minutes.pins.map(({ note }) => note.id)).toEqual([pin]);
    expect(ordinary.map).toContain("[[meeting]]");
    expect((yield* index.read({ projectId, noteId: guidance })).note).toMatchObject({
      roleGuidance: true,
    });
    expect((yield* index.read({ projectId, noteId: meeting })).note).not.toHaveProperty(
      "roleGuidance",
    );
    yield* store.save({ projectId, role: draft("meeting"), expectedRevision: null });
    expect((yield* index.lookup({ projectId, query: "Orchard" })).matches).toEqual([]);
  }).pipe(Effect.provide(roleLayer())),
);

it.effect("delivers a role's full guidance beside many pins and without built-in notes", () =>
  Effect.gen(function* () {
    const { index, file, configure, fs } = yield* fixture();
    const path = yield* Path.Path;
    const { stateDir } = yield* Config.ServerConfig;
    const internal = yield* Effect.promise(() => internalDirectory(stateDir, projectId));
    const guidance = "cq-internal/roles/reviewer.md";
    const saved = path.join(internal, "roles", "reviewer.md");
    const content = "a".repeat(3_992) + "last one";
    const store = yield* RoleStore.RoleStore;
    const fallback = "Saved guidance.";
    yield* store.save({ projectId, role: draft("reviewer", fallback), expectedRevision: null });
    yield* store.save({ projectId: other, role: draft("reviewer"), expectedRevision: null });
    yield* fs.makeDirectory(path.dirname(saved));
    yield* fs.writeFileString(saved, content);
    const pins = Array.from({ length: 32 }, (_, i) => `vault/Client/Pin-${i}.md`);
    for (const id of pins)
      yield* fs.writeFileString(file(id.slice("vault/".length)), "Pinned ".repeat(300));
    const request = { projectId, query: "", roleId: "reviewer" };
    const sent = index
      .lookup(request)
      .pipe(Effect.map(({ pins }) => pins.find(({ note }) => note.id === guidance)?.snippet));

    yield* configure({ ...config, internal: true, pins });
    expect((yield* index.lookup(request)).pins).toHaveLength(33);
    expect(yield* sent).toBe(content);
    yield* configure(config);
    expect(yield* sent).toBe(content);
    yield* configure({ ...config, mappings: [] });
    expect(yield* sent).toBe(content);

    yield* fs.remove(saved);
    expect(yield* sent).toBe(fallback);
    yield* fs.writeFileString(saved, content + "x");
    expect(yield* sent).toBe(fallback);
    yield* fs.writeFileString(saved, content + "\r\n");
    expect(yield* sent).toBe(content);
    yield* fs.writeFileString(saved, "  ");
    expect(yield* sent).toBe(fallback);
    yield* fs.link(saved, path.join(internal, "Alias.md"));
    expect(yield* sent).toBe(fallback);
    yield* index.lookup({ projectId, query: "" });
  }).pipe(Effect.provide(roleLayer())),
);

it.effect("refreshes on writes, watched changes and disconnects", () =>
  Effect.gen(function* () {
    const { index, fs, file, root, configure } = yield* fixture();
    const settings = yield* Settings.ServerSettingsService;
    const peers = Array.from({ length: 9 }, (_, i) => ProjectId.make(`peer-${i}`));
    yield* settings.updateSettingsFrom((current) => ({
      projectSettingsBase: current.projectSettingsOverrides,
      projectSettingsOverrides: {
        ...current.projectSettingsOverrides,
        ...Object.fromEntries(
          peers.map((id) => [
            id,
            {
              knowledge: {
                ...config,
                pins: [],
                mappings: [{ rootId: "vault", folder: "ClientB", writable: false }],
              },
            },
          ]),
        ),
      },
    }));
    yield* Effect.scoped(
      Effect.gen(function* () {
        const target = { projectId, mode: "capture", filename: "Draft.md" } as const;
        const original = yield* index.resolve(target);
        const next = yield* Stream.toPull(index.changes({ projectId }));
        expect((yield* next)[0].connected).toBe(true);
        for (const peer of peers) yield* index.state({ projectId: peer });
        yield* fs.writeFileString(file("Client/Inbox/Fresh.md"), "# Fresh");
        expect((yield* next)[0].notes.map((note) => note.id)).toContain(
          "vault/Client/Inbox/Fresh.md",
        );
        yield* fs.writeFileString(file("Client/Rules.md"), "# Updated");
        yield* index.invalidate({ projectId });
        expect((yield* next)[0].notes[0]?.title).toBe("Updated");
        yield* index.refresh({ projectId });
        expect((yield* next)[0].notes[0]?.title).toBe("Updated");
        yield* configure({ ...config, mappings: [] });
        const [offline] = yield* next;
        expect(offline.connected).toBe(false);
        expect(offline.warnings.join(" ")).not.toContain(root);
        yield* fs.rename(file("Client"), file("OfflineClient"));
        yield* fs.makeDirectory(file("Client/Inbox"), { recursive: true });
        yield* configure(config);
        expect((yield* index.resolve(target)).scopeKey).not.toBe(original.scopeKey);
      }),
    );
  }).pipe(Effect.provide(testLayer)),
);
