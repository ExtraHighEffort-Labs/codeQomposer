import { DesignError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as VcsProcess from "../vcs/VcsProcess.ts";

export const operations = ["list_root", "git_status", "git_log"] as const;
export type Operation = (typeof operations)[number];

const unavailable = () =>
  new DesignError({ reason: "unsupported", detail: "Cannot safely inspect this workspace." });

const bounded = (operation: Operation, rows: ReadonlyArray<string>, truncated = false) => {
  const lines: string[] = [];
  let remaining = 12_000;
  for (const row of rows) {
    remaining -= Buffer.byteLength(JSON.stringify(row)) + 1;
    if (lines.length === 100 || remaining < 0) return { operation, lines, truncated: true };
    lines.push(row);
  }
  return { operation, lines, truncated };
};

export const makeInspectWorkspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vcs = yield* VcsProcess.VcsProcess;

  return Effect.fn("DesignSandbox.inspectWorkspace")(function* (cwd: string, operation: Operation) {
    if (!path.isAbsolute(cwd)) return yield* unavailable();
    if (operation === "list_root") {
      const entries = yield* fs.readDirectory(cwd).pipe(Effect.mapError(unavailable));
      return bounded(operation, entries.toSorted());
    }

    const git = (args: ReadonlyArray<string>) =>
      vcs
        .run({
          operation: "DesignSandbox.inspect",
          command: "git",
          shell: false,
          cwd,
          args: [
            "--no-pager",
            "--no-optional-locks",
            ...VcsProcess.WORKSPACE_GIT_HARDENED_CONFIG_ARGS,
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "submodule.recurse=false",
            ...args,
          ],
          env: {
            GIT_CONFIG: undefined,
            GIT_CEILING_DIRECTORIES: path.dirname(cwd),
            GIT_WORK_TREE: cwd,
            GIT_OPTIONAL_LOCKS: "0",
            GIT_TERMINAL_PROMPT: "0",
            GIT_NO_LAZY_FETCH: "1",
            GIT_NO_REPLACE_OBJECTS: "1",
            GIT_ALLOW_PROTOCOL: "",
          },
          maxOutputBytes: 32_768,
          timeoutMs: 5_000,
        })
        .pipe(Effect.mapError(unavailable));

    // Git can run configured hooks independently of hooksPath, and even status
    // can run a clean or process filter. Never turn config keys into arguments.
    const keys = yield* git(["config", "--includes", "--null", "--name-only", "--list"]);
    if (
      keys.stdoutTruncated ||
      keys.stdoutInvalidUtf8 ||
      keys.stdout
        .split("\0")
        .some(
          (key) =>
            key.startsWith("hook.") ||
            (operation === "git_status" &&
              /^filter\..*\.(clean|process)$/su.test(key) &&
              key !== "filter.lfs.clean" &&
              key !== "filter.lfs.process"),
        )
    ) {
      return yield* unavailable();
    }
    const result = yield* git(
      operation === "git_status"
        ? [
            "-c",
            "filter.lfs.process=",
            "-c",
            "filter.lfs.clean=",
            "-c",
            "filter.lfs.required=false",
            "-c",
            "status.submoduleSummary=false",
            "status",
            "--porcelain=v1",
            "--branch",
            "--ignore-submodules=all",
            "--no-renames",
            "--untracked-files=normal",
            "--",
            ".",
          ]
        : [
            "log",
            "-10",
            "--format=%s",
            "--no-show-signature",
            "--no-notes",
            "--no-decorate",
            "--no-patch",
            "--no-ext-diff",
            "--no-textconv",
            "--",
          ],
    );
    const rows = result.stdout.split("\n");
    if (rows.at(-1) === "" || result.stdoutTruncated) rows.pop();
    return bounded(operation, rows, result.stdoutTruncated);
  });
});
