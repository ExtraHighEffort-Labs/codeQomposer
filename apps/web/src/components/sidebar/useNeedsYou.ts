import { formatWorkspaceCount } from "@t3tools/client-runtime/state/workspaceNavigation";
import { n, part, plural, useGT } from "gt-react";

import { useQuietThreadShells } from "../../state/entities";
import { usePendingDecisionCount } from "./SidebarAttentionBlock";

/** What waits for the person in every project, for each place that shows it. */
export function useNeedsYou(): {
  readonly badge: string | null;
  readonly description: string | undefined;
} {
  const gt = useGT();
  const count = usePendingDecisionCount(useQuietThreadShells());
  if (count === 0) return { badge: null, description: undefined };
  return {
    badge: formatWorkspaceCount(count),
    description: gt`Needs you: ${plural(
      { count },
      {
        one: part`${n} item`,
        other: part`${n} items`,
      },
    )}`,
  };
}
