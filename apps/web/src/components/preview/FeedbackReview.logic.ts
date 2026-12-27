import { sameRect } from "./feedbackAreas";
import {
  sharedPins,
  type FeedbackDraft,
  type FeedbackPin,
  type FeedbackRect,
} from "./feedbackTypes";

const NEW_MASK: FeedbackRect = { x: 0.35, y: 0.4, width: 0.3, height: 0.2 };

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, Number.isFinite(value) ? value : low));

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
