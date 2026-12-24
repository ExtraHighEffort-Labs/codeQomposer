import type { PreviewAnnotationPayload } from "@t3tools/contracts";

const NOTE_PLACE = String.raw`\(\d+, \d+ px\)(?: <[a-z0-9-]+> \[?\d+,\d+ \d+×\d+ px\]?)?`;
// Notes pinned while comparing versions give their place as percentages.
const NOTE_PLACES = new RegExp(`^(#\\d+) (?:${NOTE_PLACE}|\\(\\d+%, \\d+%\\)) `, "gim");
const LEADING_PLACE = new RegExp(`^${NOTE_PLACE} `, "i");

/** The numbered notes as a person reads them; the positions are for the agent. */
export const withoutNotePlaces = (comment: string) => comment.replace(NOTE_PLACES, "$1 ");

export interface PreviewAnnotationNote {
  /** The pin's id, shared with its region and element. */
  readonly id: string;
  readonly number: number;
  readonly place: string;
  readonly text: string;
}

/** One note per pin, or null when the comment was not written as one numbered line per pin. */
export function previewAnnotationNotes({
  comment,
  regions,
}: Pick<PreviewAnnotationPayload, "comment" | "regions">): readonly PreviewAnnotationNote[] | null {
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
