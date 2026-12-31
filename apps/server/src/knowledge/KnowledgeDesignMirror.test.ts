// oxlint-disable-next-line effecttsgo/node-builtin-import -- Windows junctions require an explicit symlink type.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type DesignEditAction,
  DEFAULT_KNOWLEDGE_PROJECT,
  EventId,
  type KnowledgeProject,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { noteIndex, resolveNoteLink } from "@t3tools/shared/knowledgeLinks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as DesignStore from "../../testkit/DesignStore.ts";
import * as Config from "../config.ts";
import { DesignSandbox } from "../design/DesignSandbox.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Settings from "../serverSettings.ts";
import { designKnowledgeNoteId } from "./KnowledgeDesignMirror.ts";
import * as KnowledgeIndex from "./KnowledgeIndex.ts";
import { internalDirectory } from "./KnowledgeScope.ts";
import * as Vault from "./KnowledgeVaultService.ts";

const projectId = DesignStore.designProjectId;
const threadId = ThreadId.make("thread:ui%3Adesigner");

const testLayer = Vault.layer.pipe(
  Layer.provideMerge(KnowledgeIndex.layer),
  Layer.provideMerge(DesignStore.layerWithSettings),
  Layer.provideMerge(Settings.layerTest()),
  Layer.provideMerge(Config.layerTest(process.cwd(), { prefix: "cq-design-notes-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);
const scenario = <A, E, R>(test: Effect.Effect<A, E, R>) =>
  DesignStore.putThread(threadId).pipe(
    Effect.andThen(test),
    Effect.scoped,
    Effect.provide(testLayer),
  );

const configure = Effect.fn("test.configure")(function* (knowledge: Partial<KnowledgeProject>) {
  yield* (yield* Settings.ServerSettingsService).updateSettingsFrom((current) => ({
    projectSettingsBase: current.projectSettingsOverrides,
    projectSettingsOverrides: {
      [projectId]: { knowledge: { ...DEFAULT_KNOWLEDGE_PROJECT, ...knowledge } },
    },
  }));
});
const vaultFolder = Effect.gen(function* () {
  const { stateDir } = yield* Config.ServerConfig;
  return yield* Effect.promise(() => internalDirectory(stateDir, projectId));
});
const save = Effect.fn("test.save")(function* (
  name: string | undefined,
  page: string,
  thread = threadId,
) {
  const sandbox = yield* DesignSandbox;
  const { revision } = yield* sandbox.state(thread);
  const written = yield* sandbox.write({
    threadId: thread,
    file: "index.html",
    content: page,
    expectedRevision: revision,
  });
  return yield* sandbox.saveSnapshot({
    threadId: thread,
    expectedRevision: written.revision,
    appearance: "light",
    createdBy: "agent",
    runId: null,
    ...(name === undefined ? {} : { name }),
  });
});
const edit = Effect.fn("test.edit")(function* (action: DesignEditAction) {
  const sandbox = yield* DesignSandbox;
  const { revision } = yield* sandbox.state(threadId);
  yield* sandbox.edit({ threadId, expectedRevision: revision, action });
});
/** The project's notes as a fresh subscriber sees them. */
const listed = Effect.fn("test.listed")(function* (project = projectId) {
  yield* (yield* KnowledgeIndex.KnowledgeIndex).invalidate({ projectId: project });
  const { notes } = yield* (yield* Vault.KnowledgeVaultService)
    .changes({ projectId: project })
    .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
  return notes;
});

it.effect("mirrors a saved design with its tokens and source, and leaves out drafts and copy", () =>
  scenario(
    Effect.gen(function* () {
      const sandbox = yield* DesignSandbox;
      const vault = yield* Vault.KnowledgeVaultService;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO cq_role_threads (thread_id, project_id, role_id)
        VALUES (${threadId}, ${projectId}, 'ui-designer')
      `;
      yield* sandbox.write({
        threadId,
        file: "tokens.css",
        content: ":root{--accent:#0a7cff;--font-body:Inter, sans-serif;--logo:url(/private.png)}",
      });
      yield* sandbox.write({
        threadId,
        file: "DESIGN.md",
        content: "# Rules\n\nCalm triage. See [[Brand]]. api_key=hunter2hunter2\n",
      });
      expect(yield* listed()).toEqual([]);

      const saved = yield* save(
        "Unified inbox",
        "<h1>Inbox</h1><h2>Snoozed [[Fake]]</h2><p>jane@customer.example owes $400</p>",
      );
      const noteId = designKnowledgeNoteId(threadId, saved.id);
      expect(noteId).toMatch(
        new RegExp(`^cq-internal/designs/[0-9a-f]{12}/design-${saved.id}\\.md$`),
      );
      yield* listed();
      const { note, content } = yield* vault.read({ projectId, noteId });
      expect(note).toMatchObject({
        title: "Design D1 · Unified inbox",
        links: ["Brand"],
        design: { threadId, snapshotId: saved.id, number: 1, approved: false },
      });
      expect(note.summary).toContain("Inbox, Snoozed");
      expect(note.summary).toContain("Calm triage.");
      for (const text of [
        "`--accent`: `#0a7cff`",
        "Inter, sans-serif",
        "@ui-designer",
        saved.id,
        threadId,
      ])
        expect(content).toContain(text);
      for (const text of ["jane@", "private.png", "hunter2", "<h1>"])
        expect(content).not.toContain(text);

      const notes = yield* listed();
      expect(
        resolveNoteLink(noteIndex(notes, ThreadId.make("lead")), "Design D1 · Unified inbox"),
      ).toBe(noteId);
      const { matches } = yield* vault.lookup({ projectId, query: "unified inbox snoozed" });
      expect(matches.map((match) => match.note.id)).toEqual([noteId]);

      const revised = yield* Effect.flip(
        vault.write({
          projectId,
          threadId,
          noteId,
          revision: (yield* vault.read({ projectId, noteId })).revision,
          title: "Edit",
          content: "Changed [[Brand]]",
        }),
      );
      expect(revised.message).toContain("writable project note");
    }),
  ),
);

it.effect("follows rename, approval and deletion, and offers the newest and approved designs", () =>
  scenario(
    Effect.gen(function* () {
      const sandbox = yield* DesignSandbox;
      const vault = yield* Vault.KnowledgeVaultService;
      const saved = yield* Effect.forEach([1, 2, 3], (n) =>
        save(`Inbox ${n}`, `<h1>Unified inbox ${n}</h1>`),
      );
      const [d1, d2, d3] = saved.map(({ id }) => designKnowledgeNoteId(threadId, id));
      const offered = Effect.gen(function* () {
        yield* listed();
        const { matches } = yield* vault.lookup({ projectId, query: "unified inbox" });
        return matches.map(({ note }) => note.id).toSorted();
      });
      expect(yield* offered).toEqual([d3]);
      const attached = yield* vault.lookup({
        projectId,
        query: "unified inbox",
        selection: { include: [d2!], exclude: [] },
      });
      expect(attached.matches.map(({ note }) => note.id)).toContain(d2);

      yield* sandbox.setReference({ threadId, snapshotId: saved[0]!.id });
      expect(yield* offered).toEqual([d1!, d3!].toSorted());
      expect((yield* vault.read({ projectId, noteId: d1! })).note.design?.approved).toBe(true);

      yield* edit({ _tag: "rename-snapshot", snapshotId: saved[1]!.id, name: "Split view" });
      expect((yield* listed()).find(({ id }) => id === d2)?.title).toBe("Design D2 · Split view");
      yield* edit({ _tag: "delete-snapshot", snapshotId: saved[1]!.id });
      expect((yield* listed()).map(({ id }) => id).toSorted()).toEqual([d1!, d3!].toSorted());

      yield* DesignStore.putThread(threadId, { deleted: true });
      yield* sandbox.sweep;
      expect(yield* listed()).toEqual([]);
    }),
  ),
);

it.effect("keeps designs in their own project and answers only a note that is there", () =>
  scenario(
    Effect.gen(function* () {
      const sandbox = yield* DesignSandbox;
      const fs = yield* FileSystem.FileSystem;
      const elsewhere = ProjectId.make("project-other");
      const other = ThreadId.make("thread-other");
      yield* DesignStore.putThread(other, { projectId: elsewhere });
      yield* configure({ internal: false });
      const saved = yield* save("Inbox", "<h1>Inbox</h1>");
      const noteId = designKnowledgeNoteId(threadId, saved.id);
      const ensure = (project: ProjectId, thread = threadId) =>
        sandbox.ensureKnowledgeNote({
          projectId: project,
          threadId: thread,
          snapshotId: saved.id,
        });
      expect(yield* ensure(projectId)).toBeNull();
      expect(yield* fs.readDirectory(yield* vaultFolder)).toEqual([]);

      // The next cleanup fills in what was saved while built-in notes were off.
      yield* configure({ internal: true });
      yield* sandbox.sweep;
      expect((yield* listed()).map(({ id }) => id)).toEqual([noteId]);
      expect(yield* ensure(projectId)).toBe(noteId);
      expect(yield* ensure(elsewhere)).toBeNull();
      expect(yield* ensure(projectId, other)).toBeNull();
      expect(yield* listed(elsewhere)).toEqual([]);

      const teammate = ThreadId.make("thread-lead");
      yield* DesignStore.putThread(teammate);
      yield* sandbox.copySnapshot({
        sourceThreadId: threadId,
        targetThreadId: teammate,
        snapshotId: saved.id,
      });
      yield* sandbox.setReference({ threadId: teammate, snapshotId: saved.id });
      expect(yield* ensure(projectId, teammate)).toBe(noteId);
      yield* DesignStore.putThread(teammate, { deleted: true });
      yield* sandbox.sweep;
      expect((yield* listed()).map(({ id }) => id)).toEqual([noteId]);
    }),
  ),
);

it.effect("follows a chat to another project and leaves nothing in the old one", () =>
  scenario(
    Effect.gen(function* () {
      const sandbox = yield* DesignSandbox;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const elsewhere = ProjectId.make("project-other");
      yield* DesignStore.putThread(ThreadId.make("thread-other"), { projectId: elsewhere });
      const saved = yield* save("Inbox", "<h1>Inbox</h1>");
      const noteId = designKnowledgeNoteId(threadId, saved.id);
      const { thread } = yield* store.getThreadRecords(threadId, []);
      const now = yield* DateTime.now;
      yield* store.apply({
        id: EventId.make("event:moved"),
        type: "thread.metadata-updated",
        threadId,
        occurredAt: now,
        payload: { ...thread, projectId: elsewhere, updatedAt: now },
      });
      yield* sandbox.refreshProject(threadId);
      expect(yield* listed()).toEqual([]);
      expect((yield* listed(elsewhere)).map(({ id }) => id)).toEqual([noteId]);
    }),
  ),
);

it.effect("keeps a name taken from body text out of the note", () =>
  scenario(
    Effect.gen(function* () {
      const vault = yield* Vault.KnowledgeVaultService;
      const saved = yield* save(undefined, "<p>jane@customer.example owes $400</p>");
      expect(saved.name).toContain("jane@");
      const noteId = designKnowledgeNoteId(threadId, saved.id);
      const { note, content } = yield* vault.read({ projectId, noteId });
      expect(note.title).toBe("Design D1");
      expect(content).not.toContain("jane@");
      yield* edit({ _tag: "rename-snapshot", snapshotId: saved.id, name: "Billing" });
      expect((yield* vault.read({ projectId, noteId })).note.title).toBe("Design D1 · Billing");
    }),
  ),
);

it.effect("never writes or removes a design through a junction", () =>
  scenario(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const outside = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "cq-design-outside-" }),
      );
      const root = yield* vaultFolder;
      yield* Effect.promise(() => NodeFSP.symlink(outside, `${root}/designs`, "junction"));
      const saved = yield* save("Inbox", "<h1>Inbox</h1>");
      expect(yield* fs.readDirectory(outside)).toEqual([]);
      const [, , folder, file] = designKnowledgeNoteId(threadId, saved.id).split("/");
      yield* fs.makeDirectory(`${outside}/${folder}`);
      yield* fs.writeFileString(`${outside}/${folder}/${file}`, "Not ours");
      yield* edit({ _tag: "delete-snapshot", snapshotId: saved.id });
      expect(yield* fs.readFileString(`${outside}/${folder}/${file}`)).toBe("Not ours");
    }),
  ),
);
