import { HEAVY_RUN_ENV } from "@t3tools/provider-core/server/heavyCommand";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";

const programName = (word: string) =>
  (word.split(/[\\/]/u).at(-1) ?? word).toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/u, "");

function unquote(text: string, bare: RegExp) {
  const rest = text.trim();
  const single = /^'([^']*)'$/u.exec(rest)?.[1];
  const double = /^"((?:[^"\\]|\\[\s\S])*)"$/u.exec(rest)?.[1];
  if (single !== undefined) return single;
  if (double !== undefined) return double.replaceAll(/\\(["\\$`])/gu, "$1");
  return /["']/u.test(rest[0] ?? "") || !bare.test(rest) ? null : rest;
}

type Shell = "posix" | "powershell" | "cmd";

/** The script inside `bash -lc`, `pwsh -Command` or `cmd /c`, or null when it can't be read. */
function shellScript(input: string): { readonly script: string; readonly shell?: Shell } | null {
  let script = input.trim();
  let shell: Shell | undefined;
  for (let depth = 0; depth < 3; depth++) {
    const [, quoted, plain, rest = ""] = /^(?:"([^"]+)"|(\S+))\s+([\s\S]+)$/u.exec(script) ?? [];
    const program = programName(quoted ?? plain ?? "");
    let inner: string | null;
    if (/^(?:ba|z|da)?sh$/u.test(program)) {
      const body = /^(?:-l\s+)?-l?c\s+([\s\S]+)$/u.exec(rest)?.[1];
      inner = body === undefined ? null : unquote(body, /^\S+$/u);
      shell = "posix";
    } else if (program === "pwsh" || program === "powershell") {
      const body =
        /^(?:-(?:nologo|noprofile|noninteractive|executionpolicy\s+\w+)\s+)*-c(?:ommand)?\s+([\s\S]+)$/iu.exec(
          rest,
        )?.[1];
      inner = body === undefined ? null : unquote(body, /^/u);
      shell = "powershell";
    } else if (program === "cmd") {
      const body = /^(?:\/[ds]\s+)*\/c\s+([\s\S]+)$/iu.exec(rest)?.[1];
      inner = body === undefined ? null : unquote(body, /^/u);
      shell = "cmd";
    } else return { script, ...(shell && { shell }) };
    if (inner === null) return null;
    script = inner.trim();
  }
  return null;
}

/**
 * The words of each command in an `&&` chain. Null for anything else, because a pipe, `;`, `||`
 * or substitution can hide a failed command behind a successful exit.
 */
function chainedCommands(script: string): string[][] | null {
  const text = script.replaceAll(/\s2>&1(?=\s|$)/gu, "");
  const commands: string[][] = [[]];
  let word: string | undefined;
  let quote = "";
  const endWord = () => {
    if (word !== undefined) commands.at(-1)?.push(word);
    word = undefined;
  };
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (char === quote) quote = "";
    else if (quote === "'") word = (word ?? "") + char;
    else if (char === "$" || char === "`" || char === "%") return null;
    // Kept as a Windows separator. Anything else after a backslash is an escape.
    else if (char === "\\" && !/[\w.@]/u.test(text[at + 1] ?? "")) return null;
    else if (quote) word = (word ?? "") + char;
    else if (char === '"' || char === "'") {
      quote = char;
      word ??= "";
    } else if (text.startsWith("&&", at)) {
      endWord();
      commands.push([]);
      at++;
    } else if (/[|;&<>()\r\n]/u.test(char) || (char === "#" && word === undefined)) return null;
    else if (/\s/u.test(char)) endWord();
    else word = (word ?? "") + char;
  }
  endWord();
  return quote ? null : commands;
}

const SCRIPT_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun", "vp", "vpr", "deno"]);
const LAUNCHERS = new Set(["npx", "bunx", "pnpx", "vpx"]);
const CHECK_SCRIPT = /^(?:tests?|lint|type-?check|check(?:-types)?|tsc)(?::[\w.-]+)*$/u;
const CHANGES_FILES = /(?:^|:)(?:fix|write|update|watch)(?::|$)/u;
const CHECK_TOOLS = new Set(
  "vitest jest mocha ava pytest tox tsc tsgo eslint oxlint mypy pyright phpunit rspec rubocop shellcheck ctest".split(
    " ",
  ),
);
const CHECK_SUBCOMMANDS: Readonly<Record<string, RegExp>> = {
  biome: /^(?:check|lint|ci)$/u,
  cargo: /^(?:test|check|clippy|nextest)$/u,
  cypress: /^run$/u,
  dotnet: /^test$/u,
  go: /^(?:test|vet)$/u,
  "golangci-lint": /^run$/u,
  gradle: /^(?:test|check)$/u,
  gradlew: /^(?:test|check)$/u,
  make: CHECK_SCRIPT,
  mix: /^test$/u,
  mvn: /^(?:test|verify)$/u,
  mvnw: /^(?:test|verify)$/u,
  node: /^--test$/u,
  playwright: /^test$/u,
  prettier: /^(?:--check|-c)$/u,
  ruff: /^check$/u,
  swift: /^test$/u,
};
/** These print something or stop before any check runs, and still exit 0. */
const RUNS_NOTHING =
  /^(?:--(?:help|version|list|listTests|list-tests|passWithNoTests|pass-with-no-tests|dry-run|collect-only|co|no-run|if-present|init|showConfig|print-config|just-print|exit-zero)(?:=.*)?|-h|-V)$/u;

function isCheck(words: readonly string[]): boolean {
  const program = programName(words[0] ?? "");
  let rest = words.slice(1);
  if (LAUNCHERS.has(program)) {
    return isCheck(rest.filter((word, index) => index > 0 || !/^(?:-y|--yes)$/u.test(word)));
  }
  if ((program === "uv" || program === "poetry") && rest[0] === "run")
    return isCheck(rest.slice(1));
  if (program === "bundle" && rest[0] === "exec") return isCheck(rest.slice(1));
  if (/^(?:python[\d.]*|py)$/u.test(program)) {
    return rest[0] === "-m" && /^(?:pytest|unittest|mypy)$/u.test(rest[1] ?? "");
  }
  if (SCRIPT_RUNNERS.has(program)) {
    if (rest[0] === "exec") return isCheck(rest.slice(rest[1] === "--" ? 2 : 1));
    if (rest[0] === "run") rest = rest.slice(1);
    while (rest[0]?.startsWith("-")) {
      rest = rest.slice(/^(?:--filter|-F|--workspace|-w)$/u.test(rest[0]) ? 2 : 1);
    }
    const name = rest[0] ?? "";
    return CHECK_SCRIPT.test(name) && !CHANGES_FILES.test(name);
  }
  if (program === "make" && rest.includes("-n")) return false;
  return CHECK_TOOLS.has(program) || (CHECK_SUBCOMMANDS[program]?.test(rest[0] ?? "") ?? false);
}

/** Another folder's tests say nothing about this commit. */
function staysInside(root: string, word: string) {
  const value = word.slice(word.startsWith("-") ? word.indexOf("=") + 1 : 0);
  if (value.split(/[\\/]/u).includes("..") || value.startsWith("~")) return false;
  return !/^(?:[a-z]:|[\\/])/iu.test(value) || isSameOrInsideProjectPath(root, value);
}

/** The lease prefixes agents are told to use, matched as text because no variable is expanded. */
const LEASE_PREFIXES = [
  ["posix", `"$${HEAVY_RUN_ENV}" -- `],
  ["powershell", `& $env:${HEAVY_RUN_ENV} -- `],
] as const;
// The Windows launcher passes these on through cmd.exe, where `x&exit 0` would fake a pass.
const LEASED_WORD = /^[\w ./\\:=,@+()[\]{}*?-]*$/u;

/**
 * The test, lint or type check a worker ran, without its shell or lease wrapper, or null. It
 * recognizes known tools rather than ruling others out, so an unknown command never counts.
 */
export function ticketCheckCommand(root: string, input: string): string | null {
  const read = shellScript(input);
  if (!read) return null;
  const lease = LEASE_PREFIXES.find(
    ([shell, prefix]) =>
      (read.shell === undefined || read.shell === shell) && read.script.startsWith(prefix),
  );
  const script = lease ? read.script.slice(lease[1].length) : read.script;
  const commands = chainedCommands(script);
  if (!script || !commands) return null;
  if (lease) {
    // The helper runs one program, so an assignment or a second command is not its work.
    const [words = [], ...others] = commands;
    if (others.length || !isCheck(words) || !words.every((word) => LEASED_WORD.test(word)))
      return null;
  }
  let found = false;
  for (const command of commands) {
    const start = command.findIndex((word) => !/^[A-Z_][A-Z0-9_]*=/u.test(word));
    const words = start === -1 ? [] : command.slice(start);
    if (!words.length || !words.every((word) => staysInside(root, word))) return null;
    if (words[0] === "cd" && words.length === 2) continue;
    if (!isCheck(words) || words.some((word) => RUNS_NOTHING.test(word))) return null;
    found = true;
  }
  return found ? script : null;
}
