import type { ScopedThreadRef } from "@t3tools/contracts";

import { useQuietThreadProjection, useQuietThreadVisibleTurnItems } from "~/state/entities";
import { designDraftProgress } from "./designDraft.logic";

/** What the latest turn has done for a design without a page. Null `threadRef` reads nothing. */
export function useDesignDraft(threadRef: ScopedThreadRef | null) {
  const runs = useQuietThreadProjection(threadRef)?.projection.runs;
  const items = useQuietThreadVisibleTurnItems(threadRef);
  const run = runs?.findLast(({ status }) => status !== "queued" && status !== "preparing");
  if (run === undefined) return null;
  const progress = designDraftProgress(items, run.id);
  // A page drawn and cleared again is the user's doing, not a turn that came to nothing.
  const ended =
    run.design?.mode !== "design" || progress.wrotePage
      ? null
      : run.status === "completed"
        ? ("finished" as const)
        : run.status === "failed" || run.status === "interrupted" || run.status === "cancelled"
          ? ("stopped" as const)
          : null;
  return { ...progress, ended };
}
