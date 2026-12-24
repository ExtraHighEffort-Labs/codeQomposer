/** Open water in the 1234 by 476 scenery, from the mooring that fills first. */
const MOORINGS = [
  { x: 652, y: 402, size: 1.25 },
  { x: 748, y: 348, size: 0.74 },
  { x: 812, y: 378, size: 0.95 },
  { x: 572, y: 344, size: 0.56 },
];

export function mooredBoats(count: number) {
  return MOORINGS.slice(0, count);
}

/** The near bank, long enough to run on under a wrapper wider than the scenery. */
export const SHORE =
  "M-9000 452H0L90 441 190 451 330 456 470 461 640 463 800 466 960 458 1100 450 1234 440V480H-9000Z";
