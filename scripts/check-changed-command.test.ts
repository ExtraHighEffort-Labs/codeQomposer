import { expect, it } from "vite-plus/test";

import { changedFileBatches, stagedFileCommands } from "./check-changed-command.ts";

it("preserves all paths in order when a Windows file list exceeds the command limit", () => {
  const files = Array.from(
    { length: 960 },
    (_, i) => "apps/web/src/components/Thread and detail " + i + ".tsx",
  );
  const batches = changedFileBatches(files, "win32");
  expect(batches.length).toBeGreaterThan(1);
  expect(batches.flat()).toEqual(files);
  for (const batch of batches)
    expect(batch.map((path) => JSON.stringify(path)).join(" ").length).toBeLessThan(32767);
  expect(changedFileBatches(files, "linux")).toEqual([files]);
});

it("formats then lints every staged file within Windows' command length", () => {
  const files = Array.from(
    { length: 3_000 },
    (_, index) => `apps/web/src/a folder/file-${index}.ts`,
  );
  const commands = stagedFileCommands(files, "win32");
  expect(Math.max(...commands.map((command) => command.length))).toBeLessThan(32_767);
  for (const [offset, tool] of ["fmt", "scripts/lint-staged.ts"].entries()) {
    const own = commands.filter((_, index) => index % 2 === offset);
    expect(own.every((command) => command.includes(`"${tool}"`))).toBe(true);
    expect(own.flatMap((command) => command.match(/apps[^"]+/g) ?? [])).toEqual(files);
  }
});
