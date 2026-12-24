/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in AlmanacIndex.css and parent Almanac sheet. */
import "./AlmanacIndex.css";

import type {
  ScheduledTask,
  ScheduledTaskRunSummary,
  ScheduledTaskWebhookDeliverySummary,
} from "@t3tools/contracts";
import { msg, useGT, useLocale, useMessages, plural, part, n } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import { useSettingsScope } from "../settings/SettingsScopeContext";
import {
  AlertCircle,
  ArrowDownRight,
  Bell,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Hand,
  History,
  Inbox,
  Laptop,
  Monitor,
  MonitorSmartphone,
  Pause,
  PencilLine,
  Play,
  Plus,
  Repeat,
  Search,
  Square,
  Timer,
  TriangleAlert,
  Webhook,
  X,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { type MessageResolver } from "../../i18n/messages";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import {
  type AlmanacCalendarDay,
  type AlmanacStatusFilter,
  type AlmanacYearMonth,
  activeMondayCols,
  buildCalendarData,
  buildCalendarGrid,
  classifyDeliveryOutcome,
  classifyRunStatus,
  collectMachineOptions,
  filterAndCountTasks,
  formatClockShort,
  formatClockTime,
  formatCompactDraftNote,
  formatElapsedCompact,
  formatFullDateLabel,
  formatMonthName,
  formatRunDateShort,
  formatShortDate,
  formatTimeOfDay,
  formatViewerHeaderDate,
  getDateParts,
  getViewerTimeZone,
  groupTasksByProject,
  isoToDateKey,
  sameYearMonth,
  shiftYearMonth,
  sortDeliveriesNewestFirst,
  sortRunsNewestFirst,
  summarizeInbox,
  weekdayNarrowLabels,
} from "./AlmanacIndex.logic";
import type { AlmanacIndexProps, AlmanacStatus, AlmanacTask, AlmanacView } from "./AlmanacTypes";

const VIEW_CLASS: Readonly<Record<AlmanacView, string>> = {
  overview: "ax-s1",
  schedule: "ax-s2",
  webhook: "ax-s3",
  inbox: "ax-s4",
  runs: "ax-s5",
};

const MONDAY_FIRST_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

function statusClass(status: AlmanacStatus): string {
  return status === "waiting" ? "needs" : status;
}

function statusPillLabel(status: AlmanacStatus, resolve: MessageResolver): string {
  switch (status) {
    case "waiting":
      return resolve(msg("Needs you"));
    case "running":
      return resolve(msg("Running"));
    case "passed":
      return resolve(msg("Completed"));
    case "failed":
      return resolve(msg("Failed"));
    case "paused":
      return resolve(msg("Paused"));
    case "ready":
      return resolve(msg("Ready"));
    case "stopped":
      return resolve(msg("Stopped"));
  }
}

function deliveryOutcomeLabel(outcome: string, resolve: MessageResolver): string {
  switch (outcome.trim().toLowerCase()) {
    case "accepted":
      return resolve(msg("Accepted"));
    case "dispatch_failed":
      return resolve(msg("Failed"));
    case "rejected_signature":
      return resolve(msg("Rejected"));
    case "duplicate":
      return resolve(msg("Duplicate"));
    case "coalesced":
      return resolve(msg("Coalesced"));
    case "disabled":
      return resolve(msg("Disabled"));
    case "rate_limited":
      return resolve(msg("Rate limited"));
    case "expired":
      return resolve(msg("Expired"));
    case "filtered":
      return resolve(msg("Skipped"));
    case "test":
      return resolve(msg("Test"));
    default:
      return resolve(msg("Skipped"));
  }
}

function deliverySummaryText(
  delivery: ScheduledTaskWebhookDeliverySummary,
  resolve: MessageResolver,
): string {
  if (delivery.error && delivery.error.trim().length > 0) {
    return delivery.error.trim();
  }
  switch (delivery.outcome.trim().toLowerCase()) {
    case "accepted":
      return delivery.signatureVerified
        ? resolve(msg("Signature verified · run started"))
        : resolve(msg("Webhook accepted · run started"));
    case "test":
      return resolve(msg("Test delivery"));
    case "duplicate":
      return resolve(msg("Duplicate delivery ignored"));
    case "coalesced":
      return resolve(msg("Merged into pending run"));
    case "filtered":
      return resolve(msg("Filtered out before run"));
    case "rejected_signature":
      return resolve(msg("Signature check failed"));
    case "disabled":
      return resolve(msg("Task was paused"));
    case "rate_limited":
      return resolve(msg("Rate limit reached"));
    case "expired":
      return resolve(msg("Delivery expired"));
    case "dispatch_failed":
      return resolve(msg("Could not start run"));
    default:
      return resolve(msg("Webhook delivery"));
  }
}

function runStateLabel(
  state: ReturnType<typeof classifyRunStatus>,
  resolve: MessageResolver,
): string {
  switch (state) {
    case "live":
      return resolve(msg("Running"));
    case "waiting":
      return resolve(msg("Waiting"));
    case "passed":
      return resolve(msg("Completed"));
    case "failed":
      return resolve(msg("Failed"));
    case "stopped":
      return resolve(msg("Stopped"));
  }
}

function StatusGlyph({ status }: { readonly status: AlmanacStatus }): ReactNode {
  const cls = statusClass(status);
  return (
    <span className={`ax-glyph ax-glyph-${cls}`} aria-hidden="true">
      {status === "passed" ? <Check size={9} strokeWidth={2.5} /> : null}
      {status === "failed" ? <X size={9} strokeWidth={2.5} /> : null}
      {status === "paused" ? <Pause size={8} strokeWidth={2.2} /> : null}
      {status === "stopped" ? <Square size={6.5} strokeWidth={2.2} /> : null}
    </span>
  );
}

function taskMetaIcon(row: AlmanacTask): ReactNode {
  if (row.status === "running" && row.latest?.startedAt) {
    return <Play size={12} aria-hidden="true" />;
  }
  if (row.status === "failed" && row.task.lastRunError) {
    return <AlertCircle size={12} aria-hidden="true" />;
  }
  switch (row.task.schedule.type) {
    case "webhook":
      return <Webhook size={12} aria-hidden="true" />;
    case "fixed_time":
      return <Repeat size={12} aria-hidden="true" />;
    case "interval":
      return <Timer size={12} aria-hidden="true" />;
    case "once":
      return <CalendarDays size={12} aria-hidden="true" />;
  }
}

function taskMetaText(
  row: AlmanacTask,
  locale: string,
  viewerTimeZone: string,
  resolve: MessageResolver,
): string {
  if (row.status === "running" && row.latest?.startedAt) {
    return resolve(
      msg`Started ${{ time: formatClockTime(row.latest.startedAt, locale, viewerTimeZone) }}`,
    );
  }
  if (row.status === "failed" && row.task.lastRunError && row.task.lastRunError.trim().length > 0) {
    return row.task.lastRunError.trim();
  }
  return row.scheduleLabel;
}

function taskWhenText(
  row: AlmanacTask,
  input: {
    readonly isSelected: boolean;
    readonly view: AlmanacView;
    readonly now: number;
    readonly todayKey: string;
    readonly locale: string;
    readonly viewerTimeZone: string;
    readonly resolve: MessageResolver;
  },
): string {
  if (row.status === "waiting" && row.latest) {
    return `#${row.latest.number}`;
  }
  if (row.status === "running" && row.latest) {
    if (input.view === "runs" && input.isSelected) {
      return `#${row.latest.number}`;
    }
    return formatElapsedCompact(row.latest.startedAt, input.now, input.resolve);
  }
  if (row.status === "paused" || row.status === "stopped" || row.status === "ready") {
    return "";
  }
  const timestamp = row.latest?.completedAt ?? row.latest?.startedAt ?? row.task.lastRunAt;
  if (!timestamp) return "";
  const dateKey = isoToDateKey(timestamp, input.viewerTimeZone);
  if (dateKey === input.todayKey) {
    return formatClockTime(timestamp, input.locale, input.viewerTimeZone);
  }
  return formatRunDateShort(
    timestamp,
    input.todayKey,
    input.locale,
    input.viewerTimeZone,
    input.resolve,
  );
}

function buildDayAriaLabel(
  day: AlmanacCalendarDay,
  mark:
    | {
        readonly runCount: number;
        readonly deliveryCount: number;
        readonly alertCount: number;
        readonly isNext?: boolean;
      }
    | undefined,
  view: AlmanacView,
  locale: string,
  resolve: MessageResolver,
): string {
  const parts = [formatFullDateLabel(day, locale)];
  if (day.isToday) parts.push(resolve(msg("today")));
  if (view === "schedule" && mark?.isNext) parts.push(resolve(msg("upcoming run")));
  if (view === "webhook" && mark && mark.deliveryCount > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: mark.deliveryCount },
          {
            one: part`${n} delivery`,
            other: part`${n} deliveries`,
          },
        )}`,
      ),
    );
  } else if (view === "inbox" && mark && mark.alertCount > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: mark.alertCount },
          {
            one: part`${n} alert`,
            other: part`${n} alerts`,
          },
        )}`,
      ),
    );
  } else if (mark && mark.runCount > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: mark.runCount },
          {
            one: part`${n} run`,
            other: part`${n} runs`,
          },
        )}`,
      ),
    );
  }
  return parts.join(", ");
}

function ScheduleExpansion({
  schedule,
  weekdayLabels,
  locale,
  resolve,
}: {
  readonly schedule: ScheduledTask["schedule"];
  readonly weekdayLabels: readonly string[];
  readonly locale: string;
  readonly resolve: MessageResolver;
}): ReactNode {
  if (schedule.type === "fixed_time") {
    const active = new Set(activeMondayCols(schedule));
    return (
      <div className="ax-rule">
        {weekdayLabels.map((label, col) => (
          <span
            key={MONDAY_FIRST_KEYS[col] ?? col}
            className={active.has(col) ? "on" : undefined}
            aria-hidden="true"
          >
            {label}
          </span>
        ))}
        <em>{formatTimeOfDay(schedule.timeOfDay, locale)}</em>
        <span className="ax-editing">
          <PencilLine size={12} aria-hidden="true" />
          {resolve(msg("Editing"))}
        </span>
      </div>
    );
  }
  return (
    <div className="ax-rule">
      <span className="ax-rule-label">{formatCompactDraftNote(schedule, locale, resolve)}</span>
      <span className="ax-editing">
        <PencilLine size={12} aria-hidden="true" />
        {resolve(msg("Editing"))}
      </span>
    </div>
  );
}

function WebhookExpansion({
  deliveries,
  locale,
  viewerTimeZone,
  resolve,
}: {
  readonly deliveries: readonly ScheduledTaskWebhookDeliverySummary[];
  readonly locale: string;
  readonly viewerTimeZone: string;
  readonly resolve: MessageResolver;
}): ReactNode {
  const recent = sortDeliveriesNewestFirst(deliveries).slice(0, 2);
  if (recent.length === 0) return null;
  return (
    <div className="ax-hooks">
      {recent.map((delivery) => {
        const kind = classifyDeliveryOutcome(delivery.outcome);
        return (
          <div key={delivery.id} className={`ax-hook ax-hook-${kind}`}>
            <ArrowDownRight size={12} aria-hidden="true" />
            <span>{deliverySummaryText(delivery, resolve)}</span>
            <em>{deliveryOutcomeLabel(delivery.outcome, resolve)}</em>
            <time dateTime={delivery.receivedAt}>
              {formatClockShort(delivery.receivedAt, locale, viewerTimeZone)}
            </time>
          </div>
        );
      })}
    </div>
  );
}

function RunsExpansion({
  row,
  activeRun,
  todayKey,
  locale,
  viewerTimeZone,
  resolve,
  onSelectRun,
}: {
  readonly row: AlmanacTask;
  readonly activeRun: ScheduledTaskRunSummary | null;
  readonly todayKey: string;
  readonly locale: string;
  readonly viewerTimeZone: string;
  readonly resolve: MessageResolver;
  readonly onSelectRun: (run: ScheduledTaskRunSummary) => void;
}): ReactNode {
  const recent = sortRunsNewestFirst(row.runs).slice(0, 4);
  if (recent.length === 0) return null;
  return (
    <div className="ax-stubs" role="group" aria-label={resolve(msg("Recent runs"))}>
      {recent.map((entry) => {
        const state = classifyRunStatus(entry.status);
        const isActive = activeRun?.runId === entry.runId;
        const stubClass =
          state === "live"
            ? "ax-stub ax-stub-live"
            : state === "waiting"
              ? "ax-stub ax-stub-waiting"
              : state === "failed"
                ? "ax-stub ax-stub-bad"
                : state === "stopped"
                  ? "ax-stub ax-stub-muted"
                  : "ax-stub";
        const dateLabel =
          state === "live"
            ? resolve(msg("Now"))
            : state === "waiting"
              ? resolve(msg("Waiting"))
              : formatRunDateShort(entry.startedAt, todayKey, locale, viewerTimeZone, resolve);
        return (
          <button
            key={entry.runId}
            type="button"
            className={`${stubClass}${isActive ? " ax-stub-active" : ""}`}
            aria-pressed={isActive}
            aria-label={resolve(
              msg`Run #${{ number: entry.number }}, ${{ status: runStateLabel(state, resolve) }}, ${{ when: dateLabel }}`,
            )}
            onClick={() => onSelectRun(entry)}
          >
            <b>{`#${entry.number}`}</b>
            <span>
              {state === "live" || state === "waiting" ? <i aria-hidden="true" /> : null}
              {state === "passed" ? <Check size={9} strokeWidth={2.4} aria-hidden="true" /> : null}
              {state === "failed" ? <X size={9} strokeWidth={2.4} aria-hidden="true" /> : null}
              {state === "stopped" ? (
                <Square size={7} strokeWidth={2.2} aria-hidden="true" />
              ) : null}
              {dateLabel}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function AlmanacIndex(props: AlmanacIndexProps): ReactNode {
  const navigate = useNavigate();
  const { search } = useSettingsScope();
  const {
    tasks,
    machines,
    viewer,
    now,
    view,
    selected,
    run,
    deliveries,
    evidence,
    busy,
    draft,
    open,
    onNew,
  } = props;

  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const viewerTimeZone = getViewerTimeZone();
  const todayParts = getDateParts(now, viewerTimeZone);
  const todayMonth: AlmanacYearMonth = { year: todayParts.year, month: todayParts.month };

  const [displayMonth, setDisplayMonth] = useState<AlmanacYearMonth>(() => ({
    year: todayParts.year,
    month: todayParts.month,
  }));
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [machineFilter, setMachineFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<AlmanacStatusFilter>("all");

  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchId = useId();
  const machineId = useId();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- global '/' shortcut focuses search input
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (searchInputRef.current) {
        event.preventDefault();
        searchInputRef.current.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const canCreate = machines.some((machine) => machine.canEdit) && !busy;

  const weekdayLabels = weekdayNarrowLabels(locale);
  const machineOptions = collectMachineOptions(machines, tasks);

  const { days: calendarDays, weekCount } = buildCalendarGrid(displayMonth, todayParts.key);

  const scopedTasks =
    machineFilter === "all" ? tasks : tasks.filter((row) => row.environmentId === machineFilter);

  const inbox = summarizeInbox(scopedTasks, todayParts.key, viewerTimeZone);

  const calendarData = buildCalendarData({
    view,
    ym: displayMonth,
    days: calendarDays,
    tasks: scopedTasks,
    selected,
    draft,
    deliveries,
    inbox,
    now,
    viewerTimeZone,
  });

  const { counts, visible } = filterAndCountTasks({
    tasks,
    machineFilter,
    searchQuery,
    statusFilter,
    selectedDate,
    now,
    viewerTimeZone,
    selectedDeliveries: deliveries,
    selectedKey: selected.key,
  });

  const groups = groupTasksByProject(visible);
  const isInboxSelected = view === "inbox";
  const hasActiveFilters =
    selectedDate !== null ||
    searchQuery.trim().length > 0 ||
    machineFilter !== "all" ||
    statusFilter !== "all";
  const isAwayFromTodayMonth = !sameYearMonth(displayMonth, todayMonth);

  const clearAllFilters = () => {
    setSelectedDate(null);
    setSearchQuery("");
    setMachineFilter("all");
    setStatusFilter("all");
  };

  const handleToggleDate = (day: AlmanacCalendarDay) => {
    if (!day.inMonth) {
      setDisplayMonth({ year: day.year, month: day.month });
    }
    setSelectedDate((current) => (current === day.key ? null : day.key));
  };

  const handleOpenInbox = () => {
    const primary = inbox.firstApproval ?? inbox.firstFailure ?? inbox.firstFinished ?? selected;
    open(primary, "inbox");
  };

  const effectiveSchedule = draft ?? selected.task.schedule;

  const calendarNote = (() => {
    if (selectedDate !== null) {
      return (
        <button
          type="button"
          className="ax-calnote ax-calnote-btn"
          aria-label={gt`Clear date filter for ${{ date: formatShortDate(selectedDate, locale) }}`}
          onClick={() => setSelectedDate(null)}
        >
          <X size={12} aria-hidden="true" />
          {formatShortDate(selectedDate, locale)}
        </button>
      );
    }
    const content = (() => {
      switch (view) {
        case "overview":
          return {
            cls: "ax-calnote",
            icon: <CalendarClock size={13} aria-hidden="true" />,
            text: resolve(
              msg`${plural(
                { count: calendarData.todayRunCount },
                {
                  one: part`Today · ${n} run`,
                  other: part`Today · ${n} runs`,
                },
              )}`,
            ),
          };
        case "schedule":
          return {
            cls: "ax-calnote",
            icon: <Repeat size={13} aria-hidden="true" />,
            text: formatCompactDraftNote(effectiveSchedule, locale, resolve),
          };
        case "webhook": {
          const count =
            calendarData.todayDeliveryCount > 0
              ? calendarData.todayDeliveryCount
              : deliveries.length;
          return {
            cls: "ax-calnote ax-note3",
            icon: <Webhook size={13} aria-hidden="true" />,
            text: resolve(
              msg`${plural(
                { count },
                {
                  one: part`${n} delivery`,
                  other: part`${n} deliveries`,
                },
              )}`,
            ),
          };
        }
        case "inbox":
          return {
            cls: "ax-calnote ax-note4",
            icon: <Bell size={13} aria-hidden="true" />,
            text: resolve(
              msg`${plural(
                { count: inbox.total },
                {
                  one: part`${n} alert`,
                  other: part`${n} alerts`,
                },
              )}`,
            ),
          };
        case "runs":
          return {
            cls: "ax-calnote",
            icon: <History size={13} aria-hidden="true" />,
            text: gt`Past runs`,
          };
      }
    })();

    if (isAwayFromTodayMonth) {
      return (
        <button
          type="button"
          className={`${content.cls} ax-calnote-btn`}
          aria-label={gt`Jump to current month`}
          onClick={() => setDisplayMonth(todayMonth)}
        >
          {content.icon}
          {content.text}
        </button>
      );
    }

    return (
      <span className={content.cls}>
        {content.icon}
        {content.text}
      </span>
    );
  })();

  const gridStyle = { "--ax-weeks": weekCount } as CSSProperties;

  const statusTabs: readonly {
    readonly key: AlmanacStatusFilter;
    readonly label: string;
    readonly count: number;
    readonly hot?: boolean;
  }[] = [
    { key: "all", label: gt`All`, count: counts.all },
    { key: "needs", label: gt`Needs you`, count: counts.needs, hot: counts.needs > 0 },
    { key: "running", label: gt`Running`, count: counts.running },
    { key: "paused", label: gt`Paused`, count: counts.paused },
  ];

  const approvalTileTimeSource =
    inbox.firstApproval?.key === selected.key && evidence.approval?.at
      ? evidence.approval.at
      : inbox.firstApproval?.latest?.startedAt;
  const approvalTileTime = approvalTileTimeSource
    ? formatClockShort(approvalTileTimeSource, locale, viewerTimeZone)
    : "";
  const approvalTileDetail = inbox.firstApproval
    ? inbox.firstApproval.latest
      ? `#${inbox.firstApproval.latest.number}${approvalTileTime ? ` · ${approvalTileTime}` : ""}`
      : inbox.firstApproval.project
    : gt`None`;

  const failureTileTime =
    inbox.firstFailure?.latest?.completedAt ??
    inbox.firstFailure?.latest?.startedAt ??
    inbox.firstFailure?.task.lastRunAt;
  const failureTileDetail = inbox.firstFailure
    ? `${inbox.firstFailure.project}${failureTileTime ? ` · ${formatClockShort(failureTileTime, locale, viewerTimeZone)}` : ""}`
    : gt`None`;

  const finishedTileTime =
    inbox.firstFinished?.latest?.completedAt ??
    inbox.firstFinished?.latest?.startedAt ??
    inbox.firstFinished?.task.lastRunAt;
  const finishedTileDetail = inbox.firstFinished
    ? inbox.allFinishedAreWebhooks && inbox.firstFinished.latest
      ? `#${inbox.firstFinished.latest.number}${finishedTileTime ? ` · ${formatClockShort(finishedTileTime, locale, viewerTimeZone)}` : ""}`
      : `${inbox.firstFinished.project}${finishedTileTime ? ` · ${formatClockShort(finishedTileTime, locale, viewerTimeZone)}` : ""}`
    : gt`None`;

  return (
    <aside className={`ax-root ${VIEW_CLASS[view]}`} aria-label={gt`Automations`}>
      <div className="ax-grain ar-axgrain" aria-hidden="true" />
      <div className="ax-scroll">
        <header className="ax-head">
          <div className="ax-eyebrow">
            <span>
              <Laptop size={13} aria-hidden="true" />
              {viewer}
            </span>
            <time dateTime={new Date(now).toISOString()}>
              {formatViewerHeaderDate(now, locale, viewerTimeZone)}
            </time>
          </div>
          <div className="ax-titlerow">
            <h2 className="ax-title">
              <button
                type="button"
                aria-label={gt`Back to automation list`}
                onClick={() => void navigate({ to: "/automations", search })}
              >
                <ChevronLeft size={16} aria-hidden />
                {gt`Automations`}
              </button>
            </h2>
            <button
              type="button"
              className="ax-new"
              disabled={!canCreate}
              onClick={() => {
                if (canCreate) onNew();
              }}
            >
              <Plus size={15} strokeWidth={2} aria-hidden="true" />
              {gt`New automation`}
            </button>
          </div>
        </header>

        <section className={`ax-cal${view === "schedule" ? " ax-cal-rule" : ""}`}>
          <div className="ax-calhead">
            <h2>
              <em>{formatMonthName(displayMonth, locale)}</em> <span>{displayMonth.year}</span>
            </h2>
            {calendarNote}
            <span className="ax-calnav">
              <button
                type="button"
                aria-label={gt`Previous month`}
                onClick={() => setDisplayMonth((current) => shiftYearMonth(current, -1))}
              >
                <ChevronLeft size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={gt`Next month`}
                onClick={() => setDisplayMonth((current) => shiftYearMonth(current, 1))}
              >
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </span>
          </div>
          <div className="ax-grid" style={gridStyle}>
            {calendarData.bands.map((range) => (
              <span
                key={`${range.startCol}-${range.endCol}`}
                className="ax-band"
                style={{ gridColumn: `${range.startCol} / ${range.endCol}` }}
                aria-hidden="true"
              />
            ))}
            {weekdayLabels.map((label, col) => (
              <span
                key={MONDAY_FIRST_KEYS[col] ?? col}
                className={`ax-wd${col >= 5 ? " ax-we" : ""}${
                  view === "schedule" && calendarData.activeCols.has(col) ? " ax-wd-active" : ""
                }`}
                aria-hidden="true"
              >
                {label}
              </span>
            ))}
            {calendarDays.map((day) => {
              const mark = calendarData.marks.get(day.key);
              const isSelectedDate = selectedDate === day.key;
              const cls = [
                "ax-d",
                !day.inMonth ? "ax-out" : "",
                day.inMonth && day.isWeekend ? "ax-we" : "",
                day.inMonth && day.isPast ? "ax-past" : "",
                day.isToday ? "ax-today" : "",
                mark?.isNext ? "ax-next" : "",
                mark?.isRan ? "ax-ran" : "",
                mark?.isRanBad ? "ax-ran-bad" : "",
                isSelectedDate ? "ax-d-sel" : "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <button
                  key={day.key}
                  type="button"
                  className={cls}
                  aria-pressed={isSelectedDate}
                  aria-current={day.isToday ? "date" : undefined}
                  aria-label={buildDayAriaLabel(day, mark, view, locale, resolve)}
                  onClick={() => handleToggleDate(day)}
                >
                  <b>{day.day}</b>
                  {mark?.badge ? (
                    <i
                      className={`ax-badge${mark.badge.kind === "hook" ? " ax-badge-hook" : ""}`}
                      aria-hidden="true"
                    >
                      {mark.badge.count}
                    </i>
                  ) : null}
                  {mark?.glyph === "ok" ? (
                    <i className="ax-gl ax-gl-ok" aria-hidden="true">
                      <Check size={8} strokeWidth={2.5} />
                    </i>
                  ) : null}
                  {mark?.glyph === "bad" ? (
                    <i className="ax-gl ax-gl-bad" aria-hidden="true">
                      <X size={8} strokeWidth={2.5} />
                    </i>
                  ) : null}
                  {!mark?.badge && !mark?.glyph && mark?.dot ? (
                    <i className={`ax-mk ax-mk-${mark.dot}`} aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </section>

        <div className="ax-scope">
          <div className="ax-search">
            <Search size={14} aria-hidden="true" />
            <label htmlFor={searchId} className="ax-sr-only">
              {gt`Search automations`}
            </label>
            <input
              ref={searchInputRef}
              id={searchId}
              type="search"
              value={searchQuery}
              placeholder={gt`Search automations`}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  if (searchQuery) {
                    event.preventDefault();
                    setSearchQuery("");
                  } else {
                    searchInputRef.current?.blur();
                  }
                }
              }}
            />
            {searchQuery.length > 0 ? (
              <button
                type="button"
                className="ax-clear"
                aria-label={gt`Clear search`}
                onClick={() => {
                  setSearchQuery("");
                  searchInputRef.current?.focus();
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            ) : (
              <kbd aria-hidden="true">/</kbd>
            )}
          </div>
          <div className="ax-machine">
            <MonitorSmartphone size={14} className="ax-machine-icon" aria-hidden="true" />
            <label htmlFor={machineId} className="ax-sr-only">
              {gt`Filter by machine`}
            </label>
            <select
              id={machineId}
              value={machineFilter}
              onChange={(event) => setMachineFilter(event.target.value)}
            >
              <option value="all">{gt`All machines`}</option>
              {machineOptions.map((option) => (
                <option key={option.environmentId} value={option.environmentId}>
                  {option.name}
                </option>
              ))}
            </select>
            <ChevronDown size={13} className="ax-machine-chevron" aria-hidden="true" />
          </div>
        </div>

        <div className="ax-tabs" role="group" aria-label={gt`Filter by status`}>
          {statusTabs.map((tab) => {
            const active = statusFilter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                className={active ? "on" : undefined}
                aria-pressed={active}
                onClick={() => setStatusFilter(tab.key)}
              >
                {tab.label}
                <b className={tab.hot && !active ? "ax-hot" : undefined}>{tab.count}</b>
              </button>
            );
          })}
        </div>

        <div className="ax-list">
          <div className={`ax-inbox${isInboxSelected ? " ax-sel" : ""}`}>
            <button
              type="button"
              className="ax-inbox-btn"
              aria-pressed={isInboxSelected}
              aria-expanded={isInboxSelected}
              onClick={handleOpenInbox}
            >
              <span className="ax-env" aria-hidden="true">
                <Inbox size={15} />
              </span>
              <span className="ax-inbox-title">{gt`Inbox`}</span>
              {inbox.needsYou > 0 ? (
                <span className="ax-need">
                  {resolve(
                    msg`${plural(
                      { count: inbox.needsYou },
                      {
                        one: part`${n} needs you`,
                        other: part`${n} need you`,
                      },
                    )}`,
                  )}
                </span>
              ) : (
                <span className="ax-need ax-need-clear">{gt`All clear`}</span>
              )}
              <span className="ax-count">{inbox.total}</span>
            </button>
            {isInboxSelected ? (
              <div className="ax-tiles">
                <button
                  type="button"
                  className="ax-tile ax-tile-ask"
                  disabled={!inbox.firstApproval}
                  onClick={() => {
                    if (inbox.firstApproval) open(inbox.firstApproval, "inbox");
                  }}
                >
                  <Hand size={13} aria-hidden="true" />
                  <b>{inbox.approvals}</b>
                  <em>{gt`Approval`}</em>
                  <small>{approvalTileDetail}</small>
                </button>
                <button
                  type="button"
                  className="ax-tile ax-tile-fail"
                  disabled={!inbox.firstFailure}
                  onClick={() => {
                    if (inbox.firstFailure) open(inbox.firstFailure, "inbox");
                  }}
                >
                  <TriangleAlert size={13} aria-hidden="true" />
                  <b>{inbox.failures}</b>
                  <em>{gt`Failure`}</em>
                  <small>{failureTileDetail}</small>
                </button>
                <button
                  type="button"
                  className="ax-tile ax-tile-done"
                  disabled={!inbox.firstFinished}
                  onClick={() => {
                    if (inbox.firstFinished) open(inbox.firstFinished, "inbox");
                  }}
                >
                  {inbox.allFinishedAreWebhooks ? (
                    <PullRequestGlyph.pullRequest size={13} aria-hidden="true" />
                  ) : (
                    <CheckCircle2 size={13} aria-hidden="true" />
                  )}
                  <b>{inbox.finished}</b>
                  <em>{inbox.allFinishedAreWebhooks ? gt`Review` : gt`Finished`}</em>
                  <small>{finishedTileDetail}</small>
                </button>
              </div>
            ) : null}
          </div>

          {groups.length === 0 && hasActiveFilters ? (
            <div className="ax-empty">
              <p>{gt`No automations match your filters.`}</p>
              <button type="button" onClick={clearAllFilters}>
                {gt`Clear filters`}
              </button>
            </div>
          ) : (
            groups.map((group, groupIndex) => {
              const tilt = (groupIndex % 3) + 1;
              return (
                <section key={group.key} className="ax-group">
                  <div className="ax-ghead">
                    <span
                      className={`ax-stamp ax-tilt${tilt} ar-axstamp${group.stamp}`}
                      aria-hidden="true"
                    />
                    <h3>{group.project}</h3>
                    <span className="ax-host">
                      <Monitor size={12} aria-hidden="true" />
                      {group.machine}
                    </span>
                  </div>
                  {group.tasks.map((row) => {
                    const isSelected = !isInboxSelected && row.key === selected.key;
                    const isQuiet = row.status === "paused" || row.status === "stopped";
                    const cls = statusClass(row.status);
                    const meta = taskMetaText(row, locale, viewerTimeZone, resolve);
                    const when = taskWhenText(row, {
                      isSelected,
                      view,
                      now,
                      todayKey: todayParts.key,
                      locale,
                      viewerTimeZone,
                      resolve,
                    });

                    const expansion = (() => {
                      if (!isSelected) return null;
                      if (view === "overview") {
                        const waitingRun = row.latest;
                        const hasApproval =
                          evidence.approval !== null ||
                          (waitingRun?.approvalCount ?? 0) > 0 ||
                          row.status === "waiting";
                        if (hasApproval) {
                          const at = evidence.approval?.at ?? waitingRun?.startedAt ?? null;
                          return (
                            <button
                              type="button"
                              className="ax-wait"
                              onClick={() => open(row, "inbox")}
                            >
                              <Hand size={13} aria-hidden="true" />
                              <span>
                                {waitingRun
                                  ? resolve(
                                      msg`Run #${{ number: waitingRun.number }} needs your approval`,
                                    )
                                  : gt`Needs your approval`}
                              </span>
                              {at ? (
                                <time dateTime={at}>
                                  {formatClockTime(at, locale, viewerTimeZone)}
                                </time>
                              ) : null}
                            </button>
                          );
                        }
                        if (row.status === "failed" && row.latest) {
                          const failedRun = row.latest;
                          const failedAt = failedRun.completedAt ?? failedRun.startedAt;
                          return (
                            <button
                              type="button"
                              className="ax-wait"
                              onClick={() => open(row, "runs", failedRun)}
                            >
                              <TriangleAlert size={13} aria-hidden="true" />
                              <span>
                                {resolve(msg`Run #${{ number: failedRun.number }} failed`)}
                              </span>
                              {failedAt ? (
                                <time dateTime={failedAt}>
                                  {formatClockTime(failedAt, locale, viewerTimeZone)}
                                </time>
                              ) : null}
                            </button>
                          );
                        }
                        return null;
                      }
                      if (view === "schedule") {
                        return (
                          <ScheduleExpansion
                            schedule={effectiveSchedule}
                            weekdayLabels={weekdayLabels}
                            locale={locale}
                            resolve={resolve}
                          />
                        );
                      }
                      if (view === "webhook" && row.task.schedule.type === "webhook") {
                        return (
                          <WebhookExpansion
                            deliveries={deliveries}
                            locale={locale}
                            viewerTimeZone={viewerTimeZone}
                            resolve={resolve}
                          />
                        );
                      }
                      if (view === "runs") {
                        return (
                          <RunsExpansion
                            row={row}
                            activeRun={run}
                            todayKey={todayParts.key}
                            locale={locale}
                            viewerTimeZone={viewerTimeZone}
                            resolve={resolve}
                            onSelectRun={(targetRun) => open(row, "runs", targetRun)}
                          />
                        );
                      }
                      return null;
                    })();

                    return (
                      <div
                        key={row.key}
                        className={`ax-item${isSelected ? " ax-sel" : ""}${
                          isQuiet ? " ax-quiet" : ""
                        }`}
                      >
                        <button
                          type="button"
                          className="ax-item-btn"
                          aria-pressed={isSelected}
                          onClick={() => open(row)}
                        >
                          <StatusGlyph status={row.status} />
                          <b className="ax-name">{row.task.title}</b>
                          <span className={`ax-pill ax-${cls}`}>
                            {statusPillLabel(row.status, resolve)}
                          </span>
                          <span className="ax-meta">
                            {taskMetaIcon(row)}
                            <span>{meta}</span>
                          </span>
                          {when ? <span className="ax-when">{when}</span> : null}
                        </button>
                        {expansion ? <div className="ax-more">{expansion}</div> : null}
                      </div>
                    );
                  })}
                </section>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
}
