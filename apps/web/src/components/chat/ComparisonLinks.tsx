import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Columns2Icon, XIcon } from "lucide-react";
import { comparisonKey, comparisonRows } from "./modelComparison.logic";
import { useComparisons, showComparison } from "./modelComparisonStore";
import { useComparisonThreads } from "./useComparisonThreads";

export function ComparisonRows({ scope }: { scope: ReadonlySet<string> | null }) {
  const gt = useGT();
  const [groups, update] = useComparisons();
  const rows = comparisonRows(groups, useComparisonThreads(groups));
  return rows
    .filter(({ group }) => !scope || scope.has(`${group.environmentId}:${group.projectId}`))
    .slice(0, 3)
    .map(({ key, title }) => (
      <li className="cq-cmp-row" key={key}>
        <button type="button" onClick={() => showComparison(key)}>
          <Columns2Icon aria-hidden />
          <span>
            {gt`Compare results`}
            <small>{title}</small>
          </span>
        </button>
        <button
          type="button"
          aria-label={gt`Remove comparison for ${{ title }}`}
          onClick={() => update((all) => all.filter((group) => comparisonKey(group) !== key))}
        >
          <XIcon aria-hidden />
        </button>
      </li>
    ));
}

export function ComparisonLink({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const [groups] = useComparisons();
  const group =
    threadRef &&
    groups.find(
      (item) =>
        item.environmentId === threadRef.environmentId &&
        item.runs.some((run) => run.threadId === threadRef.threadId),
    );
  return group ? (
    <button
      type="button"
      className="cq-cmp-link"
      onClick={() => showComparison(comparisonKey(group))}
    >
      <Columns2Icon aria-hidden />
      {gt`Compare results`}
    </button>
  ) : null;
}
