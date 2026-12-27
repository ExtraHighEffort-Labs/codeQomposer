import type { CSSProperties } from "react";

/** Dark enough to read on every fill below, in both themes and in the picture that is sent. */
export const PIN_INK = "#2a1608";

const FILLS = [
  "#f2a26b",
  "#6fbdf7",
  "#7fd48b",
  "#f593c6",
  "#c0a9fa",
  "#f3d250",
  "#5ed3cb",
  "#ff9489",
] as const;

/** Each number keeps one color everywhere it is drawn; the number itself carries the meaning. */
export const pinColor = (number: number): string => FILLS[Math.max(0, number - 1) % FILLS.length]!;

export const pinStyle = (number: number) =>
  ({ "--pin-fill": pinColor(number), "--pin-ink": PIN_INK }) as CSSProperties;
