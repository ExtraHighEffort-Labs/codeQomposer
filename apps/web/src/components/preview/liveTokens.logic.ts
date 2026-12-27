import type { DesignToken, ProjectEntry } from "@t3tools/contracts";

import type { FileSaveOperations } from "../files/fileSaveCoordinator";

/** One variable in one place of the file, since a dark theme sets the same names again. */
export interface TokenTarget {
  readonly scope: string;
  readonly name: string;
}

interface Declaration extends TokenTarget {
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

export interface TokenScope {
  /** The selectors and at-rules around the variables, as `@media (…) › :root`. */
  readonly label: string;
  readonly tokens: readonly DesignToken[];
}

const NAME = /(--[A-Za-z0-9_-]{1,64})\s*:/y;
const PASSES_THROUGH = /^@(?:layer|media|supports|container|variant)\b/i;
// The root itself, however it is qualified, but nothing inside it, as in `:root.dark .card`.
const ROOT = /^(?:&|:root|html|body|:host)(?:[.:#][^\s>+~.:#[]*|\[[^\]]*\])*$/i;
const THEME_CLASS =
  /^(?:\.(?:dark|light|theme-[\w-]+|[\w-]+-theme)|\[data-[\w-]*(?:theme|mode|scheme)[^\]]*\])$/i;

function withoutArguments(selector: string): string {
  let text = selector;
  for (;;) {
    const next = text.replace(/\([^()]*\)/g, "");
    if (next === text) return text;
    text = next;
  }
}

/** A theme's own blocks. A component that keeps variables for itself is not one. */
function isThemeBlock(preludes: readonly string[]): boolean {
  let themed = false;
  for (const prelude of preludes) {
    if (PASSES_THROUGH.test(prelude)) continue;
    if (
      !/^@theme\b/i.test(prelude) &&
      !withoutArguments(prelude)
        .split(",")
        .some((part) => ROOT.test(part.trim()) || THEME_CLASS.test(part.trim()))
    )
      return false;
    themed = true;
  }
  return themed;
}

function themeDeclarations(css: string): readonly Declaration[] {
  const found: Declaration[] = [];
  const preludes: string[] = [];
  let theme = false;
  let parens = 0;
  /** The current selector or declaration, without the spaces and comments around it. */
  let start = -1;
  let end = -1;

  const readDeclaration = () => {
    if (!theme || start === -1) return;
    NAME.lastIndex = start;
    const name = NAME.exec(css)?.[1];
    if (name === undefined) return;
    const text = css.slice(NAME.lastIndex, end);
    const valueStart = NAME.lastIndex + /^(?:\s|\/\*[\s\S]*?\*\/)*/.exec(text)![0].length;
    const value = css.slice(valueStart, end).replace(/\s*!\s*important$/i, "");
    found.push({
      scope: preludes.join(" › "),
      name,
      value,
      start: valueStart,
      end: valueStart + value.length,
    });
  };

  for (let index = 0; index < css.length; index += 1) {
    const char = css[index]!;
    if (char === "/" && css[index + 1] === "*") {
      const close = css.indexOf("*/", index + 2);
      if (close === -1) break;
      index = close + 1;
      continue;
    }
    if (/\s/.test(char)) continue;
    if (parens === 0 && (char === ";" || char === "{" || char === "}")) {
      if (char === "{") {
        const prelude = start === -1 ? "" : css.slice(start, end);
        preludes.push(
          prelude
            .replace(/\/\*[\s\S]*?\*\//g, "")
            .replace(/\s+/g, " ")
            .trim(),
        );
      } else {
        readDeclaration();
        if (char === "}") preludes.pop();
      }
      if (char !== ";") theme = isThemeBlock(preludes);
      start = -1;
      continue;
    }
    if (start === -1) start = index;
    if (char === "\\") index += 1;
    else if (char === "(") parens += 1;
    else if (char === ")") parens = Math.max(0, parens - 1);
    else if (char === '"' || char === "'") {
      for (index += 1; index < css.length && css[index] !== char; index += 1) {
        if (css[index] === "\n") break;
        if (css[index] === "\\") index += 1;
      }
    }
    end = index + 1;
  }
  return found;
}

const COLOR = /^(?:#[0-9a-f]{3,8}$|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\()/i;
const NAMED_COLOR = /^(?:black|white|transparent|currentcolor)$/i;
const LENGTH_UNIT =
  "(?:%|(?:px|cm|mm|q|in|pt|pc|r?(?:em|ex|ch|cap|ic|lh)|[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max))\\b)";
// Angles, times and grid fractions are numbers with a unit too, but no size takes them.
const LENGTH = new RegExp(
  `^(?:[-+]?(?:\\d+\\.?\\d*|\\.\\d+)${LENGTH_UNIT}|(?:calc|clamp|max|min)\\((?=.*(?:[\\d.]${LENGTH_UNIT}|var\\()).*\\))$`,
  "i",
);

// Matches what the server calls each kind in a design's own tokens.css.
function kindOf(name: string, value: string): DesignToken["kind"] {
  if (COLOR.test(value) || NAMED_COLOR.test(value)) return "color";
  if (LENGTH.test(value)) return "length";
  if (/^--font(?!-(?:size|weight|style))/.test(name) && !value.startsWith("var(")) return "font";
  return "other";
}

/** The colors, sizes and fonts a person can change here, by where the file sets them. */
export function readTokenScopes(css: string): readonly TokenScope[] {
  const scopes = new Map<string, Map<string, DesignToken>>();
  for (const { scope, name, value } of themeDeclarations(css)) {
    const tokens = scopes.get(scope) ?? new Map<string, DesignToken>();
    scopes.set(scope, tokens);
    // The last one of a name is the one in effect, whatever its kind.
    tokens.set(name, { name, value, kind: kindOf(name, value) });
  }
  return [...scopes].flatMap(([label, all]) => {
    const tokens = [...all.values()].filter(
      ({ kind, value }) => kind !== "other" && value.length <= 256 && !value.includes("/*"),
    );
    return tokens.length === 0 ? [] : [{ label, tokens }];
  });
}

const findToken = (declarations: readonly Declaration[], { scope, name }: TokenTarget) =>
  declarations.findLast((entry) => entry.scope === scope && entry.name === name);

/** Null when the variable is missing, or its new value would change how the rest reads. */
export function replaceToken(css: string, target: TokenTarget, value: string): string | null {
  const before = themeDeclarations(css);
  const token = findToken(before, target);
  if (token === undefined || value === "") return null;
  const next = css.slice(0, token.start) + value + css.slice(token.end);
  const after = themeDeclarations(next);
  return after.length === before.length &&
    after.every((entry, index) => {
      const old = before[index]!;
      return (
        entry.scope === old.scope &&
        entry.name === old.name &&
        entry.value === (old === token ? value : old.value)
      );
    })
    ? next
    : null;
}

export type TokenSaveResult =
  | { readonly status: "saved"; readonly css: string; readonly previous: string }
  /** Someone else gave the variable a value this person has not seen. */
  | { readonly status: "changed"; readonly current: string }
  | { readonly status: "missing" | "readonly" | "failed" };

const WRITE_ATTEMPTS = 4;

/**
 * Puts one value in the file as it is on disk now, so edits made elsewhere in it stay. It replaces
 * only the values in `replaces`, which are those the person saw while choosing the new one.
 */
export async function saveToken(
  operations: FileSaveOperations,
  target: TokenTarget,
  value: string,
  replaces: readonly string[],
): Promise<TokenSaveResult> {
  try {
    let refused: string | null = null;
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      if (!operations.canPersist()) return { status: "readonly" };
      const disk = await operations.read();
      if (!operations.canPersist() || disk?.readOnly) return { status: "readonly" };
      if (!disk || disk.truncated || disk.exists === false) return { status: "failed" };
      const css = disk.contents;
      // The server turned the write down although nothing changed, as for a hard-linked file.
      if (css === refused) return { status: "failed" };
      const current = findToken(themeDeclarations(css), target)?.value;
      if (current === undefined) return { status: "missing" };
      if (current === value) return { status: "saved", css, previous: current };
      if (!replaces.includes(current)) return { status: "changed", current };
      const next = replaceToken(css, target, value);
      if (next === null) return { status: "failed" };
      const written = await operations.write(next, css);
      if (written === "saved") return { status: "saved", css: next, previous: current };
      if (written !== "conflict") return { status: "failed" };
      refused = css;
    }
  } catch {
    // Answered below: a lost connection leaves the value with the person.
  }
  return { status: "failed" };
}

export const TOKEN_FILE_NAME = "tokens.css";
/** Files read to find the ones with variables. */
export const TOKEN_FILE_LIMIT = 20;

const isTokenFile = (path: string) => path.slice(path.lastIndexOf("/") + 1) === TOKEN_FILE_NAME;

/** `tokens.css` first, then CSS with a root or theme block, nearest to the project's root. */
export function tokenFileCandidates(
  named: readonly ProjectEntry[],
  matched: readonly { readonly path: string }[],
): readonly string[] {
  const paths = new Set([
    ...named.filter(({ path, ignored }) => !ignored && isTokenFile(path)).map(({ path }) => path),
    ...matched.map(({ path }) => path),
  ]);
  const depth = (path: string) => path.split("/").length;
  return [...paths]
    .filter((path) => !path.split("/").includes("node_modules"))
    .toSorted(
      (left, right) =>
        Number(isTokenFile(right)) - Number(isTokenFile(left)) ||
        depth(left) - depth(right) ||
        left.localeCompare(right),
    );
}
