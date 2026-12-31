import {
  DesignError,
  type DesignFileName,
  type DesignSnapshot,
  DesignSnapshotId,
  type DesignState,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as DesignPictures from "../src/design/DesignPictures.ts";
import * as DesignSandbox from "../src/design/DesignSandbox.ts";
import { lintDesign } from "../src/design/designFindings.ts";
import { locateDesignText, prepareDesignHtml } from "../src/design/designHtml.ts";
import { addDesignStyle, loadDesignStarter } from "../src/design/designStarters.ts";
import { readDesignTokens } from "../src/design/designTokens.ts";

type Files = Partial<Record<DesignFileName, string>>;

export interface DesignMemory {
  files: Files;
  revision: number;
  readonly snapshots: Array<{ readonly snapshot: DesignSnapshot; readonly files: Files }>;
}

export const makeDesignMemory = (files: Files = {}): DesignMemory => ({
  files,
  revision: Object.keys(files).length === 0 ? 0 : 1,
  snapshots: [],
});

const fail = (reason: DesignError["reason"], detail: string) =>
  Effect.fail(new DesignError({ reason, detail }));

/** One thread's design in memory, checked as the real store checks it, without history or pictures. */
export const layer = (
  memory: DesignMemory,
  overrides: Partial<DesignSandbox.DesignSandbox["Service"]> = {},
) => {
  const state = (threadId: ThreadId): DesignState => ({
    threadId,
    revision: memory.revision,
    files: Object.entries(memory.files).map(([file, content]) => ({
      file: file as DesignFileName,
      bytes: Buffer.byteLength(content),
    })),
    snapshots: memory.snapshots.map(({ snapshot }) => snapshot),
    referenceSnapshotId: null,
    tokens: readDesignTokens(memory.files["tokens.css"] ?? "", memory.files["index.html"] ?? ""),
    findings: lintDesign(memory.files["index.html"] ?? "", memory.files["tokens.css"] ?? ""),
    canUndo: memory.revision > 0,
    canRedo: false,
    openRequestId: null,
  });
  const save = Effect.fn("DesignMemory.save")(function* (
    threadId: ThreadId,
    file: DesignFileName,
    content: string,
  ) {
    const checked =
      file === "index.html" ? yield* prepareDesignHtml(content, memory.files[file]) : content;
    memory.files = { ...memory.files, [file]: checked };
    memory.revision += 1;
    return state(threadId);
  });
  const conflict = () =>
    fail("conflict", `The design changed. It is at revision ${memory.revision}.`);

  const missing = () => fail("unsupported", "The in-memory design doesn't do this.");

  const sandbox: DesignSandbox.DesignSandbox["Service"] = {
    state: (threadId) => Effect.sync(() => state(threadId)),
    snapshotIndex: () =>
      Effect.sync(() => ({
        ids: new Set(memory.snapshots.map(({ snapshot }) => snapshot.id)),
        referenceSnapshotId: null,
      })),
    changes: (threadId) => Stream.sync(() => state(threadId)),
    inspect: missing,
    read: ({ file, snapshotId }) => {
      const files =
        snapshotId === undefined
          ? memory.files
          : memory.snapshots.find(({ snapshot }) => snapshot.id === snapshotId)?.files;
      return files === undefined
        ? fail("not-found", "This saved design no longer exists.")
        : Effect.succeed({ content: files[file] ?? "", revision: memory.revision });
    },
    write: ({ threadId, file, expectedRevision, content }) =>
      (expectedRevision === undefined && memory.files[file] !== undefined) ||
      (expectedRevision !== undefined && expectedRevision !== memory.revision)
        ? conflict()
        : save(threadId, file, content),
    replace: ({ threadId, file, expectedRevision, edits }) => {
      if (expectedRevision !== memory.revision) return conflict();
      let content = memory.files[file] ?? "";
      for (const [index, { oldText, newText }] of edits.entries()) {
        const found = locateDesignText(content, oldText);
        if (found === null) {
          return fail(
            "invalid",
            `The old text of edit ${index + 1} must occur exactly once in ${file}. Nothing was changed.`,
          );
        }
        content = content.slice(0, found.start) + newText + content.slice(found.end);
      }
      return save(threadId, file, content);
    },
    requestOpen: Effect.fn("DesignMemory.requestOpen")(function* ({
      threadId,
      starter,
      style,
      replaceStyle = false,
    }) {
      const files = { "index.html": "", "tokens.css": "", "DESIGN.md": "", ...memory.files };
      if (starter !== undefined && files["index.html"] !== "") {
        return yield* fail("invalid", "This design already has a page. Open it without a starter.");
      }
      const chosen = starter ?? style;
      if (chosen === undefined) return state(threadId);
      const styled = yield* addDesignStyle(files, chosen, replaceStyle);
      const page = starter === undefined ? "" : (yield* loadDesignStarter(starter))["index.html"];
      const next = {
        ...styled,
        ...(page === "" ? {} : { "index.html": yield* prepareDesignHtml(page) }),
      };
      memory.files = Object.fromEntries(
        Object.entries(next).filter(([, content]) => content !== ""),
      );
      memory.revision += 1;
      return state(threadId);
    }),
    saveSnapshot: Effect.fn("DesignMemory.saveSnapshot")(function* (input) {
      const number = memory.snapshots.length + 1;
      const snapshot: DesignSnapshot = {
        id: DesignSnapshotId.make(`00000000-0000-4000-8000-${String(number).padStart(12, "0")}`),
        number,
        ...(input.name === undefined ? {} : { name: input.name }),
        createdAt: DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis)),
        createdBy: input.createdBy,
        runId: input.runId,
        appearance: input.appearance,
        previewVersionId: null,
      };
      memory.snapshots.push({ snapshot, files: memory.files });
      return snapshot;
    }),
    edit: missing,
    copySnapshot: missing,
    ensureKnowledgeNote: () => Effect.succeed(null),
    setSnapshotPictures: missing,
    setReference: missing,
    saveToRepo: missing,
    isSavedCopy: () => Effect.succeed(false),
    remove: missing,
    refreshProject: () => Effect.void,
    sweep: missing(),
  };

  return Layer.effect(
    DesignPictures.DesignPictures,
    Effect.map(DesignSandbox.DesignSandbox, (store) =>
      DesignPictures.DesignPictures.of({
        edit: store.edit,
        snapshot: store.saveSnapshot,
        copySnapshot: store.copySnapshot,
        captureSnapshot: () => fail("capture", "No browser here."),
        captureFrame: () => fail("capture", "No browser here."),
      }),
    ),
  ).pipe(
    Layer.provideMerge(Layer.succeed(DesignSandbox.DesignSandbox, { ...sandbox, ...overrides })),
  );
};
