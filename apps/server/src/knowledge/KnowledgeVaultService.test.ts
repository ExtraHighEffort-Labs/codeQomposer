import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type KnowledgeProject,
  KnowledgeWriteInput,
  ProjectId,
  ROLE_MEMORY_LIMIT,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { draft, setup } from "../../testkit/RoleFixtures.ts";
import * as Config from "../config.ts";
import * as RoleStore from "../roles/RoleStore.ts";
import * as Settings from "../serverSettings.ts";
import { makeKnowledgeDelivery } from "./KnowledgeDelivery.ts";
import * as KnowledgeIndex from "./KnowledgeIndex.ts";
import { makeReceipts } from "./KnowledgeReceipts.ts";
import { internalDirectory } from "./KnowledgeScope.ts";
import * as Vault from "./KnowledgeVaultService.ts";
import { makeWriter } from "./KnowledgeWrite.ts";

const projectId = ProjectId.make("project-a");
const isClientWrite = Schema.is(KnowledgeWriteInput);
const thread = { projectId, threadId: ThreadId.make("thread-a") };
const capture = { ...thread, title: "Decision", content: "# Decision\nSee [[Rules]].\n" };
const noteId = "vault/Team/Rules.md";
const before = "---\r\ntitle: Original\r\n---\r\nRead [[Other|the guide]].\r\n";
const edit = { ...thread, noteId, title: "Rules", content: "See [[Other|the guide]].\n" };
const config: KnowledgeProject = {
  mappings: [{ rootId: "vault", folder: "Team", writable: true }],
  budget: 600,
  policy: "balanced",
  pins: [noteId],
};

const dependencies = KnowledgeIndex.layer.pipe(
  Layer.provideMerge(Settings.layerTest()),
  Layer.provideMerge(Config.layerTest(".", { prefix: "cq-vault-home-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);
const testLayer = Vault.layer.pipe(Layer.provideMerge(dependencies));

it.effect("isolates built-in notes and pins by project before any vault has been linked", () =>
  Effect.gen(function* () {
    const vault = yield* Vault.KnowledgeVaultService;
    const settings = yield* Settings.ServerSettingsService;
    const other = ProjectId.make("project-b");
    const state = yield* yield* Stream.toPull(vault.changes(thread));
    expect(state[0].connected).toBe(true);
    expect(state[0].policy).toBe("balanced");
    const receipt = yield* vault.write(capture, { design: true });
    expect(receipt.status).toBe("applied");
    const input = { projectId, noteId: receipt.noteId };
    expect((yield* vault.read(input)).content).toBe(capture.content);
    yield* Effect.flip(vault.read({ ...input, projectId: other }));
    const peer = yield* vault.write({
      ...capture,
      projectId: other,
      threadId: ThreadId.make("thread-b"),
      content: "Separate",
    });
    expect((yield* vault.read({ projectId: other, noteId: peer.noteId })).content).toBe("Separate");
    yield* settings.updateSettings({
      knowledgeRootsBase: [],
      projectSettingsBase: {},
      projectSettingsOverrides: {
        [projectId]: {
          knowledge: { mappings: [], pins: [receipt.noteId], policy: "strict", budget: 400 },
        },
      },
    });
    const lookup = yield* vault.lookup({ projectId, query: "Rules" });
    expect(lookup.pins.map((p) => p.note.id)).toEqual([receipt.noteId]);
    expect((yield* vault.write({ ...capture, title: "Review" })).status).toBe("pending");
    yield* vault.decide({ ...thread, id: receipt.id, action: "undo" });
    yield* Effect.flip(vault.read(input));
  }).pipe(Effect.provide(testLayer)),
);

const fixture = Effect.fn("KnowledgeVaultService.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cq-vault-" }));
  const file = (name: string) => path.join(root, name);
  yield* fs.makeDirectory(file("Team"));
  yield* fs.writeFileString(file("Team/Rules.md"), before);
  const settings = yield* Settings.ServerSettingsService;
  const configure = (knowledge: KnowledgeProject, location = root) =>
    settings.updateSettingsFrom((current) => ({
      projectSettingsBase: current.projectSettingsOverrides,
      knowledgeRootsBase: current.knowledgeRoots ?? [],
      knowledgeRoots: [{ id: "vault", name: "Test", path: location }],
      projectSettingsOverrides: { [projectId]: { knowledge } },
    }));
  yield* configure(config);
  return { fs, file, configure, vault: yield* Vault.KnowledgeVaultService };
});

it.effect("keeps direct role guidance in Sources outside the mapped index", () =>
  Effect.gen(function* () {
    const { vault, configure, fs, file } = yield* fixture();
    const store = yield* RoleStore.RoleStore;
    const roleId = "reviewer";
    const role = yield* store.save({ projectId, role: draft(roleId), expectedRevision: null });
    const { stateDir } = yield* Config.ServerConfig;
    const path = yield* Path.Path;
    const internal = yield* Effect.promise(() => internalDirectory(stateDir, projectId));
    yield* fs.makeDirectory(path.join(internal, "roles"));
    yield* fs.writeFileString(path.join(internal, "roles", "reviewer.md"), "Check the orchard.");
    yield* configure({ ...config, internal: false });
    const runId = RunId.make("direct");
    const input = { ...thread, receiptRunIds: [runId] };
    const lookup = yield* vault.lookup({ projectId, roleId, query: "" });
    const plan = makeKnowledgeDelivery()({
      ...thread,
      providerThreadId: "provider",
      lookup,
      scopeKey: { roleId },
    });
    expect(plan.context(null)).toContain("Check the orchard.");
    const delivered = { ...plan.accepted(null), runId };
    expect(delivered.notes.map((note) => note.noteId)).toEqual([noteId, role.rolePath]);
    yield* vault.recordTurn(thread, delivered);
    const read = () => vault.changes(input).pipe(Stream.take(1), Stream.runCollect);
    expect((yield* read())[0]?.turnReceipts).toEqual([delivered]);
    yield* vault.readForTurn({ ...thread, noteId, runId });
    yield* configure({ ...config, internal: false, mappings: [], pins: [] });
    const [disconnected] = yield* read();
    expect(disconnected?.connected).toBe(false);
    expect(disconnected?.turnReceipts?.[0]?.notes).toEqual([delivered.notes[1]]);
    yield* Effect.flip(vault.read({ projectId, noteId: role.rolePath }));

    const pins = Array.from({ length: 32 }, (_, i) => `vault/Team/Pin-${i}.md`);
    const large = "a".repeat(250_000);
    for (const id of pins) yield* fs.writeFileString(file(id.slice("vault/".length)), large);
    yield* configure({ ...config, internal: true, pins });
    const capped = yield* vault.lookup({ projectId, roleId, query: "" });
    expect(capped.pins.at(-1)?.note.id).toBe(role.rolePath);
    const [limited] = yield* read();
    expect(limited?.warnings).toContain("The knowledge index limit was reached.");
    expect(limited?.notes.map((note) => note.id)).not.toContain(role.rolePath);
    expect(limited?.turnReceipts?.[0]?.notes).toEqual([delivered.notes[1]]);
  }).pipe(Effect.provide(testLayer.pipe(Layer.provideMerge(setup())))),
);

it.effect(
  "lets only a role's own agent or the user change its memory, with receipts and undo",
  () =>
    Effect.gen(function* () {
      const { vault, configure, fs, file } = yield* fixture();
      const store = yield* RoleStore.RoleStore;
      const path = yield* Path.Path;
      for (const slug of ["reviewer", "builder"])
        yield* store.save({ projectId, role: draft(slug), expectedRevision: null });
      const { stateDir } = yield* Config.ServerConfig;
      const internal = yield* Effect.promise(() => internalDirectory(stateDir, projectId));
      const memory = path.join(internal, "roles", "reviewer.memory.md");
      const original = "Keep the orchard rules.\n";
      yield* fs.makeDirectory(path.dirname(memory));
      yield* fs.writeFileString(memory, original);
      yield* configure({ ...config, internal: true });
      const memoryId = "cq-internal/roles/reviewer.memory.md";
      const own = { reader: { roleId: "reviewer" } };
      const change = Effect.fnUntraced(function* (
        content: string,
        options?: Parameters<typeof vault.write>[1],
      ) {
        const { revision } = yield* vault.read({ projectId, noteId: memoryId });
        return yield* vault.write(
          { ...thread, noteId: memoryId, title: "Memory", content, revision },
          options,
        );
      });

      for (const roleId of ["builder", null])
        yield* Effect.flip(change("Taken over.\n", { reader: { roleId } }));
      const exact = "m".repeat(ROLE_MEMORY_LIMIT);
      for (const [text, options] of [
        [exact + "m", own],
        [exact + "\n", own],
        [exact + "\n", undefined],
      ] as const) {
        const long = yield* Effect.flip(change(text, options));
        expect(long.message).toContain(String(ROLE_MEMORY_LIMIT));
        expect(yield* fs.readFileString(memory)).toBe(original);
      }
      // The file keeps its own line endings, and each of those counts too.
      const windows = "Keep the orchard rules.\r\nSee [[Pruning]].\r\n";
      yield* fs.writeFileString(memory, windows);
      const rows = "Prune the pears.\n".repeat(ROLE_MEMORY_LIMIT / 17);
      yield* Effect.flip(change(rows, own));
      expect(yield* fs.readFileString(memory)).toBe(windows);
      // Shortening a full memory may drop links, which other notes must keep.
      yield* change("Keep the orchard rules.\n", own);
      expect(yield* fs.readFileString(memory)).toBe("Keep the orchard rules.\r\n");
      yield* fs.writeFileString(memory, exact + "m");
      const shortened = yield* change("Short.\n");
      yield* Effect.flip(vault.decide({ ...thread, id: shortened.id, action: "undo" }));
      expect(yield* fs.readFileString(memory)).toBe("Short.\n");
      yield* fs.writeFileString(memory, original);

      const applied = yield* change("Prune in March.\n", own);
      expect(applied.status).toBe("applied");
      yield* vault.decide({ ...thread, id: applied.id, action: "undo" });
      expect(yield* fs.readFileString(memory)).toBe(original);
      const edited = yield* change("The user's own line.\n");
      expect(edited.status).toBe("applied");
      yield* fs.writeFileString(memory, original);
      yield* Effect.flip(vault.decide({ ...thread, id: edited.id, action: "undo" }));
      yield* configure({ ...config, internal: true, policy: "strict" });
      const pending = yield* change("Prune in April.\n", own);
      expect(pending.status).toBe("pending");
      const archive = (archived: boolean, expectedRevision: number) =>
        store.archive({ projectId, roleId: "reviewer", archived, expectedRevision });
      const archived = yield* archive(true, 1);
      for (const attempt of [
        vault.decide({ ...thread, id: pending.id, action: "approve" }),
        change("Prune in May.\n"),
        change("Prune in May.\n", own),
      ]) {
        expect((yield* Effect.flip(attempt)).message).toContain("archived");
      }
      expect(yield* fs.readFileString(memory)).toBe(original);
      yield* archive(false, archived.revision);
      yield* vault.decide({ ...thread, id: pending.id, action: "approve" });
      expect(yield* fs.readFileString(memory)).toBe("Prune in April.\n");

      const lookup = yield* vault.lookup({ projectId, roleId: "reviewer", query: "" });
      const runId = RunId.make("memory");
      const plan = makeKnowledgeDelivery()({
        ...thread,
        providerThreadId: "provider",
        lookup,
        scopeKey: { roleId: "reviewer" },
      });
      yield* vault.recordTurn(thread, { ...plan.accepted(null), runId });
      yield* configure({ ...config, internal: false });
      const [state] = yield* vault
        .changes({ ...thread, receiptRunIds: [runId] })
        .pipe(Stream.take(1), Stream.runCollect);
      expect(state?.turnReceipts?.[0]?.notes.at(-1)).toMatchObject({
        noteId: memoryId,
        via: "pinned",
        snippet: "Prune in April.",
      });

      yield* configure({ ...config, internal: true });
      yield* fs.remove(memory);
      yield* fs.makeDirectory(file("roles"));
      yield* fs.writeFileString(file("roles/reviewer.memory.md"), "Imported");
      const imported = yield* vault.importVault({ projectId, source: file("") });
      expect(imported).toMatchObject({ imported: 1, skipped: 1 });
      expect(yield* fs.exists(memory)).toBe(false);
    }).pipe(Effect.provide(testLayer.pipe(Layer.provideMerge(setup())))),
);

it.effect("keeps delivered notes scoped across concurrent tool reads, restarts and remapping", () =>
  Effect.gen(function* () {
    const { vault, configure, fs } = yield* fixture();
    const runId = RunId.make("delivery");
    const input = { ...thread, receiptRunIds: [runId] };
    const { note, revision } = yield* vault.read({ projectId, noteId });
    const record = {
      noteId,
      title: note.title,
      revision,
      via: "pinned" as const,
      citation: "[[Rules]]",
    };
    const delivered = { runId, mapTokens: 10, deliveredTokens: 30, notes: [record] };
    const state = yield* Stream.toPull(vault.changes(input));
    expect((yield* state)[0].turnReceipts).toEqual([]);
    yield* Effect.all(
      [vault.recordTurn(thread, delivered), vault.readForTurn({ ...thread, noteId, runId })],
      { concurrency: 2 },
    );
    const received = (yield* yield* Stream.toPull(vault.changes(input)))[0].turnReceipts;
    expect(received).toEqual([
      {
        ...delivered,
        deliveredTokens: expect.any(Number),
        notes: [
          record,
          { ...record, via: "tool", snippet: expect.stringContaining("Read [[Other") },
        ],
      },
    ]);
    expect(received?.[0]?.deliveredTokens).toBeGreaterThan(delivered.deliveredTokens);
    const restored = yield* Vault.KnowledgeVaultService.pipe(
      Effect.provide(Layer.fresh(Vault.layer)),
    );
    const load = (target: typeof input) =>
      restored.changes(target).pipe(Stream.take(1), Stream.runCollect);
    expect((yield* load(input))[0]?.turnReceipts).toEqual(received);
    expect((yield* load({ ...input, threadId: ThreadId.make("other") }))[0]?.turnReceipts).toEqual(
      [],
    );
    expect(
      (yield* load({ ...input, receiptRunIds: [RunId.make("other")] }))[0]?.turnReceipts,
    ).toEqual([]);
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cq-other-" }));
    yield* fs.makeDirectory(root + "/Team");
    yield* fs.writeFileString(root + "/Team/Rules.md", before);
    yield* configure(config, root);
    expect((yield* load(input))[0]?.turnReceipts?.[0]?.notes ?? []).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "serializes competing captures, persists private receipts and only undoes unchanged notes",
  () =>
    Effect.gen(function* () {
      const { vault, fs, file } = yield* fixture();
      const history = yield* Stream.toPull(vault.changes(thread));
      expect((yield* history)[0].receipts).toEqual([]);
      const attempts = yield* Effect.all(
        [Effect.option(vault.write(capture)), Effect.option(vault.write(capture))],
        { concurrency: 2 },
      );
      expect(attempts.filter((result) => result._tag === "Some")).toHaveLength(1);
      const [state] = yield* history;
      expect(state.receipts).toHaveLength(1);
      const info = state.receipts[0]!;
      expect(info).toMatchObject({ status: "applied", additions: 2, deletions: 0 });
      expect(info).not.toHaveProperty("after");
      expect(info).not.toHaveProperty("before");
      const request = { ...thread, id: info.id };
      const restored = yield* Vault.KnowledgeVaultService.pipe(
        Effect.provide(Layer.fresh(Vault.layer)),
      );
      expect((yield* restored.receipt(request)).after).toBe(capture.content);
      yield* Effect.flip(vault.receipt({ ...request, threadId: ThreadId.make("other") }));
      yield* Effect.flip(vault.receipt({ ...request, projectId: ProjectId.make("other") }));
      const [project] = yield* yield* Stream.toPull(vault.changes({ projectId }));
      expect(project.receipts).toEqual([]);
      const decision = file("Team/Decision.md");
      yield* fs.writeFileString(decision, "Updated externally");
      yield* Effect.flip(vault.decide({ ...request, action: "undo" }));
      expect(yield* fs.readFileString(decision)).toBe("Updated externally");
      const replacement = file("Team/Replacement.md");
      yield* fs.writeFileString(replacement, capture.content);
      yield* fs.rename(replacement, decision);
      yield* Effect.flip(vault.decide({ ...request, action: "undo" }));
      const { revision } = yield* vault.read({ projectId, noteId: info.noteId });
      const change = yield* vault.write({
        ...capture,
        noteId: info.noteId,
        revision,
        content: capture.content + "Edit on the replacement.\n",
      });
      yield* vault.decide({ ...thread, id: change.id, action: "approve" });
      yield* vault.decide({ ...thread, id: change.id, action: "undo" });
      yield* Effect.flip(vault.decide({ ...request, action: "undo" }));
      expect(yield* fs.readFileString(decision)).toBe(capture.content);
      const another = yield* vault.write({ ...capture, title: "Another" });
      yield* vault.decide({ ...thread, id: another.id, action: "undo" });
      expect(yield* fs.exists(file("Team/Another.md"))).toBe(false);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("undoes approved edits and their original capture in order across reloads", () =>
  Effect.gen(function* () {
    const { vault, fs, file } = yield* fixture();
    const created = yield* vault.write(capture);
    const input = { projectId, noteId: created.noteId };
    const undo = { ...thread, id: created.id, action: "undo" as const };
    const approveEdit = Effect.fn("KnowledgeVaultService.approveEdit")(function* (line: string) {
      const { revision, content } = yield* vault.read(input);
      const draft = yield* vault.write({ ...capture, ...input, revision, content: content + line });
      return yield* vault.decide({ ...thread, id: draft.id, action: "approve" });
    });
    const first = yield* approveEdit("First change.\n");
    const second = yield* approveEdit("Second change.\n");
    yield* Effect.flip(vault.decide({ ...undo, id: first.id }));
    yield* vault.decide({ ...undo, id: second.id });
    expect((yield* vault.read(input)).content).toBe(first.after);
    yield* vault.decide({ ...undo, id: first.id });
    expect((yield* vault.read(input)).content).toBe(capture.content);
    const restored = yield* Vault.KnowledgeVaultService.pipe(
      Effect.provide(Layer.fresh(Vault.layer)),
    );
    yield* restored.decide(undo);
    expect(yield* fs.exists(file("Team/Decision.md"))).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("chains undo across threads without sharing receipts or reviving stale approvals", () =>
  Effect.gen(function* () {
    const { vault, fs, file } = yield* fixture();
    const peer = { projectId, threadId: ThreadId.make("thread-b") };
    const created = yield* vault.write(capture);
    const input = { projectId, noteId: created.noteId };
    const { revision } = yield* vault.read(input);
    const draft = { ...capture, ...input, revision, content: capture.content + "Revised.\n" };
    const pending = yield* vault.write(draft);
    const change = yield* vault.write({ ...draft, ...peer });
    yield* vault.decide({ ...peer, id: change.id, action: "approve" });
    yield* Effect.flip(vault.receipt({ ...thread, id: change.id }));
    yield* Effect.flip(vault.decide({ ...peer, id: created.id, action: "undo" }));
    yield* vault.decide({ ...peer, id: change.id, action: "undo" });
    yield* Effect.flip(vault.decide({ ...peer, id: created.id, action: "undo" }));
    const repeated = yield* vault.write({ ...draft, ...peer });
    yield* vault.decide({ ...peer, id: repeated.id, action: "approve" });
    yield* vault.decide({ ...peer, id: repeated.id, action: "undo" });
    const restored = yield* Vault.KnowledgeVaultService.pipe(
      Effect.provide(Layer.fresh(Vault.layer)),
    );
    yield* Effect.flip(restored.decide({ ...thread, id: pending.id, action: "approve" }));
    yield* restored.decide({ ...thread, id: created.id, action: "undo" });
    expect(yield* fs.exists(file("Team/Decision.md"))).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps undo scoped when another project restores the same physical note", () =>
  Effect.gen(function* () {
    const { vault, fs, file } = yield* fixture();
    const settings = yield* Settings.ServerSettingsService;
    const other = ProjectId.make("project-b");
    yield* settings.updateSettingsFrom((current) => ({
      projectSettingsBase: current.projectSettingsOverrides,
      knowledgeRootsBase: current.knowledgeRoots ?? [],
      projectSettingsOverrides: {
        ...current.projectSettingsOverrides,
        [other]: { knowledge: { ...config, policy: "auto" } },
      },
    }));
    const created = yield* vault.write(capture);
    const input = { projectId: other, noteId: created.noteId };
    const { revision } = yield* vault.read(input);
    const change = yield* vault.write({
      ...capture,
      ...input,
      revision,
      content: capture.content + "Other project.\n",
    });
    yield* vault.decide({ ...thread, projectId: other, id: change.id, action: "undo" });
    yield* Effect.flip(vault.decide({ ...thread, id: created.id, action: "undo" }));
    expect(yield* fs.readFileString(file("Team/Decision.md"))).toBe(capture.content);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("recovers a published undo before the next direct decision after restart", () =>
  Effect.gen(function* () {
    const { vault, fs, file, configure } = yield* fixture();
    yield* configure({ ...config, policy: "auto" });
    const created = yield* vault.write(capture);
    const peer = { projectId, threadId: ThreadId.make("thread-b") };
    const { revision } = yield* vault.read({ projectId, noteId: created.noteId });
    yield* vault.write({
      ...capture,
      ...peer,
      noteId: created.noteId,
      revision,
      content: capture.content + "Updated.\n",
    });
    const receipts = yield* makeReceipts;
    const [editEntry, ...others] = yield* receipts.history(peer);
    const writer = yield* makeWriter;
    const target = file("Team/Decision.md");
    const staged = yield* writer.stage(target, capture.content);
    const transition = { status: "undone" as const, version: staged.version };
    yield* receipts.save(peer, [{ ...editEntry!, transition }, ...others]);
    yield* receipts.linkVersion(editEntry!, staged.version, true);
    yield* Effect.flip(vault.decide({ ...thread, id: created.id, action: "undo" }));
    yield* writer.publish(target, editEntry!.version, staged);
    const restored = yield* Vault.KnowledgeVaultService.pipe(
      Effect.provide(Layer.fresh(Vault.layer)),
    );
    yield* restored.decide({ ...thread, id: created.id, action: "undo" });
    expect(yield* fs.exists(target)).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "keeps curated edits pending, preserves Markdown and rejects stale approvals and undo",
  () =>
    Effect.gen(function* () {
      const { vault, fs, file, configure } = yield* fixture();
      const location = file("Team/Rules.md");
      const { revision } = yield* vault.read({ projectId, noteId });
      yield* Effect.flip(vault.write(edit));
      yield* Effect.flip(vault.write({ ...edit, revision: "0".repeat(64) }));
      yield* Effect.flip(vault.write({ ...edit, revision, content: "Dropped link" }));
      const changes = yield* Stream.toPull(vault.changes(thread));
      expect((yield* changes)[0].receipts).toEqual([]);
      const pending = yield* vault.write({ ...edit, revision });
      const [updated] = yield* changes;
      expect(updated.receipts).toMatchObject([
        { id: pending.id, status: "pending", additions: 1, deletions: 1 },
      ]);
      expect(pending.status).toBe("pending");
      expect(pending.before).toBe(before);
      expect(pending.after).toBe(before.replace("Read", "See"));
      expect(yield* fs.readFileString(location)).toBe(before);
      const request = { ...thread, id: pending.id };
      yield* fs.writeFileString(location, "Someone else's work");
      yield* Effect.flip(vault.decide({ ...request, action: "approve" }));
      expect(yield* fs.readFileString(location)).toBe("Someone else's work");
      yield* vault.decide({ ...request, action: "dismiss" });
      yield* Effect.flip(vault.decide({ ...request, action: "approve" }));
      yield* fs.writeFileString(location, before);
      const next = yield* vault.write({ ...edit, revision });
      const approve = { ...thread, id: next.id, action: "approve" as const };
      yield* vault.decide(approve);
      yield* Effect.flip(vault.decide(approve));
      expect(yield* fs.readFileString(location)).toBe(next.after);
      yield* vault.decide({ ...approve, action: "undo" });
      expect(yield* fs.readFileString(location)).toBe(before);
      yield* configure({ ...config, policy: "auto" });
      const automatic = yield* vault.write({ ...edit, revision });
      expect(automatic.status).toBe("applied");
      yield* fs.writeFileString(location, "New work");
      yield* Effect.flip(vault.decide({ ...thread, id: automatic.id, action: "undo" }));
      expect(yield* fs.readFileString(location)).toBe("New work");
    }).pipe(Effect.provide(testLayer)),
);

it.effect("revalidates strict captures and never transfers receipts to a remapped root", () =>
  Effect.gen(function* () {
    const { vault, fs, file, configure } = yield* fixture();
    const strict = { ...config, policy: "strict" as const };
    yield* configure(strict);
    const draft = yield* vault.write(capture);
    expect(draft.status).toBe("pending");
    const approve = { ...thread, id: draft.id, action: "approve" as const };
    expect(yield* fs.exists(file("Team/Decision.md"))).toBe(false);
    yield* fs.writeFileString(file("Team/Decision.md"), "Unrelated note");
    yield* Effect.flip(vault.decide(approve));
    expect(yield* fs.readFileString(file("Team/Decision.md"))).toBe("Unrelated note");
    yield* vault.decide({ ...approve, action: "dismiss" });
    const fresh = yield* vault.write({ ...capture, title: "Fresh" });
    yield* configure({ ...strict, mappings: [{ rootId: "vault", folder: ".", writable: true }] });
    yield* Effect.flip(vault.decide({ ...approve, id: fresh.id }));
    yield* configure(strict);
    yield* vault.decide({ ...approve, id: fresh.id });
    yield* configure({ ...strict, mappings: [{ rootId: "vault", folder: ".", writable: true }] });
    yield* Effect.flip(vault.decide({ ...approve, id: fresh.id, action: "undo" }));
    expect(yield* fs.readFileString(file("Team/Fresh.md"))).toBe(fresh.after);
    yield* fs.makeDirectory(file("Other/Team"), { recursive: true });
    yield* fs.writeFileString(file("Other/Team/Fresh.md"), fresh.after);
    const revoked = yield* configure(strict, file("Other"));
    expect(revoked.projectSettingsOverrides[projectId]?.knowledge).toEqual({
      ...strict,
      mappings: [],
      pins: [],
    });
    const request = { ...thread, id: fresh.id };
    yield* Effect.flip(vault.receipt(request));
    yield* configure(strict, file("Other"));
    yield* Effect.flip(vault.receipt(request));
    yield* Effect.flip(vault.decide({ ...request, action: "undo" }));
    const [state] = yield* yield* Stream.toPull(vault.changes(thread));
    expect(state.connected).toBe(true);
    expect(state.receipts).toEqual([]);
    expect(yield* fs.readFileString(file("Other/Team/Fresh.md"))).toBe(fresh.after);
    const replacement = yield* vault.write({ ...capture, title: "Second draft" });
    yield* fs.rename(file("Other/Team"), file("Other/Former team"));
    yield* fs.makeDirectory(file("Other/Team"));
    yield* Effect.flip(vault.decide({ ...approve, id: replacement.id }));
    expect(yield* fs.exists(file("Other/Team/Second draft.md"))).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("enforces read-only folders across nested vault IDs, including physical ties", () =>
  Effect.gen(function* () {
    const { vault, fs, file } = yield* fixture();
    const settings = yield* Settings.ServerSettingsService;
    const { revision } = yield* vault.read({ projectId, noteId });
    for (const folder of [".", "Team"]) {
      yield* settings.updateSettingsFrom((current) => ({
        projectSettingsBase: current.projectSettingsOverrides,
        knowledgeRootsBase: current.knowledgeRoots ?? [],
        knowledgeRoots: [
          { id: "vault", name: "Test", path: file(".") },
          { id: "team", name: "Team", path: file("Team") },
        ],
        projectSettingsOverrides: {
          [projectId]: {
            knowledge: {
              ...config,
              policy: "auto",
              mappings: [
                { rootId: "vault", folder, writable: true },
                { rootId: "team", folder: ".", writable: false },
              ],
            },
          },
        },
      }));
      yield* Effect.flip(vault.write({ ...edit, revision }));
      expect(yield* fs.readFileString(file("Team/Rules.md"))).toBe(before);
      if (folder === "Team") yield* Effect.flip(vault.write(capture));
    }
  }).pipe(Effect.provide(testLayer)),
);

it.effect("binds a client capture to the original destination across remote remaps", () =>
  Effect.gen(function* () {
    const { vault, fs, file, configure } = yield* fixture();
    const index = yield* KnowledgeIndex.KnowledgeIndex;
    const original = (yield* index.state({ projectId })).captureTarget!;
    const draft = { ...capture, captureScopeKey: original.scopeKey };
    yield* fs.makeDirectory(file("Other/Team"), { recursive: true });
    yield* configure(config, file("Other"));
    yield* configure(config, file("Other"));
    yield* Effect.flip(vault.write(draft));
    expect(yield* fs.exists(file("Other/Team/Decision.md"))).toBe(false);
    expect(isClientWrite(capture)).toBe(false);
    expect(isClientWrite(draft)).toBe(true);
    const state = yield* index.state({ projectId });
    expect(state.captureTarget?.scopeKey).not.toBe(original.scopeKey);
    const confirmed = { ...draft, captureScopeKey: state.captureTarget!.scopeKey };
    yield* configure(
      { ...config, mappings: [{ rootId: "vault", folder: ".", writable: true }] },
      file("Other"),
    );
    yield* Effect.flip(vault.write(confirmed));
    expect(yield* fs.exists(file("Other/Decision.md"))).toBe(false);
    yield* configure(config, file("Other"));
    expect((yield* vault.write(confirmed)).after).toBe(draft.content);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("recovers only the exact temporary link of an interrupted capture", () =>
  Effect.gen(function* () {
    const { vault, fs, file, configure } = yield* fixture();
    yield* configure({ ...config, policy: "strict" });
    const draft = yield* vault.write(capture);
    const receipts = yield* makeReceipts;
    const [entry] = yield* receipts.history(thread);
    const target = file("Team/Decision.md");
    const writer = yield* makeWriter;
    const staged = yield* writer.stage(target, draft.after);
    const transition = {
      status: "applied" as const,
      version: staged.version,
      temporary: staged.name,
    };
    yield* receipts.save(thread, [{ ...entry!, transition }]);
    yield* fs.link(staged.temporary, target);
    const request = { ...thread, id: draft.id };
    const restored = yield* Vault.KnowledgeVaultService.pipe(
      Effect.provide(Layer.fresh(Vault.layer)),
    );
    const foreign = file("Team/Foreign.md");
    yield* fs.link(target, foreign);
    yield* Effect.flip(restored.receipt(request));
    expect(yield* fs.exists(staged.temporary)).toBe(true);
    yield* fs.remove(foreign);
    yield* fs.rename(staged.temporary, foreign);
    yield* fs.writeFileString(staged.temporary, draft.after);
    yield* Effect.flip(restored.receipt(request));
    expect(yield* fs.readFileString(staged.temporary)).toBe(draft.after);
    yield* fs.remove(staged.temporary);
    yield* fs.rename(foreign, staged.temporary);
    yield* Effect.flip(restored.read({ projectId, noteId: draft.noteId }));
    expect((yield* restored.receipt(request)).status).toBe("applied");
    expect(yield* fs.exists(staged.temporary)).toBe(false);
    expect((yield* restored.read({ projectId, noteId: draft.noteId })).content).toBe(draft.after);
    yield* fs.link(target, staged.temporary);
    yield* Effect.flip(restored.receipt(request));
    expect(yield* fs.exists(staged.temporary)).toBe(true);
    yield* fs.remove(staged.temporary);
    yield* restored.decide({ ...request, action: "undo" });
    expect(yield* fs.exists(target)).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("only permits new inbox captures in managed wiki trees even under Auto", () =>
  Effect.gen(function* () {
    const { vault, fs, file, configure } = yield* fixture();
    yield* fs.makeDirectory(file("Team/wiki/raw/_inbox"), { recursive: true });
    yield* fs.writeFileString(file("Team/wiki/index.md"), "Managed");
    yield* configure({ ...config, policy: "auto" });
    const managed = "vault/Team/wiki/index.md";
    const { revision } = yield* vault.read({ projectId, noteId: managed });
    yield* Effect.flip(vault.write({ ...edit, noteId: managed, revision }));
    expect(yield* fs.readFileString(file("Team/wiki/index.md"))).toBe("Managed");
    yield* configure({
      ...config,
      mappings: [{ rootId: "vault", folder: "Team/wiki/raw/_inbox", writable: true }],
    });
    const inbox = yield* vault.write(capture);
    expect(inbox.status).toBe("applied");
    yield* vault.decide({ ...thread, id: inbox.id, action: "undo" });
    expect(yield* fs.exists(file("Team/wiki/raw/_inbox/Decision.md"))).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);
