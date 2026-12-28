import type { HeadroomEntry, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { HourglassIcon } from "lucide-react";

import type { AgentRun } from "../chat/AgentRuns";
import { HeadroomRunNow } from "./HeadroomRunNow";

/** What waits for resources in the thread and its children, one row each in the live strip. */
export function ThreadHeadroom({
  threadRef,
  entries,
  runs = [],
}: {
  readonly threadRef: ScopedThreadRef;
  readonly entries: readonly HeadroomEntry[];
  /** Names a waiting child. */
  readonly runs?: readonly AgentRun[] | undefined;
}) {
  const gt = useGT();
  return entries.map((entry) => {
    const child =
      entry.threadId === threadRef.threadId
        ? undefined
        : runs.find((run) => run.ref?.threadId === entry.threadId);
    return (
      <div key={entry.id} data-live-wait="">
        <HourglassIcon size={14} aria-hidden />
        <span dir="auto">
          {child ? gt`${{ name: child.title }} waits for resources` : gt`Waiting for resources`}{" "}
          <span>{entry.reason}</span>
        </span>
        <HeadroomRunNow environmentId={threadRef.environmentId} entry={entry} inline />
      </div>
    );
  });
}
