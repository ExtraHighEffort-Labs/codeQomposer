#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot CI check; synchronous Node APIs keep it small.
// Fails when a committed English GT catalog drifts from the source: `gt generate --check` would
// write a different en.json. Needs no GT credentials or network. Translation is paused, so the other
// catalogs may lag en.json; `--locales` checks them too.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

const APPS = ["apps/web", "apps/desktop"];
const root = NodePath.resolve(import.meta.dirname, "..");
const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "i18n-check-"));
let failed = false;
let drifted = false;

const gtCliExists = (cwd: string) =>
  Effect.runPromise(
    FileSystem.FileSystem.use((fs) =>
      fs.exists(NodePath.join(cwd, "node_modules/gt/bin/main.js")),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

try {
  for (const app of APPS) {
    const cwd = NodePath.join(root, app);
    if (!(await gtCliExists(cwd))) {
      failed = true;
      console.error(
        `${app}: GT CLI is missing. Install this app's dependencies before checking catalogs.`,
      );
      continue;
    }
    const args = ["node_modules/gt/bin/main.js", "generate", "--check"];
    if (!process.argv.includes("--locales")) {
      const config = JSON.parse(NodeFS.readFileSync(NodePath.join(cwd, "gt.config.json"), "utf8"));
      const englishOnly = NodePath.join(tmp, "gt.config.json");
      NodeFS.writeFileSync(englishOnly, JSON.stringify({ ...config, locales: [] }));
      args.push("--config", englishOnly);
    }
    // The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
    const gt = NodeChildProcess.spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
    if (gt.status !== 0) {
      failed = true;
      if (gt.error || gt.signal) {
        console.error(`${app}: GT check did not complete: ${gt.error?.message ?? gt.signal}`);
        continue;
      }
      drifted = true;
      console.error(`${app}: catalog check failed\n${gt.stdout}${gt.stderr}`);
    }
  }
} finally {
  NodeFS.rmSync(tmp, { recursive: true, force: true });
}

if (failed) {
  if (drifted) {
    console.error(
      "\nIf catalogs drifted, run `vp run i18n:generate` in the affected app to refresh its configured catalogs.",
    );
  }
  process.exitCode = 1;
} else {
  console.log(`i18n catalogs match the source in ${APPS.join(", ")}.`);
}
