/** The lease helper of the live session; see apps/server/src/headroom/HeavyLeaseProtocol.ts. */
export const HEAVY_RUN_ENV = "T3_HEAVY_RUN";

const TASK =
  /^(?:build|test|tests|lint|typecheck|type-check|check|e2e|coverage)(?:[:._-][A-Za-z0-9]+)*$/;
const LONG_RUNNING =
  /(?:^|[:._-])(?:watch|dev|serve|server|start|preview|ui|open|debug)(?:$|[:._-])/;
const LIGHT_OR_INTERACTIVE_FLAG =
  /^(?:-h|--help|--version|--(?:watch|watchAll|ui|open|serve|headed|debug|inspect|inspect-brk)(?:=.*)?)$/;

type Args = ReadonlyArray<string>;

const isTask = (word: string | undefined) =>
  word !== undefined && TASK.test(word) && !LONG_RUNNING.test(word);

const oneOf =
  (...names: ReadonlyArray<string>) =>
  (args: Args) =>
    args[0] !== undefined && names.includes(args[0]);

const always = () => true;
const notWatching = (args: Args) => !args.includes("-w");
const runsPytest = (args: Args) => args[0] === "-m" && args[1] === "pytest";

const TOOLS = new Map<string, (args: Args) => boolean>([
  ["vitest", (args) => notWatching(args) && !oneOf("watch", "dev", "list", "init")(args)],
  ["jest", notWatching],
  ["mocha", notWatching],
  ["tsc", notWatching],
  ["eslint", always],
  ["oxlint", always],
  ["knip", always],
  ["biome", oneOf("check", "lint", "ci")],
  ["webpack", (args) => notWatching(args) && !oneOf("serve", "watch")(args)],
  ["rollup", notWatching],
  ["vite", (args) => notWatching(args) && args[0] === "build"],
  ["next", oneOf("build")],
  ["astro", oneOf("build", "check")],
  ["playwright", oneOf("test")],
  ["cypress", oneOf("run")],
  ["turbo", (args) => isTask(args[0] === "run" ? args[1] : args[0])],
  ["vp", (args) => isTask(args[0] === "run" ? args[1] : args[0])],
  ["cargo", oneOf("build", "test", "check", "clippy", "bench")],
  ["go", oneOf("build", "test", "vet")],
  ["swift", oneOf("build", "test")],
  ["dotnet", oneOf("build", "test", "publish")],
  ["mvn", (args) => args.some((arg) => /^(?:compile|test|package|verify|install)$/.test(arg))],
  ["gradle", (args) => args.some((arg) => arg === "assemble" || isTask(arg))],
  ["make", (args) => isTask(args[0])],
  ["pytest", always],
  ["python", runsPytest],
  ["python3", runsPytest],
]);

const isTool = (argv: Args) => {
  const [name, ...args] = argv;
  return name !== undefined && TOOLS.get(name)?.(args) === true;
};

/** Builds, tests, lints and browser runs that end by themselves. Anything unclear is not heavy. */
export function isHeavyCommand(argv: Args): boolean {
  const [executable, ...args] = argv;
  if (executable === undefined || args.some((arg) => LIGHT_OR_INTERACTIVE_FLAG.test(arg))) {
    return false;
  }
  const name = executable.replace(/\.(?:cmd|exe)$/i, "");
  switch (name) {
    case "npx":
    case "bunx":
      return isTool(args);
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
      if (args[0] === "run" || args[0] === "run-script") return isTask(args[1]);
      if (args[0] === "exec") return isTool(args.slice(args[1] === "--" ? 2 : 1));
      if (args[0] === "test") return true;
      // npm has no shorthand for other scripts, and `bun build` is a bundler of its own.
      if (name === "npm" || name === "bun") return false;
      return isTask(args[0]) || isTool(args);
    default:
      return isTool([name, ...args]);
  }
}

// Longer scripts are generated files, and the segment pattern backtracks over blank runs.
const MAX_SCRIPT_LENGTH = 4_000;
// Words that no shell expands and that cmd.exe hands through the Windows launcher unchanged.
const POSIX_WORD = /^[A-Za-z0-9_@+=:,./-]+$/;
const POWERSHELL_WORD = /^[A-Za-z0-9_+=:./-]+$/;
// Indent, variable assignments, the command itself, then redirects.
const SEGMENT =
  /^(\s*)((?:[A-Za-z_]\w*=[A-Za-z0-9_@+=:,./-]*[ \t]+)*)(.*?)((?:\s+(?:\d?>>?|&>>?)[ \t]*(?:&\d|[A-Za-z0-9_./-]+))*\s*)$/s;

/** Same length as `source`, with quoted text blanked so operators inside it do not count. */
const maskQuotes = (source: string) =>
  source.replace(/'[^']*'|"[^"$`\\]*"/g, (quoted) => "\u0001".repeat(quoted.length));

// A function or alias, such as a lazily loaded npm, exists only in the calling shell and still wins.
const leasedPosix = (assignments: string, command: string, executable: string) =>
  `case "$(command -v ${executable})" in /*) ${assignments}"$${HEAVY_RUN_ENV}" -- ${command};; *) ${assignments}${command};; esac`;

const leasedPowerShell = (command: string, executable: string) =>
  `if ((Get-Command ${executable} -ErrorAction Ignore).CommandType -in 'Application','ExternalScript') { & $env:${HEAVY_RUN_ENV} -- ${command} } else { ${command} }`;

/**
 * Runs the heavy commands of a shell script through the session's lease helper. Undefined when
 * there are none, or when the script uses syntax this cannot split with certainty.
 */
export function leaseShellCommand(
  source: string,
  shell: "posix" | "powershell",
): string | undefined {
  if (source.length > MAX_SCRIPT_LENGTH) return undefined;
  const masked = maskQuotes(source);
  if (/['"`$\\#(){}<\r]|;;|\|&/.test(masked)) return undefined;
  // A lone & puts work in the background, where it would hold a lease nobody waits for.
  if (masked.replace(/&&|>&\d|&>>?/g, "").includes("&")) return undefined;

  const parts = masked.split(/(\|\||&&|[;|\n])/);
  // `if` is a statement in PowerShell, so it cannot join a pipeline or an && chain.
  if (shell === "powershell" && parts.some((part) => /^(?:\|\|?|&&)$/.test(part))) return undefined;

  let offset = 0;
  let output = "";
  let leased = false;
  let pipelineLeased = false;
  for (const [index, part] of parts.entries()) {
    const original = source.slice(offset, offset + part.length);
    offset += part.length;
    output += original;
    if (index % 2 === 1) {
      if (part !== "|") pipelineLeased = false;
      continue;
    }
    // Two leases in one pipeline could wait on each other.
    if (pipelineLeased) continue;
    const [, indent = "", assignments = "", command = "", redirects = ""] =
      SEGMENT.exec(part) ?? [];
    const words = command.split(/[ \t]+/);
    const executable = words[0]!;
    const word = shell === "posix" ? POSIX_WORD : POWERSHELL_WORD;
    if (!words.every((value) => word.test(value)) || !isHeavyCommand(words)) continue;
    if (
      shell === "powershell" &&
      // PowerShell takes a bare -- away from script shims, and has no assignment prefix.
      (words.includes("--") || assignments !== "" || redirects.trim() !== "")
    ) {
      continue;
    }
    const wrapped =
      shell === "posix"
        ? leasedPosix(assignments, command, executable)
        : leasedPowerShell(command, executable);
    output = `${output.slice(0, output.length - original.length)}${indent}${wrapped}${redirects}`;
    leased = true;
    pipelineLeased = true;
  }
  return leased ? output : undefined;
}
