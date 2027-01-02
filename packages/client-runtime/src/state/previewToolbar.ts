export type ComparedSide = "before" | "after";

export interface ComparedPair<Version> {
  readonly before: Version;
  readonly after: Version;
}

/** Puts a version on one side. Picking the one on the other side swaps them, so no pick is refused. */
export function placeComparedVersion<Version>(
  pair: ComparedPair<Version>,
  side: ComparedSide,
  version: Version,
): ComparedPair<Version> {
  if (pair[side] === version) return pair;
  const other = side === "before" ? "after" : "before";
  const kept = version === pair[other] ? pair[side] : pair[other];
  return side === "before" ? { before: version, after: kept } : { before: kept, after: version };
}
