import type { PreviewVersion } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { announce } from "~/lib/announce";
import { useVersionNames } from "./versionNames";

export const COMPARISON_ANNOUNCE_SOURCE = "compare-filmstrip";

/** Says which two versions are now compared, however they were picked. */
export function useAnnounceComparison() {
  const gt = useGT();
  const names = useVersionNames();
  return (before: PreviewVersion, after: PreviewVersion) =>
    announce(
      names.special(before) || names.special(after)
        ? gt`Comparing ${{ before: names.name(before) }} with ${{ after: names.name(after) }}`
        : gt`Comparing Version ${{ before: before.version }} with Version ${{ after: after.version }}`,
      COMPARISON_ANNOUNCE_SOURCE,
    );
}
