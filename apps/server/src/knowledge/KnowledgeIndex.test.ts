// oxlint-disable-next-line effecttsgo/node-builtin-import -- Windows junctions require an explicit symlink type.
import * as NodeFSP from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type KnowledgeLookupInput,
  type KnowledgeProject,
  ProjectId,
  ROLE_MEMORY_LIMIT,
} from "@t3tools/contracts";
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
      expect((yield* index.state({ projectId })).mapTokens).toBe(
        (yield* index.lookup({ projectId, query: "" })).mapTokens,
      );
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
      yield* Effect.promise(() => NodeFSP.utimes(file("Client/Inbox/Rules.md"), 2, 2));
      const store = yield* RoleStore.RoleStore;
      yield* store.save({ projectId, role: draft("reviewer"), expectedRevision: null });
      const { stateDir } = yield* Config.ServerConfig;
      const internal = yield* Effect.promise(() => internalDirectory(stateDir, projectId));
      const path = yield* Path.Path;
      const memoryPath = path.join(internal, "roles", "reviewer.memory.md");
      yield* fs.makeDirectory(path.dirname(memoryPath));
      const guidancePath = path.join(internal, "roles", "reviewer.md");
      yield* fs.writeFileString(memoryPath, "Quince ships Friday.");
      yield* fs.writeFileString(guidancePath, "Quince needs a review.");
      for (const old of [memoryPath, guidancePath])
        yield* Effect.promise(() => NodeFSP.utimes(old, 1, 1));
      yield* configure({ ...config, internal: true });
      yield* index.invalidate({ projectId });
      const input = { projectId, includeLinkTargets: true };
      const page = yield* index.state(input);
      const listed = page.notes.map(({ id }) => id);
      const roleNotes = ["cq-internal/roles/reviewer.md", "cq-internal/roles/reviewer.memory.md"];
      expect(listed).toHaveLength(302);
      expect(listed).toContain(pin);
      expect(listed).not.toContain("vault/Client/Inbox/Rules.md");
      expect(listed.slice(-2).toSorted()).toEqual(roleNotes);
      const all = [...listed, ...page.moreLinkTargets!.map(({ id }) => id)];
      expect(new Set(all).size).toBe(all.length);
      for (const mode of [{}, { mode: "picker" }] as const) {
        const { pins, matches } = yield* index.lookup({
          projectId,
          query: "Quince",
          ...mode,
          selection: { include: roleNotes, exclude: [] },
        });
        const sent = [...pins, ...matches].map(({ note }) => note.id);
        expect(sent.filter((id) => roleNotes.includes(id))).toEqual([]);
      }
      expect(page.moreLinkTargets).toContainEqual({
        id: "vault/Client/Inbox/Rules.md",
        title: "Payment policy",
      });
      expect((yield* index.state({ projectId })).moreLinkTargets).toBeUndefined();
      yield* configure({ ...config, mappings: [] });
      expect(yield* index.search({ projectId, query: "" })).toEqual([]);
      yield* Effect.flip(index.read({ projectId, noteId }));
    }).pipe(Effect.provide(roleLayer())),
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
      matches: [deploy],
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

    // Instructions reach only their own role. A pin, a pick or the picker never sends them elsewhere.
    const copies = (input: Partial<KnowledgeLookupInput>) =>
      index
        .lookup({
          projectId,
          query: "canary",
          selection: { include: [guidance], exclude: [] },
          ...input,
        })
        .pipe(
          Effect.map(({ pins, matches, map }) => {
            expect(map).not.toContain("[[reviewer]]");
            return [...pins, ...matches].filter(({ note }) => note.id === guidance).length;
          }),
        );
    for (const pins of [[pin], [pin, guidance]]) {
      yield* configure({ ...config, internal: true, pins });
      expect(yield* copies({})).toBe(0);
      expect(yield* copies({ roleId: "implementer" })).toBe(0);
      expect(yield* copies({ roleId: "reviewer" })).toBe(1);
      expect(yield* copies({ mode: "picker", query: "reviewer" })).toBe(0);
      expect(yield* copies({ mode: "picker", query: "reviewer", roleId: "reviewer" })).toBe(0);
    }
    const found = (roleId?: string | null) =>
      Effect.forEach(["canary", ""], (query) =>
        index
          .search({ projectId, query, ...(roleId === undefined ? {} : { reader: { roleId } }) })
          .pipe(Effect.map((matches) => matches.some(({ note }) => note.id === guidance))),
      );
    expect(yield* found()).toEqual([true, true]);
    expect(yield* found("reviewer")).toEqual([true, true]);
    const theirs = yield* Effect.promise(() => internalDirectory(stateDir, other));
    yield* fs.makeDirectory(path.join(theirs, "roles"));
    yield* fs.writeFileString(path.join(theirs, "roles", "meeting.md"), "Their own rules.");
    for (const roleId of ["implementer", "meeting", null]) {
      expect(yield* found(roleId)).toEqual([false, false]);
      yield* Effect.flip(index.read({ projectId, noteId: guidance }, { roleId }));
      // Only the other project has a role by this name, so here the note belongs to nobody.
      const open = yield* index.read({ projectId, noteId: meeting }, { roleId });
      expect(open.content).toBe("Orchard minutes.");
    }
    yield* Effect.flip(index.read({ projectId: other, noteId: meeting }, { roleId: "reviewer" }));
    for (const [id, noteId, roleId, content] of [
      [projectId, guidance, "reviewer", "Check the canary."],
      [other, meeting, "meeting", "Their own rules."],
    ] as const)
      expect((yield* index.read({ projectId: id, noteId }, { roleId })).content).toBe(content);
    yield* configure({ ...config, internal: true });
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

it.effect("maps the notes a prompt needs from a large vault without reordering later turns", () =>
  Effect.gen(function* () {
    const { index, file, configure, fs } = yield* fixture();
    const store = yield* RoleStore.RoleStore;
    yield* store.save({
      projectId,
      role: draft("reviewer", "Follow [[Handbook]]."),
      expectedRevision: null,
    });
    const day = 24 * 60 * 60;
    const now = 1_700_000_000;
    const write = Effect.fnUntraced(function* (name: string, content: string, age: number) {
      yield* fs.writeFileString(file("Client/" + name), content);
      yield* Effect.promise(() =>
        NodeFSP.utimes(file("Client/" + name), now - age * day, now - age * day),
      );
    });
    for (let i = 0; i < 60; i++) yield* write(`Log-${i}.md`, "Daily log.", i);
    yield* write("Invoices.md", "# Invoices\nBilling runs monthly.", 900);
    yield* write("Handbook.md", "# Handbook\nTeam habits.", 900);
    yield* write("Checks.md", "---\ncq-roles: reviewer\n---\n# Checks\nReview list.", 900);
    yield* configure({ ...config, budget: 2000 });
    const lookup = (input: Partial<KnowledgeLookupInput>) =>
      index.lookup({ projectId, query: "", ...input });

    const plain = yield* lookup({});
    expect(plain.map.split("\n")).toHaveLength(30);
    expect(plain.map.split("\n")[0]).toContain("[[Rules]]");
    expect(plain.map).toContain("[[Log-0]]");
    expect(plain.map).not.toContain("[[Log-59]]");
    expect(plain.map).not.toContain("[[Invoices]]");
    const billing = yield* lookup({ query: "billing" });
    expect(billing.map.split("\n")[1]).toContain("[[Invoices]]");
    expect(billing.mapKey).toBe(plain.mapKey);
    const excluded = yield* lookup({
      query: "billing",
      selection: { include: [], exclude: ["vault/Client/Invoices.md"] },
    });
    expect(excluded.map).not.toContain("[[Invoices]]");
    expect(excluded.mapKey).toBe(plain.mapKey);

    const reviewer = yield* lookup({ roleId: "reviewer" });
    expect(reviewer.map).toContain("[[Handbook]]");
    expect(reviewer.map).toContain("[[Checks]]");
    expect(reviewer.mapKey).not.toBe(plain.mapKey);

    yield* write("Invoices.md", "# Invoices\nBilling runs weekly.", 900);
    yield* index.invalidate({ projectId });
    expect((yield* lookup({})).mapKey).toBe(plain.mapKey);
    expect((yield* lookup({ query: "weekly billing" })).matches[0]?.snippet).toContain("weekly");
    yield* write("Log-0.md", "# Renamed\nDaily log.", 0);
    yield* index.invalidate({ projectId });
    expect((yield* lookup({})).mapKey).not.toBe(plain.mapKey);
  }).pipe(Effect.provide(roleLayer())),
);

it.effect("indexes notes too long to edit and drops the oldest first when a vault is too big", () =>
  Effect.gen(function* () {
    const { index, file, configure, fs } = yield* fixture();
    const now = 1_700_000_000;
    const write = Effect.fnUntraced(function* (path: string, content: string, age: number) {
      yield* fs.writeFileString(path, content);
      yield* Effect.promise(() => NodeFSP.utimes(path, now - age, now - age));
    });
    const long = (bytes: number, last: string) => {
      const line =
        "## General\n\nPickup stays open and a seasonal offer runs through November.\n\n";
      const end = "## Exceptions\n\n" + last + "\n";
      const body = line.repeat(Math.floor((bytes - end.length) / line.length));
      return body + "x".repeat(bytes - end.length - body.length - 2) + "\n\n" + end;
    };
    for (let i = 0; i < 43; i++)
      yield* write(file(`Client/Card-${i}.md`), "# Card\n\nSchedule cards open at nine.", i);
    yield* write(file("Client/Findings.md"), long(349_952, "Follow the coronet escrow rule."), 900);
    yield* write(file("Client/Archive.md"), long(1_048_676, "Asterite fog closes the dock."), 901);
    yield* configure({ ...config, budget: 2000 });
    for (const [id, query, phrase] of [
      ["vault/Client/Findings.md", "coronet escrow", "Exceptions\nFollow the coronet escrow rule."],
      ["vault/Client/Archive.md", "asterite fog", "Exceptions\nAsterite fog closes the dock."],
    ] as const) {
      const { matches, map } = yield* index.lookup({ projectId, query });
      expect(matches.map(({ note, snippet }) => [note.id, snippet])).toEqual([[id, phrase]]);
      expect(map).toContain(id.slice("vault/Client/".length, -".md".length));
      const [found] = yield* index.search({ projectId, query });
      expect(found?.note.id).toBe(id);
      const { content, revision } = yield* index.read({ projectId, noteId: id });
      expect(content).toContain(phrase.slice("Exceptions\n".length));
      expect(revision).toBe(found?.revision);
    }
    expect((yield* index.state({ projectId })).warnings).toEqual([]);

    // Long notes can take only half of a full index, so they never crowd out every short one.
    const big = "x".repeat(1_900_000);
    for (let i = 0; i < 5; i++) yield* write(file(`Client/Big-${i}.md`), big, i - 100);
    yield* index.invalidate({ projectId });
    const full = yield* index.state({ projectId });
    const listed = full.notes.map(({ id }) => id.slice("vault/Client/".length));
    expect(full.warnings).toEqual(["The knowledge index limit was reached."]);
    expect(listed.filter((name) => name.startsWith("Card-"))).toHaveLength(43);
    expect(listed.filter((name) => name.startsWith("Big-")).toSorted()).toEqual([
      "Big-0.md",
      "Big-1.md",
      "Big-2.md",
      "Big-3.md",
    ]);
    expect(listed).toContain("Rules.md");
    expect(listed).not.toContain("Archive.md");

    const path = yield* Path.Path;
    const { stateDir } = yield* Config.ServerConfig;
    const internal = yield* Effect.promise(() => internalDirectory(stateDir, projectId));
    yield* fs.makeDirectory(path.join(internal, "swarm", "lead"), { recursive: true });
    const spec = (version: number, bytes: number, age: number) =>
      write(
        path.join(internal, "swarm", "lead", `spec-v${version}.md`),
        `---\ncq-kind: swarm-spec\ncq-thread: lead\ncq-spec-version: ${version}\n---\n` +
          "y".repeat(bytes),
        age,
      );
    const versions = index
      .state({ projectId })
      .pipe(Effect.map(({ notes }) => notes.flatMap((note) => note.swarmSpecVersion ?? [])));
    // The pins leave 400 kB, and the older versions are the newer files.
    yield* spec(1, 200_000, -300);
    yield* spec(2, 200_000, -200);
    yield* spec(3, 250_000, 500);
    const pins = [0, 1, 2, 3].map((i) => `vault/Client/Big-${i}.md`);
    yield* configure({ ...config, internal: true, pins });
    expect(yield* versions).toEqual([3]);
    yield* spec(3, 500_000, 500);
    yield* index.invalidate({ projectId });
    expect(yield* versions).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("gives a role its own memory and hides it from every other role, chat and project", () =>
  Effect.gen(function* () {
    const { index, configure, fs } = yield* fixture();
    const path = yield* Path.Path;
    const { stateDir } = yield* Config.ServerConfig;
    const store = yield* RoleStore.RoleStore;
    const folder = Effect.fnUntraced(function* (id: ProjectId) {
      const roles = path.join(
        yield* Effect.promise(() => internalDirectory(stateDir, id)),
        "roles",
      );
      yield* fs.makeDirectory(roles);
      return (slug: string) => path.join(roles, slug + ".memory.md");
    });
    const mine = yield* folder(projectId);
    const theirs = yield* folder(other);
    for (const id of [projectId, other])
      for (const slug of ["reviewer", "qa-lead"])
        yield* store.save({
          projectId: id,
          role: { ...draft(slug), name: slug === "reviewer" ? "UI Reviewer" : "QA Lead" },
          expectedRevision: null,
        });
    const saved =
      "Mine: quince.\r\n<!-- cq:auto-memory -->\r\n- Quince ships Friday.\r\n<!-- /cq:auto-memory -->\r\n";
    yield* fs.writeFileString(mine("reviewer"), saved);
    yield* fs.writeFileString(mine("qa-lead"), "The quince canary is red.");
    yield* fs.writeFileString(theirs("reviewer"), "Another project's quince.");
    yield* fs.writeFileString(mine("analyst"), "Quince meeting notes.");
    yield* configure({ ...config, internal: true });

    const reviewerId = "cq-internal/roles/reviewer.memory.md";
    const leadId = "cq-internal/roles/qa-lead.memory.md";
    // No role is called analyst yet, so this is an ordinary note despite its name.
    const analystId = "cq-internal/roles/analyst.memory.md";
    const owned = ["[[reviewer.memory]]", "[[qa-lead.memory]]"];
    const hidesOwned = (map: string) => {
      for (const citation of owned) expect(map).not.toContain(citation);
    };
    const lookup = (input: Partial<KnowledgeLookupInput>) =>
      index.lookup({ projectId, query: "quince", ...input });
    const own = yield* lookup({ roleId: "reviewer" });
    const pinned = own.pins.map(({ note }) => note.id);
    expect(pinned).toEqual([pin, "cq-internal/roles/reviewer.md", reviewerId]);
    expect(own.pins[2]?.snippet).toBe("Mine: quince.\n- Quince ships Friday.");
    expect(own.pins[2]?.note).toMatchObject({
      title: "UI Reviewer memory",
      roleMemory: "reviewer",
    });
    expect(own.pins[2]?.revision).toBe(
      (yield* index.read({ projectId, noteId: reviewerId })).revision,
    );
    expect(own.matches.map(({ note }) => note.id)).toEqual([analystId]);
    const titles = Effect.gen(function* () {
      const { notes } = yield* index.state({ projectId });
      const { note } = yield* index.read({ projectId, noteId: reviewerId });
      const { pins } = yield* lookup({ roleId: "reviewer" });
      return [notes.find(({ id }) => id === reviewerId), note, pins[2]?.note].map(
        (found) => found?.title,
      );
    });
    expect(yield* titles).toEqual(Array(3).fill("UI Reviewer memory"));
    // The memory file is unchanged, so only the new card name can refresh its title.
    yield* store.save({
      projectId,
      role: { ...draft("reviewer"), name: "eBay QA" },
      expectedRevision: 1,
    });
    expect(yield* titles).toEqual(Array(3).fill("eBay QA memory"));
    const elsewhere = yield* lookup({ projectId: other, roleId: "reviewer" });
    expect(elsewhere.pins.at(-1)?.snippet).toBe("Another project's quince.");

    const ordinary = yield* lookup({});
    expect(ordinary.pins.map(({ note }) => note.id)).toEqual([pin]);
    expect(ordinary.matches.map(({ note }) => note.id)).toEqual([analystId]);
    for (const { map } of [own, ordinary]) {
      hidesOwned(map);
      expect(map).toContain("[[analyst.memory]]");
    }
    expect((yield* index.state({ projectId })).mapTokens).toBe(ordinary.mapTokens);
    // Neither a pick, a pin, an old message nor another letter case reaches past the owning role.
    const memories = [reviewerId, leadId, "cq-internal/Roles/QA-Lead.memory.md"];
    const ids = (input: Partial<KnowledgeLookupInput>) =>
      lookup(input).pipe(
        Effect.map(({ pins, matches, map }) => {
          hidesOwned(map);
          return [...pins, ...matches].flatMap(({ note }) => note.roleMemory ?? []);
        }),
      );
    const selections = [
      { include: memories, exclude: [] },
      { include: memories, exclude: [], explicitCount: 1 },
    ];
    const denied = Effect.fnUntraced(function* () {
      for (const selection of selections) {
        expect(yield* ids({ selection })).toEqual([]);
        expect(yield* ids({ selection, roleId: "builder" })).toEqual([]);
        expect(yield* ids({ selection, roleId: "reviewer" })).toEqual(["reviewer"]);
        expect(yield* ids({ selection, mode: "picker", query: "memory" })).toEqual([]);
        expect(yield* ids({ selection, mode: "picker", roleId: "reviewer", query: "" })).toEqual(
          [],
        );
      }
    });
    yield* denied();
    yield* configure({ ...config, internal: true, pins: [pin, ...memories] });
    yield* denied();
    expect((yield* index.state({ projectId })).mapTokens).toBe((yield* lookup({})).mapTokens);
    yield* store.archive({
      projectId,
      roleId: "qa-lead",
      archived: true,
      expectedRevision: 1,
    });
    yield* denied();
    yield* configure({ ...config, internal: false, pins: [pin, ...memories] });
    yield* denied();
    yield* configure({ ...config, internal: true });

    const found = (roleId?: string | null) =>
      Effect.forEach(["quince", ""], (query) =>
        index
          .search({ projectId, query, ...(roleId === undefined ? {} : { reader: { roleId } }) })
          .pipe(
            Effect.map((matches) =>
              matches.flatMap(({ note }) => note.roleMemory ?? []).toSorted(),
            ),
          ),
      );
    expect(yield* found()).toEqual([
      ["qa-lead", "reviewer"],
      ["qa-lead", "reviewer"],
    ]);
    expect(yield* found("reviewer")).toEqual([["reviewer"], ["reviewer"]]);
    expect(yield* found(null)).toEqual([[], []]);
    const read = { projectId, noteId: leadId };
    expect((yield* index.read(read, { roleId: "qa-lead" })).content).toContain("canary");
    yield* Effect.flip(index.read(read, { roleId: "reviewer" }));
    yield* Effect.flip(index.read(read, { roleId: null }));

    // A note a person attached stops being shareable once a new role owns it.
    const attached = { selection: { include: [analystId], exclude: [] } };
    expect((yield* lookup(attached)).matches[0]?.note.id).toBe(analystId);
    yield* store.save({ projectId, role: draft("analyst"), expectedRevision: null });
    for (const input of [{}, attached, { roleId: "reviewer" }]) {
      const { matches, map } = yield* lookup(input);
      expect(matches).toEqual([]);
      expect(map).not.toContain("[[analyst.memory]]");
    }
    expect((yield* lookup({ ...attached, roleId: "analyst" })).pins.at(-1)).toMatchObject({
      note: { id: analystId },
      snippet: "Quince meeting notes.",
    });
    expect((yield* index.read({ projectId, noteId: analystId })).note.roleMemory).toBe("analyst");

    // Turning off built-in notes does not take a role's memory away, and a bad file never fails a turn.
    yield* configure({ ...config, mappings: [] });
    const memory = lookup({ roleId: "reviewer" }).pipe(
      Effect.map(({ pins }) => pins.find(({ note }) => note.roleMemory)?.snippet),
    );
    expect(yield* memory).toContain("Friday");
    yield* fs.writeFileString(mine("reviewer"), "m".repeat(ROLE_MEMORY_LIMIT + 500));
    expect(yield* memory).toBe("m".repeat(ROLE_MEMORY_LIMIT));
    yield* fs.writeFileString(
      mine("reviewer"),
      "<!-- cq:auto-memory -->\n<!-- /cq:auto-memory -->\n",
    );
    expect(yield* memory).toBeUndefined();
    yield* fs.writeFile(mine("reviewer"), Uint8Array.of(0xff, 0xfe, 0x00));
    expect(yield* memory).toBeUndefined();
    yield* fs.remove(mine("reviewer"));
    expect(yield* memory).toBeUndefined();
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
