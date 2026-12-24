import { toServerClock } from "@t3tools/client-runtime/clock";
import type { RunId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";
import { Activity, Check, ChevronRight, ChevronUp, Files, ShieldCheck } from "lucide-react";
import { createContext, use, useState, type ReactNode } from "react";

import { tickTextContent } from "~/lib/tickTextContent";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { formatChatTimestampTooltip } from "../../timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { workEntryDisplayLabel, type MessagesTimelineRow } from "./MessagesTimeline.logic";
import { TimelineRowCtx, type TimelineWorkEntry } from "./timelineRowContext";
import type { LiveAgentStatus } from "./LiveRunDetails.logic";
import {
  isLiveCheck,
  liveActivity,
  liveCheckPassed,
  liveClock,
  type LiveTab,
} from "./liveTimeline.logic";

export const LiveLogStart = createContext<string | null | undefined>(undefined);

export function useLiveTimeline(
  source: MessagesTimelineRow[],
  identity: string,
  runId: RunId | null,
  status: LiveAgentStatus | undefined,
) {
  const [previous, setPrevious] = useState<{
    identity: string;
    runId: RunId | null;
    source: MessagesTimelineRow[];
    view: ReturnType<typeof liveActivity>;
  } | null>(null);
  if (!status) {
    if (previous) setPrevious(null);
    return null;
  }
  // The list and its turn heads share one row identity until data or the chosen filter changes.
  const current = previous?.identity === identity && previous.runId === runId ? previous : null;
  const view =
    current?.source === source
      ? current.view
      : liveActivity(
          source,
          runId,
          current?.view?.tab ?? "activity",
          current?.view?.folded ?? runId !== null,
        );
  if (current?.source !== source) setPrevious({ identity, runId, source, view });
  if (!view) return null;
  const select = (next: LiveTab) => {
    setPrevious({
      identity,
      runId,
      source,
      view: liveActivity(source, runId, next, next === view.tab && !view.folded),
    });
  };
  return { ...view, select, status, docked: runId !== null };
}

export type LiveTimelineView = NonNullable<ReturnType<typeof useLiveTimeline>>;

export function LiveTimelineHeader({ view, head }: { view: LiveTimelineView; head: ReactNode }) {
  const gt = useGT();
  const m = useMessages();
  const { activeThreadEnvironmentId, workspaceRoot } = use(TimelineRowCtx);
  // Runless sessions have no projected dock work and keep their inline controls.
  if (view.docked) return null;
  const { tab, folded, startedAt, select, status } = view;
  const statusLabel = {
    working: gt`Working`,
    waiting: gt`Waiting`,
    done: gt`Done`,
    stopped: gt`Stopped`,
    failed: gt`Failed`,
    preparing: gt`Preparing`,
    offline: gt`Disconnected`,
    idle: gt`Idle`,
  }[status];
  const label = folded ? gt`Expand activity` : gt`Collapse activity`;
  const tabs = [
    { value: "activity", label: gt`Activity`, Icon: Activity, count: null },
    { value: "files", label: gt`Files`, Icon: Files, count: view.files },
    {
      value: "checks",
      label: gt`Checks`,
      Icon: ShieldCheck,
      count: view.checks ? `${view.passed}/${view.checks}` : null,
    },
  ] as const;
  return (
    <section
      className="cq-run-log"
      aria-label={gt`Live run`}
      data-after-message={view.followsReply || undefined}
    >
      <div className="cq-run-heading">
        {head}
        <div className="cq-run-tabs">
          {tabs.map(({ value, label, Icon, count }) => (
            <button
              key={value}
              type="button"
              aria-pressed={!folded && value === tab}
              onClick={() => select(value)}
            >
              <Icon size={15} aria-hidden />
              {label}
              {count !== null && <small>{count}</small>}
            </button>
          ))}
        </div>
        <span className="cq-run-pulse" data-status={status} ref={observeVisibleAnimation}>
          <i aria-hidden />
          {statusLabel}
          {startedAt && (status === "working" || status === "preparing") && (
            <time
              ref={tickTextContent(
                (now) => liveClock(startedAt, toServerClock(activeThreadEnvironmentId, now)) ?? "",
                true,
              )}
            />
          )}
        </span>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="cq-run-fold"
                aria-label={label}
                aria-expanded={!folded}
                onClick={() => select(tab)}
              />
            }
          >
            <ChevronUp size={16} aria-hidden />
          </TooltipTrigger>
          <TooltipPopup>{label}</TooltipPopup>
        </Tooltip>
      </div>
      {folded && view.latest ? (
        <button type="button" className="cq-run-collapsed" onClick={() => select(tab)}>
          <span>{workEntryDisplayLabel(view.latest, workspaceRoot, m)}</span>
          <ChevronRight size={14} aria-hidden />
        </button>
      ) : !folded && tab === "files" && !view.files ? (
        <p>{gt`Changes will appear here as the agent edits files.`}</p>
      ) : !folded && tab === "checks" && !view.checks ? (
        <p>{gt`Checks appear here when this task runs them.`}</p>
      ) : null}
    </section>
  );
}

const meter = [
  [5, 0],
  [10, -128],
  [16, -256],
  [8, -384],
  [13, -512],
  [5, -640],
  [10, -768],
] as const;

export function LiveStamp({
  createdAt,
  entry,
  active,
}: {
  createdAt?: string;
  entry?: TimelineWorkEntry | undefined;
  active?: boolean;
}) {
  const start = use(LiveLogStart);
  const gt = useGT();
  const m = useMessages();
  const { timestampFormat } = use(TimelineRowCtx);
  if (start === undefined) return null;
  if (active) {
    return (
      <>
        <span className="cq-run-sound" aria-hidden ref={observeVisibleAnimation}>
          {meter.map(([height, delay]) => (
            <i key={delay} style={{ height, animationDelay: `${delay}ms` }} />
          ))}
        </span>
        <span className="cq-run-now">{gt`Now`}</span>
      </>
    );
  }
  const end = entry?.structuredPayload?.completedAt;
  const instant = end ? DateTime.formatIso(end) : (createdAt ?? entry?.createdAt);
  const stamp = start && instant && liveClock(start, Date.parse(instant));
  return (
    <>
      {entry && isLiveCheck(entry) && liveCheckPassed(entry) && (
        <Check className="cq-run-pass" size={16} aria-hidden />
      )}
      {stamp && instant && (
        <Tooltip>
          <TooltipTrigger render={<time dateTime={instant} className="cq-run-stamp" />}>
            {stamp}
          </TooltipTrigger>
          <TooltipPopup>{formatChatTimestampTooltip(instant, timestampFormat, m)}</TooltipPopup>
        </Tooltip>
      )}
    </>
  );
}
