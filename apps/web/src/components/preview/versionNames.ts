import type { PreviewVersion, RunId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { createContext, use } from "react";

import { versionName, versionTag } from "./designName";

/** The number of the design each turn builds, by turn. Empty outside a conversation with designs. */
export const DesignBuildsContext = createContext<ReadonlyMap<RunId, number>>(new Map());

type Named = Pick<PreviewVersion, "version" | "source" | "runId">;

/**
 * What a saved version is called. A page built from a design says which one, because its own number
 * says nothing about the design's.
 */
export function useVersionNames() {
  const gt = useGT();
  const builds = use(DesignBuildsContext);
  const designOf = (runId: RunId) => builds.get(runId) ?? null;
  /** The next page a turn saves. Null for an ordinary turn. */
  const building = (runId: RunId, number: number) => {
    const design = designOf(runId);
    return design === null ? null : gt`Live preview ${{ number }} (from D${{ design }})`;
  };
  const special = ({ source, runId }: Named) => source !== undefined || builds.has(runId);
  return {
    designOf,
    building,
    /** False for an ordinary version, which goes by its number alone. */
    special,
    name: (version: Named) =>
      (version.source ? null : building(version.runId, version.version)) ??
      versionName(gt, version),
    /** Without its design, where that stands beside it. */
    short: (version: Named) =>
      version.source || !builds.has(version.runId)
        ? versionName(gt, version)
        : gt`Live preview ${{ number: version.version }}`,
    /** For small places, where the picture or a label beside it says the rest. */
    tag: (version: Named) =>
      version.source || !builds.has(version.runId)
        ? versionTag(gt, version)
        : gt`Live ${{ number: version.version }}`,
  };
}
