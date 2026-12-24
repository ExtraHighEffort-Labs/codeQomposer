import type { CompareImage } from "./compareTypes";

export type SwipeSide = "before" | "after";

/** Why the two captures are shown one at a time instead of under one divider. */
export type SwipeApart =
  | "no-before"
  | "no-after"
  | "size"
  | "scroll"
  | "scroll-unknown"
  | "unaligned";

export type SwipeView =
  | { readonly kind: "split" }
  | { readonly kind: "scaled"; readonly taller: SwipeSide }
  | { readonly kind: "apart"; readonly reason: SwipeApart }
  | { readonly kind: "none" };

export function swipeView(
  before: CompareImage | null,
  after: CompareImage | null,
  aligned: boolean,
  allowScaling = true,
): SwipeView {
  if (!before && !after) return { kind: "none" };
  if (!before) return { kind: "apart", reason: "no-before" };
  if (!after) return { kind: "apart", reason: "no-after" };
  const sameSize = before.width === after.width && before.height === after.height;
  // An aligned footer can have different vertical offsets on pages of different lengths.
  if (sameSize && aligned) return { kind: "split" };
  const scroll = [before.scrollX, before.scrollY, after.scrollX, after.scrollY];
  if (scroll.includes(null)) return { kind: "apart", reason: "scroll-unknown" };
  if (before.scrollX !== after.scrollX || before.scrollY !== after.scrollY)
    return { kind: "apart", reason: "scroll" };
  if (sameSize) return { kind: "apart", reason: "unaligned" };
  if (!allowScaling) return { kind: "apart", reason: "size" };
  // At equal width the taller aspect must set the stage height to avoid cropping either image.
  return {
    kind: "scaled",
    taller: before.height / before.width > after.height / after.width ? "before" : "after",
  };
}

export function clampPosition(value: number): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 50;
}

const DIRECTION: Readonly<Record<string, -1 | 1>> = {
  ArrowLeft: -1,
  ArrowDown: -1,
  PageDown: -1,
  ArrowRight: 1,
  ArrowUp: 1,
  PageUp: 1,
};

/**
 * Where a key moves the divider, or null for a key the slider leaves alone. Steps land on whole
 * multiples of 1, or of 10 with Shift or Page keys, so a dragged 44.4 moves to 45 or 50.
 */
export function swipeKeyPosition(key: string, coarse: boolean, position: number): number | null {
  if (key === "Home") return 0;
  if (key === "End") return 100;
  const direction = DIRECTION[key];
  if (direction === undefined) return null;
  const step = coarse || key.startsWith("Page") ? 10 : 1;
  const at = Math.round(clampPosition(position) * 1000) / 1000;
  const next =
    direction > 0 ? Math.floor(at / step) * step + step : Math.ceil(at / step) * step - step;
  return clampPosition(next);
}
