import type { PreviewMiniPlayerFrame } from "../preview/previewMiniPlayerLayout";
import { DETAILS_CARD_CLEARANCE } from "./chatCanvasLayout";

export const THREAD_DETAILS_CARD_GAP = 12;

// A tall section can make native column balancing leave a whole column empty.
// Break near the remaining average while reserving a section for each later column.
export function threadDetailsColumnStarts(heights: readonly number[], count: number) {
  const starts = new Set<number>();
  let remaining = heights.reduce((sum, height) => sum + height, 0);
  let index = 0;
  for (let columns = Math.min(count, heights.length); columns > 1; columns--) {
    const target = remaining / columns;
    let height = heights[index++]!;
    while (index <= heights.length - columns && height + heights[index]! / 2 <= target) {
      height += heights[index++]!;
    }
    starts.add(index);
    remaining -= height;
  }
  return starts;
}

export function resolveThreadDetailsCardLayout({
  container,
  narrowestWidth = container.width,
  width: narrowWidth,
  wide = null,
  lane,
  frame,
  overlapsDetailsCard = false,
  topInset = 0,
}: {
  container: { width: number; height: number };
  // While a panel animates the container, the card fits only if it fits at both ends.
  narrowestWidth?: number;
  /** The measured --thread-details-panel-width, which scales with the interface font size. */
  width: number;
  /** The two-column size, taken only where the centered chat keeps its place and width. */
  wide?: { width: number; maxChatWidth: number } | null;
  lane: { padding: number; minChatWidth: number };
  frame: PreviewMiniPlayerFrame | null;
  overlapsDetailsCard?: boolean;
  topInset?: number;
}) {
  const gap = THREAD_DETAILS_CARD_GAP;
  // The transition ends are sampled once, so a resize mid-animation can leave them
  // wider than the container is now.
  const fitWidth = Math.min(narrowestWidth, container.width);
  const width =
    wide && (fitWidth - wide.maxChatWidth) / 2 >= wide.width + gap + DETAILS_CARD_CLEARANCE
      ? wide.width
      : narrowWidth;
  const x = container.width - width - gap;
  if (fitWidth - width - gap - DETAILS_CARD_CLEARANCE - lane.padding < lane.minChatWidth)
    return null;
  const y = gap + topInset;
  const height =
    overlapsDetailsCard && frame && frame.x + frame.width > x - gap && frame.x < x + width + gap
      ? Math.min(container.height - y - gap, frame.y - y - gap)
      : container.height - y - gap;
  if (height < 160) return null;
  return {
    x,
    right: gap,
    width,
    y,
    height,
  } as const;
}
