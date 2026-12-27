import type { FeedbackElement, FeedbackPin, FeedbackRect } from "./feedbackTypes";

export interface PicturePoint {
  readonly x: number;
  readonly y: number;
}

export type PinPlace = Pick<FeedbackPin, "x" | "y" | "area" | "element">;

/** Boxes smaller than this, as a fraction of either side, are treated as stray clicks. */
const MIN_SIDE = 0.01;
const NEW_AREA = { width: 0.3, height: 0.2 };
/** How much an element and an area must agree before the note is about that element. */
const SAME_PLACE = 0.2;

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, Number.isFinite(value) ? value : low));
const round = (value: number) => Math.round(value * 10_000) / 10_000;

export const holds = (rect: FeedbackRect, { x, y }: PicturePoint) =>
  x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;

/** The smallest element under a spot, or null for empty space. */
export function elementAt(
  elements: readonly FeedbackElement[],
  spot: PicturePoint,
): FeedbackElement | null {
  let best: FeedbackElement | null = null;
  for (const element of elements) {
    const { rect } = element;
    if (!(rect.width > 0 && rect.height > 0) || !holds(rect, spot)) continue;
    if (!best || rect.width * rect.height < best.rect.width * best.rect.height) best = element;
  }
  return best;
}

/** The element whose box fits an area best: one it nearly matches, or the closest one around it. */
export function elementFor(
  elements: readonly FeedbackElement[],
  area: FeedbackRect,
): FeedbackElement | null {
  let best: FeedbackElement | null = null;
  let bestFit = 0;
  for (const element of elements) {
    const { rect } = element;
    const width = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x);
    const height = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y);
    if (!(width > 0 && height > 0)) continue;
    const shared = width * height;
    const size = area.width * area.height;
    const fit = shared / (rect.width * rect.height + size - shared);
    const around = shared >= size * 0.99;
    if (fit > bestFit && (around || fit >= SAME_PLACE)) {
      best = element;
      bestFit = fit;
    }
  }
  return best;
}

/** The box between two drag points, clamped to the picture, or null when it is too small. */
export function rectBetween(a: PicturePoint, b: PicturePoint): FeedbackRect | null {
  const x1 = clamp(Math.min(a.x, b.x), 0, 1);
  const y1 = clamp(Math.min(a.y, b.y), 0, 1);
  const x2 = clamp(Math.max(a.x, b.x), 0, 1);
  const y2 = clamp(Math.max(a.y, b.y), 0, 1);
  if (x2 - x1 < MIN_SIDE || y2 - y1 < MIN_SIDE) return null;
  return { x: round(x1), y: round(y1), width: round(x2 - x1), height: round(y2 - y1) };
}

/** The same box with its top left corner elsewhere, kept whole and on the picture. */
export const moveArea = (rect: FeedbackRect, x: number, y: number): FeedbackRect => ({
  ...rect,
  x: round(clamp(x, 0, 1 - rect.width)),
  y: round(clamp(y, 0, 1 - rect.height)),
});

/**
 * An arrow key's change to a box: moves it 1% of the picture (5% with Shift), or with Alt grows
 * and shrinks its far edges. The box always stays whole and on the picture.
 */
export function nudgeArea(
  rect: FeedbackRect,
  key: string,
  { coarse, resize }: { readonly coarse: boolean; readonly resize: boolean },
): FeedbackRect | null {
  const step = coarse ? 0.05 : 0.01;
  const dx = key === "ArrowRight" ? step : key === "ArrowLeft" ? -step : 0;
  const dy = key === "ArrowDown" ? step : key === "ArrowUp" ? -step : 0;
  if (!dx && !dy) return null;
  if (!resize) return moveArea(rect, rect.x + dx, rect.y + dy);
  const width = clamp(rect.width + dx, MIN_SIDE, 1 - rect.x);
  const height = clamp(rect.height + dy, MIN_SIDE, 1 - rect.y);
  return { ...rect, width: round(width), height: round(height) };
}

export const sameRect = (a: FeedbackRect, b: FeedbackRect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** A first area around a pin, for people who do not drag one. */
export const areaAround = ({ x, y }: PicturePoint): FeedbackRect =>
  moveArea({ x, y, ...NEW_AREA }, x - NEW_AREA.width / 2, y - NEW_AREA.height / 2);

/** Gives a pin an area, or with null turns it back into a spot at the middle of the one it had. */
export function withArea(
  pin: FeedbackPin,
  area: FeedbackRect | null,
  elements: readonly FeedbackElement[],
): FeedbackPin {
  if (area) return { ...pin, x: area.x, y: area.y, area, element: elementFor(elements, area) };
  const { area: was, ...rest } = pin;
  if (!was) return pin;
  const spot = { x: round(was.x + was.width / 2), y: round(was.y + was.height / 2) };
  return { ...rest, ...spot, element: elementAt(elements, spot) };
}

export function movedPin(
  pin: FeedbackPin,
  { x, y }: PicturePoint,
  elements: readonly FeedbackElement[],
): FeedbackPin {
  return pin.area
    ? withArea(pin, moveArea(pin.area, x, y), elements)
    : { ...pin, x, y, element: elementAt(elements, { x, y }) };
}

export const placeOf = ({ x, y, area, element }: FeedbackPin): PinPlace => ({
  x,
  y,
  element,
  ...(area ? { area } : {}),
});

/** Puts a pin back where it was, keeping its note. */
export function withPlace(pin: FeedbackPin, place: PinPlace): FeedbackPin {
  const { area: _, ...rest } = pin;
  return { ...rest, ...place };
}
