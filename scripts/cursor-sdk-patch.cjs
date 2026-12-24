// Cursor's SDK is not open source, and a patch of its minified bundle repeats megabytes of it.
// patches/cursor-sdk-patch.json holds only our insertions; this rebuilds the pnpm patch from the
// official package. It runs from .pnpmfile.cjs before any dependency exists, so Node built-ins only.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const digest = (algorithm, encoding, data) =>
  crypto.createHash(algorithm).update(data).digest(encoding);

function assertDigest(label, actual, expected) {
  if (actual !== expected)
    throw new Error(`${label} does not match patches/cursor-sdk-patch.json.`);
}

function readTarEntries(tar, wanted) {
  const found = new Map();
  for (let offset = 0; offset + 512 <= tar.length;) {
    const field = (start, length) =>
      tar.toString("utf8", offset + start, offset + start + length).split("\0", 1)[0];
    const name = [field(345, 155), field(0, 100)].filter(Boolean).join("/");
    if (!name) break;
    const size = Number.parseInt(field(124, 12), 8) || 0;
    const relative = name.replace(/^[^/]+\//, "");
    if (wanted.has(relative)) {
      found.set(relative, tar.toString("utf8", offset + 512, offset + 512 + size));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return found;
}

function applyEdits(original, edits) {
  let result = "";
  let position = 0;
  for (const { at, remove, insert } of edits) {
    result += original.slice(position, at) + insert;
    position = at + remove;
  }
  return result + original.slice(position);
}

function renderFile(file, original) {
  const patched = applyEdits(original, file.edits);
  assertDigest(`Patched ${file.path}`, digest("sha256", "hex", patched), file.patchedSha256);
  const before = original.split("\n");
  const after = patched.split("\n");
  const output = [
    `diff --git a/${file.path} b/${file.path}`,
    file.index,
    `--- a/${file.path}`,
    `+++ b/${file.path}`,
  ];
  for (const hunk of file.hunks) {
    const [, oldStart, newStart] = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.range);
    let oldLine = Number(oldStart) - 1;
    let newLine = Number(newStart) - 1;
    const section = hunk.section ? ` ${before[hunk.section[0]].slice(0, hunk.section[1])}` : "";
    output.push(hunk.range + section);
    for (const operation of hunk.ops) {
      if (operation === "\\") {
        output.push("\\ No newline at end of file");
      } else if (operation === "+") {
        output.push(`+${after[newLine++]}`);
      } else {
        output.push(operation + before[oldLine++]);
        if (operation === " ") newLine++;
      }
    }
  }
  return output;
}

function buildCursorSdkPatch(recipe, tarball) {
  assertDigest(
    `${recipe.package}@${recipe.version}`,
    `sha512-${digest("sha512", "base64", tarball)}`,
    recipe.integrity,
  );
  const originals = readTarEntries(
    zlib.gunzipSync(tarball),
    new Set(recipe.files.map((file) => file.path)),
  );
  const lines = recipe.files.flatMap((file) => {
    const original = originals.get(file.path);
    if (original === undefined) throw new Error(`${file.path} is missing from ${recipe.package}.`);
    assertDigest(`Original ${file.path}`, digest("sha256", "hex", original), file.originalSha256);
    return renderFile(file, original);
  });
  const patch = `${lines.join("\n")}\n`;
  assertDigest("Rebuilt patch", digest("sha256", "hex", patch), recipe.patchSha256);
  return patch;
}

async function ensureCursorSdkPatch(root, { offline = false } = {}) {
  const recipePath = path.join(root, "patches/cursor-sdk-patch.json");
  if (!fs.existsSync(recipePath)) return;
  const recipe = JSON.parse(fs.readFileSync(recipePath, "utf8"));
  const target = path.join(root, `patches/@cursor__sdk@${recipe.version}.patch`);
  if (
    fs.existsSync(target) &&
    digest("sha256", "hex", fs.readFileSync(target, "utf8").replaceAll("\r\n", "\n")) ===
      recipe.patchSha256
  ) {
    return;
  }
  const url = `https://registry.npmjs.org/${recipe.package}/-/sdk-${recipe.version}.tgz`;
  const response = offline ? undefined : await fetch(url).catch(() => undefined);
  if (!response?.ok) {
    throw new Error(
      `The first install rebuilds ${path.basename(target)} from ${url}, which could not be downloaded` +
        `${response ? ` (HTTP ${response.status})` : ""}. Install once with a network connection, or copy that patch from another checkout.`,
    );
  }
  const patch = buildCursorSdkPatch(recipe, Buffer.from(await response.arrayBuffer()));
  // Named so that .gitignore covers a file left behind by an interrupted install.
  const temporary = `${target.slice(0, -".patch".length)}.${crypto.randomUUID()}.tmp.patch`;
  try {
    fs.writeFileSync(temporary, patch);
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

module.exports = { buildCursorSdkPatch, ensureCursorSdkPatch };
