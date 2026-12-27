// oxlint-disable effecttsgo/node-builtin-import -- these checks need lstat and exclusive creation, which never follow a link.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  DESIGN_FILE_MAX_CHARS,
  type DesignSaveToRepoInput,
  type DesignSaveToRepoResult,
  DesignError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

type RepoFile = DesignSaveToRepoInput["files"][number];

const isCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException).code === code;
const isDesignError = Schema.is(DesignError);

/** Null when nothing has the name. A link or junction is refused, wherever it points. */
const existingFile = async (target: string, file: RepoFile) => {
  const entry = await NodeFSP.lstat(target).catch((error: unknown) => {
    if (isCode(error, "ENOENT")) return null;
    throw error;
  });
  if (entry !== null && !entry.isFile()) {
    throw new DesignError({
      reason: "invalid",
      detail: `${file} in the project is a link or a folder, so it wasn't changed.`,
    });
  }
  return entry;
};

const writeSynced = async (path: string, content: string, mode?: number) => {
  const handle = await NodeFSP.open(path, "wx", mode);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } catch (error) {
    await handle.close();
    await NodeFSP.rm(path, { force: true });
    throw error;
  }
  await handle.close();
};

/** Null for a file that is missing, a link, too long to be a design file, or not text. */
const readRepoFile = async (target: string) => {
  const entry = await NodeFSP.lstat(target, { bigint: true });
  if (!entry.isFile()) return null;
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFS.constants;
  // Windows has neither flag, so the opened file must also be the one just checked.
  const handle = await NodeFSP.open(target, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino) return null;
    // A UTF-16 unit takes at most three bytes in UTF-8.
    if (opened.size > BigInt(DESIGN_FILE_MAX_CHARS * 3)) return null;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile());
    return text.trim() === "" || text.includes("\0") ? null : text;
  } finally {
    await handle.close();
  }
};

/** The style files at the top of a project folder. One that can't be used is left out. */
export const readDesignRepoFiles = Effect.fn("designRepoFiles.read")(function* (
  workspaceRoot: string,
): Effect.fn.Return<Partial<Record<RepoFile, string>>> {
  const files: Partial<Record<RepoFile, string>> = {};
  for (const file of ["DESIGN.md", "tokens.css"] as const) {
    const content = yield* Effect.tryPromise({
      try: async () => readRepoFile(NodePath.join(await NodeFSP.realpath(workspaceRoot), file)),
      catch: (cause) =>
        new DesignError({
          reason: "storage",
          detail: `${file} couldn't be read: ${String(cause)}`,
        }),
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.tapError((cause) => Effect.logDebug("No project style was read.", { file, cause })),
      Effect.orElseSucceed(() => null),
    );
    if (content !== null) files[file] = content;
  }
  return files;
});

/** Writes files at the top of a project folder. Refuses before anything is written. */
export const writeDesignRepoFiles = Effect.fn("designRepoFiles.write")(function* (input: {
  readonly workspaceRoot: string;
  readonly files: ReadonlyArray<{ readonly file: RepoFile; readonly content: string }>;
  readonly overwrite: boolean;
  readonly temporaryId: string;
}): Effect.fn.Return<DesignSaveToRepoResult, DesignError> {
  return yield* Effect.tryPromise({
    try: async () => {
      const root = await NodeFSP.realpath(input.workspaceRoot);
      const written: Array<RepoFile> = [];
      const conflicts: Array<RepoFile> = [];
      const pending: Array<{ file: RepoFile; content: string; target: string }> = [];
      for (const { file, content } of input.files) {
        const target = NodePath.join(root, file);
        const existing = await existingFile(target, file);
        if (existing === null) pending.push({ file, content, target });
        else if ((await NodeFSP.readFile(target, "utf8")) === content) written.push(file);
        else if (input.overwrite) pending.push({ file, content, target });
        else conflicts.push(file);
      }
      for (const { file, content, target } of pending) {
        if (input.overwrite) {
          const existing = await existingFile(target, file);
          const temporary = NodePath.join(root, `.${file}.${input.temporaryId}.tmp`);
          await writeSynced(temporary, content, existing?.mode);
          // The rename replaces the name itself, so a link swapped in here is not followed.
          await NodeFSP.rename(temporary, target).catch(async (error: unknown) => {
            await NodeFSP.rm(temporary, { force: true });
            throw error;
          });
          written.push(file);
          continue;
        }
        const created = await writeSynced(target, content).then(
          () => true,
          (error: unknown) => {
            if (isCode(error, "EEXIST")) return false;
            throw error;
          },
        );
        (created ? written : conflicts).push(file);
      }
      return { written, conflicts };
    },
    catch: (cause) =>
      isDesignError(cause)
        ? cause
        : new DesignError({
            reason: "storage",
            detail: "The files couldn't be saved to the project. Try again.",
          }),
  }).pipe(Effect.uninterruptible);
});
