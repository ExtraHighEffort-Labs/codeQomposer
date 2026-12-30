import {
  KnowledgeError,
  KnowledgeReceiptInfo,
  KnowledgeTurnReceipt,
  knowledgeRoleMemoryNoteId,
  knowledgeRoleNoteId,
  type KnowledgeCitationRecord,
  type RunId,
  type KnowledgeReceipt,
  type KnowledgeReceiptInput,
} from "@t3tools/contracts";
import { diffLines } from "diff";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as Config from "../config.ts";
import { hash, type ReceiptScopes } from "./KnowledgeScope.ts";
import { makeWriter } from "./KnowledgeWrite.ts";

const Body = Schema.Struct({ before: Schema.NullOr(Schema.String), after: Schema.String });
const Entry = Schema.Struct({
  info: KnowledgeReceiptInfo,
  scopeKey: Schema.String,
  version: Schema.NullOr(Schema.String),
  capture: Schema.Boolean,
  bodyHash: Schema.String,
  transition: Schema.optionalKey(
    Schema.Struct({
      status: Schema.Literals(["applied", "undone"]),
      version: Schema.NullOr(Schema.String),
      temporary: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type Entry = typeof Entry.Type;
type Thread = Pick<KnowledgeReceiptInput, "projectId" | "threadId">;
const HistoryJson = Schema.fromJsonString(Schema.Array(Entry));
const BodyJson = Schema.fromJsonString(Body);
const TurnJson = Schema.fromJsonString(
  Schema.Struct({ receipt: KnowledgeTurnReceipt, scopes: Schema.Array(Schema.String) }),
);
const decodeTurn = Schema.decodeUnknownEffect(TurnJson);
const encodeTurn = Schema.encodeEffect(TurnJson);

// A turn's own standing guidance and memory are scoped to its project role, independent of vault mappings.
function citationScope(
  visible: ReceiptScopes,
  roleId: string | undefined,
  { noteId, via }: KnowledgeCitationRecord,
) {
  if (
    via === "pinned" &&
    roleId &&
    ((noteId === knowledgeRoleNoteId(roleId) && visible.roleNotes.has(noteId)) ||
      (noteId === knowledgeRoleMemoryNoteId(roleId) && visible.roleNotes.memoryOf(noteId)))
  ) {
    return "role:" + roleId;
  }
  return visible.indexed.get(noteId);
}

const decodeHistory = Schema.decodeUnknownEffect(HistoryJson);
const decodeBody = Schema.decodeUnknownEffect(BodyJson);
const encodeHistory = Schema.encodeEffect(HistoryJson);
const encodeBody = Schema.encodeEffect(BodyJson);
const unavailable = () => new KnowledgeError({ message: "Knowledge receipt unavailable." });

function lineCounts({ before, after }: typeof Body.Type) {
  const changes = diffLines(before ?? "", after, { maxEditLength: 1000 });
  const count = (text: string) =>
    text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
  if (!changes) return { additions: count(after), deletions: count(before ?? "") };
  let additions = 0;
  let deletions = 0;
  for (const change of changes) {
    if (change.added) additions += change.count;
    if (change.removed) deletions += change.count;
  }
  return { additions, deletions };
}

export const makeReceipts = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* Config.ServerConfig;
  const writer = yield* makeWriter;
  const storageDirectory = Effect.fn("KnowledgeReceipts.storageDirectory")(function* (
    key: string,
    create: boolean,
  ) {
    let parent = yield* fs.realPath(stateDir);
    for (const name of ["knowledge-receipts", key]) {
      parent = path.join(parent, name);
      if (create) yield* fs.makeDirectory(parent, { recursive: true, mode: 0o700 });
      if (
        (yield* fs.lstat(parent)).type !== "Directory" ||
        (yield* fs.realPath(parent)) !== parent
      ) {
        return yield* unavailable();
      }
    }
    return parent;
  });

  const directory = (thread: Thread, create: boolean) =>
    storageDirectory(hash(hash(thread.projectId) + hash(thread.threadId)), create);

  const read = Effect.fn("KnowledgeReceipts.read")(function* (file: string) {
    const stat = yield* fs.lstat(file);
    if (stat.type !== "File" || Option.getOrUndefined(stat.nlink) !== 1n)
      return yield* unavailable();
    return yield* fs.readFileString(file);
  });

  // Only opaque file versions cross thread boundaries. Each lookup is scoped to one
  // project, mapping and note, without reading another thread's history or bodies.
  const versionFile = Effect.fn("KnowledgeReceipts.versionFile")(function* (
    { info, scopeKey }: Entry,
    kind: "before" | "restored",
    version: string,
    create: boolean,
  ) {
    const dir = yield* storageDirectory("versions-" + hash(info.projectId), create);
    return path.join(dir, hash(hash(scopeKey) + hash(info.noteId) + kind + version));
  });

  const lookupVersion = Effect.fn("KnowledgeReceipts.lookupVersion")(
    function* (entry: Entry, kind: "before" | "restored", version: string) {
      const value = yield* read(yield* versionFile(entry, kind, version, false));
      if (!/^[a-f0-9]{64}$/.test(value)) return yield* unavailable();
      return value;
    },
    Effect.catchIf(
      (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
    Effect.mapError(unavailable),
  );

  // Record the exact staged identity before publication so a restart cannot lose the
  // link. A staged file that never reaches the note cannot match its live version.
  const linkVersion = Effect.fn("KnowledgeReceipts.linkVersion")(
    function* (entry: Entry, version: string, undo: boolean) {
      if (entry.capture || !entry.version) return;
      const previous = undo
        ? yield* lookupVersion(entry, "before", entry.version)
        : ((yield* lookupVersion(entry, "restored", entry.version)) ?? entry.version);
      if (!previous) return;
      const file = yield* versionFile(entry, undo ? "restored" : "before", version, true);
      const staged = yield* writer.stage(file, previous);
      yield* writer.publish(file, null, staged);
    },
    Effect.scoped,
    Effect.mapError(unavailable),
  );

  const history = Effect.fn("KnowledgeReceipts.history")(
    function* (thread: Thread) {
      const dir = yield* directory(thread, false);
      const records = yield* decodeHistory(yield* read(path.join(dir, "history.json")));
      return records.filter(
        ({ info }) => info.projectId === thread.projectId && info.threadId === thread.threadId,
      );
    },
    Effect.catchIf(
      (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
      () => Effect.succeed<readonly Entry[]>([]),
    ),
    Effect.mapError(unavailable),
  );

  // Immutable bodies stay out of the manifest read on every subscription update.
  const store = Effect.fn("KnowledgeReceipts.store")(
    function* (receipt: KnowledgeReceipt) {
      const { before, after, ...info } = receipt;
      const text = yield* encodeBody({ before, after });
      const bodyHash = hash(text);
      const file = path.join(yield* directory(info, true), hash(info.id) + ".json");
      const staged = yield* writer.stage(file, text);
      yield* writer.publish(file, null, staged);
      return { info: { ...info, ...lineCounts(receipt) }, bodyHash, capture: before === null };
    },
    Effect.scoped,
    Effect.mapError(unavailable),
  );

  const load = Effect.fn("KnowledgeReceipts.load")(function* ({ info, bodyHash }: Entry) {
    const file = path.join(yield* directory(info, false), hash(info.id) + ".json");
    const text = yield* read(file);
    if (hash(text) !== bodyHash) return yield* unavailable();
    const { additions: _added, deletions: _deleted, ...receipt } = info;
    return { ...receipt, ...(yield* decodeBody(text)) };
  }, Effect.mapError(unavailable));

  const save = Effect.fn("KnowledgeReceipts.save")(
    function* (thread: Thread, records: readonly Entry[]) {
      const file = path.join(yield* directory(thread, true), "history.json");
      const staged = yield* writer.stage(file, yield* encodeHistory(records));
      yield* fs.rename(staged.temporary, file);
    },
    Effect.scoped,
    Effect.mapError(unavailable),
  );

  const turnFile = (dir: string, runId: RunId) => path.join(dir, "turn-" + hash(runId) + ".json");

  const readTurn = Effect.fn("KnowledgeReceipts.readTurn")(
    function* (dir: string, runId: RunId, visible: ReceiptScopes) {
      const { receipt, scopes } = yield* decodeTurn(yield* read(turnFile(dir, runId)));
      if (receipt.runId !== runId) return yield* unavailable();
      return {
        ...receipt,
        notes: receipt.notes.filter(
          (note, i) =>
            scopes[i] !== undefined &&
            (scopes[i] === visible.indexed.get(note.noteId) ||
              scopes[i] === citationScope(visible, receipt.roleId, note)),
        ),
      };
    },
    Effect.catchIf(
      (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
    Effect.mapError(unavailable),
  );

  const turns = Effect.fn("KnowledgeReceipts.turns")(
    function* (thread: Thread, ids: readonly RunId[], visible: ReceiptScopes) {
      const dir = yield* directory(thread, false);
      const rows = yield* Effect.forEach(
        new Set(ids),
        (id) => readTurn(dir, id, visible).pipe(Effect.orElseSucceed(() => undefined)),
        { concurrency: 4 },
      );
      return rows.filter((row) => row !== undefined);
    },
    Effect.orElseSucceed(() => []),
  );

  // A synchronous tool read may finish before the adapter acknowledges the initial context.
  const saveTurn = Effect.fn("KnowledgeReceipts.saveTurn")(
    function* (thread: Thread, update: KnowledgeTurnReceipt, visible: ReceiptScopes) {
      const dir = yield* directory(thread, true);
      const prior = yield* readTurn(dir, update.runId, visible);
      const roleId = update.roleId ?? prior?.roleId;
      const notes = new Map<string, KnowledgeCitationRecord>();
      for (const note of [...(prior?.notes ?? []), ...update.notes]) {
        if (citationScope(visible, roleId, note) !== undefined)
          notes.set(note.via + ":" + note.noteId, note);
      }
      const receipt = {
        ...prior,
        ...update,
        mapTokens: (prior?.mapTokens ?? 0) + update.mapTokens,
        deliveredTokens: (prior?.deliveredTokens ?? 0) + update.deliveredTokens,
        notes: [...notes.values()].toSorted(
          (a, b) => Number(a.via === "tool") - Number(b.via === "tool"),
        ),
      };
      const file = turnFile(dir, receipt.runId);
      const text = yield* encodeTurn({
        receipt,
        scopes: receipt.notes.map((note) => citationScope(visible, roleId, note)!),
      });
      const staged = yield* writer.stage(file, text);
      yield* fs.rename(staged.temporary, file);
    },
    Effect.scoped,
    Effect.mapError(unavailable),
  );

  const discardOrphan = Effect.fn("KnowledgeReceipts.discardOrphan")(
    function* (entry: Entry) {
      const { info } = entry;
      const saved = yield* history(info);
      if (saved.some((item) => item.info.id === info.id)) return;
      const file = path.join(yield* directory(info, false), hash(info.id) + ".json");
      if (hash(yield* read(file)) === entry.bodyHash) yield* fs.remove(file);
    },
    Effect.ignore({ log: false }),
  );

  return { history, load, save, store, discardOrphan, lookupVersion, linkVersion, turns, saveTurn };
});
