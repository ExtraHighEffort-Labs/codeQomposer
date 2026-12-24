// oxlint-disable effecttsgo/node-builtin-import -- a bounded, read-only walk of a user's folder: lstat, readlink and content hashing.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * A content identity for a folder that is not a Git checkpoint: each file's path, size, executable
 * bit and content hash, minus ignored paths (the folder's own `.gitignore`, else the default set).
 * Read-only; links are recorded by name and never followed; `.git` is never part of it.
 */
const DEFAULT_IGNORED_DIRECTORIES = [
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  ".parcel-cache",
  "coverage",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".gradle",
  ".t3",
] as const;
const SNAPSHOT_MAX_FILES = 20_000;
const SNAPSHOT_MAX_BYTES = 512 * 1024 * 1024;
/** Files at or below this size are hashed from one read; larger ones stream. */
const READ_WHOLE_BYTES = 4 * 1024 * 1024;
/** Bounds on the text a snapshot keeps for change evidence: per file, files, and total bytes. */
export const CONTENT_FILE_MAX_BYTES = 16 * 1024;
const CONTENT_MAX_FILES = 40;
const CONTENT_MAX_BYTES = 256 * 1024;
const SECRET_NAME =
  /^\.env|\.(pem|key|p12|pfx)$|^id_(rsa|ed25519|ecdsa|dsa)|credentials|secret|^\.(npmrc|netrc)$/i;
/** A file whose name suggests a secret never has its content kept. */
export const isSecretPath = (path: string) =>
  SECRET_NAME.test(path.slice(path.lastIndexOf("/") + 1));

export interface SnapshotEntry {
  readonly p: string;
  /** `f` file, `l` link: not followed. */
  readonly t: "f" | "l";
  readonly s: number;
  readonly x: boolean;
  readonly h: string;
}
export const SnapshotManifest = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    entries: Schema.Array(
      Schema.Struct({
        p: Schema.String,
        t: Schema.Literals(["f", "l"]),
        s: Schema.Number,
        x: Schema.Boolean,
        h: Schema.String,
      }),
    ),
  }),
);
export type Snapshot =
  | {
      readonly state: "ready";
      readonly id: string;
      readonly rules: { readonly source: "gitignore" | "default"; readonly digest: string };
      readonly entries: readonly SnapshotEntry[];
      /** Text of small, non-secret files when it was asked for, and whether the budget cut some out. */
      readonly contents: Readonly<Record<string, string>>;
      readonly contentsTruncated: boolean;
    }
  | {
      readonly state: "unavailable";
      readonly code: "too_large" | "unreadable";
      readonly detail: string;
    };

interface Rule {
  readonly base: string;
  readonly negate: boolean;
  readonly dirOnly: boolean;
  readonly re: RegExp;
}

const sha = (data: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex");

const makeLongPath = (win: boolean) => (path: string) =>
  win && path.length >= 240 && !path.startsWith("\\\\?\\") ? "\\\\?\\" + path : path;

function globBody(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slashAfter = glob[i + 2] === "/";
        if (slashAfter) {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end === -1) out += "\\[";
      else {
        const body = glob
          .slice(i + 1, end)
          .replace(/^!/, "^")
          .replace(/\\/g, "\\\\");
        out += "[" + body + "]";
        i = end;
      }
    } else if (c === "\\" && i + 1 < glob.length) {
      out += glob[i + 1]!.replace(/[.+^${}()|[\]\\*?]/g, "\\$&");
      i += 1;
    } else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}

function parseIgnoreRules(text: string, base: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/(?<!\\)\s+$/, "");
    if (!line || line.startsWith("#")) continue;
    let negate = false;
    if (line.startsWith("!")) {
      negate = true;
      line = line.slice(1);
    } else if (line.startsWith("\\#") || line.startsWith("\\!")) line = line.slice(1);
    let dirOnly = false;
    if (line.endsWith("/")) {
      dirOnly = true;
      line = line.slice(0, -1);
    }
    if (!line) continue;
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    const body = globBody(line);
    rules.push({
      base,
      negate,
      dirOnly,
      re: new RegExp(anchored ? "^" + body + "$" : "(?:^|/)" + body + "$"),
    });
  }
  return rules;
}

const defaultRules = parseIgnoreRules(
  DEFAULT_IGNORED_DIRECTORIES.map((name) => name + "/").join("\n"),
  "",
);

function ignored(rules: readonly Rule[], path: string, isDirectory: boolean) {
  let result = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDirectory) continue;
    if (rule.base && !path.startsWith(rule.base + "/")) continue;
    const rel = rule.base ? path.slice(rule.base.length + 1) : path;
    if (rule.re.test(rel)) result = !rule.negate;
  }
  return result;
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const utf8 = new TextDecoder("utf-8", { fatal: true });
async function hashFile(path: string, size: number, longPath: (path: string) => string) {
  if (size <= READ_WHOLE_BYTES) {
    const data = await NodeFSP.readFile(longPath(path));
    return { hash: sha(data), data };
  }
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(longPath(path))) hash.update(chunk as Buffer);
  return { hash: hash.digest("hex"), data: null };
}

async function walk(
  root: string,
  limits: { files: number; bytes: number },
  win: boolean,
  collect: boolean,
): Promise<Snapshot> {
  const longPath = makeLongPath(win);
  const contents: Record<string, string> = {};
  let contentBytes = 0;
  let contentsTruncated = false;
  const rootIgnore = await NodeFSP.readFile(
    longPath(NodePath.join(root, ".gitignore")),
    "utf8",
  ).catch(() => null);
  const source = rootIgnore === null ? "default" : "gitignore";
  const ruleFiles: string[] = [];
  if (rootIgnore !== null) ruleFiles.push(".gitignore\0" + rootIgnore);
  const entries: SnapshotEntry[] = [];
  let bytes = 0;
  const visit = async (
    dir: string,
    rel: string,
    inherited: readonly Rule[],
  ): Promise<Snapshot | null> => {
    let rules = inherited;
    if (source === "gitignore") {
      const text =
        rel === ""
          ? rootIgnore
          : await NodeFSP.readFile(longPath(NodePath.join(dir, ".gitignore")), "utf8").catch(
              () => null,
            );
      if (text !== null) {
        if (rel !== "") ruleFiles.push(rel + "/.gitignore\0" + text);
        rules = [...inherited, ...parseIgnoreRules(text, rel)];
      }
    }
    const names = await NodeFSP.readdir(longPath(dir), { withFileTypes: true });
    names.sort((a, b) => byName(a.name, b.name));
    for (const entry of names) {
      if (entry.name === ".git") continue;
      const path = rel ? rel + "/" + entry.name : entry.name;
      const full = NodePath.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        if (ignored(rules, path, false)) continue;
        const target = await NodeFSP.readlink(longPath(full)).catch(() => "?");
        entries.push({ p: path, t: "l", s: 0, x: false, h: sha("link:" + target) });
      } else if (entry.isDirectory()) {
        if (ignored(rules, path, true)) continue;
        const nested = await visit(full, path, rules);
        if (nested) return nested;
      } else if (entry.isFile()) {
        if (ignored(rules, path, false)) continue;
        const info = await NodeFSP.lstat(longPath(full));
        if (entries.length >= limits.files)
          return {
            state: "unavailable",
            code: "too_large",
            detail: `More than ${limits.files} files are not ignored.`,
          };
        bytes += info.size;
        if (bytes > limits.bytes)
          return {
            state: "unavailable",
            code: "too_large",
            detail: `More than ${Math.round(limits.bytes / 1024 / 1024)} MB of files are not ignored.`,
          };
        const read = await hashFile(full, info.size, longPath);
        entries.push({
          p: path,
          t: "f",
          s: info.size,
          x: !win && (info.mode & 0o111) !== 0,
          h: read.hash,
        });
        if (collect && read.data && info.size <= CONTENT_FILE_MAX_BYTES && !isSecretPath(path)) {
          if (
            Object.keys(contents).length >= CONTENT_MAX_FILES ||
            contentBytes + info.size > CONTENT_MAX_BYTES
          )
            contentsTruncated = true;
          else if (!read.data.includes(0)) {
            try {
              contents[path] = utf8.decode(read.data);
              contentBytes += info.size;
            } catch {
              // Not text: the change is listed without its content.
            }
          }
        }
      }
    }
    return null;
  };
  const stopped = await visit(root, "", source === "default" ? defaultRules : []);
  if (stopped) return stopped;
  entries.sort((a, b) => byName(a.p, b.p));
  const digest = sha(
    source === "default" ? DEFAULT_IGNORED_DIRECTORIES.join("\n") : ruleFiles.join("\n"),
  );
  const id = sha(
    entries.map((e) => `${e.p}\0${e.t}\0${e.s}\0${e.x ? 1 : 0}\0${e.h}`).join("\n") + "\n" + digest,
  );
  return { state: "ready", id, rules: { source, digest }, entries, contents, contentsTruncated };
}

/** Never fails: an unreadable or oversized folder is an `unavailable` value with a reason. */
export const snapshotWorkspace = Effect.fn("WorkspaceSnapshot.read")(function* (
  root: string,
  limits = { files: SNAPSHOT_MAX_FILES, bytes: SNAPSHOT_MAX_BYTES },
  options: { contents?: boolean } = {},
) {
  const win = (yield* HostProcess.Platform) === "win32";
  return yield* Effect.tryPromise({
    try: () => walk(root, limits, win, options.contents === true),
    catch: (cause) =>
      cause instanceof Error ? cause.message.slice(0, 300) : "The folder could not be read.",
  }).pipe(
    Effect.catch((detail) =>
      Effect.succeed<Snapshot>({ state: "unavailable", code: "unreadable", detail }),
    ),
  );
});

/** The paths that differ between two snapshots' entries, a few for display plus the total. */
export function diffSnapshots(before: readonly SnapshotEntry[], after: readonly SnapshotEntry[]) {
  const was = new Map(before.map((e) => [e.p, e]));
  const changed: string[] = [];
  for (const entry of after) {
    const old = was.get(entry.p);
    if (!old || old.h !== entry.h || old.s !== entry.s || old.x !== entry.x || old.t !== entry.t)
      changed.push(entry.p);
    was.delete(entry.p);
  }
  for (const path of was.keys()) changed.push(path);
  changed.sort(byName);
  return { count: changed.length, sample: changed.slice(0, 5) };
}
