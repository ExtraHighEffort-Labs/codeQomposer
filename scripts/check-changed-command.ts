import * as NodeURL from "node:url";

// Keep room for Node, the CLI path, flags and quoting within CreateProcess's 32,767 UTF-16 units.
export function changedFileBatches(files: readonly string[], platform: NodeJS.Platform) {
  if (!files.length) return [];
  if (platform !== "win32") return [files];
  const batches: string[][] = [];
  let current: string[] = [];
  let length = 0;
  for (const file of files) {
    const cost = file.length + 3;
    if (length + cost > 24_000 && current.length) {
      batches.push(current);
      current = [];
      length = 0;
    }
    current.push(file);
    length += cost;
  }
  if (current.length) batches.push(current);
  return batches;
}

export function vitePlusCommand(
  args: ReadonlyArray<string>,
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone Node tooling has no Effect runtime; tests pass the platform explicitly.
  platform: NodeJS.Platform = process.platform,
): [command: string, args: Array<string>] {
  // Windows cannot spawn the package manager's vp.cmd shim without a shell.
  // Use Vite+'s exported JS entry with this Node instead, keeping paths and
  // arguments literal. Resolve here, not from the patch check's temporary cwd.
  if (platform === "win32") {
    return [
      process.execPath,
      [NodeURL.fileURLToPath(import.meta.resolve("vite-plus/bin")), ...args],
    ];
  }
  return ["vp", [...args]];
}

/** The pre-commit format and lint commands, as strings the `staged` config splits on quotes. */
export function stagedFileCommands(
  files: readonly string[],
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone Node tooling has no Effect runtime; tests pass the platform explicitly.
  platform: NodeJS.Platform = process.platform,
) {
  const quoted = (command: ReadonlyArray<string>) => command.map((part) => `"${part}"`).join(" ");
  return changedFileBatches(files, platform).flatMap((batch) => [
    quoted(vitePlusCommand(["fmt", "--no-error-on-unmatched-pattern", ...batch], platform).flat()),
    quoted([process.execPath, "scripts/lint-staged.ts", ...batch]),
  ]);
}
