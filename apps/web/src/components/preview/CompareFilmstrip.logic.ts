import type { PreviewVersion } from "@t3tools/contracts";

export type FilmRole = "before" | "after";

/** Where the two handles sit, as indexes into the strip, which reads oldest to newest. */
export interface FilmPair {
  readonly before: number;
  readonly after: number;
}

export interface FilmSpan {
  readonly start: number;
  readonly end: number;
}

/** Past this many pixels a press on a handle becomes a drag; less is a tap. */
export const DRAG_THRESHOLD_PX = 4;

const EDGE_ZONE_PX = 72;
const EDGE_SPEED_PX_PER_MS = 0.6;
const EDGE_SPEED_LIMIT = 2;

export const otherRole = (role: FilmRole): FilmRole => (role === "before" ? "after" : "before");

export function filmPair(
  film: readonly Pick<PreviewVersion, "id">[],
  before: Pick<PreviewVersion, "id">,
  after: Pick<PreviewVersion, "id">,
): FilmPair | null {
  const pair = {
    before: film.findIndex((version) => version.id === before.id),
    after: film.findIndex((version) => version.id === after.id),
  };
  return pair.before < 0 || pair.after < 0 || pair.before === pair.after ? null : pair;
}

/** Moves one handle onto a version. Landing on the other handle swaps them, so no drop is refused. */
export function placeHandle(pair: FilmPair, role: FilmRole, slot: number): FilmPair {
  if (pair[role] === slot) return pair;
  const other = slot === pair[otherRole(role)] ? pair[role] : pair[otherRole(role)];
  return role === "before" ? { before: slot, after: other } : { before: other, after: slot };
}

/**
 * A keyboard move of one handle. An arrow onto the other handle hops over it; a longer jump that
 * lands there (Home, End, the Page keys) stops just short. With nowhere to go the handle stays.
 */
export function stepHandle(current: number, target: number, other: number, count: number): number {
  const landed = Math.min(Math.max(target, 0), count - 1);
  if (landed !== other) return landed;
  const direction = Math.sign(landed - current);
  const next = Math.abs(landed - current) === 1 ? landed + direction : landed - direction;
  return direction !== 0 && next >= 0 && next < count && next !== other ? next : current;
}

/** A click on a version moves the nearer handle there, as a click on a slider's track does. */
export function nearerHandle(pair: FilmPair, slot: number): FilmRole | null {
  if (slot === pair.before || slot === pair.after) return null;
  return Math.abs(slot - pair.after) < Math.abs(slot - pair.before) ? "after" : "before";
}

export function nearestSlot(x: number, centers: readonly number[]): number {
  let nearest = 0;
  centers.forEach((center, slot) => {
    if (Math.abs(center - x) < Math.abs(centers[nearest]! - x)) nearest = slot;
  });
  return nearest;
}

/**
 * The scroll position that shows `span` in a view `size` wide, moving as little as possible. A span
 * wider than the view shows `focus` instead, the version that just moved.
 */
export function revealScroll(
  span: FilmSpan,
  focus: FilmSpan,
  scroll: number,
  size: number,
): number {
  const shown = span.end - span.start <= size ? span : focus;
  if (shown.start < scroll) return shown.start;
  if (shown.end > scroll + size) return Math.min(shown.start, shown.end - size);
  return scroll;
}

/**
 * Pixels per millisecond to scroll the film while a dragged handle nears or passes either edge:
 * faster the deeper it goes, up to a limit, and never from both edges of a narrow film at once.
 */
export function edgeSpeed(x: number, left: number, right: number): number {
  const zone = Math.min(EDGE_ZONE_PX, (right - left) / 3);
  if (zone <= 0) return 0;
  const depth =
    x < left + zone ? (x - left - zone) / zone : x > right - zone ? (x - right + zone) / zone : 0;
  return Math.max(-EDGE_SPEED_LIMIT, Math.min(EDGE_SPEED_LIMIT, depth)) * EDGE_SPEED_PX_PER_MS;
}

/** The marks on the film's edge: the newest version and the one before it. */
export function filmMark(slot: number, count: number): "latest" | "previous" | null {
  if (slot === count - 1) return "latest";
  return slot === count - 2 ? "previous" : null;
}

/** "Previous and latest" restores the opening pair, so it has nothing to do while that shows. */
export function isOpeningPair(
  versions: readonly Pick<PreviewVersion, "id">[],
  before: Pick<PreviewVersion, "id">,
  after: Pick<PreviewVersion, "id">,
): boolean {
  return versions[0]?.id === after.id && versions[1]?.id === before.id;
}
