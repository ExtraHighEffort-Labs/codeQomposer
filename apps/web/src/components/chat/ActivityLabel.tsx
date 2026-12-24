import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import { T, useGT, useMessages, Var } from "gt-react";
import { use } from "react";

import { tickTextContent } from "~/lib/tickTextContent";
import { workEntryDisplayIndicatesToolFailure } from "../../session-logic";
import { activityLabelParts } from "./activityLabel.logic";
import { DiffStatLabel } from "./DiffStatLabel";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";
import { TimelineRowCtx, type TimelineWorkEntry } from "./timelineRowContext";

/** A row's sentence: the action carries the weight and what it acted on is set in mono. */
export function ActivityLabel({
  text,
  target = null,
  sentence = true,
  detail = null,
}: {
  text: string;
  target?: string | null;
  /** False for a name, which has no verb to pick out. */
  sentence?: boolean;
  /** Said after a name. */
  detail?: string | null;
}) {
  if (!sentence) {
    return (
      <>
        <span className="mh-act-name">{text}</span>
        {detail ? ` ${detail}` : null}
      </>
    );
  }
  const parts = activityLabelParts(text, target);
  return (
    <>
      <span className="mh-act-verb">{parts.verb}</span>
      {parts.rest ? ` ${parts.rest}` : null}
      {parts.target ? (
        <>
          {" "}
          <span className="mh-act-target">{parts.target}</span>
          {parts.after}
        </>
      ) : null}
    </>
  );
}

function Elapsed({ startedAt }: { startedAt: string }) {
  const m = useMessages();
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  return (
    <span
      ref={tickTextContent(
        () => formatWorkingTimerNow(startedAt, activeThreadEnvironmentId, m),
        true,
      )}
    />
  );
}

/** The short fact at the end of a row: lines changed, how a command ended, or how long it has run. */
export function ActivityFact({ entry, running }: { entry: TimelineWorkEntry; running: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const item = entry.projectedItem?.item;
  if (!item) return null;
  const failed = workEntryDisplayIndicatesToolFailure(entry);
  if (running) {
    return item.startedAt === null ? null : (
      <span className="mh-act-fact">
        <Elapsed startedAt={DateTime.formatIso(item.startedAt)} />
      </span>
    );
  }
  if (!failed && item.type === "file_change") {
    return item.additions === undefined || item.deletions === undefined ? null : (
      <span className="mh-act-fact">
        <DiffStatLabel additions={item.additions} deletions={item.deletions} layout="inline" />
      </span>
    );
  }
  const exitCode = item.type === "command_execution" ? item.exitCode : undefined;
  const duration =
    item.type === "command_execution" && item.startedAt !== null && item.completedAt !== null
      ? formatDuration(
          DateTime.toEpochMillis(item.completedAt) - DateTime.toEpochMillis(item.startedAt),
          m,
        )
      : null;
  if (!failed && exitCode === undefined && duration === null) return null;
  return (
    <span className="mh-act-fact" data-tone={failed ? "bad" : undefined}>
      {exitCode !== undefined ? (
        <span>
          <T>
            exit <Var>{exitCode}</Var>
          </T>
        </span>
      ) : failed ? (
        <span>{gt`Failed`}</span>
      ) : null}
      {duration === null ? null : <span>{duration}</span>}
    </span>
  );
}
