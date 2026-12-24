// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous digest naming one directory.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  CONTENT_FILE_MAX_BYTES,
  isSecretPath,
  type Snapshot,
  type SnapshotEntry,
} from "./WorkspaceSnapshot.ts";

/**
 * Change evidence for an attempt Git cannot show: snapshots of the folder at run start and end, with
 * the text of small non-secret files, kept under the state directory, never in the folder. Their
 * patch is labeled as not from Git and is empty when nothing changed (a lone heading reads as missing
 * evidence). A missing or over-cap snapshot is "unavailable", never a partial patch.
 */
export type SnapshotHost = {
  fs: FileSystem.FileSystem;
  path: Path.Path;
  identityDir?: string | undefined;
};

export const segment = (id: string) =>
  NodeCrypto.createHash("sha256").update(id, "utf8").digest("hex").slice(0, 32);

const EvidenceFile = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      state: Schema.Literal("ready"),
      entries: Schema.Array(
        Schema.Struct({
          p: Schema.String,
          t: Schema.Literals(["f", "l"]),
          s: Schema.Number,
          x: Schema.Boolean,
          h: Schema.String,
        }),
      ),
      contents: Schema.Record(Schema.String, Schema.String),
      truncated: Schema.Boolean,
    }),
    Schema.Struct({ state: Schema.Literal("unavailable"), detail: Schema.String }),
  ]),
);
const encodeEvidence = Schema.encodeEffect(EvidenceFile);
const decodeEvidence = Schema.decodeUnknownEffect(EvidenceFile);
type Evidence = typeof EvidenceFile.Type;
type Ready = Extract<Evidence, { state: "ready" }>;

const evidenceFile = (
  host: SnapshotHost,
  threadId: string,
  runId: string,
  which: "before" | "after",
) =>
  host.identityDir
    ? host.path.join(host.identityDir, segment(threadId), segment(runId) + "." + which + ".json")
    : null;

export const saveEvidence = Effect.fn("SnapshotChanges.save")(function* (
  host: SnapshotHost,
  input: { threadId: string; runId: string; which: "before" | "after"; snapshot: Snapshot },
) {
  const file = evidenceFile(host, input.threadId, input.runId, input.which);
  if (!file) return;
  const snapshot = input.snapshot;
  const body: Evidence =
    snapshot.state === "ready"
      ? {
          state: "ready",
          entries: snapshot.entries,
          contents: snapshot.contents,
          truncated: snapshot.contentsTruncated,
        }
      : { state: "unavailable", detail: snapshot.detail };
  yield* host.fs.makeDirectory(host.path.dirname(file), { recursive: true });
  yield* host.fs.writeFileString(file, yield* encodeEvidence(body));
});

const readEvidence = (
  host: SnapshotHost,
  threadId: string,
  runId: string,
  which: "before" | "after",
) => {
  const file = evidenceFile(host, threadId, runId, which);
  return file
    ? host.fs.readFileString(file).pipe(
        Effect.flatMap(decodeEvidence),
        Effect.orElseSucceed((): Evidence | null => null),
      )
    : Effect.succeed<Evidence | null>(null);
};

const NOTE = "# Snapshot-based change evidence, not a Git diff";
const PATCH_MAX_CHARS = 200_000;
const CONTEXT = 3;
const LINE_DIFF_MAX_CELLS = 2_000_000;

const linesOf = (text: string) => {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

type Op = readonly ["=" | "-" | "+", string];
/** A line diff by longest common subsequence, after trimming what both sides share. Null when too big. */
function lineDiff(before: string[], after: string[]): Op[] | null {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endB = before.length;
  let endA = after.length;
  while (endB > start && endA > start && before[endB - 1] === after[endA - 1]) {
    endB--;
    endA--;
  }
  const a = before.slice(start, endB);
  const b = after.slice(start, endA);
  if ((a.length + 1) * (b.length + 1) > LINE_DIFF_MAX_CELLS) return null;
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
  const ops: Op[] = before.slice(0, start).map((line) => ["=", line] as const);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push(["=", a[i]!]);
      i++;
      j++;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) ops.push(["-", a[i++]!]);
    else ops.push(["+", b[j++]!]);
  }
  while (i < a.length) ops.push(["-", a[i++]!]);
  while (j < b.length) ops.push(["+", b[j++]!]);
  for (const line of before.slice(endB)) ops.push(["=", line]);
  return ops;
}

function hunks(ops: readonly Op[]): string[] {
  const changed = ops.flatMap(([kind], index) => (kind === "=" ? [] : [index]));
  const out: string[] = [];
  let at = 0;
  while (at < changed.length) {
    let from = Math.max(0, changed[at]! - CONTEXT);
    let to = Math.min(ops.length, changed[at]! + CONTEXT + 1);
    while (at + 1 < changed.length && changed[at + 1]! - CONTEXT <= to) {
      at++;
      to = Math.min(ops.length, changed[at]! + CONTEXT + 1);
    }
    at++;
    const slice = ops.slice(from, to);
    const oldStart = ops.slice(0, from).filter(([k]) => k !== "+").length + 1;
    const newStart = ops.slice(0, from).filter(([k]) => k !== "-").length + 1;
    const oldCount = slice.filter(([k]) => k !== "+").length;
    const newCount = slice.filter(([k]) => k !== "-").length;
    out.push(
      `@@ -${oldCount ? oldStart : oldStart - 1},${oldCount} +${newCount ? newStart : newStart - 1},${newCount} @@`,
      ...slice.map(([kind, line]) => (kind === "=" ? " " : kind) + line),
    );
    from = to;
  }
  return out;
}

const whyNoContent = (path: string, entry: SnapshotEntry | undefined) =>
  isSecretPath(path)
    ? "the name looks like a secret"
    : entry && entry.s > CONTENT_FILE_MAX_BYTES
      ? `larger than ${CONTENT_FILE_MAX_BYTES / 1024} KB`
      : entry?.t === "l"
        ? "a link"
        : "binary, or over the snapshot budget";

/** The unified patch between two snapshots. Never the whole story when it says it was cut. */
function snapshotPatch(before: Ready, after: Ready) {
  const was = new Map(before.entries.map((e) => [e.p, e]));
  const now = new Map(after.entries.map((e) => [e.p, e]));
  const paths = [...new Set([...was.keys(), ...now.keys()])].toSorted();
  const lines: string[] = [NOTE];
  if (before.truncated || after.truncated)
    lines.push("# Some file contents were not kept (snapshot budget); those changes have no text.");
  let files = 0;
  let omitted = 0;
  let size = lines.join("\n").length;
  for (const path of paths) {
    const b = was.get(path);
    const a = now.get(path);
    if (b && a && b.h === a.h && b.s === a.s && b.x === a.x && b.t === a.t) continue;
    const kind = !b ? "added" : !a ? "deleted" : "modified";
    const oldText = before.contents[path];
    const newText = after.contents[path];
    const head = [
      `diff --git a/${path} b/${path}`,
      ...(kind === "added"
        ? ["new file mode 100644"]
        : kind === "deleted"
          ? ["deleted file mode 100644"]
          : []),
    ];
    const body: string[] = [];
    const shown =
      kind === "added"
        ? newText !== undefined
        : kind === "deleted"
          ? oldText !== undefined
          : oldText !== undefined && newText !== undefined;
    if (shown) {
      const ops =
        kind === "added"
          ? linesOf(newText!).map((l) => ["+", l] as const)
          : kind === "deleted"
            ? linesOf(oldText!).map((l) => ["-", l] as const)
            : lineDiff(linesOf(oldText!), linesOf(newText!));
      if (ops) {
        body.push(
          kind === "added" ? "--- /dev/null" : `--- a/${path}`,
          kind === "deleted" ? "+++ /dev/null" : `+++ b/${path}`,
          ...(kind === "modified"
            ? hunks(ops)
            : [
                kind === "added" ? `@@ -0,0 +1,${ops.length} @@` : `@@ -1,${ops.length} +0,0 @@`,
                ...ops.map(([k, line]) => k + line),
              ]),
        );
      } else body.push(`# ${kind}; content not shown (too large to compare line by line)`);
    } else body.push(`# ${kind}; content not shown (${whyNoContent(path, a ?? b)})`);
    const chunk = [...head, ...body];
    const chunkSize = chunk.join("\n").length + 1;
    if (size + chunkSize > PATCH_MAX_CHARS) {
      omitted++;
      continue;
    }
    size += chunkSize;
    files++;
    lines.push(...chunk);
  }
  if (omitted) lines.push(`# ${omitted} more changed files are not listed (patch size limit).`);
  return {
    patch: files || omitted ? lines.join("\n") + "\n" : "",
    files,
    truncated: before.truncated || after.truncated || omitted > 0,
  };
}

/** What changed in one run, when both snapshots were kept and complete. */
export const changesFor = Effect.fn("SnapshotChanges.changesFor")(function* (
  host: SnapshotHost,
  threadId: string,
  runId: string,
) {
  const before = yield* readEvidence(host, threadId, runId, "before");
  const after = yield* readEvidence(host, threadId, runId, "after");
  if (!before)
    return { kind: "unavailable", detail: "No snapshot was taken when the run started." } as const;
  if (!after)
    return { kind: "unavailable", detail: "No snapshot was taken when the run ended." } as const;
  if (before.state === "unavailable")
    return { kind: "unavailable", detail: "The folder before the run: " + before.detail } as const;
  if (after.state === "unavailable")
    return { kind: "unavailable", detail: "The folder after the run: " + after.detail } as const;
  return { kind: "available", ...snapshotPatch(before, after) } as const;
});
