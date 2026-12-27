// oxlint-disable effecttsgo/node-builtin-import -- Tests read the vendored files as they are on disk.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { describe, expect, it } from "vite-plus/test";

import licenseConfig from "../../third-party-licenses.config.json" with { type: "json" };
import inventory from "../../third_party/open-design/inventory.json" with { type: "json" };

const root = NodePath.resolve(import.meta.dirname, "../../third_party/open-design");
const read = (path: string) =>
  NodeFS.readFileSync(NodePath.join(root, path), "utf8").replaceAll("\r\n", "\n");
const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const LICENSE_FILES: Record<string, ReadonlyArray<string>> = {
  "Apache-2.0": ["LICENSE"],
  "Apache-2.0 AND MIT": ["LICENSE", "licenses/refero_skill-MIT.txt"],
};
// Credits and citations. The app never loads them.
const ALLOWED_URLS = new Set([
  "http://www.apache.org/licenses/",
  "http://www.apache.org/licenses/LICENSE-2.0",
  "https://github.com/FreedomScientific/standards-support/issues/927",
  "https://github.com/referodesign/refero_skill",
  "https://github.com/whatwg/html/issues/11841",
]);

describe("vendored Open Design files", () => {
  it("lists every file on disk, once", () => {
    const onDisk = NodeFS.readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) =>
        NodePath.relative(root, NodePath.join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
      );
    const listed = [
      "NOTICE",
      "inventory.json",
      ...inventory.upstreamLicenses.map((file) => file.path),
      ...inventory.files.map((file) => file.path),
    ];
    expect(onDisk.sort()).toEqual(listed.sort());
  });

  it("matches the recorded hashes and marks each modified file", () => {
    for (const file of [...inventory.upstreamLicenses, ...inventory.files]) {
      expect(sha256(read(file.path)), file.path).toBe(file.sha256);
    }
    for (const file of inventory.files) {
      expect(file.changes === null, file.path).toBe(file.sha256 === file.upstreamSha256);
      if (file.changes !== null) {
        const header = read(file.path).split("\n").slice(0, 2).join("\n");
        expect(header, file.path).toContain(
          `Modified by codeQomposer contributors, 2026, from nexu-io/open-design@d135716. Changes: ${file.changes}`,
        );
      }
    }
  });

  it("uses only known licences and ships their texts", () => {
    const notice = licenseConfig.customNotices.find(
      (entry) => entry.sourceUrl === inventory.repository,
    );
    for (const file of inventory.files) {
      expect(Object.keys(LICENSE_FILES), file.path).toContain(file.license);
      expect(file.evidence, file.path).not.toBe("");
      for (const text of ["NOTICE", ...(LICENSE_FILES[file.license] ?? [])]) {
        expect(notice?.noticeFiles, file.path).toContain(`third_party/open-design/${text}`);
      }
    }
  });

  it("contains no unexpected URL and only English text", () => {
    for (const { path } of inventory.files) {
      const text = read(path);
      const urls = text.match(/(?:https?:|(?<=["'(\s=]))\/\/[A-Za-z][^\s)>"'`]*/gu) ?? [];
      expect(
        urls.filter((url) => !ALLOWED_URLS.has(url)),
        path,
      ).toEqual([]);
      expect(
        text.match(
          /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Cyrillic}]/gu,
        ),
        path,
      ).toBeNull();
    }
  });
});

// The server runs the linter on its main thread, and a refresh from upstream brings back patterns
// that take from 10 seconds to minutes on these pages. A child process can be killed mid-pattern.
describe("vendored linter on hostile pages", () => {
  const linterUrl = NodeURL.pathToFileURL(
    NodePath.join(root, "apps/daemon/src/lint-artifact.ts"),
  ).href;
  const script = `
    import { readFileSync } from "node:fs";
    import { lintArtifact } from ${JSON.stringify(linterUrl)};
    lintArtifact(readFileSync(0, "utf8"));
    console.log("done");
  `;
  const fill = (text: string, length = 512_000) => text.repeat(Math.floor(length / text.length));
  const uppercase = (declarations: string) => `.x{text-transform:uppercase;${declarations}}`;
  const themes = Array.from({ length: 20_000 }, (_, index) => `[data-theme=t${index}]`).join();

  it.each([
    ["token value", `<style>:root{--a:${fill(" ")}x\ny}</style>`],
    ["var fallback", `<style>${uppercase(`letter-spacing:var(--a,${fill(" ")}`)}</style>`],
    ["icon class", `<span class="${fill("icon")}\u2728`],
    ["theme list", `<style>${themes},:root{--a:1}${fill(uppercase("letter-spacing:1em"))}</style>`],
  ])("finishes: %s", (_name, page) => {
    const run = NodeChildProcess.spawnSync(
      process.execPath,
      ["--input-type=module", "--eval", script],
      { input: page, encoding: "utf8", timeout: 10_000 },
    );
    expect(run.error).toBeUndefined();
    expect(run.stderr).toBe("");
    expect(run.stdout).toBe("done\n");
  });
});
