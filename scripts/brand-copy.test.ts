// oxlint-disable effecttsgo/node-builtin-import -- a plain test that parses the source tree once.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { parseSync, Visitor } from "vite-plus";
import { expect, it } from "vite-plus/test";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const upstreamName = /\bT3 (?:Code|threads?|tools?)\b/;
// The same name before line breaks and tags are removed. Most files never match, so few are parsed.
const upstreamNameInSource = /\bT3\b(?:\s|<[^<>]*>)+(?:Code|threads?|tools?)\b/;
const testOnly =
  /\.(?:test|spec|testkit|fixture)\.|\/(?:test|testkit|testing|testUtils|fixtures)\/|^packages\/provider-testing\//;
const settingsSource = /^apps\/web\/src\/(?:components\/settings\/|routes\/_chat\.settings)/;

const npmPackage = "Warns that npm's t3 is upstream's product.";
const olderProfile = "Profile folder an older build wrote.";
const upstreamBase = "Names the upstream base of a build that has no codeQomposer release number.";
// Text that keeps the upstream name, and why.
const allowed: ReadonlyArray<{
  readonly file: string;
  readonly text: RegExp;
  readonly reason: string;
}> = [
  {
    file: "packages/shared/src/releaseResource.ts",
    text: /^based on T3 Code $/,
    reason: upstreamBase,
  },
  {
    file: "apps/web/src/hooks/useVersionName.ts",
    text: /^based on T3 Code $/,
    reason: upstreamBase,
  },
  {
    file: "apps/web/src/components/settings/AboutVersionTitle.tsx",
    text: /^Based on T3 Code $/,
    reason: upstreamBase,
  },
  {
    file: "apps/server/src/provider/CodexProvider.ts",
    text: /^T3 Code$/,
    reason: "Codex client name and originator; the backend picks the model catalog by it.",
  },
  {
    file: "apps/server/src/orchestration-v2/Adapters/CodexFakeClient.ts",
    text: /^T3 Code\/0\.200\.0 \(Linux 6\.8\.0; x86_64\) test \(T3 Code; 0\.1\.0\)$/,
    reason: "Test client that answers with the same originator as CodexProvider.",
  },
  {
    file: "packages/provider-muse/src/server/sdk.ts",
    text: /^T3 Code$/,
    reason: "Muse client identity, asserted by recorded initialize frames.",
  },
  {
    file: "packages/source-control-github/src/shared/definition.ts",
    text: /^T3 Code for GitHub$/,
    reason: "Registered name of the upstream GitHub App.",
  },
  {
    file: "packages/contracts/src/relay.ts",
    text: /^T3 Code Relay API$/,
    reason: "Name of the upstream relay service.",
  },
  {
    file: "apps/desktop/src/app/DesktopLegacyLocalStorage.ts",
    text: /^T3 Code \(Alpha\)$/,
    reason: olderProfile,
  },
  {
    file: "apps/desktop/src/app/DesktopUserData.ts",
    text: /^T3 Code \(Dev\)$/,
    reason: olderProfile,
  },
  {
    file: "apps/desktop/src/app/DesktopUserData.ts",
    text: /^T3 Code \(Alpha\)$/,
    reason: olderProfile,
  },
  {
    file: "apps/server/src/serverOwnership.ts",
    text: /the npm `t3` package is T3 Code, not codeQomposer/,
    reason: npmPackage,
  },
  {
    file: "apps/desktop/src/backend/DesktopHomeOwner.ts",
    text: /the npm `t3` package is T3 Code, not codeQomposer/,
    reason: npmPackage,
  },
];

const sourceFiles = [
  "apps/server/src",
  "apps/web/src",
  "apps/desktop/src",
  ...NodeFS.readdirSync(NodePath.join(repoRoot, "packages")).map((name) => `packages/${name}/src`),
]
  .filter((directory) => NodeFS.existsSync(NodePath.join(repoRoot, directory)))
  .flatMap((directory) =>
    NodeFS.readdirSync(NodePath.join(repoRoot, directory), { recursive: true, encoding: "utf8" })
      // Windows lists paths with "\".
      .map((file) => `${directory}/${file.split(NodePath.sep).join("/")}`),
  )
  .filter((file) => /\.[cm]?tsx?$/.test(file) && !testOnly.test(file));

/** String, template, and JSX text in one file that has the name; comments have no text node. */
function upstreamNamesIn(file: string) {
  const source = NodeFS.readFileSync(NodePath.join(repoRoot, file), "utf8");
  const found: Array<{ file: string; line: number; text: string }> = [];
  if (!upstreamNameInSource.test(source)) return found;
  const check = (start: number, value: string) => {
    const text = value.replaceAll(/<\/?[a-z][^<>]*>/gi, "").replaceAll(/\s+/g, " ");
    if (upstreamName.test(text))
      found.push({ file, line: source.slice(0, start).split("\n").length, text });
  };
  new Visitor({
    Literal: (node) => {
      if (typeof node.value === "string") check(node.start, node.value);
    },
    TemplateElement: (node) => check(node.start, node.value.cooked ?? node.value.raw),
    JSXText: (node) => check(node.start, node.value),
  }).visit(parseSync(file, source).program);
  return found;
}

it("calls the product codeQomposer wherever people, agents, or providers read it", () => {
  const used = new Set<(typeof allowed)[number]>();
  const unexpected = sourceFiles.flatMap(upstreamNamesIn).filter(({ file, text }) => {
    // Settings credits upstream; that is the only place the name belongs there.
    let rest = settingsSource.test(file)
      ? text.replaceAll(
          /(?:forked from|fork of) T3 Code|T3 Code is released under the MIT license/g,
          "",
        )
      : text;
    for (const entry of allowed) {
      if (entry.file !== file || !entry.text.test(rest)) continue;
      used.add(entry);
      rest = rest.replace(entry.text, "");
    }
    return upstreamName.test(rest);
  });
  expect(unexpected).toEqual([]);
  // An entry that matches nothing is stale: remove it.
  expect(allowed.filter((entry) => !used.has(entry))).toEqual([]);
});
