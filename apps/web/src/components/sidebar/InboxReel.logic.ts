/** Space between cards, as drawn by InboxReel.css. */
const GAP = 2;
/** Cards kept on each side of the middle one. The widest strip shows six at once. */
const KEEP = 8;
/** How far the middle may drift before the kept cards follow. */
const DRIFT = 3;

type Strip = Pick<Element, "scrollLeft" | "scrollWidth" | "clientWidth">;

/** Indexes to draw, in order. The selected card always stays, because it can hold focus. */
export function drawnCards(count: number, centre: number, selected: number): number[] {
  const middle = Math.min(centre, count - 1);
  const cards: number[] = [];
  for (let index = 0; index < count; index++) {
    if (index === selected || Math.abs(index - middle) <= KEEP) cards.push(index);
  }
  return cards;
}

/** The card to draw around after a scroll. Small moves keep the current one. */
export function centreAfterScroll(strip: Strip, count: number, centre: number): number {
  const step = (strip.scrollWidth + GAP) / count;
  const middle = Math.floor((strip.scrollLeft + strip.clientWidth / 2) / step);
  return Math.abs(middle - centre) > DRIFT ? middle : centre;
}

/** The nearest card edge that leaves the whole card in view. A card already in view stays put. */
export function offsetToReveal(strip: Strip, count: number, index: number): number {
  const { scrollLeft, scrollWidth, clientWidth } = strip;
  const step = (scrollWidth + GAP) / count;
  const end = scrollWidth - clientWidth;
  // The browser rounds these widths, so a card within a pixel of fitting does fit.
  const fits = Math.max(1, Math.floor((clientWidth + GAP + 1) / step));
  const first =
    scrollLeft >= end - 1 ? Math.ceil(end / step - 0.02) : Math.round(scrollLeft / step);
  return Math.min(end, step * Math.min(index, Math.max(first, index - fits + 1)));
}
