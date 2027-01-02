// oxlint-disable effecttsgo/node-builtin-import -- sha256 names each thread's folder and marks saved files.
import * as NodeCrypto from "node:crypto";

import {
  DESIGN_FILE_MAX_CHARS,
  type DesignEditInput,
  DesignError,
  DesignFileName,
  type DesignReadFileInput,
  type DesignReadFileResult,
  DesignRevision,
  type DesignSaveToRepoInput,
  type DesignSaveToRepoResult,
  DesignSnapshot,
  DesignSnapshotId,
  type DesignSnapshotInput,
  type DesignStarterId,
  type DesignState,
  type KnowledgeNoteId,
  ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES,
  type OrchestrationV2RunStatus,
  PositiveInt,
  type ProjectId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { orchestrationV2WorktreePending } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { makeDesignMirror } from "../knowledge/KnowledgeDesignMirror.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { lintDesign } from "./designFindings.ts";
import {
  designSnapshotName,
  locateDesignText,
  moveDesignElement,
  prepareDesignHtml,
  readableDesignHtml,
  setDesignLink,
  setDesignText,
  tooLarge,
} from "./designHtml.ts";
import * as DesignInspection from "./designInspection.ts";
import { readDesignRepoFiles, writeDesignRepoFiles } from "./designRepoFiles.ts";
import { addDesignStarter, addDesignStyle, loadDesignStarter } from "./designStarters.ts";
import { readDesignTokens, setDesignTokens } from "./designTokens.ts";

export type DesignSnapshotRequest = DesignSnapshotInput & {
  readonly createdBy: DesignSnapshot["createdBy"];
  readonly runId: RunId | null;
  /** Keeps the version this run saved before, when its files differ. */
  readonly newVersion?: boolean;
};

/**
 * Each thread's prototype, its snapshots and its history. They live outside the project.
 * The orchestrator reads this store, so it can use neither the orchestrator nor a browser.
 */
export class DesignSandbox extends Context.Service<
  DesignSandbox,
  {
    /** A design nobody has touched first takes the style files its project has. */
    readonly state: (threadId: ThreadId) => Effect.Effect<DesignState, DesignError>;
    /** Preview storage checks ownership without initializing a draft or parsing its files. */
    readonly snapshotIndex: (threadId: ThreadId) => Effect.Effect<
      {
        readonly ids: ReadonlySet<DesignSnapshotId>;
        readonly referenceSnapshotId: DesignSnapshotId | null;
      } | null,
      DesignError
    >;
    /** The current state, then every change. */
    readonly changes: (threadId: ThreadId) => Stream.Stream<DesignState, DesignError>;
    readonly inspect: (
      threadId: ThreadId,
      operation: DesignInspection.Operation,
    ) => Effect.Effect<
      { operation: DesignInspection.Operation; lines: ReadonlyArray<string>; truncated: boolean },
      DesignError
    >;
    readonly read: (input: DesignReadFileInput) => Effect.Effect<DesignReadFileResult, DesignError>;
    /** Without `expectedRevision`, writes only while the file is empty. */
    readonly write: (input: {
      readonly threadId: ThreadId;
      readonly file: DesignFileName;
      readonly expectedRevision?: DesignRevision;
      readonly content: string;
    }) => Effect.Effect<DesignState, DesignError>;
    /** Each `oldText` must occur exactly once. */
    readonly replace: (input: {
      readonly threadId: ThreadId;
      readonly file: DesignFileName;
      readonly expectedRevision: DesignRevision;
      readonly edits: ReadonlyArray<{ readonly oldText: string; readonly newText: string }>;
    }) => Effect.Effect<DesignState, DesignError>;
    readonly edit: (input: DesignEditInput) => Effect.Effect<DesignState, DesignError>;
    /**
     * Saves the files without pictures; callers use `DesignPictures.snapshot`. Files already saved
     * answer that snapshot. A run's other files replace its last snapshot under the same number,
     * until the user has a hand in it. `replacedId` is gone: clients keep what they read for an ID.
     */
    readonly saveSnapshot: (
      input: DesignSnapshotRequest,
    ) => Effect.Effect<DesignSnapshot & { readonly replacedId?: DesignSnapshotId }, DesignError>;
    readonly setSnapshotPictures: (input: {
      readonly threadId: ThreadId;
      readonly snapshotId: DesignSnapshotId;
      readonly previewVersionId: string;
    }) => Effect.Effect<DesignSnapshot, DesignError>;
    /**
     * Gives another chat of the same project its own copy of a saved design, under the same id, so
     * that chat can build it and compare with it even after this one is deleted. The copy has no
     * pictures: callers use `DesignPictures.copySnapshot`. Repeating it answers the first copy,
     * under the original's current name unless the receiving chat renamed it.
     */
    readonly copySnapshot: (input: {
      readonly sourceThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
      readonly snapshotId: DesignSnapshotId;
    }) => Effect.Effect<DesignSnapshot, DesignError>;
    /** Records the snapshot being implemented, or fails when it does not exist. */
    readonly setReference: (input: {
      readonly threadId: ThreadId;
      readonly snapshotId: DesignSnapshotId;
    }) => Effect.Effect<DesignState, DesignError>;
    /**
     * Rewrites a saved design's read-only copy in Knowledge and answers its ID once it is on disk.
     * Null when it can't be there. A copy of another chat's design answers the original's note.
     */
    readonly ensureKnowledgeNote: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly snapshotId: DesignSnapshotId;
    }) => Effect.Effect<KnowledgeNoteId | null>;
    readonly saveToRepo: (
      input: DesignSaveToRepoInput,
    ) => Effect.Effect<DesignSaveToRepoResult, DesignError>;
    /** Whether a changed file, by its repository path, is still what `saveToRepo` last put in `cwd`. */
    readonly isSavedCopy: (input: {
      readonly threadId: ThreadId;
      readonly cwd: string;
      readonly path: string;
    }) => Effect.Effect<boolean>;
    readonly requestOpen: (input: {
      readonly threadId: ThreadId;
      /** Puts the starter's sample page on the canvas. Fails over a page. */
      readonly starter?: DesignStarterId;
      /** Adds the starter's style files where there are none, and no page. */
      readonly style?: DesignStarterId;
      /** Takes the starter's style too, in place of the style files already here. */
      readonly replaceStyle?: boolean;
    }) => Effect.Effect<DesignState, DesignError>;
    readonly remove: (threadId: ThreadId) => Effect.Effect<void, DesignError>;
    readonly refreshProject: (threadId: ThreadId) => Effect.Effect<void, DesignError>;
    readonly sweep: Effect.Effect<void, DesignError>;
  }
>()("t3/design/DesignSandbox") {}

/** A page with the tokens of the same revision. `html` is "" while nothing is drawn. */
export const readDesignPage = Effect.fn("DesignSandbox.readDesignPage")(function* ({
  threadId,
  snapshotId,
}: {
  readonly threadId: ThreadId;
  readonly snapshotId?: DesignSnapshotId;
}) {
  const sandbox = yield* DesignSandbox;
  const design = { threadId, ...(snapshotId === undefined ? {} : { snapshotId }) };
  for (;;) {
    const html = yield* sandbox.read({ ...design, file: "index.html" });
    const tokens = yield* sandbox.read({ ...design, file: "tokens.css" });
    if (snapshotId === undefined && html.revision !== tokens.revision) continue;
    return { html: html.content, tokensCss: tokens.content, revision: html.revision };
  }
});

const STORE_FOLDER = "design-sandboxes";
const STATE_FILE = "state.json";
const THREAD_FOLDER_PATTERN = /^[0-9a-f]{64}$/;
const FILES = DesignFileName.literals;
const MAX_HISTORY = 50;
const MAX_SNAPSHOTS = 200;
const ACTIVE_RUN_STATUSES: ReadonlySet<OrchestrationV2RunStatus> = new Set(
  ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES,
);

/** The number of a folder in `history`; the empty draft is 0 and has none. */
const DraftVersion = DesignRevision;

/** Folders are never changed once this file points at them, so replacing it is the whole commit. */
const StoredDesign = Schema.Struct({
  format: Schema.Literal(1),
  threadId: ThreadId,
  revision: DesignRevision,
  draft: DraftVersion,
  undo: Schema.Array(DraftVersion),
  redo: Schema.Array(DraftVersion),
  snapshots: Schema.Array(DesignSnapshot),
  lastSnapshotNumber: Schema.optionalKey(PositiveInt),
  /** The snapshot its run may still replace. Gone once the user edits, saves, builds or sends one. */
  openSnapshotId: Schema.optionalKey(DesignSnapshotId),
  referenceSnapshotId: Schema.NullOr(DesignSnapshotId),
  openRequestId: Schema.NullOr(Schema.String),
  /** The sha256 of each file as last saved to the project. */
  savedToRepo: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
type StoredDesign = typeof StoredDesign.Type;
const lastSnapshotNumber = (stored: StoredDesign) =>
  stored.lastSnapshotNumber ?? stored.snapshots.at(-1)?.number ?? 0;
const keepSnapshots = (stored: StoredDesign): StoredDesign => {
  if (stored.openSnapshotId === undefined) return stored;
  const { openSnapshotId: _open, ...kept } = stored;
  return kept;
};
const StoredDesignJson = Schema.fromJsonString(StoredDesign);
const decodeStoredDesign = Schema.decodeUnknownEffect(StoredDesignJson);
const encodeStoredDesign = Schema.encodeSync(StoredDesignJson);

type DesignFiles = Readonly<Record<DesignFileName, string>>;
const NO_FILES: DesignFiles = { "index.html": "", "DESIGN.md": "", "tokens.css": "" };

const emptyDesign = (threadId: ThreadId): StoredDesign => ({
  format: 1,
  threadId,
  revision: 0,
  draft: 0,
  undo: [],
  redo: [],
  snapshots: [],
  referenceSnapshotId: null,
  openRequestId: null,
});

const fail = (reason: DesignError["reason"], detail: string) => new DesignError({ reason, detail });
const isDesignError = Schema.is(DesignError);
const isSnapshotId = Schema.is(DesignSnapshotId);
const isSnapshotName = Schema.is(DesignSnapshot.fields.name.schema);
const isNotFound = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";
const changedError = () => fail("conflict", "The design changed since you last saw it.");
const snapshotGone = () => fail("not-found", "That saved design no longer exists.");

const storageFailure =
  (detail: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, DesignError, R> =>
    effect.pipe(
      Effect.tapError((cause) =>
        isDesignError(cause) ? Effect.void : Effect.logWarning("Design storage failed.", { cause }),
      ),
      Effect.mapError((cause) => (isDesignError(cause) ? cause : fail("storage", detail))),
    );
const READ_FAILED = "The design couldn't be read. Try again.";
const SAVE_FAILED = "The design couldn't be saved. Try again.";

/** @public */
export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const setupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const mirror = yield* makeDesignMirror;
  const locks = yield* KeyedLock.make<ThreadId>();
  const changed = yield* PubSub.unbounded<ThreadId>();
  const storeRoot = path.join(config.stateDir, STORE_FOLDER);

  const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
  const folderName = (threadId: ThreadId) => sha256(threadId);
  const folderOf = (threadId: ThreadId) => path.join(storeRoot, folderName(threadId));
  const draftFolder = (threadId: ThreadId, draft: number) =>
    path.join(folderOf(threadId), "history", String(draft));
  const snapshotFolder = (threadId: ThreadId, snapshotId: DesignSnapshotId) =>
    path.join(folderOf(threadId), "snapshots", snapshotId);

  const listFolder = (folder: string) =>
    fileSystem
      .readDirectory(folder)
      .pipe(Effect.catchIf(isNotFound, () => Effect.succeed<ReadonlyArray<string>>([])));

  const readStored = Effect.fn("DesignSandbox.readStored")(function* (threadId: ThreadId) {
    const json = yield* fileSystem
      .readFileString(path.join(folderOf(threadId), STATE_FILE))
      .pipe(Effect.catchIf(isNotFound, () => Effect.succeed(null)));
    return json === null ? emptyDesign(threadId) : yield* decodeStoredDesign(json);
  }, storageFailure(READ_FAILED));

  const snapshotIndex = Effect.fn("DesignSandbox.snapshotIndex")(function* (threadId: ThreadId) {
    const stored = yield* readStored(threadId);
    if (stored.revision === 0 || stored.threadId !== threadId) return null;
    return {
      ids: new Set(stored.snapshots.map(({ id }) => id)),
      referenceSnapshotId: stored.referenceSnapshotId,
    };
  });

  const readRawFiles = Effect.fn("DesignSandbox.readRawFiles")(function* (folder: string) {
    const [html, rules, tokens] = yield* Effect.all(
      (["index.html", "DESIGN.md", "tokens.css"] as const).map((file) =>
        fileSystem
          .readFileString(path.join(folder, file))
          .pipe(Effect.catchIf(isNotFound, () => Effect.succeed(""))),
      ),
    );
    return { "index.html": html!, "DESIGN.md": rules!, "tokens.css": tokens! };
  }, storageFailure(READ_FAILED));

  const readFiles = Effect.fn("DesignSandbox.readFiles")(function* (folder: string) {
    const files = yield* readRawFiles(folder);
    const html = files["index.html"];
    // Pages saved before some elements had ids can be edited too.
    return html === "" ? files : { ...files, "index.html": yield* readableDesignHtml(html) };
  }, storageFailure(READ_FAILED));

  const readDraft = (stored: StoredDesign): Effect.Effect<DesignFiles, DesignError> =>
    stored.draft === 0
      ? Effect.succeed(NO_FILES)
      : readFiles(draftFolder(stored.threadId, stored.draft));

  const requireThread = Effect.fn("DesignSandbox.requireThread")(function* (threadId: ThreadId) {
    const thread = yield* projectionStore
      .findThread(threadId)
      .pipe(storageFailure("The conversation couldn't be read. Try again."));
    if (thread === null || thread.deletedAt !== null) {
      return yield* fail("not-found", "This conversation no longer exists.");
    }
    return thread;
  });

  /** The conversation has asked for a worktree it does not have yet, or could not get. */
  const worktreePending = Effect.fn("DesignSandbox.worktreePending")(function* (
    threadId: ThreadId,
  ) {
    // A launch without a message has no run that says so.
    if (yield* setupTracker.workspaceIsHeld(threadId)) return true;
    if ((yield* setupTracker.workspaceFailure(threadId)) !== null) return true;
    const { thread, runs } = yield* projectionStore
      .getThreadRecords(threadId, ["runs"])
      .pipe(storageFailure("The conversation couldn't be read. Try again."));
    return orchestrationV2WorktreePending(thread.worktreePath, runs);
  });

  /**
   * Where the conversation works: its worktree, or else the project's own folder. Fails while a
   * worktree is on its way, since the project's folder may be on another branch.
   */
  const workspaceRootOf = Effect.fn("DesignSandbox.workspaceRootOf")(function* (
    threadId: ThreadId,
  ) {
    const thread = yield* requireThread(threadId);
    if (thread.worktreePath !== null) return thread.worktreePath;
    if (yield* worktreePending(threadId)) {
      return yield* fail("unsupported", "This conversation's worktree isn't ready yet.");
    }
    const project = yield* projectStore
      .get(thread.projectId)
      .pipe(storageFailure("The project couldn't be read. Try again."));
    if (Option.isNone(project)) {
      return yield* fail("not-found", "This conversation's project no longer exists.");
    }
    return project.value.workspaceRoot;
  });

  const inspectWorkspace = yield* DesignInspection.makeInspectWorkspace;
  const inspect: DesignSandbox["Service"]["inspect"] = Effect.fn("DesignSandbox.inspect")(
    function* (threadId, operation) {
      return yield* inspectWorkspace(yield* workspaceRootOf(threadId), operation);
    },
  );

  // Older manifests have no names. Their pages are immutable, so parse them once without writing on read.
  const legacyNames = yield* Cache.make({
    capacity: MAX_SNAPSHOTS,
    lookup: (folder: string) =>
      fileSystem.readFileString(path.join(folder, "index.html")).pipe(
        Effect.flatMap(designSnapshotName),
        Effect.orElseSucceed(() => "Untitled design"),
      ),
  });
  const namedSnapshot = (threadId: ThreadId, snapshot: DesignSnapshot) =>
    snapshot.name !== undefined
      ? Effect.succeed(snapshot)
      : Cache.get(legacyNames, snapshotFolder(threadId, snapshot.id)).pipe(
          Effect.map((name) => ({ ...snapshot, name })),
        );

  const describe = Effect.fn("DesignSandbox.describe")(function* (stored: StoredDesign) {
    const files = yield* readDraft(stored);
    return {
      threadId: stored.threadId,
      revision: stored.revision,
      draftRevision: stored.draft,
      files: FILES.flatMap((file) =>
        files[file] === "" ? [] : [{ file, bytes: Buffer.byteLength(files[file]) }],
      ),
      snapshots: yield* Effect.forEach(stored.snapshots, (snapshot) =>
        namedSnapshot(stored.threadId, snapshot),
      ),
      referenceSnapshotId: stored.referenceSnapshotId,
      tokens: readDesignTokens(files["tokens.css"], files["index.html"]),
      findings: lintDesign(files["index.html"], files["tokens.css"]),
      canUndo: stored.undo.length > 0,
      canRedo: stored.redo.length > 0,
      openRequestId: stored.openRequestId,
    } satisfies DesignState;
  });

  const writeFiles = Effect.fn("DesignSandbox.writeFiles")(function* (
    folder: string,
    files: DesignFiles,
  ) {
    // A crash can leave a folder nothing points at; its files must not join the new ones.
    yield* fileSystem.remove(folder, { recursive: true, force: true });
    yield* fileSystem.makeDirectory(folder, { recursive: true, mode: 0o700 });
    for (const file of FILES) {
      if (files[file] === "") continue;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* fileSystem.open(path.join(folder, file), {
            flag: "wx",
            mode: 0o600,
          });
          yield* handle.writeAll(new TextEncoder().encode(files[file]));
          yield* handle.sync;
        }),
      );
    }
  });

  const writeStored = (stored: StoredDesign) =>
    writeFileStringAtomically({
      filePath: path.join(folderOf(stored.threadId), STATE_FILE),
      contents: encodeStoredDesign(stored),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  const removeOldDrafts = Effect.fn("DesignSandbox.removeOldDrafts")(function* (
    stored: StoredDesign,
  ) {
    const kept = new Set([stored.draft, ...stored.undo, ...stored.redo].map(String));
    const history = path.join(folderOf(stored.threadId), "history");
    for (const name of yield* listFolder(history)) {
      if (kept.has(name)) continue;
      yield* fileSystem.remove(path.join(history, name), { recursive: true, force: true });
    }
  });

  const removeOldSnapshots = Effect.fn("DesignSandbox.removeOldSnapshots")(
    function* (stored: StoredDesign) {
      const kept = new Set(stored.snapshots.map(({ id }) => id));
      const folder = path.join(folderOf(stored.threadId), "snapshots");
      for (const id of yield* listFolder(folder)) {
        if (kept.has(id) || !isSnapshotId(id)) continue;
        yield* fileSystem.remove(snapshotFolder(stored.threadId, id), {
          recursive: true,
          force: true,
        });
      }
    },
    Effect.catch((cause) => Effect.logWarning("Old design snapshots were kept.", { cause })),
  );

  /** Runs under the thread's lock, so a slow copy never replaces a newer one. */
  const mirrorSnapshot = Effect.fn("DesignSandbox.mirrorSnapshot")(function* (
    projectId: ProjectId,
    { threadId, referenceSnapshotId }: StoredDesign,
    snapshot: DesignSnapshot,
    onlyOutdated = false,
  ) {
    return yield* mirror.write({
      projectId,
      threadId,
      snapshot: yield* namedSnapshot(threadId, snapshot),
      approved: referenceSnapshotId === snapshot.id,
      files: readFiles(snapshotFolder(threadId, snapshot.id)),
      onlyOutdated,
    });
  });
  /** A copy from another chat has its note there. */
  const ownSnapshots = ({ snapshots }: StoredDesign) =>
    snapshots.filter(({ source }) => source === undefined);

  const mirrorChanges = Effect.fn("DesignSandbox.mirrorChanges")(function* (
    projectId: ProjectId,
    before: StoredDesign,
    after: StoredDesign,
    always: DesignSnapshotId | undefined,
  ) {
    const kept = ownSnapshots(after);
    for (const snapshot of kept) {
      const { id, name } = snapshot;
      const old = before.snapshots.find((entry) => entry.id === id);
      const sameApproval =
        (before.referenceSnapshotId === id) === (after.referenceSnapshotId === id);
      if (id !== always && old && old.name === name && sameApproval) continue;
      yield* mirrorSnapshot(projectId, after, snapshot);
    }
    if (ownSnapshots(before).some(({ id }) => !kept.some((entry) => entry.id === id))) {
      yield* mirror.prune(projectId, after.threadId, new Set(kept.map(({ id }) => id)));
    }
  });

  /**
   * The one way to write. `change` returns the same value to leave everything as it is.
   * `mirrored` names a snapshot whose Knowledge copy is written again even if nothing changed.
   */
  const update = Effect.fn("DesignSandbox.update")(function* (
    threadId: ThreadId,
    change: (stored: StoredDesign) => Effect.Effect<StoredDesign, DesignError>,
    mirrored?: (stored: StoredDesign) => DesignSnapshotId | undefined,
  ) {
    return yield* locks.withLock(
      threadId,
      Effect.gen(function* () {
        // Inside the lock, so nothing is written again after a deletion removed the folder.
        const { projectId } = yield* requireThread(threadId);
        const stored = yield* readStored(threadId);
        const next = yield* change(stored);
        const always = mirrored?.(next);
        if (next === stored) {
          if (always !== undefined) yield* mirrorChanges(projectId, stored, next, always);
          return stored;
        }
        yield* writeStored(next).pipe(storageFailure(SAVE_FAILED));
        yield* PubSub.publish(changed, threadId);
        if (next.snapshots !== stored.snapshots) yield* removeOldSnapshots(next);
        yield* removeOldDrafts(next).pipe(
          Effect.catch((cause) => Effect.logWarning("Old design drafts were kept.", { cause })),
        );
        yield* mirrorChanges(projectId, stored, next, always);
        return next;
      }).pipe(Effect.uninterruptible),
    );
  });

  const expectRevision = (stored: StoredDesign, revision: DesignRevision) =>
    stored.revision === revision ? Effect.void : Effect.fail(changedError());

  const saveDraft = Effect.fn("DesignSandbox.saveDraft")(function* (
    stored: StoredDesign,
    files: DesignFiles,
  ): Effect.fn.Return<StoredDesign, DesignError> {
    const current = yield* readDraft(stored);
    if (FILES.every((file) => files[file] === current[file])) return stored;
    const revision = stored.revision + 1;
    const empty = FILES.every((file) => files[file] === "");
    if (!empty) {
      yield* writeFiles(draftFolder(stored.threadId, revision), files).pipe(
        storageFailure(SAVE_FAILED),
      );
    }
    return {
      ...stored,
      revision,
      draft: empty ? 0 : revision,
      undo: [...stored.undo, stored.draft].slice(-MAX_HISTORY),
      redo: [],
    };
  });

  const checkFile = (
    file: DesignFileName,
    content: string,
    previous = "",
  ): Effect.Effect<string, DesignError> =>
    file === "index.html"
      ? prepareDesignHtml(content, previous)
      : content.length > DESIGN_FILE_MAX_CHARS
        ? Effect.fail(tooLarge())
        : Effect.succeed(content);

  const saveFile = Effect.fn("DesignSandbox.saveFile")(function* (
    stored: StoredDesign,
    file: DesignFileName,
    content: string,
  ) {
    const files = yield* readDraft(stored);
    const checked = yield* checkFile(file, content, files[file]);
    return yield* saveDraft(stored, { ...files, [file]: checked });
  });

  const applyStarter = Effect.fn("DesignSandbox.applyStarter")(function* (
    stored: StoredDesign,
    starter: DesignStarterId,
    replaceStyle = false,
  ) {
    const current = yield* readDraft(stored);
    // Over a page, or when asked to, a starter replaces everything.
    const files =
      replaceStyle || current["index.html"] !== ""
        ? yield* loadDesignStarter(starter)
        : yield* addDesignStarter(current, starter);
    return yield* saveDraft(stored, {
      ...files,
      "index.html": yield* prepareDesignHtml(files["index.html"]),
    });
  });

  const deleteSnapshot = Effect.fn("DesignSandbox.deleteSnapshot")(function* (
    stored: StoredDesign,
    snapshotId: DesignSnapshotId,
  ) {
    const { runs } = yield* projectionStore
      .getThreadRecords(stored.threadId, ["runs"])
      .pipe(storageFailure("The conversation couldn't be read. Try again."));
    const built = runs.findLast((run) => run.status === "completed" && run.design?.mode === "code");
    if (
      snapshotId === stored.referenceSnapshotId ||
      runs.some(
        (run) =>
          run.design?.mode === "code" &&
          run.design.referenceSnapshotId === snapshotId &&
          (run === built || ACTIVE_RUN_STATUSES.has(run.status)),
      )
    ) {
      return yield* fail("conflict", "This version is in use by a build and can't be deleted.");
    }
    return {
      ...stored,
      revision: stored.revision + 1,
      lastSnapshotNumber: lastSnapshotNumber(stored),
      snapshots: stored.snapshots.filter(({ id }) => id !== snapshotId),
    };
  });

  const applyEdit = Effect.fn("DesignSandbox.applyEdit")(function* (
    stored: StoredDesign,
    action: DesignEditInput["action"],
  ): Effect.fn.Return<StoredDesign, DesignError> {
    switch (action._tag) {
      case "set-text":
      case "set-link": {
        const html = (yield* readDraft(stored))["index.html"];
        const next =
          action._tag === "set-text"
            ? yield* setDesignText(html, action.designId, action.text)
            : yield* setDesignLink(html, action.designId, action.href);
        return yield* saveFile(stored, "index.html", next);
      }
      case "move":
        return yield* saveFile(
          stored,
          "index.html",
          yield* moveDesignElement((yield* readDraft(stored))["index.html"], action),
        );
      case "set-tokens": {
        const css = setDesignTokens((yield* readDraft(stored))["tokens.css"], action.tokens);
        if (css === null) {
          return yield* fail("invalid", "That value doesn't work in this design's tokens.");
        }
        return yield* saveFile(stored, "tokens.css", css);
      }
      case "start":
        return yield* applyStarter(stored, action.starter, action.replaceStyle);
      case "delete-snapshot":
      case "rename-snapshot":
      case "restore": {
        const snapshot = stored.snapshots.find(({ id }) => id === action.snapshotId);
        if (snapshot === undefined) return yield* snapshotGone();
        if (action._tag === "delete-snapshot") return yield* deleteSnapshot(stored, snapshot.id);
        if (action._tag === "rename-snapshot") {
          const name = action.name.trim();
          if (!isSnapshotName(name)) {
            return yield* fail("invalid", "Enter a version name of 1 to 80 characters.");
          }
          if (snapshot.name === name) return stored;
          return {
            ...stored,
            revision: stored.revision + 1,
            snapshots: stored.snapshots.map((entry) =>
              entry === snapshot ? { ...entry, name } : entry,
            ),
          };
        }
        return yield* saveDraft(
          stored,
          yield* readFiles(snapshotFolder(stored.threadId, action.snapshotId)),
        );
      }
      case "undo": {
        const draft = stored.undo.at(-1);
        if (draft === undefined) return yield* fail("invalid", "There is nothing to undo.");
        return {
          ...stored,
          revision: stored.revision + 1,
          draft,
          undo: stored.undo.slice(0, -1),
          redo: [...stored.redo, stored.draft],
        };
      }
      case "redo": {
        const draft = stored.redo.at(-1);
        if (draft === undefined) return yield* fail("invalid", "There is nothing to redo.");
        return {
          ...stored,
          revision: stored.revision + 1,
          draft,
          undo: [...stored.undo, stored.draft],
          redo: stored.redo.slice(0, -1),
        };
      }
      case "discard":
        return yield* saveDraft(stored, NO_FILES);
    }
  });

  /**
   * Fills a design nobody has touched from the project. Every change raises the revision for good,
   * so this happens once, and clearing or undoing it lasts. Designing goes on when it fails.
   */
  const loadProjectStyle = Effect.fn("DesignSandbox.loadProjectStyle")(
    function* (threadId: ThreadId) {
      if ((yield* readStored(threadId)).revision !== 0) return;
      // Outside the lock, so a slow disk holds up nothing else.
      const found = yield* readDesignRepoFiles(yield* workspaceRootOf(threadId));
      const style = { ...NO_FILES };
      for (const file of ["DESIGN.md", "tokens.css"] as const) {
        style[file] = yield* checkFile(file, found[file] ?? "").pipe(
          Effect.orElseSucceed(() => ""),
        );
      }
      if (style["DESIGN.md"] === "" && style["tokens.css"] === "") return;
      yield* update(threadId, (stored) =>
        stored.revision === 0 ? saveDraft(stored, style) : Effect.succeed(stored),
      );
    },
    (loading) => Effect.ignore(loading),
  );

  const state = Effect.fn("DesignSandbox.state")(function* (threadId: ThreadId) {
    yield* loadProjectStyle(threadId);
    // The draft a state names can be removed by the next change, so both are read together.
    return yield* locks.withLock(
      threadId,
      readStored(threadId).pipe(Effect.flatMap((stored) => describe(stored))),
    );
  });

  /** Once for each setup that has bound its worktree, so a design still empty takes its style. */
  const worktreeReady = (threadId: ThreadId) =>
    setupTracker.stream({ threadId }).pipe(
      Stream.map((setup) =>
        setup?.stages.some(({ id, status }) => id === "agent" && status === "done")
          ? setup.attemptId
          : null,
      ),
      Stream.changes,
      Stream.filter((attemptId) => attemptId !== null),
      Stream.map(() => threadId),
    );

  const changes = (threadId: ThreadId) =>
    Stream.unwrap(
      Effect.map(PubSub.subscribe(changed), (subscription) =>
        // Each notice reads the newest state, so a slow client never shows an older one last.
        Stream.concat(
          Stream.make(threadId),
          Stream.merge(
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((changedId) => changedId === threadId),
            ),
            worktreeReady(threadId),
          ),
        ).pipe(Stream.mapEffect(state)),
      ),
    );

  const read = Effect.fn("DesignSandbox.read")(function* ({
    threadId,
    file,
    snapshotId,
  }: DesignReadFileInput) {
    yield* requireThread(threadId);
    return yield* locks.withLock(
      threadId,
      Effect.gen(function* () {
        const stored = yield* readStored(threadId);
        if (snapshotId === undefined) {
          return { content: (yield* readDraft(stored))[file], revision: stored.revision };
        }
        if (!stored.snapshots.some((snapshot) => snapshot.id === snapshotId)) {
          return yield* snapshotGone();
        }
        const files = yield* readFiles(snapshotFolder(threadId, snapshotId));
        return { content: files[file], revision: stored.revision };
      }),
    );
  });

  const write: DesignSandbox["Service"]["write"] = Effect.fn("DesignSandbox.write")(
    function* (input) {
      return yield* update(input.threadId, (stored) =>
        Effect.gen(function* () {
          if (input.expectedRevision !== undefined) {
            yield* expectRevision(stored, input.expectedRevision);
          } else if ((yield* readDraft(stored))[input.file] !== "") {
            return yield* fail("conflict", `${input.file} already has content.`);
          }
          return yield* saveFile(stored, input.file, input.content);
        }),
      ).pipe(Effect.flatMap(describe));
    },
  );

  const replace: DesignSandbox["Service"]["replace"] = Effect.fn("DesignSandbox.replace")(
    function* (input) {
      return yield* update(input.threadId, (stored) =>
        Effect.gen(function* () {
          yield* expectRevision(stored, input.expectedRevision);
          let content = (yield* readDraft(stored))[input.file];
          for (const [index, { oldText, newText }] of input.edits.entries()) {
            const found = locateDesignText(content, oldText);
            if (found === null) {
              return yield* fail(
                "invalid",
                `The old text of edit ${index + 1} must occur exactly once in ${input.file}. Nothing was changed.`,
              );
            }
            content = content.slice(0, found.start) + newText + content.slice(found.end);
            if (content.length > DESIGN_FILE_MAX_CHARS) return yield* tooLarge();
          }
          return yield* saveFile(stored, input.file, content);
        }),
      ).pipe(Effect.flatMap(describe));
    },
  );

  const edit: DesignSandbox["Service"]["edit"] = Effect.fn("DesignSandbox.edit")(function* (input) {
    return yield* update(input.threadId, (stored) =>
      expectRevision(stored, input.expectedRevision).pipe(
        Effect.andThen(applyEdit(keepSnapshots(stored), input.action)),
      ),
    ).pipe(Effect.flatMap(describe));
  });

  /**
   * The snapshot that already holds these files. A user may save them again under another name; a
   * run's second copy of a page it or an earlier run saved would only be a duplicate.
   */
  const findSaved = Effect.fn("DesignSandbox.findSaved")(function* (
    { threadId, snapshots }: StoredDesign,
    files: DesignFiles,
    { appearance, name, runId }: DesignSnapshotRequest,
  ) {
    for (const snapshot of runId === null ? snapshots.slice(-1) : snapshots.toReversed()) {
      if (snapshot.appearance !== appearance) continue;
      if (runId === null && name !== undefined && name !== snapshot.name) continue;
      const saved = yield* readFiles(snapshotFolder(threadId, snapshot.id));
      if (FILES.every((file) => saved[file] === files[file])) return snapshot;
    }
  });

  /** A message sent into a running turn, or an answer to its question, joins that turn. */
  const userWroteSince = Effect.fn("DesignSandbox.userWroteSince")(function* (
    threadId: ThreadId,
    { createdAt }: DesignSnapshot,
  ) {
    const { messages } = yield* projectionStore
      .getThreadRecords(threadId, ["messages"], { messageRoles: ["user"] })
      .pipe(storageFailure("The conversation couldn't be read. Try again."));
    const savedAt = Date.parse(createdAt);
    return messages.some(
      (message) =>
        message.createdBy === "user" && DateTime.toEpochMillis(message.createdAt) > savedAt,
    );
  });

  const saveSnapshot: DesignSandbox["Service"]["saveSnapshot"] = Effect.fn(
    "DesignSandbox.saveSnapshot",
  )(function* (input) {
    const { runId } = input;
    let savedId: DesignSnapshotId | undefined;
    let replacedId: DesignSnapshotId | undefined;
    const stored = yield* update(
      input.threadId,
      (before) =>
        Effect.gen(function* () {
          yield* expectRevision(before, input.expectedRevision);
          const current = runId === null ? keepSnapshots(before) : before;
          const files = yield* readDraft(current);
          if (files["index.html"] === "") {
            return yield* fail("invalid", "There is no page to save yet.");
          }
          const newest = current.snapshots.at(-1);
          const open = newest?.id === current.openSnapshotId && newest?.runId === runId;
          const same = yield* findSaved(current, files, input);
          if (same !== undefined) {
            savedId = same.id;
            // The run went back to an earlier page, so its next fix is not of the newest one.
            if (runId !== null && !(open && same === newest)) return keepSnapshots(current);
            const { name } = input;
            if (name === undefined || name === same.name) return current;
            return {
              ...current,
              snapshots: current.snapshots.map((entry) =>
                entry === same ? { ...entry, name } : entry,
              ),
            };
          }
          const replaced =
            newest !== undefined &&
            open &&
            input.newVersion !== true &&
            !(yield* userWroteSince(input.threadId, newest))
              ? newest
              : undefined;
          if (replaced === undefined && current.snapshots.length >= MAX_SNAPSHOTS) {
            return yield* fail(
              "too-large",
              `This conversation has ${MAX_SNAPSHOTS} saved designs. Delete one to make room.`,
            );
          }
          const name = input.name ?? (yield* designSnapshotName(files["index.html"]));
          const id = yield* random.uuidV4();
          yield* writeFiles(snapshotFolder(input.threadId, id), files).pipe(
            storageFailure(SAVE_FAILED),
          );
          const snapshot: DesignSnapshot = {
            id,
            number: replaced?.number ?? lastSnapshotNumber(current) + 1,
            name,
            createdAt: DateTime.formatIso(yield* DateTime.now),
            createdBy: input.createdBy,
            runId,
            appearance: input.appearance,
            previewVersionId: null,
          };
          savedId = id;
          replacedId = replaced?.id;
          return {
            ...current,
            lastSnapshotNumber: snapshot.number,
            ...(runId === null ? {} : { openSnapshotId: id }),
            snapshots: [...current.snapshots.filter((entry) => entry !== replaced), snapshot],
          };
        }),
      () => savedId,
    );
    const snapshot = stored.snapshots.find(({ id }) => id === savedId)!;
    return {
      ...(yield* namedSnapshot(stored.threadId, snapshot)),
      ...(replacedId === undefined ? {} : { replacedId }),
    };
  });

  const copySnapshot: DesignSandbox["Service"]["copySnapshot"] = Effect.fn(
    "DesignSandbox.copySnapshot",
  )(function* ({ sourceThreadId, targetThreadId, snapshotId }) {
    const source = yield* requireThread(sourceThreadId);
    const target = yield* requireThread(targetThreadId);
    if (source.projectId !== target.projectId) {
      return yield* fail("unsupported", "A design can only go to a chat in the same project.");
    }
    const saved = yield* locks.withLock(
      sourceThreadId,
      Effect.gen(function* () {
        const stored = yield* readStored(sourceThreadId);
        const snapshot = stored.snapshots.find(({ id }) => id === snapshotId);
        if (snapshot === undefined) return yield* snapshotGone();
        const files = yield* readRawFiles(snapshotFolder(sourceThreadId, snapshotId));
        if (files["index.html"] === "") return yield* snapshotGone();
        return { snapshot: yield* namedSnapshot(sourceThreadId, snapshot), files };
      }),
    );
    // The copy counts as a change, after which the project's own style would never load.
    yield* loadProjectStyle(targetThreadId);
    const stored = yield* update(targetThreadId, (current) =>
      Effect.gen(function* () {
        const { name } = saved.snapshot;
        const copied = current.snapshots.find(({ id }) => id === snapshotId);
        if (copied !== undefined) {
          const { source } = copied;
          if (
            !source ||
            name === undefined ||
            name === copied.name ||
            copied.name !== source.name
          ) {
            return current;
          }
          const renamed = { ...copied, name, source: { ...source, name } };
          return {
            ...current,
            revision: current.revision + 1,
            snapshots: current.snapshots.map((entry) => (entry === copied ? renamed : entry)),
          };
        }
        if (current.snapshots.length >= MAX_SNAPSHOTS) {
          return yield* fail(
            "too-large",
            `The receiving chat has ${MAX_SNAPSHOTS} saved designs. Delete one there to make room.`,
          );
        }
        yield* writeFiles(snapshotFolder(targetThreadId, snapshotId), saved.files).pipe(
          storageFailure(SAVE_FAILED),
        );
        const number = Math.max(saved.snapshot.number, lastSnapshotNumber(current) + 1);
        return {
          ...current,
          revision: Math.max(1, current.revision),
          lastSnapshotNumber: number,
          snapshots: [
            ...current.snapshots,
            {
              ...saved.snapshot,
              number,
              runId: null,
              previewVersionId: null,
              source: {
                ...(saved.snapshot.source ?? {
                  threadId: sourceThreadId,
                  number: saved.snapshot.number,
                }),
                ...(name === undefined ? {} : { name }),
              },
            },
          ],
        };
      }),
    );
    return yield* namedSnapshot(
      targetThreadId,
      stored.snapshots.find(({ id }) => id === snapshotId)!,
    );
  });

  const setSnapshotPictures: DesignSandbox["Service"]["setSnapshotPictures"] = Effect.fn(
    "DesignSandbox.setSnapshotPictures",
  )(function* ({ threadId, snapshotId, previewVersionId }) {
    const stored = yield* update(threadId, (current) =>
      current.snapshots.some((snapshot) => snapshot.id === snapshotId)
        ? Effect.succeed({
            ...current,
            snapshots: current.snapshots.map((snapshot) =>
              snapshot.id === snapshotId ? { ...snapshot, previewVersionId } : snapshot,
            ),
          })
        : Effect.fail(snapshotGone()),
    );
    return yield* namedSnapshot(
      threadId,
      stored.snapshots.find((snapshot) => snapshot.id === snapshotId)!,
    );
  });

  const setReference: DesignSandbox["Service"]["setReference"] = Effect.fn(
    "DesignSandbox.setReference",
  )(function* ({ threadId, snapshotId }) {
    return yield* update(
      threadId,
      (stored) =>
        !stored.snapshots.some((snapshot) => snapshot.id === snapshotId)
          ? Effect.fail(snapshotGone())
          : Effect.succeed(
              stored.referenceSnapshotId === snapshotId
                ? stored
                : { ...keepSnapshots(stored), referenceSnapshotId: snapshotId },
            ),
      () => snapshotId,
    ).pipe(Effect.flatMap(describe));
  });

  const ensureKnowledgeNote: DesignSandbox["Service"]["ensureKnowledgeNote"] = Effect.fn(
    "DesignSandbox.ensureKnowledgeNote",
  )(
    function* ({ projectId, threadId, snapshotId }) {
      // The user is sending it to another chat, which takes its copy later.
      yield* update(threadId, (stored) =>
        Effect.succeed(stored.openSnapshotId === snapshotId ? keepSnapshots(stored) : stored),
      );
      const ensure = Effect.fnUntraced(function* (owner: ThreadId) {
        const thread = yield* requireThread(owner);
        const stored = yield* readStored(owner);
        const snapshot = stored.snapshots.find(({ id }) => id === snapshotId);
        if (snapshot === undefined || thread.projectId !== projectId) return null;
        return snapshot.source ?? (yield* mirrorSnapshot(projectId, stored, snapshot));
      });
      const found = yield* locks.withLock(threadId, ensure(threadId));
      if (found === null || typeof found === "string") return found;
      const original = yield* locks.withLock(found.threadId, ensure(found.threadId));
      return typeof original === "string" ? original : null;
    },
    Effect.catch((cause) =>
      Effect.logWarning("A design's Knowledge note is unavailable.", { cause }).pipe(
        Effect.as(null),
      ),
    ),
  );

  const requestOpen: DesignSandbox["Service"]["requestOpen"] = Effect.fn(
    "DesignSandbox.requestOpen",
  )(function* ({ threadId, starter, style, replaceStyle = false }) {
    yield* loadProjectStyle(threadId);
    return yield* update(threadId, (stored) =>
      Effect.gen(function* () {
        if (starter !== undefined && (yield* readDraft(stored))["index.html"] !== "") {
          return yield* fail(
            "invalid",
            "This design already has a page, and a starter would replace it. Open it without one.",
          );
        }
        const started =
          starter !== undefined
            ? yield* applyStarter(stored, starter, replaceStyle)
            : style !== undefined
              ? yield* saveDraft(
                  stored,
                  yield* addDesignStyle(yield* readDraft(stored), style, replaceStyle),
                )
              : stored;
        return { ...started, openRequestId: yield* random.uuidV4() };
      }),
    ).pipe(Effect.flatMap(describe));
  });

  const saveToRepo: DesignSandbox["Service"]["saveToRepo"] = Effect.fn("DesignSandbox.saveToRepo")(
    function* (input) {
      const workspaceRoot = yield* workspaceRootOf(input.threadId);
      const files = yield* locks.withLock(
        input.threadId,
        Effect.gen(function* () {
          const stored = yield* readStored(input.threadId);
          yield* expectRevision(stored, input.revision);
          return yield* readDraft(stored);
        }),
      );
      const wanted = [...new Set(input.files)];
      const missing = wanted.find((file) => files[file] === "");
      if (missing !== undefined) {
        return yield* fail("invalid", `This design has no ${missing} yet.`);
      }
      const result = yield* writeDesignRepoFiles({
        workspaceRoot,
        files: wanted.map((file) => ({ file, content: files[file] })),
        overwrite: input.overwrite,
        temporaryId: yield* random.uuidV4(),
      });
      // The files are in the project either way; unrecorded, they only cause a needless warning.
      yield* update(input.threadId, (stored) =>
        Effect.succeed({
          ...stored,
          savedToRepo: {
            ...stored.savedToRepo,
            ...Object.fromEntries(result.written.map((file) => [file, sha256(files[file])])),
          },
        }),
      ).pipe(Effect.ignore);
      return result;
    },
  );

  const isSavedCopy: DesignSandbox["Service"]["isSavedCopy"] = Effect.fn(
    "DesignSandbox.isSavedCopy",
  )(
    function* ({ threadId, cwd, path: changedPath }) {
      const file = path.basename(changedPath);
      const target = path.join(cwd, file);
      const { savedToRepo } = yield* readStored(threadId);
      const saved = savedToRepo?.[file];
      if (saved === undefined) return false;
      // `cwd` can be a folder inside the repository, which may hold another file of this name.
      const depth = changedPath.split("/").length - 1;
      const repository = path.join(cwd, ...Array.from({ length: depth }, () => ".."));
      return (
        path.join(repository, changedPath) === target &&
        (yield* fileSystem.exists(path.join(repository, ".git"))) &&
        sha256(yield* fileSystem.readFileString(target)) === saved
      );
    },
    Effect.orElseSucceed(() => false),
  );

  const remove = Effect.fn("DesignSandbox.remove")(function* (threadId: ThreadId) {
    yield* locks.withLock(
      threadId,
      Effect.gen(function* () {
        yield* fileSystem.remove(folderOf(threadId), { recursive: true, force: true });
        yield* mirror.pruneElsewhere(threadId, null);
      }),
    );
    yield* PubSub.publish(changed, threadId);
  }, storageFailure("The design couldn't be removed. Try again."));

  const refreshProject = Effect.fn("DesignSandbox.refreshProject")(function* (threadId: ThreadId) {
    yield* locks.withLock(
      threadId,
      Effect.gen(function* () {
        if (!(yield* fileSystem.exists(path.join(folderOf(threadId), STATE_FILE)))) return;
        const { projectId } = yield* requireThread(threadId);
        yield* mirror.pruneElsewhere(threadId, projectId);
        const design = yield* readStored(threadId);
        yield* removeOldSnapshots(design);
        const own = ownSnapshots(design);
        for (const snapshot of own) {
          yield* mirrorSnapshot(projectId, design, snapshot, true);
        }
        yield* mirror.prune(projectId, threadId, new Set(own.map(({ id }) => id)));
      }),
    );
  }, storageFailure(READ_FAILED));

  const sweep = Effect.gen(function* () {
    for (const folder of yield* listFolder(storeRoot)) {
      if (!THREAD_FOLDER_PATTERN.test(folder)) continue;
      const stored = yield* fileSystem
        .readFileString(path.join(storeRoot, folder, STATE_FILE))
        .pipe(Effect.flatMap(decodeStoredDesign), Effect.option);
      if (Option.isNone(stored) || folderName(stored.value.threadId) !== folder) continue;
      const { threadId } = stored.value;
      // An unknown conversation keeps its files; a restored database may bring it back.
      const thread = yield* projectionStore.findThread(threadId);
      if (thread !== null && thread.deletedAt !== null) yield* remove(threadId);
      else if (thread !== null) yield* refreshProject(threadId);
    }
  }).pipe(Effect.withSpan("DesignSandbox.sweep"), storageFailure(READ_FAILED));

  return DesignSandbox.of({
    state,
    snapshotIndex,
    changes,
    inspect,
    read,
    write,
    replace,
    edit,
    saveSnapshot,
    copySnapshot,
    setSnapshotPictures,
    setReference,
    ensureKnowledgeNote,
    saveToRepo,
    isSavedCopy,
    requestOpen,
    remove,
    refreshProject,
    sweep,
  });
});

export const layer = Layer.effect(DesignSandbox, make).pipe(
  Layer.provide(
    Layer.mergeAll(ProjectionStore.layer, WorktreeSetupTracker.layer, VcsProcess.layer),
  ),
);
