import type { PreviewAnnotationContextRecord } from "@t3tools/contracts";

const IDENTIFIER = /^[a-z0-9_.:-]{1,128}$/i;

// Only reviewed screenshots carry the source version field (null for a live capture).
export function previewFeedbackPins(record: PreviewAnnotationContextRecord) {
  const { regions, sourceVersionId } = record;
  if (
    sourceVersionId === undefined ||
    (sourceVersionId !== null && !IDENTIFIER.test(sourceVersionId)) ||
    !regions?.length ||
    (record.regionCount !== undefined && record.regionCount !== regions.length) ||
    new Set(regions.map(({ id }) => id)).size !== regions.length ||
    regions.some(({ id }) => !IDENTIFIER.test(id))
  )
    return [];
  return regions.map(({ id, rect }, index) => ({ id, number: index + 1, rect }));
}

const LIST_MARK = /^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+|\d{1,3}[.)]\s+)?/u;
const NUMBER_LABEL = /^(?:\*\*|__)?(?:pins?\s*#?\s*|#)(\d{1,3})(?!\w)(?:\*\*|__)?/iu;
const ID_LABEL = /^(?:\*\*|__)?(?:pin\s+)?([a-z0-9_.:-]{1,128})(?:\*\*|__)?\s*:\s*/iu;
const NEXT_PIN = /^\s*(?:,\s*(?:and\s+)?|(?:and|&)\s+)/iu;
const SEPARATOR = /^\s*(?:[:.)–—-]\s*)?(?:\*\*|__)?\s*/u;

// Only consume the initial label group. A later issue or PR number belongs to the reply.
function labelledReply(line: string, pins: number | readonly string[], numbered: boolean) {
  if (typeof pins !== "number") {
    const named = ID_LABEL.exec(line);
    if (named) {
      const index = pins.indexOf(named[1]!);
      if (index !== -1) return { indices: [index], body: line.slice(named[0].length) };
    }
  }
  const count = typeof pins === "number" ? pins : pins.length;
  const indices = new Set<number>();
  const label = line.replace(/^pins\b[^#\n]*?,\s+/iu, "");
  let rest = label;
  let match = NUMBER_LABEL.exec(rest);
  if (!match) return null;
  while (match) {
    const index = Number(match[1]) - 1;
    if (numbered && index >= 0 && index < count) indices.add(index);
    rest = rest.slice(match[0].length);
    const next = rest.replace(NEXT_PIN, "");
    if (next === rest) break;
    match = NUMBER_LABEL.exec(next);
    if (match) rest = next;
  }
  return { indices: [...indices], body: line === label ? rest.replace(SEPARATOR, "") : line };
}

/** A standalone label takes the lines below it until a blank line, code fence or another label. */
export function pinReplies(
  response: string,
  pins: number | readonly string[],
  numbered = true,
): readonly (string | null)[] {
  const count = typeof pins === "number" ? pins : pins.length;
  const found: string[][] = Array.from({ length: count }, () => []);
  let fenced = false;
  let under: number[] = [];
  for (const raw of response.split(/\r?\n/u)) {
    if (/^\s*(?:```|~~~)/u.test(raw)) {
      fenced = !fenced;
      under = [];
      continue;
    }
    if (fenced) continue;
    const line = raw.replace(LIST_MARK, "");
    const label = labelledReply(line, pins, numbered);
    const text = (label?.body ?? line)
      .replace(/(\*\*|__)(.+?)\1/gu, "$2")
      .replace(/`([^`]*)`/gu, "$1")
      .trim();
    if (!text) {
      under = label?.indices ?? [];
      continue;
    }
    for (const index of label?.indices ?? under) found[index]!.push(text);
    if (label) under = [];
  }
  return found.map((lines) => (lines.length > 0 ? lines.join(" ") : null));
}
