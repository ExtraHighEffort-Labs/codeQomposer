import type { FeedbackElement, FeedbackPin, FeedbackRect } from "./feedbackTypes";

export interface CanvasSpot {
  readonly x: number;
  readonly y: number;
}

const unit = (value: number) =>
  Number.isFinite(value) ? Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 10_000 : 0.5;

const contains = (rect: FeedbackRect, spot: CanvasSpot) =>
  spot.x >= rect.x &&
  spot.x <= rect.x + rect.width &&
  spot.y >= rect.y &&
  spot.y <= rect.y + rect.height;

/** The smallest element under a spot, or null for empty space. */
export function elementAt(
  elements: readonly FeedbackElement[],
  spot: CanvasSpot,
): FeedbackElement | null {
  let best: FeedbackElement | null = null;
  for (const element of elements) {
    const { rect } = element;
    if (!(rect.width > 0 && rect.height > 0) || !contains(rect, spot)) continue;
    if (!best || rect.width * rect.height < best.rect.width * best.rect.height) best = element;
  }
  return best;
}

/** Each drawable element once, keyed by where it is, since the page can report a box twice. */
export function keyedBounds(elements: readonly FeedbackElement[]) {
  const seen = new Set<string>();
  return elements.flatMap((element) => {
    const { x, y, width, height } = element.rect;
    const key = `${x}:${y}:${width}:${height}`;
    if (!(width > 0 && height > 0) || seen.has(key)) return [];
    seen.add(key);
    return [{ key, element }];
  });
}

/** Where a client point falls on a box, as fractions clamped to its edges. */
export function spotOn(
  box: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
  clientX: number,
  clientY: number,
): CanvasSpot | null {
  if (!(box.width > 0 && box.height > 0)) return null;
  return { x: unit((clientX - box.left) / box.width), y: unit((clientY - box.top) / box.height) };
}

/** An arrow key's step from a spot: 1% of the picture, or 5% with Shift. */
export function nudge(spot: CanvasSpot, key: string, coarse: boolean): CanvasSpot | null {
  const step = coarse ? 0.05 : 0.01;
  const dx = key === "ArrowRight" ? step : key === "ArrowLeft" ? -step : 0;
  const dy = key === "ArrowDown" ? step : key === "ArrowUp" ? -step : 0;
  return dx || dy ? { x: unit(spot.x + dx), y: unit(spot.y + dy) } : null;
}

/** Pins on the edit canvas: hidden ones stay off unless the person is working on that one. */
export function visiblePins(
  pins: readonly FeedbackPin[],
  showPins: boolean,
  selected: string | null,
): readonly { readonly pin: FeedbackPin; readonly number: number }[] {
  return pins.flatMap((pin, index) =>
    pin.id === selected || (showPins && !pin.hidden) ? [{ pin, number: index + 1 }] : [],
  );
}

/** The element label as the boards show it, such as "Heading · h1". */
export function elementTitle(element: Pick<FeedbackElement, "label" | "tag">): string {
  const label = element.label.trim();
  const tag = element.tag.trim().toLowerCase();
  return label && tag ? `${label} · ${tag}` : label || tag;
}

/** Which tip the canvas shows at the bottom. */
export function canvasHint(pinCount: number, hiddenCount: number) {
  if (pinCount === 0) return "place" as const;
  if (hiddenCount === pinCount) return "hidden" as const;
  return "move" as const;
}
