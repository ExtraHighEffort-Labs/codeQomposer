import type { DesignToken } from "@t3tools/contracts";

interface Declaration {
  readonly name: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

const DECLARATION = /(--[A-Za-z0-9_-]{1,64})\s*:\s*/y;

const isRootSelector = (selector: string) =>
  selector
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "")
    .split(",")
    .some((part) => [":root", "html"].includes(part.trim().toLowerCase()));

/** The custom properties of top-level `:root` rules, so a dark theme's own values are left alone. */
function rootDeclarations(css: string): ReadonlyArray<Declaration> {
  const found: Array<Declaration> = [];
  let depth = 0;
  let parens = 0;
  let inRoot = false;
  /** Where the current selector or declaration starts, past spaces and comments. */
  let start = -1;

  const flush = (end: number) => {
    if (depth === 1 && inRoot && start !== -1) {
      DECLARATION.lastIndex = start;
      const match = DECLARATION.exec(css);
      if (match?.[1] !== undefined) {
        const valueStart = Math.min(DECLARATION.lastIndex, end);
        const value = css.slice(valueStart, end).trimEnd();
        found.push({
          name: match[1],
          value,
          start: valueStart,
          end: valueStart + value.length,
        });
      }
    }
    start = -1;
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
    if (parens === 0 && (char === ";" || char === "}")) {
      flush(index);
      if (char === "}") depth = Math.max(0, depth - 1);
      continue;
    }
    if (parens === 0 && char === "{") {
      if (depth === 0) inRoot = start !== -1 && isRootSelector(css.slice(start, index));
      depth += 1;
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

const kindOf = (name: string, value: string): DesignToken["kind"] => {
  if (COLOR.test(value) || NAMED_COLOR.test(value)) return "color";
  if (LENGTH.test(value)) return "length";
  if (/^--font(?!-(?:size|weight|style))/.test(name) && !value.startsWith("var(")) return "font";
  return "other";
};

const REFERENCE = /var\(\s*(--[\w-]+)/gi;
// A value that is cut short leaves its references outside, where they count as used.
const PROPERTY = /(?<![\w-])(--[\w-]{1,64})\s*:([^;{}"'<>]*)/g;

const referencesIn = (text: string) => Array.from(text.matchAll(REFERENCE), ([, name]) => name!);

/** The variables of `css` that reach something the page draws. */
const usedNames = (css: string, html: string): ReadonlySet<string> => {
  const styles = html
    .split(/<style[^<>]*>/i)
    .slice(1)
    .map((rest) => rest.split(/<\/style/i, 1)[0]!);
  // The page's own styles come after tokens.css, so its root values win.
  const replaced = new Set(
    styles.flatMap((style) => rootDeclarations(style).map(({ name }) => name)),
  );
  const uses = new Map<string, Array<string>>();
  const collect = (text: string, skipped?: ReadonlySet<string>) =>
    referencesIn(
      text.replace(PROPERTY, (_, name: string, value: string) => {
        if (!skipped?.has(name)) {
          uses.set(name, [...(uses.get(name) ?? []), ...referencesIn(value)]);
        }
        return " ";
      }),
    );
  const used = new Set([...collect(css, replaced), ...collect(html)]);
  // A set also visits what is added while it is walked.
  for (const name of used) for (const next of uses.get(name) ?? []) used.add(next);
  for (const name of replaced) used.delete(name);
  return used;
};

/** With a page, each token also says whether that page uses it. */
export const readDesignTokens = (css: string, html = ""): ReadonlyArray<DesignToken> => {
  const tokens = new Map<string, DesignToken>();
  const used = html === "" ? null : usedNames(css, html);
  for (const { name, value } of rootDeclarations(css)) {
    if (value !== "" && value.length <= 256) {
      tokens.set(name, {
        name,
        value,
        kind: kindOf(name, value),
        ...(used === null ? {} : { used: used.has(name) }),
      });
    }
  }
  return [...tokens.values()];
};

/** Null when a token is missing, or a value would change how the rest of the file reads. */
export const setDesignTokens = (
  css: string,
  edits: ReadonlyArray<Pick<DesignToken, "name" | "value">>,
): string | null => {
  const before = rootDeclarations(css);
  const values = new Map(edits.map(({ name, value }) => [name, value.trim()]));
  const targets = [...values].map(([name, value]) => ({
    declaration: before.findLast((entry) => entry.name === name),
    value,
  }));
  let next = css;
  const ordered = targets.toSorted(
    (left, right) => (right.declaration?.start ?? 0) - (left.declaration?.start ?? 0),
  );
  for (const { declaration, value } of ordered) {
    if (declaration === undefined || value === "") return null;
    next = next.slice(0, declaration.start) + value + next.slice(declaration.end);
  }
  const after = rootDeclarations(next);
  const edited = new Map(targets.map(({ declaration, value }) => [declaration, value]));
  return after.length === before.length &&
    after.every(
      (entry, index) =>
        entry.name === before[index]!.name &&
        entry.value === (edited.get(before[index]) ?? before[index]!.value),
    )
    ? next
    : null;
};
