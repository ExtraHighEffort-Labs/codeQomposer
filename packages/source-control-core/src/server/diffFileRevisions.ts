import { cutLineNote } from "@t3tools/shared/diffCutLines";
import {
  parseGitDiffHeaderPaths,
  parseGitPatchSidePath,
  unquoteGitPatchPath,
} from "@t3tools/shared/gitPatchPath";

const ENTRY = "diff --git ";

interface Entry {
  oldPath: string | null;
  newPath: string | null;
  deleted: boolean;
  revision: string | null;
  /** After the first hunk, content can resemble file headers. */
  inBody: boolean;
}

function headRevision(rest: string): string | null {
  const gap = rest.indexOf("..");
  if (gap === -1) return null;
  const after = rest.slice(gap + 2);
  const end = after.indexOf(" ");
  const head = end === -1 ? after : after.slice(0, end);
  return head.length === 0 ? null : head;
}

function parseEntries(patch: string): ReadonlyArray<Omit<Entry, "inBody">> {
  const entries: Array<Omit<Entry, "inBody">> = [];
  let entry: Entry | null = null;

  const close = () => {
    if (entry === null) return;
    const { inBody: _inBody, ...closed } = entry;
    entries.push(closed);
    entry = null;
  };

  for (const line of patch.split("\n")) {
    if (line.startsWith(ENTRY)) {
      close();
      const [oldPath, newPath] = parseGitDiffHeaderPaths(line.slice(ENTRY.length));
      entry = { oldPath, newPath, deleted: false, revision: null, inBody: false };
      continue;
    }
    if (entry === null || entry.inBody) continue;
    if (line.startsWith("@@")) {
      entry.inBody = true;
    } else if (line.startsWith("index ")) {
      entry.revision = headRevision(line.slice("index ".length));
    } else if (line.startsWith("deleted file mode")) {
      entry.deleted = true;
    } else if (line.startsWith("copy from ")) {
      entry.oldPath = unquoteGitPatchPath(line.slice("copy from ".length));
    } else if (line.startsWith("copy to ")) {
      entry.newPath = unquoteGitPatchPath(line.slice("copy to ".length));
    } else if (line.startsWith("rename from ")) {
      entry.oldPath = unquoteGitPatchPath(line.slice("rename from ".length));
    } else if (line.startsWith("rename to ")) {
      entry.newPath = unquoteGitPatchPath(line.slice("rename to ".length));
    } else if (line.startsWith("--- ")) {
      entry.oldPath = parseGitPatchSidePath(line.slice(4), "a/");
    } else if (line.startsWith("+++ ")) {
      const side = parseGitPatchSidePath(line.slice(4), "b/");
      entry.newPath = side;
      if (side === null) entry.deleted = true;
    }
  }
  close();
  return entries;
}

/** Head blob IDs by head path (old path for deletions); omit files without index lines. */
export function parseDiffFileRevisions(patch: string): ReadonlyMap<string, string> {
  const revisions = new Map<string, string>();
  for (const entry of parseEntries(patch)) {
    const path = entry.deleted ? entry.oldPath : (entry.newPath ?? entry.oldPath);
    if (path !== null && path.length > 0 && entry.revision !== null) {
      revisions.set(path, entry.revision);
    }
  }
  return revisions;
}

export function parseDiffFilePaths(
  patch: string,
): ReadonlyArray<{ readonly oldPath: string | null; readonly newPath: string | null }> {
  return parseEntries(patch).flatMap(({ oldPath, newPath }) =>
    (oldPath ?? newPath) === null ? [] : [{ oldPath, newPath }],
  );
}

function nextEntry(patch: string, from: number): number {
  const at = patch.indexOf(`\n${ENTRY}`, from);
  return at === -1 ? -1 : at + 1;
}

/** The one file's section of a multi-file patch, or null when no section names `path`. */
export function diffFileSection(patch: string, path: string): string | null {
  let start = patch.startsWith(ENTRY) ? 0 : nextEntry(patch, 0);
  while (start !== -1) {
    const end = nextEntry(patch, start);
    const section = end === -1 ? patch.slice(start) : patch.slice(start, end);
    // Only the header names the file; hunks can be megabytes.
    const hunk = section.indexOf("\n@@");
    const [entry] = parseEntries(hunk === -1 ? section : section.slice(0, hunk));
    if (entry !== undefined && (entry.newPath ?? entry.oldPath) === path) return section;
    start = end;
  }
  return null;
}

/** Cuts hunk lines past `maxLength` and says how much was cut; headers stay whole. */
export function truncateLongDiffLines(patch: string, maxLength: number): string {
  // Jump across groups of short lines without allocating a string per line.
  if (Number.isSafeInteger(maxLength) && maxLength >= 0) {
    let start = 0;
    while (start + maxLength + 1 < patch.length) {
      const newline = patch.lastIndexOf("\n", start + maxLength + 1);
      if (newline < start) break;
      start = newline + 1;
    }
    if (patch.length - start <= maxLength + 1) return patch;
  }
  let inBody = false;
  return patch
    .split("\n")
    .map((line) => {
      if (line.startsWith(ENTRY)) inBody = false;
      else if (line.startsWith("@@")) inBody = true;
      const contentEnd = line.endsWith("\r") ? line.length - 1 : line.length;
      if (!inBody || contentEnd <= maxLength + 1) return line;
      let end = maxLength + 1;
      if ((line.codePointAt(end - 1) ?? 0) > 0xffff) end -= 1;
      return `${line.slice(0, end)}${cutLineNote(contentEnd - end)}${line.slice(contentEnd)}`;
    })
    .join("\n");
}
