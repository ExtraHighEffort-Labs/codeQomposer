import { type ProjectId, RoleCardDraft, RoleError } from "@t3tools/contracts";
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
    /** Fails unless the file still matches `before`. Null means it must not exist yet. */
    readonly write: (
      input: RoleFile & { readonly before: string | null; readonly content: string },
    ) => Effect.Effect<{ readonly rollback: Effect.Effect<void, RoleError> } | null, RoleError>;
    readonly invalidate: (input: { readonly projectId: ProjectId }) => Effect.Effect<void>;
    readonly onRoleGuidance: KnowledgeIndex.KnowledgeIndex["Service"]["onRoleGuidance"];
  }
>()("t3/roles/RoleFiles") {}

const unreadable = () =>
  new RoleError({ message: "This role's instructions file could not be read." });
const unwritable = () =>
  new RoleError({ message: "This role's instructions file could not be saved." });
const changed = () =>
  new RoleError({
    message: "This role's instructions changed outside this editor. Reload them before saving.",
  });

const fileName = Effect.fnUntraced(function* (slug: string) {
  const name = /^[a-z0-9-]{1,48}$/.test(slug) ? roleNoteName(slug) : undefined;
  return name ?? (yield* new RoleError({ message: "Choose a different role ID." }));
});

const make = Effect.gen(function* () {
  const index = yield* KnowledgeIndex.KnowledgeIndex;
  const fs = yield* FileSystem.FileSystem;
  const { stateDir } = yield* ServerConfig;
  const writer = yield* makeWriter;
  const exclusive = (yield* Semaphore.make(1)).withPermits(1);

  const rollback = Effect.fn("RoleFiles.rollback")(
    function* (projectId: ProjectId, target: string, version: string, content: string) {
      const live = yield* inspectNote(target).pipe(Effect.mapError(changed));
      if (live.version !== version || live.content !== content) return yield* changed();
      yield* writer.publish(target, version, null).pipe(Effect.mapError(changed));
      yield* index.invalidate({ projectId });
    },
    Effect.uninterruptible,
    exclusive,
  );

  const read = Effect.fn("RoleFiles.read")(function* ({ projectId, slug }: RoleFile) {
    const name = yield* fileName(slug);
    const file = yield* Effect.tryPromise({
      try: () => readRoleNote(stateDir, projectId, name),
      catch: unreadable,
    });
    return file?.content ?? null;
  }, exclusive);

  const write = Effect.fn("RoleFiles.write")(
    function* ({ projectId, slug, before, content }: Parameters<RoleFiles["Service"]["write"]>[0]) {
      const name = yield* fileName(slug);
      // An edit may drop links or frontmatter here, so only the checks for a new note apply.
      if (!validInstructions(roleNoteText(content)) || prepareNote(null, content) === undefined) {
        return yield* unwritable();
      }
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
      return current ? null : { rollback: rollback(projectId, target, staged.version, content) };
    },
    Effect.scoped,
    Effect.uninterruptible,
    exclusive,
  );

  return RoleFiles.of({
    read,
    write,
    invalidate: index.invalidate,
    onRoleGuidance: index.onRoleGuidance,
  });
});

export const layer = Layer.effect(RoleFiles, make);
