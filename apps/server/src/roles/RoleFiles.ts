import { type ProjectId, ROLE_MEMORY_LIMIT, RoleCardDraft, RoleError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../config.ts";
import * as KnowledgeIndex from "../knowledge/KnowledgeIndex.ts";
import {
  internalDirectory,
  readRoleNote,
  roleNoteName,
  roleNoteText,
} from "../knowledge/KnowledgeScope.ts";
import { prepareTarget } from "../knowledge/KnowledgeTransfer.ts";
import { inspectNote, makeWriter, prepareNote } from "../knowledge/KnowledgeWrite.ts";

type RoleFile = { readonly projectId: ProjectId; readonly slug: string };
const validInstructions = Schema.is(RoleCardDraft.fields.instructions);

/** Role guidance in the built-in vault, kept available when a project turns off built-in notes. */
export class RoleFiles extends Context.Service<
  RoleFiles,
  {
    /** The exact file, including edits made outside the app, or null when there is none. */
    readonly read: (input: RoleFile) => Effect.Effect<string | null, RoleError>;
    /**
     * Fails unless the file still matches `before`. Null means it must not exist yet. `rollback` puts
     * `before` back, and fails if the file has changed again. Null when the text was already there.
     */
    readonly write: (
      input: RoleFile & { readonly before: string | null; readonly content: string },
    ) => Effect.Effect<{ readonly rollback: Effect.Effect<void, RoleError> } | null, RoleError>;
    /** The role's memory note, or null when there is none. An outside edit may exceed the size limit. */
    readonly readMemory: (
      input: RoleFile,
    ) => Effect.Effect<{ readonly content: string; readonly modifiedAt: number } | null, RoleError>;
    /** Like `write`, for the memory note. Blank text is allowed. */
    readonly writeMemory: (
      input: RoleFile & { readonly before: string | null; readonly content: string },
    ) => Effect.Effect<void, RoleError>;
    readonly invalidate: (input: { readonly projectId: ProjectId }) => Effect.Effect<void>;
    readonly onRoleGuidance: KnowledgeIndex.KnowledgeIndex["Service"]["onRoleGuidance"];
  }
>()("t3/roles/RoleFiles") {}

const refusals = {
  instructions: {
    unreadable: () =>
      new RoleError({ message: "This role's instructions file could not be read." }),
    unwritable: () =>
      new RoleError({ message: "This role's instructions file could not be saved." }),
    changed: () =>
      new RoleError({
        message: "This role's instructions changed outside this editor. Reload them before saving.",
      }),
  },
  memory: {
    unreadable: () => new RoleError({ message: "This role's memory file could not be read." }),
    unwritable: () => new RoleError({ message: "This role's memory file could not be saved." }),
    changed: () =>
      new RoleError({
        message: "This role's memory changed elsewhere. Review the latest version before saving.",
      }),
  },
};
type Kind = keyof typeof refusals;
const { changed } = refusals.instructions;

const fileName = Effect.fnUntraced(function* (slug: string, kind: Kind) {
  const file = kind === "memory" ? `${slug}.memory` : slug;
  const name = /^[a-z0-9-]{1,48}$/.test(slug) ? roleNoteName(file) : undefined;
  return name ?? (yield* new RoleError({ message: "Choose a different role ID." }));
});

const make = Effect.gen(function* () {
  const index = yield* KnowledgeIndex.KnowledgeIndex;
  const fs = yield* FileSystem.FileSystem;
  const { stateDir } = yield* ServerConfig;
  const writer = yield* makeWriter;
  const exclusive = (yield* Semaphore.make(1)).withPermits(1);

  const rollback = Effect.fn("RoleFiles.rollback")(
    function* (
      projectId: ProjectId,
      target: string,
      { version, content }: { readonly version: string; readonly content: string },
      before: { readonly content: string; readonly mode: number } | null,
    ) {
      const live = yield* inspectNote(target).pipe(Effect.mapError(changed));
      if (live.version !== version || live.content !== content) return yield* changed();
      const staged = before
        ? yield* writer
            .stage(target, before.content, before.mode)
            .pipe(Effect.mapError(refusals.instructions.unwritable))
        : null;
      yield* writer.publish(target, version, staged).pipe(Effect.mapError(changed));
      yield* index.invalidate({ projectId });
    },
    Effect.scoped,
    Effect.uninterruptible,
    exclusive,
  );

  const load = Effect.fnUntraced(function* ({ projectId, slug }: RoleFile, kind: Kind) {
    const name = yield* fileName(slug, kind);
    return yield* Effect.tryPromise({
      try: () => readRoleNote(stateDir, projectId, name),
      catch: refusals[kind].unreadable,
    });
  }, exclusive);

  const read = Effect.fn("RoleFiles.read")(function* (input: RoleFile) {
    return (yield* load(input, "instructions"))?.content ?? null;
  });

  const readMemory = Effect.fn("RoleFiles.readMemory")((input: RoleFile) =>
    // An outside editor may be replacing the file at this moment.
    load(input, "memory").pipe(Effect.retry({ times: 2 })),
  );

  const replace = Effect.fnUntraced(
    function* (
      { projectId, slug, before, content }: Parameters<RoleFiles["Service"]["write"]>[0],
      kind: Kind,
    ) {
      const { unreadable, unwritable, changed } = refusals[kind];
      const name = yield* fileName(slug, kind);
      const target = yield* Effect.tryPromise({
        try: async () =>
          prepareTarget(await internalDirectory(stateDir, projectId), undefined, name),
        catch: unwritable,
      });
      const exists = yield* fs.exists(target).pipe(Effect.mapError(unwritable));
      const current = exists ? yield* inspectNote(target).pipe(Effect.mapError(unreadable)) : null;
      // A retry after an interrupted save finds its own text already in place.
      if (current?.content === content) return null;
      if ((current?.content ?? null) !== before) return yield* changed();
      const staged = yield* writer
        .stage(target, content, current?.mode)
        .pipe(Effect.mapError(unwritable));
      yield* writer
        .publish(target, current?.version ?? null, staged)
        .pipe(Effect.mapError(changed));
      yield* index.invalidate({ projectId });
      // Windows gives a replaced file the old one's creation time, which changes its version.
      const { version } = yield* inspectNote(target).pipe(Effect.orElseSucceed(() => staged));
      return { rollback: rollback(projectId, target, { version, content }, current) };
    },
    Effect.scoped,
    Effect.uninterruptible,
    exclusive,
  );

  const write = Effect.fn("RoleFiles.write")(function* (
    input: Parameters<RoleFiles["Service"]["write"]>[0],
  ) {
    // An edit may drop links or frontmatter here, so only the checks for a new note apply.
    if (
      !validInstructions(roleNoteText(input.content)) ||
      prepareNote(null, input.content) === undefined
    ) {
      return yield* refusals.instructions.unwritable();
    }
    return yield* replace(input, "instructions");
  });

  const writeMemory = Effect.fn("RoleFiles.writeMemory")(function* (
    input: Parameters<RoleFiles["Service"]["writeMemory"]>[0],
  ) {
    const { content } = input;
    if (content.length > ROLE_MEMORY_LIMIT || content.includes("\0") || !content.isWellFormed()) {
      return yield* refusals.memory.unwritable();
    }
    yield* replace(input, "memory");
  });

  return RoleFiles.of({
    read,
    write,
    readMemory,
    writeMemory,
    invalidate: index.invalidate,
    onRoleGuidance: index.onRoleGuidance,
  });
});

export const layer = Layer.effect(RoleFiles, make);
