/** Focuses an option row, or the chosen segment of a row that lists its choices. */
export function focusEffortRow(row: HTMLElement) {
  const control = row.matches('button, [role="switch"]')
    ? row
    : (row.querySelector<HTMLElement>('[aria-pressed="true"]') ??
      row.querySelector<HTMLElement>("button"));
  control?.focus({ preventScroll: true });
  row.scrollIntoView({ block: "nearest" });
}

interface Span {
  readonly left: number;
  readonly right: number;
}

/**
 * How far a scrolling row moves so an item clears both of its edges by `inset`, the width of the
 * row's edge fades. Zero when the item already clears them.
 */
export function levelScrollDelta(row: Span, item: Span, inset: number): number {
  if (item.left < row.left + inset) return item.left - row.left - inset;
  if (item.right > row.right - inset) return item.right - row.right + inset;
  return 0;
}
