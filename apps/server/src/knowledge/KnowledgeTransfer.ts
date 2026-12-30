// oxlint-disable effecttsgo/node-builtin-import -- Validate native directory identities and stream entries without following junctions.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as PlatformPath from "@effect/platform-node/NodePath";
import { KNOWLEDGE_INTERNAL_ROOT_ID, KnowledgeError, type KnowledgeRoot } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as Scope from "./KnowledgeScope.ts";
import { isSystemNote, makeWriter } from "./KnowledgeWrite.ts";

const invalid = () => new KnowledgeError({ message: "The vault folder is unavailable or unsafe." });

async function directory(path: string) {
  const stat = await NodeFSP.lstat(path, { bigint: true });
  if (!stat.isDirectory() || (await NodeFSP.realpath(path)) !== path) throw invalid();
  return String(stat.dev) + ":" + String(stat.ino);
}

async function ancestors(path: string) {
  if (
    !NodePath.isAbsolute(path) ||
    NodePath.resolve(path) !== path ||
    path === NodePath.parse(path).root
  )
    throw invalid();
  const ids: string[] = [];
  let current = NodePath.parse(path).root;
  for (const segment of path.slice(current.length).split(NodePath.sep)) {
    current = NodePath.join(current, segment);
    ids.push(await directory(current));
  }
  return ids;
}

async function scan(root: KnowledgeRoot, destination: string | undefined, signal: AbortSignal) {
  const [mapping] = await Scope.mappingsFor({
    roots: [root],
    project: {
      mappings: [{ rootId: root.id, folder: ".", writable: false }],
      pins: [],
      budget: 600,
      policy: "strict",
    },
    key: "",
  });
  if (!mapping) throw invalid();
  let destinationId = "";
  if (destination !== undefined) {
    const parents = await ancestors(destination);
    destinationId = parents.at(-1)!;
    if (
      parents.includes(mapping.identity) ||
      (await ancestors(mapping.path)).includes(destinationId)
    )
      throw invalid();
  }

  const folders: string[] = [];
  const notes: { name: string; content: string }[] = [];
  const pending = ["."];
  let skipped = 0;
  let truncated = false;
  let entries = 0;
  let bytes = 0;
  scanFolders: for (const folder of pending) {
    const path = NodePath.join(mapping.path, folder);
    try {
      const identity = await directory(path);
      if (identity === destinationId || (folder === "." && identity !== mapping.identity))
        throw invalid();
      const stream = await NodeFSP.opendir(path);
      folders.push(folder);
      for await (const entry of stream) {
        if (signal.aborted || ++entries > 12_000) {
          truncated = true;
          break scanFolders;
        }
        const name = folder === "." ? entry.name : folder + "/" + entry.name;
        if (!Scope.validSegment(entry.name) || mapping.prefix.length + name.length > 2048) {
          skipped++;
          continue;
        }
        if (entry.isDirectory()) {
          if (pending.length < 128) pending.push(name);
          else truncated = true;
          continue;
        }
        if (!entry.isFile() || !/\.md$/i.test(name)) {
          skipped++;
          continue;
        }
        if (notes.length >= 1500) {
          truncated = true;
          break scanFolders;
        }
        const note = await Scope.readFile(NodePath.join(path, entry.name)).catch(() => undefined);
        if (!note) {
          skipped++;
          continue;
        }
        bytes += Buffer.byteLength(note.content);
        if (bytes > 8_000_000) {
          truncated = true;
          break scanFolders;
        }
        notes.push({ name, content: destination === undefined ? "" : note.content });
      }
    } catch {
      if (folder === ".") throw invalid();
      skipped++;
    }
  }
  return { folders, notes, skipped, truncated, destinationId };
}

export const browseVault = Effect.fn("KnowledgeTransfer.browseVault")(function* (
  root: KnowledgeRoot,
) {
  const { folders, notes, truncated } = yield* Effect.tryPromise({
    try: (signal) => scan(root, undefined, signal),
    catch: invalid,
  });
  return {
    folders: [".", ...folders.slice(1).sort()],
    notes: notes.map((note) => note.name).sort(),
    truncated,
  };
});

export async function prepareTarget(
  destination: string,
  identity: string | undefined,
  name: string,
) {
  const current = await directory(destination);
  if (identity !== undefined && current !== identity) throw invalid();
  const parts = name.split("/");
  const file = parts.pop()!;
  let parent = destination;
  for (const segment of parts) {
    parent = NodePath.join(parent, segment);
    await NodeFSP.mkdir(parent, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    await directory(parent);
  }
  return NodePath.join(parent, file);
}

export const importVault = Effect.fn("KnowledgeTransfer.importVault")(function* (
  source: string,
  destination: string,
  roleNotes?: Scope.RoleNotes,
) {
  const root = { id: "import", name: "Import", path: source };
  const { notes, skipped, truncated, destinationId } = yield* Effect.tryPromise({
    try: (signal) => scan(root, destination, signal),
    catch: invalid,
  });
  const writer = yield* makeWriter.pipe(
    Effect.provide([PlatformPath.layer, NodeCrypto.layerSecureRandom]),
  );
  let imported = 0;
  for (const { name, content } of notes) {
    const noteId = KNOWLEDGE_INTERNAL_ROOT_ID + "/" + name;
    if (isSystemNote(noteId, roleNotes?.has(noteId) === true)) continue;
    if (roleNotes?.memoryOf(noteId) !== undefined) continue;
    const result = yield* Effect.gen(function* () {
      const target = yield* Effect.tryPromise({
        try: () => prepareTarget(destination, destinationId, name),
        catch: invalid,
      });
      const staged = yield* writer.stage(target, content);
      yield* writer.publish(target, null, staged);
    }).pipe(Effect.scoped, Effect.result);
    if (result._tag === "Success") imported++;
  }
  return { imported, skipped: skipped + notes.length - imported, truncated };
});
