import { use } from "react";

import { PreviewVersionsContext } from "./PreviewVersionsContext";

/**
 * Opens Compare with a saved design as Before and the newest saved version of the running app as
 * After. It draws the design or offers to save the app when either has no picture yet. Null outside
 * a started conversation; show no control then.
 */
export function useCompareWithDesign(): ((snapshotId: string) => void) | null {
  return use(PreviewVersionsContext)?.compareDesign ?? null;
}
