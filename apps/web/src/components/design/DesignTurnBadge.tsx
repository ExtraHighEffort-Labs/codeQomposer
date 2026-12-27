import type { RunDesign } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { use } from "react";

import { Badge } from "../ui/badge";
import { DesignTimelineContext } from "./designStudio";

/** Marks a message that ran in Design, or that built a saved design. */
export function DesignTurnBadge({ design }: { readonly design: RunDesign | undefined }) {
  const gt = useGT();
  const timeline = use(DesignTimelineContext);
  if (design === undefined) return null;
  if (design.mode === "design")
    return (
      <Badge size="sm" variant="you" data-design-turn="design">
        {gt({ context: "badge on a message that changed a prototype" })`Design`}
      </Badge>
    );
  const built = timeline?.snapshots.find(({ id }) => id === design.referenceSnapshotId);
  return (
    <Badge size="sm" variant="ok" data-design-turn="code">
      {built ? gt`Builds D${{ number: built.number }}` : gt`Builds the design`}
    </Badge>
  );
}
