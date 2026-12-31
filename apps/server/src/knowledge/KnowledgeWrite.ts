// oxlint-disable-next-line effecttsgo/node-builtin-import -- Use nanosecond timestamps and inode checks around native link, rename and unlink.
import * as NodeFSP from "node:fs/promises";
import { isKnowledgeDesignNoteId, KnowledgeError, ROLE_MEMORY_LIMIT } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  hash,
  inInternalFolder,
  KNOWLEDGE_MAX_NOTE_BYTES,
  readFile,
  type Target,
} from "./KnowledgeScope.ts";

const stale = () =>
  new KnowledgeError({ message: "The note changed. Read it again before writing." });
const invalid = () => new KnowledgeError({ message: "This note cannot be written." });

export function captureFilename(title: string) {
  const stem = title
    .trim()
    .replace(/\.md$/i, "")
    .replace(/[\p{Cc}<>:"/\\|?*~]+/gu, "-")
    .replace(/^[. ]+|[. ]+$/g, "");
  return stem ? stem + ".md" : "";
}

export const ROLE_MEMORY_TOO_LONG = `A role's memory holds at most ${ROLE_MEMORY_LIMIT} characters. Shorten it and save again.`;
/** Counts the exact text that is saved, line endings included, like every other memory check. */
export const fitsRoleMemory = (content: string) => content.length <= ROLE_MEMORY_LIMIT;

export const SWARM_FOLDER = "swarm";

/** Swarm specs, saved designs and role guidance have their own writers. Note edits and imports skip them. */
export function isSystemNote(noteId: string, roleGuidance: boolean) {
  return roleGuidance || inInternalFolder(noteId, SWARM_FOLDER) || isKnowledgeDesignNoteId(noteId);
}

export function writable(target: Target, capture: boolean) {
  if (isSystemNote(target.noteId, target.roleGuidance === true)) return false;
  if (target.roleMemory !== undefined) return !capture;
  const parts = target.path.toLowerCase().split(/[/\\]/);
  const wiki = parts.indexOf("wiki");
  return (
    wiki === -1 ||
    (capture &&
      wiki === parts.length - 4 &&
      parts[wiki + 1] === "raw" &&
      parts[wiki + 2] === "_inbox")
  );
}

function frontmatter(content: string) {
  if (!/^---[ \t]*(?:\r?\n|$)/.test(content)) return "";
  return /^---[ \t]*\r?\n(?:[^\n]*\n)*?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(content)?.[0];
}

const withinSize = (content: string) =>
  Buffer.byteLength(content) <= KNOWLEDGE_MAX_NOTE_BYTES ? content : undefined;

export function prepareNote(before: string | null, proposed: string, mayDropLinks = false) {
  if (!proposed.trim() || proposed.includes("\0") || !proposed.isWellFormed()) return undefined;
  let after = proposed;
  if (before !== null) {
    const original = before.replace(/^\uFEFF/, "");
    const input = proposed.replace(/^\uFEFF/, "");
    const header = frontmatter(original);
    const supplied = frontmatter(input);
    if (header === undefined || supplied === undefined) return undefined;
    const eol = before.match(/\r?\n/)?.[0] ?? "\n";
    const normalize = (text: string) => text.replace(/\r\n?|\n/g, eol);
    if (header && supplied && header.trimEnd() !== normalize(supplied).trimEnd()) return undefined;
    const body = normalize(header ? input.slice(supplied.length) : input);
    after =
      (before.startsWith("\uFEFF") ? "\uFEFF" : "") +
      header +
      (header && !header.endsWith("\n") ? eol : "") +
      body;
    if (after === before) return undefined;
    if (mayDropLinks) return withinSize(after);
    const links = /\[\[[^[\]\r\n]+\]\]/g;
    const remaining = new Map<string, number>();
    for (const link of after.match(links) ?? [])
      remaining.set(link, (remaining.get(link) ?? 0) + 1);
    for (const link of before.match(links) ?? []) {
      const count = remaining.get(link);
      if (!count) return undefined;
      remaining.set(link, count - 1);
    }
  }
  return withinSize(after);
}

async function identify(path: string, links = 1n) {
  if ((await NodeFSP.realpath(path)) !== path) throw invalid();
  const stat = await NodeFSP.lstat(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== links) throw invalid();
  return {
    identity: String(stat.dev) + ":" + String(stat.ino),
    mode: Number(stat.mode & 0o777n),
    version: hash([stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.size].join(":")),
  };
}

export const inspectNote = Effect.fn("KnowledgeWrite.inspectNote")(function* (path: string) {
  return yield* Effect.tryPromise({
    try: async () => {
      const { mode, version } = await identify(path);
      const { content } = await readFile(path);
      if ((await identify(path)).version !== version) throw stale();
      return { mode, version, content };
    },
    catch: stale,
  });
});

export const makeWriter = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;

  const stage = Effect.fn("KnowledgeWrite.stage")(function* (
    target: string,
    content: string,
    mode = 0o600,
  ) {
    const name = ".cq-" + (yield* random.uuidV4()) + ".tmp";
    const temporary = path.join(path.dirname(target), name);
    let identity: string | undefined;
    const removeTemporary = async () => {
      if (!identity || (await NodeFSP.realpath(temporary)) !== temporary) return;
      const stat = await NodeFSP.lstat(temporary, { bigint: true });
      if (String(stat.dev) + ":" + String(stat.ino) === identity) await NodeFSP.unlink(temporary);
    };
    const handle = yield* Effect.acquireRelease(
      Effect.tryPromise({ try: () => NodeFSP.open(temporary, "wx", mode), catch: invalid }),
      (file) =>
        Effect.promise(async () => {
          await file.close().catch(() => undefined);
          await removeTemporary().catch(() => undefined);
        }),
    );
    return yield* Effect.tryPromise({
      try: async () => {
        const opened = await handle.stat({ bigint: true });
        identity = String(opened.dev) + ":" + String(opened.ino);
        if ((await identify(temporary)).identity !== identity) throw invalid();
        await handle.writeFile(content);
        await handle.sync();
        await handle.close();
        const closed = await identify(temporary);
        if (closed.identity !== identity) throw invalid();
        return { name, temporary, version: closed.version, removeTemporary };
      },
      catch: invalid,
    });
  });

  const publish = Effect.fn("KnowledgeWrite.publish")(function* (
    target: string,
    expected: string | null,
    staged: { temporary: string; version: string; removeTemporary: () => Promise<void> } | null,
  ) {
    return yield* Effect.tryPromise({
      try: async () => {
        if (staged && (await identify(staged.temporary)).version !== staged.version) throw stale();
        if (expected === null) {
          if (!staged) throw invalid();
          // A link publishes the complete file and cannot replace a racing capture.
          await NodeFSP.link(staged.temporary, target);
          return staged.removeTemporary().then(
            () => true,
            () => false,
          );
        }
        if ((await identify(target)).version !== expected) throw stale();
        if (staged) await NodeFSP.rename(staged.temporary, target);
        else await NodeFSP.unlink(target);
        return true;
      },
      catch: stale,
    });
  });

  const recover = Effect.fn("KnowledgeWrite.recover")(function* (
    target: string,
    name: string,
    version: string,
  ) {
    yield* Effect.tryPromise({
      try: async () => {
        if (!/^\.cq-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.tmp$/.test(name)) throw invalid();
        const temporary = path.join(path.dirname(target), name);
        const published = await identify(target, 2n);
        const staged = await identify(temporary, 2n);
        if (
          published.version !== version ||
          staged.version !== version ||
          staged.identity !== published.identity
        )
          throw stale();
        await NodeFSP.unlink(temporary);
      },
      catch: stale,
    });
  });

  return { stage, publish, recover };
});
