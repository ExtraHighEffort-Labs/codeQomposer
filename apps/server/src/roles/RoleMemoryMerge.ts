import { ROLE_MEMORY_LIMIT } from "@t3tools/contracts";

export interface MemoryItems {
  readonly decisions: readonly string[];
  readonly active: readonly string[];
  readonly gotchas: readonly string[];
  /** Saved active work that is done or has new wording in `active`. Nothing else removes any. */
  readonly finished?: readonly string[];
}
type Section = "decisions" | "active" | "gotchas";
type Lists = Record<Section, string[]>;

const OPEN = "<!-- cq:auto-memory -->";
const CLOSE = "<!-- /cq:auto-memory -->";
const TITLES = {
  decisions: "Decisions",
  active: "Active work",
  gotchas: "Gotchas",
} as const satisfies Record<Section, string>;
const SECTIONS = ["decisions", "active", "gotchas"] as const satisfies readonly Section[];
export const ITEMS_PER_PASS = 6;
const ACTIVE_ITEMS = 12;
const BULLETS_PER_SECTION = 40;
const ITEM_LENGTH = 240;

const REMOVED = "[removed]";
const PRIVATE_VALUES = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
  /\b(?:sk-|sk_live_|pk_live_|rk_live_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|xapp-|npm_|hf_|AIza|AKIA|ASIA)[\w-]{8,}/g,
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g,
  /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/@:]*:[^\s/@]+@\S+/gi,
  /\b(?:bearer|basic)\s+(?=\S*\d)[\w.~+/=-]{16,}/gi,
  /(?:password|passwd|passphrase)["'`*]*\s*[:=]\s*["'`*]*[^\s"'`*]{4,}/gi,
  /(?:password|passwd|passphrase|secret|token|credential|(?:api|access|private)[ _-]?key)s?["'`*]*\s*(?:[:=]|\bis\b)\s*["'`*]*(?=[^\s"'`*]*\d)[^\s"'`*]{6,}/gi,
  // Forty hex characters are a commit, which memory may name.
  /(?<![\w+/-])(?![a-f0-9]{40}(?![A-Za-z0-9]))(?=(?:[A-Za-z+]*\d){4})(?=[\d+]*[A-Za-z])[A-Za-z0-9+]{32,}={0,2}/g,
  /\b(?!git@)[\w.%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})*\.[a-z]{2,}\b/gi,
  /\b\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,4}\b|\b\d{3}-\d{2}-\d{4}\b/g,
];

/** Blanks credentials, email addresses and card or social security numbers. */
export const withoutPrivateValues = (text: string) =>
  PRIVATE_VALUES.reduce((result, pattern) => result.replace(pattern, REMOVED), text);

export function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  const space = cut.lastIndexOf(" ");
  return `${cut
    .slice(0, space > limit / 2 ? space : undefined)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd()}…`;
}

/** One safe Markdown line, or an empty string when the text must not be kept. */
function cleanItem(raw: string) {
  let text = raw
    .slice(0, 4_000)
    .toWellFormed()
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim();
  const checked = withoutPrivateValues(text);
  if (checked !== text || text.includes(REMOVED)) return "";
  // Removing one delimiter can form another from the text around it.
  for (let before = ""; before !== text;) {
    before = text;
    text = text.replace(/<!--|--!?>|`{3,}|~{3,}/g, "").replace(/ {2,}/g, " ");
  }
  text = text
    .trim()
    .replace(/^(?:[-*+>]\s+|#{1,6}\s+|\d{1,3}[.)]\s+|\[[ x]\]\s+)+/i, "")
    .replace(/!\[/g, "[")
    .replace(/`[^`]+`|(?<!\\)<(?=[a-z/!?])/gi, (match) => (match === "<" ? "\\<" : match))
    .trim();
  return /[\p{L}\p{N}]/u.test(text) ? clip(text, ITEM_LENGTH) : "";
}

const comparable = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[`*_~\\"'“”‘’]/g, "")
    .trim()
    .replace(/^(?:[-+>]\s+|#{1,6}\s+|\d{1,3}[.)]\s+|\[[ x]\]\s+)+/, "")
    .replace(/^(?:decision|decided|constraint|gotcha|warning|note):\s*/, "")
    .replace(/\s+/g, " ")
    .replace(/[\s.,;:!…]+$/, "")
    .trim();

/** Every line and sentence of the user's own text, including sentences wrapped over lines. */
function statements(text: string) {
  const paragraphs = text.split(/(?:\r\n|\r(?!\n)|\n)[ \t]*(?:\r\n?|\n)/);
  const lines = text.split(/\r\n?|\n/);
  return new Set(
    [...lines, ...paragraphs]
      .flatMap((part) => [part, ...part.split(/(?<=[.!?])\s+/)])
      .map(comparable)
      .filter(Boolean),
  );
}

interface Part {
  readonly section: Section;
  readonly heading: number;
  /** The first line after the section. */
  end: number;
  /** The last line in the section that is not blank. */
  last: number;
}

interface Bullet {
  readonly line: number;
  readonly section: Section;
  readonly text: string;
  readonly key: string;
}

interface Note {
  /** Every line with its own ending, so the text joins back to exactly what was read. */
  readonly lines: readonly string[];
  readonly block: { readonly open: number; readonly close: number } | null;
  readonly parts: readonly Part[];
  /** Lines a pass wrote or could have written. Everything else belongs to a person. */
  readonly bullets: readonly Bullet[];
}

/** Marks each line of a closed code fence. An unclosed one would hide the rest of the note. */
function fencedLines(texts: readonly string[]) {
  const fenced = texts.map(() => false);
  for (let line = 0; line < texts.length; line++) {
    const fence = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}(?!.*`)|~{3,})/.exec(
      texts[line]!,
    )?.[1];
    if (!fence) continue;
    const close = texts.findIndex((text, index) => {
      const end = index > line && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(text)?.[1];
      return end && end.startsWith(fence);
    });
    if (close === -1) continue;
    fenced.fill(true, line, close + 1);
    line = close;
  }
  return fenced;
}

/** The last opening marker directly followed by a closing one. Stray markers count as user text. */
function findBlock(texts: readonly string[], fenced: readonly boolean[]) {
  let open: number | null = null;
  let block: Note["block"] = null;
  for (const [line, text] of texts.entries()) {
    const marker = fenced[line]
      ? null
      : /^ {0,3}<!--[ \t]*(\/?)cq:auto-memory[ \t]*-->[ \t]*$/.exec(text);
    if (!marker) continue;
    if (!marker[1]) open = line;
    else if (open !== null) {
      block = { open, close: line };
      open = null;
    }
  }
  return block;
}

function readNote(content: string): Note {
  const lines = content.split(/(?<=\r\n|\r(?!\n)|\n)/);
  const texts = lines.map((line) => line.replace(/^\uFEFF|[\r\n]+$/g, ""));
  const fenced = fencedLines(texts);
  const block = findBlock(texts, fenced);
  const parts: Part[] = [];
  const bullets: Bullet[] = [];
  if (!block) return { lines, block, parts, bullets };

  /** A wrapped line, a nested list or a second paragraph makes a bullet someone's own. */
  const continues = (line: number) => {
    let next = line + 1;
    while (next < block.close && !texts[next]!.trim()) next++;
    if (next === block.close) return false;
    return next === line + 1
      ? !/^(?:[-*+][ \t]|#{1,6}(?:[ \t]|$))/.test(texts[next]!)
      : /^[ \t]/.test(texts[next]!);
  };
  let part: Part | undefined;
  for (let line = block.open + 1; line < block.close; line++) {
    const text = texts[line]!;
    const heading = fenced[line] ? undefined : /^#{1,6}[ \t]+(.+?)[ \t]*$/.exec(text)?.[1];
    if (heading !== undefined) {
      const section = SECTIONS.find((name) => TITLES[name].toLowerCase() === heading.toLowerCase());
      part = section && { section, heading: line, end: line + 1, last: line };
      if (part) parts.push(part);
      continue;
    }
    if (!part) continue;
    part.end = line + 1;
    if (text.trim()) part.last = line;
    const item = fenced[line] ? undefined : /^- (\S.*)$/.exec(text)?.[1];
    if (item !== undefined && cleanItem(item) === item && !continues(line)) {
      bullets.push({ line, section: part.section, text: item, key: comparable(item) });
    }
  }
  return { lines, block, parts, bullets };
}

const listed = ({ bullets }: Note, section: Section) =>
  bullets.filter((bullet) => bullet.section === section);

/** The unfinished work a pass may change. */
export const activeItems = (content: string): readonly string[] =>
  listed(readNote(content), "active").map(({ text }) => text);

/** Names each automatic item, so a later read can tell which ones a person removed. */
export const itemKeys = (content: string): readonly string[] =>
  readNote(content).bullets.map(({ key }) => key);

/** The note without the dropped lines and with new bullets below each section's own. */
function write(content: string, note: Note, drop: ReadonlySet<number>, add: Lists) {
  const { lines, block, parts, bullets } = note;
  const eol = /\r\n|\r|\n/.exec(content)?.[0] ?? "\n";
  const bulleted = (items: readonly string[]) => items.map((item) => `- ${item}${eol}`);
  const titled = (name: Section) => [`## ${TITLES[name]}${eol}`, ...bulleted(add[name])];
  if (!block) {
    const lead =
      !content.trim() || /(?:\r\n|\r(?!\n)|\n)[ \t]*(?:\r\n?|\n)$/.test(content)
        ? ""
        : /[\r\n]$/.test(content)
          ? eol
          : eol + eol;
    const sections = SECTIONS.filter((name) => add[name].length > 0).map((name) =>
      titled(name).join(""),
    );
    return `${content}${lead}${OPEN}${eol}${sections.join(eol)}${CLOSE}${eol}`;
  }

  const removed = new Set(drop);
  const after = new Map<number, string[]>();
  const before = new Map<number, string[]>();
  // A heading a pass wrote goes with its last bullet and one blank line beside it.
  for (const { section, heading, end } of parts) {
    if (add[section].length > 0 || lines[heading]!.trimEnd() !== `## ${TITLES[section]}`) continue;
    const rest = lines.slice(heading + 1, end).map((line, index) => ({
      dropped: drop.has(heading + 1 + index),
      blank: !line.trim(),
    }));
    if (!rest.some(({ dropped }) => dropped)) continue;
    if (!rest.every(({ dropped, blank }) => dropped || blank)) continue;
    removed.add(heading);
    const blank = [end - 1, heading - 1].find((line) => line > block.open && !lines[line]!.trim());
    if (blank !== undefined) removed.add(blank);
  }
  for (const [index, name] of SECTIONS.entries()) {
    if (add[name].length === 0) continue;
    const own = parts.findLast(({ section }) => section === name);
    if (own) {
      const line = bullets.findLast(({ section }) => section === name)?.line ?? own.last;
      after.set(line, bulleted(add[name]));
      continue;
    }
    const next = parts.find(
      ({ section, heading }) => SECTIONS.indexOf(section) > index && !removed.has(heading),
    );
    const line = next?.heading ?? block.close;
    before.set(line, [...(before.get(line) ?? []), ...titled(name), eol]);
  }

  const out: string[] = [];
  for (const [index, line] of lines.entries()) {
    const section = before.get(index);
    if (section) {
      const above = out.at(-1)!;
      if (above.trim() && out.length > block.open + 1) out.push(eol);
      out.push(...(index === block.close ? section.slice(0, -1) : section));
    }
    if (!removed.has(index)) out.push(line);
    out.push(...(after.get(index) ?? []));
  }
  return out.join("");
}

export interface MergedMemory {
  readonly content: string;
  /** New items left out because the note is full. */
  readonly omitted: number;
}

/**
 * Adds what a pass found to the automatic block and leaves every line a person wrote alone. Only
 * `finished` removes saved work. Returns the same text when nothing is new or nothing new fits.
 */
export function mergeMemory(
  content: string,
  items: MemoryItems,
  isErased: (key: string) => boolean = () => false,
): MergedMemory {
  if (content.length > ROLE_MEMORY_LIMIT) return { content, omitted: 0 };
  const note = readNote(content);
  const { lines, block, parts, bullets } = note;
  const automatic = new Set([
    ...(block ? [block.open, block.close] : []),
    ...parts.map(({ heading }) => heading),
    ...bullets.map(({ line }) => line),
  ]);
  const taken = statements(
    lines.map((line, index) => (automatic.has(index) ? "\n" : line)).join(""),
  );
  for (const { section, key } of bullets) if (section !== "active") taken.add(key);
  const pick = (candidates: readonly string[], limit: number) => {
    const kept: string[] = [];
    let left = 0;
    for (const candidate of candidates) {
      const item = cleanItem(candidate);
      const key = comparable(item);
      if (!key || taken.has(key) || isErased(key)) continue;
      taken.add(key);
      if (kept.length < limit) kept.push(item);
      else left++;
    }
    return { kept, left };
  };

  const saved = listed(note, "active");
  const wanted = items.active
    .filter((item) => item.trim())
    .map((item) => comparable(cleanItem(item)));
  const finished = new Set((items.finished ?? []).map((item) => comparable(cleanItem(item))));
  // An item both listed and finished is unclear, and new wording that cannot be kept replaces nothing.
  const done = wanted.includes("")
    ? []
    : saved.filter(({ key }) => finished.has(key) && !wanted.includes(key));
  const kept = saved.filter((item) => !done.includes(item));
  for (const { key } of kept) taken.add(key);
  const active = pick(items.active, Math.max(0, ACTIVE_ITEMS - kept.length));
  // A finished item may be the old wording of a new one, so they change together or not at all.
  const withoutActive = () => {
    const rest = mergeMemory(content, { ...items, active: [], finished: [] }, isErased);
    return { ...rest, omitted: rest.omitted + active.kept.length + active.left };
  };
  if (done.length > 0 && active.left > 0) return withoutActive();
  const add: Lists = {
    active: active.kept,
    decisions: pick(items.decisions, ITEMS_PER_PASS).kept,
    gotchas: pick(items.gotchas, ITEMS_PER_PASS).kept,
  };
  const added = () => add.active.length + add.decisions.length + add.gotchas.length;
  const total = added();
  const drop = new Set(done.map(({ line }) => line));
  if (total === 0 && drop.size === 0) return { content, omitted: active.left };

  const old = { decisions: listed(note, "decisions"), gotchas: listed(note, "gotchas") };
  const longer = <A>(lists: Record<"decisions" | "gotchas", A[]>) =>
    lists.gotchas.length > lists.decisions.length ? lists.gotchas : lists.decisions;
  for (const name of ["decisions", "gotchas"] as const) {
    if (add[name].length === 0) continue;
    const excess = old[name].length + add[name].length - BULLETS_PER_SECTION;
    for (const { line } of old[name].splice(0, Math.max(0, excess))) drop.add(line);
  }
  let next = write(content, note, drop, add);
  while (next.length > ROLE_MEMORY_LIMIT) {
    const oldest = longer(old).shift();
    if (oldest) drop.add(oldest.line);
    else if (longer(add).length > 0) longer(add).pop();
    else if (add.active.length > 0 && done.length > 0) return withoutActive();
    else add.active.pop();
    // Nothing new fits, so dropping what was already there would only lose it.
    if (added() === 0) {
      const cleared = new Set(done.map(({ line }) => line));
      return {
        content: cleared.size > 0 ? write(content, note, cleared, add) : content,
        omitted: total + active.left,
      };
    }
    next = write(content, note, drop, add);
  }
  return { content: next, omitted: total - added() + active.left };
}
