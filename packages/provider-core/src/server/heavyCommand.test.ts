import { describe, expect, it } from "vite-plus/test";
import { leaseShellCommand } from "./heavyCommand.ts";

const leased = (command: string, executable: string, assignments = "") =>
  `case "$(command -v ${executable})" in /*) ${assignments}"$T3_HEAVY_RUN" -- ${command};; *) ${assignments}${command};; esac`;

describe("leaseShellCommand", () => {
  it.each([
    ["npm run build", leased("npm run build", "npm")],
    [
      "cd apps/web && CI=1 pnpm test -- --run src/a.test.ts 2>&1 | grep -E 'fail|pass'",
      `cd apps/web && ${leased("pnpm test -- --run src/a.test.ts", "pnpm", "CI=1 ")} 2>&1 | grep -E 'fail|pass'`,
    ],
    [
      "vp run lint; npx playwright test > out.log",
      `${leased("vp run lint", "vp")}; ${leased("npx playwright test", "npx")} > out.log`,
    ],
    // A second lease in the same pipeline would wait on the first forever.
    [
      "npm test | npm run lint && tsc --noEmit",
      `${leased("npm test", "npm")} | npm run lint && ${leased("tsc --noEmit", "tsc")}`,
    ],
  ])("leases only the heavy parts of %s", (command, expected) => {
    expect(leaseShellCommand(command, "posix")).toBe(expected);
  });

  it.each([
    // Long-running or light.
    "npm run dev",
    "npm run test:watch",
    "vitest --watch",
    "vite",
    "tsc -w",
    "npm install",
    "eslint --version",
    "git commit -m 'npm test'",
    "echo npm test",
    // Already leased.
    '"$T3_HEAVY_RUN" -- npm test',
    // Syntax or arguments that a rewrite could change.
    "npm test &",
    "npm test $(cat files)",
    "npm test -- src/*.test.ts",
    "vitest run -t 'two words'",
    "(npm test)",
    "cat <<EOF\nnpm test\nEOF",
    `npm test${" ".repeat(5_000)}`,
  ])("leaves %j as written", (command) => {
    expect(leaseShellCommand(command, "posix")).toBeUndefined();
  });

  it("wraps only plain PowerShell statements", () => {
    expect(leaseShellCommand("npm run build", "powershell")).toBe(
      "if ((Get-Command npm -ErrorAction Ignore).CommandType -in 'Application','ExternalScript') { & $env:T3_HEAVY_RUN -- npm run build } else { npm run build }",
    );
    for (const command of ["npm test && npm run lint", "npm test -- --run", "npm test | more"]) {
      expect(leaseShellCommand(command, "powershell")).toBeUndefined();
    }
  });
});
