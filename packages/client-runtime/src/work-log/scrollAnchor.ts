/** Save the row at the current offset; a virtualizer's cached visible range can lag a fling. */
export function resolveWorkGroupScrollAnchor(state: {
  readonly data: ReadonlyArray<{ readonly id: string }>;
  readonly scroll: number;
  readonly positionAtIndex: (index: number) => number | undefined;
}) {
  if (state.data.length === 0 || !Number.isFinite(state.scroll)) return undefined;
  const scrollOffset = Math.max(0, state.scroll);
  let low = 0;
  let high = state.data.length - 1;
  let index = 0;
  let rowTop = state.positionAtIndex(0);
  if (rowTop === undefined || !Number.isFinite(rowTop)) return undefined;

  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const top = state.positionAtIndex(middle);
    if (top === undefined || !Number.isFinite(top)) return undefined;
    if (top <= scrollOffset) {
      index = middle;
      rowTop = top;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return {
    rowId: state.data[index]!.id,
    offsetWithinRow: Math.max(0, scrollOffset - rowTop),
    scrollOffset,
  };
}

/**
 * The height an open work group can fill before the chat around it has to scroll, or undefined
 * while a row around it is unmeasured. It leaves out the group's own size, so applying the result
 * never changes it.
 */
export function resolveWorkGroupRoom(input: {
  readonly viewportHeight: number;
  readonly headerSize: number;
  readonly footerSize: number;
  /** Covered space at the end that the footer does not already hold. */
  readonly endInset: number;
  readonly index: number;
  readonly rowCount: number;
  /** What the group's row draws around its list. */
  readonly rowChrome: number;
  /** A sent message held near the top, which leaves the rows before it out of view. */
  readonly anchor?: { readonly index: number; readonly offset: number } | undefined;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
}): number | undefined {
  const top = input.positionAtIndex(input.index);
  if (top === undefined || !Number.isFinite(top)) return undefined;
  let above = input.headerSize + top;
  if (input.anchor && input.anchor.index <= input.index) {
    const anchorTop = input.positionAtIndex(input.anchor.index);
    if (anchorTop === undefined || !Number.isFinite(anchorTop)) return undefined;
    above = input.anchor.offset + top - anchorTop;
  }
  let room = input.viewportHeight - above - input.footerSize - input.endInset - input.rowChrome;
  for (let index = input.index + 1; index < input.rowCount && room > 0; index += 1) {
    const size = input.sizeAtIndex(index);
    if (size === undefined || !Number.isFinite(size)) return undefined;
    room -= size;
  }
  // A spare pixel keeps fractional row sizes from making the chat scroll.
  return Math.max(0, Math.floor(room) - 1);
}
