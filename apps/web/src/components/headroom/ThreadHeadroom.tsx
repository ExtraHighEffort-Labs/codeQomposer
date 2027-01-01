import type { HeadroomEntry, ScopedThreadRef } from "@t3tools/contracts";
import { n, part, plural, useGT } from "gt-react";
import { ChevronDownIcon, HourglassIcon } from "lucide-react";
import { useId, useState } from "react";

import type { AgentRun } from "../chat/AgentRuns";
import { Button } from "../ui/button";
import { HeadroomAdjust } from "./HeadroomAdjust";
import { RunNowButton } from "./HeadroomRunNow";
import { useHeadroomRunNow } from "./useHeadroom";

/** What waits for resources in the thread and its children: one strip, however many wait. */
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
  const listId = useId();
  const [open, setOpen] = useState(false);
  const runNow = useHeadroomRunNow(threadRef.environmentId);
  const [first] = entries;
  if (!first) return null;

  const wait = (entry: HeadroomEntry) => {
    const child =
      entry.threadId === threadRef.threadId
        ? undefined
        : runs.find((run) => run.ref?.threadId === entry.threadId);
    return (
      <>
        <HourglassIcon size={14} aria-hidden />
        <span dir="auto">
          {child ? gt`${{ name: child.title }} waits for resources` : gt`Waiting for resources`}
          {" · "}
          <span>{entry.reason}</span>
        </span>
        {runNow && <RunNowButton runNow={runNow} entry={entry} />}
      </>
    );
  };

  if (entries.length === 1) {
    return (
      <div data-live-waits="">
        <div data-live-wait="">
          {wait(first)}
          <HeadroomAdjust environmentId={threadRef.environmentId} />
        </div>
      </div>
    );
  }
  return (
    <div data-live-waits="">
      <div data-live-wait="">
        <button
          type="button"
          data-live-waits-toggle=""
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(!open)}
        >
          <HourglassIcon size={14} aria-hidden />
          <span dir="auto">
            {gt`${plural(
              { count: entries.length },
              { one: "Waiting for resources", other: part`${n} waiting for resources` },
            )}`}
            {!open && (
              <>
                {" · "}
                <span>{first.reason}</span>
              </>
            )}
          </span>
          <ChevronDownIcon size={13} aria-hidden />
        </button>
        {runNow && (
          <Button
            size="compact"
            variant="outline"
            title={gt`Start without waiting for free resources`}
            disabled={runNow.starting !== null}
            onClick={() => void runNow.startAll(entries)}
          >
            {runNow.startingAll ? gt`Starting…` : gt`Run all`}
          </Button>
        )}
        <HeadroomAdjust environmentId={threadRef.environmentId} />
      </div>
      <ul id={listId} hidden={!open}>
        {entries.map((entry) => (
          <li key={entry.id} data-live-wait="">
            {wait(entry)}
          </li>
        ))}
      </ul>
    </div>
  );
}
