import type { PreviewAnnotationPayload } from "@t3tools/contracts";

const NOTE_PLACE = String.raw`\(\d+, \d+ px\)(?: area \[\d+,\d+ \d+×\d+ px\])?(?: <[a-z0-9-]+> \[?\d+,\d+ \d+×\d+ px\]?)?`;
const FRAME_PLACE = String.raw`\((?:100|\d{1,2})%, (?:100|\d{1,2})%\)`;
const NOTE_PLACES = new RegExp(`^(#\\d+) (?:${NOTE_PLACE}|${FRAME_PLACE}) `, "gim");
const LEADING_PLACE = new RegExp(`^(?:${NOTE_PLACE}|${FRAME_PLACE}) `, "i");
const FRAME_HEAD = new RegExp(`^#1 ${FRAME_PLACE} `);

export const hasFramePins = (comment: string) => FRAME_HEAD.test(comment);

/** The numbered notes as a person reads them; the positions are for the agent. */
export const withoutNotePlaces = (comment: string) => comment.replace(NOTE_PLACES, "$1 ");

export interface PreviewAnnotationNote {
  /** The pin's id, shared with its region and element. */
  readonly id: string;
  readonly number: number;
  readonly place: string;
  readonly text: string;
}

function noteStarts(comment: string, regions: PreviewAnnotationPayload["regions"]) {
  if (hasFramePins(comment)) {
    // Percentages and pixel targets were rounded independently. Only the pin order is exact.
    const heads = [...comment.matchAll(new RegExp(`^#(\\d+) ${FRAME_PLACE} `, "gm"))];
    if (heads.length !== regions.length || heads.some((head, i) => head[1] !== String(i + 1)))
      return null;
    return heads.map((head) => head.index);
  }
  const starts: number[] = [];
  for (const [index, { rect }] of regions.entries()) {
    const head = `#${index + 1} (${rect.x}, ${rect.y} px)`;
    const previous = starts.at(-1);
    const found =
      previous === undefined
        ? comment.startsWith(head)
          ? 0
          : -1
        : comment.indexOf(`\n${head}`, previous) + 1 || -1;
    if (found < 0) return null;
    starts.push(found);
  }
  return starts;
}

/** One note per pin, or null when the comment was not written as one numbered line per pin. */
export function previewAnnotationNotes({
  comment,
  regions,
}: Pick<PreviewAnnotationPayload, "comment" | "regions">): readonly PreviewAnnotationNote[] | null {
  const starts = noteStarts(comment, regions);
  if (!starts) return null;
  const notes = regions.flatMap((region, index) => {
    const number = index + 1;
    const line = comment.slice(starts[index]! + `#${number} `.length, starts[number]).trimEnd();
    const place = LEADING_PLACE.exec(line)?.[0];
    return place === undefined
      ? []
      : [{ id: region.id, number, place: place.trimEnd(), text: line.slice(place.length) }];
  });
  return notes.length > 0 && notes.length === regions.length ? notes : null;
}

/** Keeps only `notes`, numbered in order. The picture still has to be drawn to match. */
export function withPreviewAnnotationNotes(
  annotation: PreviewAnnotationPayload,
  notes: readonly Pick<PreviewAnnotationNote, "id" | "place" | "text">[],
): PreviewAnnotationPayload {
  const kept = new Set(notes.map(({ id }) => id));
  return {
    ...annotation,
    comment: notes
      .map(({ place, text }, index) => `#${index + 1} ${place} ${text.trim()}`)
      .join("\n"),
    regions: annotation.regions.filter(({ id }) => kept.has(id)),
    elements: annotation.elements.filter(({ id }) => kept.has(id)),
  };
}
