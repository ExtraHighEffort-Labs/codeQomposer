import { useState } from "react";

/**
 * The `data-results-drawer` value for a list of search results, which motion.css slides in again
 * each time the results change. Null stands for no search; order does not count.
 */
export function useResultsDrawer(results: readonly string[] | null) {
  const signature = results === null ? null : results.toSorted().join("\n");
  const [shown, setShown] = useState({ signature, turn: 0 });
  if (shown.signature !== signature) setShown({ signature, turn: shown.turn + 1 });
  return shown.turn === 0 ? undefined : shown.turn % 2;
}
