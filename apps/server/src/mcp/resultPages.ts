// Claude Code saves MCP results over ~25k tokens to a file instead of showing them. Bytes, not
// chars: CJK text runs near one token per char, which a char budget lets through at 30k tokens.
export const MCP_RESULT_MAX_BYTES = 30_000;

/** A cut inside a surrogate pair would leave half an emoji on each page. */
export function textPageEnd(text: string | null, offset: number, maxChars: number): number {
  const end = offset + maxChars;
  if (text === null || end >= text.length) return end;
  const last = text.charCodeAt(end - 1);
  if (last < 0xd800 || last > 0xdbff) return end;
  return end - 1 > offset ? end - 1 : end + 1;
}

export function textPageStart(text: string | null, offset: number): number {
  if (text === null || offset <= 0 || offset >= text.length) return offset;
  const code = text.charCodeAt(offset);
  const prev = text.charCodeAt(offset - 1);
  return code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff ? offset - 1 : offset;
}

export const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/** The longest prefix length in [low, high] that `fits`, or `low - 1`. */
export function longestFitting(
  low: number,
  high: number,
  fits: (length: number) => boolean,
): number {
  let best = low - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(mid)) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/** The part of `text` from `offset` whose JSON fits `maxBytes`, and where the next part starts. */
export function textPage(text: string, offset: number, maxBytes: number) {
  const start = Math.min(textPageStart(text, offset), text.length);
  const endOf = (chars: number) => Math.min(textPageEnd(text, start, chars), text.length);
  const chars = longestFitting(
    1,
    Math.min(text.length - start, maxBytes),
    (n) => jsonBytes(text.slice(start, endOf(n))) <= maxBytes,
  );
  const end = endOf(Math.max(chars, 1));
  return { text: text.slice(start, end), ...(end < text.length ? { nextOffset: end } : {}) };
}
