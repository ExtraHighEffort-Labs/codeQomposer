// oxlint-disable-next-line effecttsgo/node-builtin-import -- Verify Git object IDs against the raw bytes before packaging.
import * as NodeCrypto from "node:crypto";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Tar from "tar";

import { VcsProcess, WORKSPACE_GIT_HARDENED_CONFIG_ARGS } from "../vcs/VcsProcess.ts";
import { WorkflowInputError } from "./Workflows.ts";

const controlPath = "DEBIAN/control";
const maxBytes = 8 * 1024 * 1024;
const epoch = DateTime.toDateUtc(DateTime.makeUnsafe(0));

function packageName(control: Buffer, version: string) {
  const fields = new Map<string, string>();
  for (const line of control.toString("utf8").replace(/\n$/, "").split("\n")) {
    const match =
      /^(Package|Version|Architecture|Maintainer|Description|Section|Priority): +([!-~][ -~]*)$/.exec(
        line,
      );
    if (!match || fields.has(match[1]!)) return undefined;
    fields.set(match[1]!, match[2]!);
  }
  const name = fields.get("Package");
  if (
    !name ||
    !/^[a-z0-9][a-z0-9+.-]{1,49}$/.test(name) ||
    fields.get("Version") !== version ||
    fields.get("Architecture") !== "all" ||
    !/^[^<>]+ <[^ <@>]+@[^ <@>]+>$/.test(fields.get("Maintainer") ?? "") ||
    !fields.has("Description")
  )
    return undefined;
  return name;
}

function tar(files: Map<string, Buffer>) {
  const blocks: Buffer[] = [];
  const folders = new Set<string>();
  const append = (path: string, bytes?: Buffer) => {
    const header = new Tar.Header({
      path,
      type: bytes ? "File" : "Directory",
      size: bytes?.length ?? 0,
      mode: bytes ? 0o644 : 0o755,
      uid: 0,
      gid: 0,
      mtime: epoch,
    });
    const block = Buffer.alloc(512);
    if (header.encode(block) || !new Tar.Header(block).cksumValid) {
      throw new Error("Invalid tar header");
    }
    blocks.push(block);
    if (bytes) blocks.push(bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512));
  };
  for (const [path, bytes] of files) {
    let parent = "./";
    for (const part of path.split("/").slice(0, -1)) {
      parent += part + "/";
      if (!folders.has(parent)) append(parent);
      folders.add(parent);
    }
    append("./" + path, bytes);
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

// Debian 2.0 uses ordered ar members. Both uncompressed tar archives are block aligned.
function deb(control: Buffer, payload: Map<string, Buffer>) {
  const blocks: Buffer[] = [Buffer.from("!<arch>\n")];
  const append = (name: string, bytes: Buffer) => {
    const header =
      name.padEnd(16) +
      "0".padEnd(12) +
      "0".padEnd(6) +
      "0".padEnd(6) +
      "100644".padEnd(8) +
      String(bytes.length).padEnd(10) +
      "\x60\n";
    blocks.push(Buffer.from(header), bytes);
  };
  append("debian-binary", Buffer.from("2.0\n"));
  append("control.tar", tar(new Map([["control", control]])));
  append("data.tar", tar(payload));
  return Buffer.concat(blocks);
}

export const buildDebian = Effect.fn("ProjectRelease.buildDebian")(function* (
  cwd: string,
  version: string,
  tree: string,
) {
  const invalid = new WorkflowInputError({
    problem:
      "Expected packaging/deb/DEBIAN/control and regular non-executable usr/share/<package>/ data files (256 files, 8 MiB maximum).",
  });
  const entries = tree.split("\0");
  if (entries.pop() !== "" || entries.length > 256) return yield* invalid;
  const files = new Map<string, { id: string; size: number }>();
  let size = 0;
  for (const entry of entries) {
    const match =
      /^100644 blob ([a-f0-9]{40}|[a-f0-9]{64}) +(\d+)\tpackaging\/deb\/([a-zA-Z0-9+./_-]+)$/.exec(
        entry,
      );
    if (!match) return yield* invalid;
    const [, id, length, path] = match;
    const bytes = Number(length);
    size += bytes;
    if (
      size > maxBytes ||
      !path ||
      path.length > 96 ||
      path.split("/").some((part) => !part || part.startsWith(".")) ||
      files.has(path) ||
      (path === controlPath ? bytes > 4096 : !path.startsWith("usr/share/"))
    )
      return yield* invalid;
    files.set(path, { id: id!, size: bytes });
  }
  if (!files.has(controlPath) || files.size < 2) return yield* invalid;

  // The text Git adapter trims output. Read raw blobs in one bounded batch, without checkout filters.
  const vcs = yield* VcsProcess;
  const chunks: Buffer[] = [];
  const result = yield* vcs
    .run({
      operation: "ProjectRelease.debianBlobs",
      cwd,
      command: "git",
      args: ["--no-pager", ...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, "cat-file", "--batch"],
      stdin: Array.from(files.values(), ({ id }) => id + "\n").join(""),
      shell: false,
      env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0" },
      outputMode: "error",
      maxOutputBytes: size + files.size * 96,
      onStdoutChunk: (chunk) => {
        chunks.push(Buffer.from(chunk));
      },
    })
    .pipe(Effect.mapError(() => invalid));
  if (result.exitCode !== 0 || result.stdoutTruncated) return yield* invalid;
  const batch = Buffer.concat(chunks);
  const payload = new Map<string, Buffer>();
  let offset = 0;
  for (const [path, blob] of files) {
    const header = blob.id + " blob " + blob.size + "\n";
    if (batch.toString("utf8", offset, offset + header.length) !== header) return yield* invalid;
    offset += header.length;
    const bytes = batch.subarray(offset, offset + blob.size);
    offset += blob.size;
    if (batch[offset++] !== 10 || (bytes[0] === 35 && bytes[1] === 33)) return yield* invalid;
    const id = NodeCrypto.createHash(blob.id.length === 40 ? "sha1" : "sha256")
      .update("blob " + blob.size + "\0")
      .update(bytes)
      .digest("hex");
    if (id !== blob.id) return yield* invalid;
    payload.set(path, bytes);
  }
  if (batch.length !== offset) return yield* invalid;
  const control = payload.get(controlPath)!;
  payload.delete(controlPath);
  const name = packageName(control, version);
  if (!name) {
    return yield* new WorkflowInputError({
      problem:
        "Expected Debian Package, matching Version, Architecture: all, Maintainer and Description in packaging/deb/DEBIAN/control.",
    });
  }
  for (const path of payload.keys()) {
    if (!path.startsWith("usr/share/" + name + "/")) return yield* invalid;
  }
  const bytes = yield* Effect.try({ try: () => deb(control, payload), catch: () => invalid });
  return { fileName: name + "_" + version + "_all.deb", bytes };
});
