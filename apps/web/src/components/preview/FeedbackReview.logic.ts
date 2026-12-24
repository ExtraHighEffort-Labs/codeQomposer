import {
  sharedPins,
  type FeedbackDraft,
  type FeedbackPin,
  type FeedbackRect,
} from "./feedbackTypes";

export interface ReviewPoint {
  readonly x: number;
  readonly y: number;
}

/** Boxes smaller than this, as a fraction of either side, are treated as stray clicks. */
const MIN_MASK_SIDE = 0.01;
const NEW_MASK: FeedbackRect = { x: 0.35, y: 0.4, width: 0.3, height: 0.2 };

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, Number.isFinite(value) ? value : low));
const round = (value: number) => Math.round(value * 10_000) / 10_000;

/** Moves one shared pin among the others; numbers follow, and hidden pins keep their places. */
export function movePinTo(draft: FeedbackDraft, from: number, to: number): FeedbackDraft {
  const shared = [...sharedPins(draft.pins)];
  const count = shared.length;
  if (from < 0 || from >= count) return draft;
  const target = clamp(Math.round(to), 0, count - 1);
  if (target === from) return draft;
  const [moved] = shared.splice(from, 1);
  shared.splice(target, 0, moved!);
  let next = 0;
  return { ...draft, pins: draft.pins.map((pin) => (pin.hidden ? pin : shared[next++]!)) };
}

/** Puts pins back in a remembered order, as when a keyboard move is cancelled. */
export function restoreOrder(draft: FeedbackDraft, ids: readonly string[]): FeedbackDraft {
  const byId = new Map(draft.pins.map((pin) => [pin.id, pin]));
  const pins = ids.flatMap((id) => {
    const pin = byId.get(id);
    byId.delete(id);
    return pin ? [pin] : [];
  });
  pins.push(...byId.values());
  return pins.every((pin, index) => pin === draft.pins[index]) ? draft : { ...draft, pins };
}

/**
 * Where a dragged row lands, from each row's layout midpoint: the index the dragged row takes
 * once it leaves `from`. A pointer past either end resolves to the first or last place.
 */
export function dropIndex(midpoints: readonly number[], from: number, pointer: number): number {
  const before = midpoints.findIndex((mid, index) => index !== from && pointer < mid);
  const slot = before === -1 ? midpoints.length : before;
  return slot > from ? slot - 1 : slot;
}

/** The box between two drag points, clamped to the picture, or null when it is too small. */
export function rectBetween(a: ReviewPoint, b: ReviewPoint): FeedbackRect | null {
  const x1 = clamp(Math.min(a.x, b.x), 0, 1);
  const y1 = clamp(Math.min(a.y, b.y), 0, 1);
  const x2 = clamp(Math.max(a.x, b.x), 0, 1);
  const y2 = clamp(Math.max(a.y, b.y), 0, 1);
  if (x2 - x1 < MIN_MASK_SIDE || y2 - y1 < MIN_MASK_SIDE) return null;
  return { x: round(x1), y: round(y1), width: round(x2 - x1), height: round(y2 - y1) };
}

export function addMask(draft: FeedbackDraft, rect: FeedbackRect = NEW_MASK): FeedbackDraft {
  return { ...draft, masks: [...draft.masks, rect] };
}

export function undoMask(draft: FeedbackDraft): FeedbackDraft {
  return draft.masks.length === 0 ? draft : { ...draft, masks: draft.masks.slice(0, -1) };
}

export function removeMask(draft: FeedbackDraft, index: number): FeedbackDraft {
  if (index < 0 || index >= draft.masks.length) return draft;
  return { ...draft, masks: draft.masks.filter((_, at) => at !== index) };
}

export function replaceMask(
  draft: FeedbackDraft,
  index: number,
  rect: FeedbackRect,
): FeedbackDraft {
  const current = draft.masks[index];
  if (!current || sameRect(current, rect)) return draft;
  return { ...draft, masks: draft.masks.map((mask, at) => (at === index ? rect : mask)) };
}

const sameRect = (a: FeedbackRect, b: FeedbackRect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/**
 * An arrow key's change to a box: moves it 1% of the picture (5% with Shift), or with Alt grows
 * and shrinks its far edges. The box always stays whole and on the picture.
 */
export function nudgeMask(
  rect: FeedbackRect,
  key: string,
  { coarse, resize }: { readonly coarse: boolean; readonly resize: boolean },
): FeedbackRect | null {
  const step = coarse ? 0.05 : 0.01;
  const dx = key === "ArrowRight" ? step : key === "ArrowLeft" ? -step : 0;
  const dy = key === "ArrowDown" ? step : key === "ArrowUp" ? -step : 0;
  if (!dx && !dy) return null;
  if (resize) {
    const width = clamp(rect.width + dx, MIN_MASK_SIDE, 1 - rect.x);
    const height = clamp(rect.height + dy, MIN_MASK_SIDE, 1 - rect.y);
    return { ...rect, width: round(width), height: round(height) };
  }
  return {
    ...rect,
    x: round(clamp(rect.x + dx, 0, 1 - rect.width)),
    y: round(clamp(rect.y + dy, 0, 1 - rect.height)),
  };
}

/** What the person is told about the review before it goes. */
export function shareSummary(draft: FeedbackDraft) {
  const pins = sharedPins(draft.pins);
  const withElements = pins.filter((pin) => pin.element !== null).length;
  const fields = draft.hints.fields.length;
  return {
    pins: pins.length,
    withElements,
    fields,
    masks: draft.masks.length,
    elementsShared: draft.includeElements && withElements > 0,
    fieldsBlurred: draft.hideSensitive && fields > 0,
  };
}

/** The picture's caption size, such as "1280 × 800". */
export function frameSize(frame: { readonly width: number; readonly height: number }) {
  return `${Math.round(frame.width)} × ${Math.round(frame.height)}`;
}

/** The short name above a note: its element's label, or null for a bare spot. */
export function noteTitle(pin: Pick<FeedbackPin, "element">): string | null {
  const label = pin.element?.label.trim();
  if (label) return label;
  const tag = pin.element?.tag.trim().toLowerCase();
  return tag ? tag : null;
}
