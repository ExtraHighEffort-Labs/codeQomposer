import { createContext, use } from "react";

import type { BrowseKind, StudioBrowseItems } from "./useStudioBrowse";
import type { useStudioPane } from "./useStudioPane";

/** The project's designs, pages and pull requests, and the one open beside the Team chat. */
export interface StudioWork {
  readonly items: StudioBrowseItems;
  /** The kind that is open. */
  readonly current: BrowseKind | null;
  readonly pane: ReturnType<typeof useStudioPane>;
}

export const StudioWorkContext = createContext<StudioWork | null>(null);

export function useStudioWork(): StudioWork {
  const work = use(StudioWorkContext);
  if (work === null) throw new Error("A project's Room needs StudioWorkProvider around it.");
  return work;
}
