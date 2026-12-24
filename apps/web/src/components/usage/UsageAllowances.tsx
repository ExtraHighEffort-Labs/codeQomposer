import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderInstanceId,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { formatDuration, formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { BellIcon, InfoIcon, RefreshCwIcon, RotateCcwIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import {
  formatDayAwareTimestamp,
  formatShortTimestamp,
  formatUpcomingTimestamp,
} from "../../timestampFormat";
import { ProviderMark } from "../runs/RunArt";
import { AccountStamp } from "./AccountStamp";
import { useUsageConsole, type ConsoleAccount } from "./consoleView";
import {
  CHART_BOTTOM,
  CHART_LEFT,
  CHART_RIGHT,
  CHART_TOP,
  CHART_VIEWBOX_HEIGHT,
  CHART_VIEWBOX_WIDTH,
  buildTimelineEntries,
  chartY,
  clampPercent,
  computeChartModel,
  computeWeeklyBreakdown,
  parseEpochMs,
  partitionAccountWindows,
  pickComparisonAccount,
  type ChartModel,
} from "./UsageAllowances.logic";
import { UsageAllAccounts, UsageLimitsScopeToggle } from "./UsageAllAccounts";
import { useUsageObservations } from "./usageObservations";
import { UsageStageBody, UsageStageHeading } from "./UsageStage";
import "./UsageAllowances.css";

const DAY_MS = 86_400_000;
const GRID_LEVELS = [25, 50, 75] as const;

function formatClockMs(ms: number, timestampFormat: TimestampFormat): string {
  return formatShortTimestamp(new Date(ms).toISOString(), timestampFormat);
}

function formatTickMs(ms: number, timestampFormat: TimestampFormat, spanMs: number): string {
  if (spanMs > DAY_MS) {
    return new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(new Date(ms));
  }
  return formatClockMs(ms, timestampFormat);
}

function formatWeekdayShort(ms: number): string {
  return new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(new Date(ms));
}

function accountSubtitle(account: ConsoleAccount, gt: ReturnType<typeof useGT>): string {
  if (account.plan) return account.plan;
  if (account.billing === "metered") return gt`Metered API`;
  if (account.billing === "subscription") return gt`Subscription`;
  return account.auth;
}

function formatResetSummary(
  window: ServerProviderUsageWindow,
  timestampFormat: TimestampFormat,
  now: number,
  m: ReturnType<typeof useMessages>,
  gt: ReturnType<typeof useGT>,
): string {
  if (!window.resetsAt) return gt`Reset time not reported`;
  const formatted = formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m);
  return formatted ? gt`Resets ${{ time: formatted }}` : gt`Reset time not reported`;
}

function LimitsChart({
  window,
  chart,
  timestampFormat,
  now,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly chart: ChartModel;
  readonly timestampFormat: TimestampFormat;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const areaId = `uc-area-${rawId}`;
  const linesId = `uc-lines-${rawId}`;
  const hatchId = `uc-hatch-${rawId}`;
  const arrowId = `uc-arrow-${rawId}`;

  const spanMs =
    chart.domainStartMs !== null && chart.domainEndMs !== null
      ? Math.max(0, chart.domainEndMs - chart.domainStartMs)
      : 0;
  const resetText =
    chart.resetsAtMs !== null
      ? formatUpcomingTimestamp(
          new Date(chart.resetsAtMs).toISOString(),
          timestampFormat,
          now,
          undefined,
          m,
        )
      : null;
  const countdownText = chart.countdownMs !== null ? formatDuration(chart.countdownMs, m) : null;

  const summary = (() => {
    const used = Math.round(clampPercent(window.usedPercent));
    if (chart.historyState === "empty") {
      return gt`${{ label: window.label }}: ${{ used }}% used. Waiting for measured history.`;
    }
    if (chart.historyState === "single") {
      return gt`${{ label: window.label }}: ${{ used }}% used. One measured reading recorded.`;
    }
    return gt`${{ label: window.label }}: ${{ used }}% used across ${{ count: chart.points.length }} measured readings.`;
  })();

  const currentPoint = chart.currentPoint;
  const currentAlign = currentPoint && currentPoint.x < CHART_LEFT + 125 ? "start" : "end";
  const currentLabelX = currentPoint
    ? currentAlign === "start"
      ? Math.min(CHART_RIGHT - 4, currentPoint.x + 10)
      : Math.max(CHART_LEFT + 4, currentPoint.x - 10)
    : CHART_LEFT;
  const currentLabelY = currentPoint
    ? currentAlign === "start" && currentPoint.y < CHART_TOP + 24
      ? currentPoint.y + 22
      : Math.max(30, currentPoint.y - 20)
    : CHART_TOP;
  const currentLabel = currentPoint
    ? `${formatClockMs(currentPoint.at, timestampFormat)} · ${Math.round(currentPoint.usedPercent)}%`
    : null;

  const showArrow =
    chart.hatchWidth >= 14 &&
    chart.markerX !== null &&
    chart.resetX !== null &&
    !chart.resetOverdue;
  const countdownX =
    chart.markerX !== null && chart.resetX !== null
      ? chart.hatchWidth >= 56
        ? (chart.markerX + chart.resetX) / 2
        : chart.resetX - 2
      : CHART_RIGHT;
  const countdownAnchor = chart.hatchWidth >= 56 ? "middle" : "end";

  return (
    <figure data-uc-allow="chart-figure">
      <svg
        data-uc-allow="chart-svg"
        viewBox={`0 0 ${CHART_VIEWBOX_WIDTH} ${CHART_VIEWBOX_HEIGHT}`}
        role="img"
        aria-label={summary}
      >
        <defs>
          <linearGradient id={areaId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--uc-coral)" stopOpacity="0.4" />
            <stop offset="1" stopColor="var(--uc-coral)" stopOpacity="0.02" />
          </linearGradient>
          <pattern
            id={linesId}
            width="6"
            height="6"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(30)"
          >
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="6"
              stroke="var(--uc-coral)"
              strokeWidth="1"
              opacity="0.38"
            />
          </pattern>
          <pattern
            id={hatchId}
            width="6"
            height="6"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <path d="M0 0V6" stroke="var(--uc-coral)" strokeOpacity="0.26" strokeWidth="2" />
          </pattern>
          <marker
            id={arrowId}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
          >
            <path d="M0 1L9 5L0 9Z" fill="var(--uc-mint)" />
          </marker>
        </defs>

        {chart.hatchWidth > 0 && chart.markerX !== null ? (
          <rect
            x={chart.markerX.toFixed(1)}
            y={CHART_TOP}
            width={chart.hatchWidth.toFixed(1)}
            height={CHART_BOTTOM - CHART_TOP}
            fill={`url(#${hatchId})`}
          />
        ) : null}

        {GRID_LEVELS.map((level) => {
          const y = chartY(level);
          return (
            <g key={level}>
              <path
                d={`M${CHART_LEFT} ${y}H${CHART_RIGHT}`}
                stroke="var(--uc-rule)"
                strokeOpacity="0.8"
                strokeDasharray="2 4"
              />
              <text x={CHART_LEFT - 10} y={y + 4} textAnchor="end" data-uc-allow="ax">
                {level}%
              </text>
            </g>
          );
        })}

        <path
          d={`M${CHART_LEFT} ${CHART_TOP}H${CHART_RIGHT}`}
          stroke="var(--uc-coral)"
          strokeWidth="1.4"
        />
        <text x={CHART_LEFT - 10} y={CHART_TOP + 4} textAnchor="end" data-uc-allow="ax-limit">
          100%
        </text>
        <path d={`M${CHART_LEFT} ${CHART_BOTTOM}H${CHART_RIGHT}`} stroke="var(--uc-rule)" />

        {chart.minorTicks.map((tick) => (
          <path
            key={tick.at}
            d={`M${tick.x.toFixed(1)} ${CHART_BOTTOM}v${tick.major ? 6 : 3}`}
            stroke="var(--uc-dim)"
            opacity="0.55"
          />
        ))}

        {chart.majorTicks.map((tick, index) => {
          const anchor =
            index === 0 ? "start" : index === chart.majorTicks.length - 1 ? "end" : "middle";
          return (
            <g key={tick.at}>
              <path d={`M${tick.x.toFixed(1)} ${CHART_BOTTOM}v5`} stroke="var(--uc-rule)" />
              <text
                x={tick.x.toFixed(1)}
                y={CHART_BOTTOM + 20}
                textAnchor={anchor}
                data-uc-allow="ax"
              >
                {formatTickMs(tick.at, timestampFormat, spanMs)}
              </text>
            </g>
          );
        })}

        {chart.areaPath ? (
          <>
            <path d={chart.areaPath} fill={`url(#${areaId})`} />
            <path d={chart.areaPath} fill={`url(#${linesId})`} />
          </>
        ) : null}

        {chart.linePath ? (
          <path
            d={chart.linePath}
            fill="none"
            stroke="var(--uc-coral)"
            strokeWidth="2.6"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : null}

        {chart.alertMarkers.map((marker) => {
          const labelX = marker.align === "start" ? 9 : -9;
          const nearCurrent = currentPoint !== null && Math.abs(marker.x - currentPoint.x) < 28;
          return (
            <g
              key={marker.at}
              transform={`translate(${marker.x.toFixed(1)} ${marker.y.toFixed(1)})`}
            >
              <path
                d="M0-6L6 0L0 6L-6 0Z"
                fill="var(--uc-ink)"
                stroke="var(--uc-gold)"
                strokeWidth="1.8"
              />
              {!nearCurrent ? (
                <text x={labelX} y="-6" textAnchor={marker.align} data-uc-allow="ax-alert">
                  {`${Math.round(marker.usedPercent)}% · ${formatClockMs(marker.at, timestampFormat)}`}
                </text>
              ) : null}
            </g>
          );
        })}

        {currentPoint ? (
          <>
            <path
              d={`M${currentPoint.x.toFixed(1)} ${CHART_TOP - 4}V${CHART_BOTTOM}`}
              stroke="var(--uc-text)"
              strokeOpacity="0.52"
            />
            <circle
              cx={currentPoint.x.toFixed(1)}
              cy={currentPoint.y.toFixed(1)}
              r="5.5"
              fill="var(--uc-ink)"
              stroke="var(--uc-text)"
              strokeWidth="2.4"
            />
            {currentLabel ? (
              <text
                x={currentLabelX.toFixed(1)}
                y={currentLabelY.toFixed(1)}
                textAnchor={currentAlign}
                data-uc-allow="ax-now"
              >
                {currentLabel}
              </text>
            ) : null}
          </>
        ) : null}

        {chart.hasResetLine && chart.resetX !== null ? (
          <>
            <path
              d={`M${chart.resetX.toFixed(1)} 20V${CHART_BOTTOM}`}
              stroke="var(--uc-mint)"
              strokeWidth="1.6"
            />
            <circle cx={chart.resetX.toFixed(1)} cy={CHART_BOTTOM} r="4" fill="var(--uc-mint)" />
            <text x={chart.resetX + 10} y={CHART_TOP + 4} data-uc-allow="ax-mint">
              {chart.resetOverdue ? gt`Reset` : gt`Resets`}
            </text>
            <text x={chart.resetX + 10} y={CHART_TOP + 22} data-uc-allow="ax-mint-big">
              {chart.resetOverdue ? gt`Now` : (resetText ?? "")}
            </text>
            {showArrow && chart.markerX !== null && countdownText ? (
              <>
                <path
                  d={`M${chart.markerX.toFixed(1)} 21H${(chart.resetX - 3).toFixed(1)}`}
                  stroke="var(--uc-mint)"
                  strokeWidth="1.2"
                  markerEnd={`url(#${arrowId})`}
                />
                <text
                  x={countdownX.toFixed(1)}
                  y="14"
                  textAnchor={countdownAnchor}
                  data-uc-allow="ax-mint"
                >
                  {countdownText}
                </text>
              </>
            ) : null}
          </>
        ) : null}
      </svg>

      {chart.historyState !== "series" ? (
        <div data-uc-allow="chart-empty-note" aria-hidden="true">
          <span data-uc-allow="chart-note-pill">
            {chart.historyState === "single"
              ? gt`First reading recorded. The trend line builds as more updates arrive.`
              : gt`No measured history yet. The trend line builds as readings arrive.`}
          </span>
        </div>
      ) : null}

      <figcaption data-uc-allow="sr-only">{summary}</figcaption>
      {chart.points.length > 0 ? (
        // On a wrapper: a table clips its rows but not its caption, which would show over the chart.
        <div data-uc-allow="sr-only">
          <table>
            <caption>{gt`Measured readings for ${{ label: window.label }}`}</caption>
            <thead>
              <tr>
                <th scope="col">{gt`Time`}</th>
                <th scope="col">{gt`Used`}</th>
              </tr>
            </thead>
            <tbody>
              {chart.points.map((point) => (
                <tr key={point.at}>
                  <td>
                    {formatDayAwareTimestamp(
                      new Date(point.at).toISOString(),
                      timestampFormat,
                      now,
                      undefined,
                      m,
                    )}
                  </td>
                  <td>{Math.round(point.usedPercent)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </figure>
  );
}

/**
 * The Limits tab. The toggle keeps its place in the DOM, and so its focus, whichever accounts
 * show. `blocked` replaces only this account's limits, while its machine cannot show them.
 */
export function UsageAllowances({ blocked }: { readonly blocked: ReactNode }) {
  const view = useUsageConsole();
  const gt = useGT();
  const instead = view.limitsScope === "all" ? <UsageAllAccounts /> : blocked;
  return (
    <div data-uc-stage="" data-uc-pooled={instead ? "" : undefined}>
      <UsageStageHeading
        title={gt`Limits`}
        subtitle={gt`How much of your plan is left across all chats`}
        tools={
          <>
            {instead ? null : <AccountLimitsGuide />}
            <UsageLimitsScopeToggle />
          </>
        }
      />
      {instead ? <div data-uc-display="">{instead}</div> : <AccountLimits />}
    </div>
  );
}

function AccountLimitsGuide() {
  const view = useUsageConsole();
  const gt = useGT();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const { settings } = useUsageObservations(view.environmentId, view.selected?.entry ?? null);
  const checkedAt = view.selected?.checkedAt;
  const updatedText = checkedAt ? formatShortTimestamp(checkedAt, timestampFormat) : null;
  return (
    <span data-uc-allow="guide">
      <RefreshCwIcon size={13} aria-hidden />
      <span>{updatedText ? gt`Updated ${{ time: updatedText }}` : gt`Not updated yet`}</span>
      <b aria-hidden>·</b>
      <BellIcon size={14} aria-hidden />
      <span>
        {settings.session
          ? gt`Alert at 95%`
          : settings.weekly
            ? gt`Weekly alert at 80%`
            : gt`Alerts off`}
      </span>
    </span>
  );
}

function AccountLimits() {
  const view = useUsageConsole();
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const switchSessionId = useId();
  const switchResetId = useId();
  const switchWeeklyId = useId();

  const selected = view.selected;
  const observations = useUsageObservations(view.environmentId, selected?.entry ?? null);
  const windows = partitionAccountWindows(selected);

  const [inspectedWindow, setInspectedWindow] = useState<{
    readonly accountId: string;
    readonly windowId: string;
  } | null>(null);
  const inspectedWindowId =
    selected && inspectedWindow?.accountId === selected.entry.instanceId
      ? inspectedWindow.windowId
      : null;
  const selectWindow = (windowId: string) => {
    if (!selected) return;
    setInspectedWindow({ accountId: selected.entry.instanceId, windowId });
  };
  const defaultWindow = windows.primary ?? windows.weekly ?? windows.extra[0] ?? null;
  const activeWindow =
    (inspectedWindowId
      ? windows.all.find((candidate) => candidate.id === inspectedWindowId)
      : null) ?? defaultWindow;

  const checkedAtMs = parseEpochMs(selected?.checkedAt);
  const updatedText = selected?.checkedAt
    ? formatShortTimestamp(selected.checkedAt, timestampFormat)
    : null;
  const comparison = pickComparisonAccount(view.accounts, selected?.entry.instanceId ?? null);

  const chart = activeWindow
    ? computeChartModel({
        window: activeWindow,
        samples: observations.samples,
        alerts: observations.alerts,
        now: view.now,
        checkedAtMs,
      })
    : null;

  const weeklyBreakdown = windows.weekly
    ? computeWeeklyBreakdown(windows.weekly, observations.samples, view.now)
    : null;

  const timeline = selected
    ? buildTimelineEntries({
        alerts: observations.alerts,
        primary: windows.primary,
        weekly: windows.weekly,
        checkedAtMs,
        weeklyAlertsEnabled: observations.settings.weekly,
        sessionAlertsEnabled: observations.settings.session,
        now: view.now,
      })
    : [];

  const nextResetWindow = (() => {
    const candidates = [windows.primary, windows.weekly, ...windows.extra].filter(
      (candidate): candidate is ServerProviderUsageWindow =>
        candidate !== null && parseEpochMs(candidate.resetsAt) !== null,
    );
    candidates.sort((left, right) => {
      const leftMs = parseEpochMs(left.resetsAt) ?? Number.POSITIVE_INFINITY;
      const rightMs = parseEpochMs(right.resetsAt) ?? Number.POSITIVE_INFINITY;
      const leftFuture = leftMs > view.now ? 0 : 1;
      const rightFuture = rightMs > view.now ? 0 : 1;
      return leftFuture - rightFuture || leftMs - rightMs;
    });
    return candidates[0] ?? null;
  })();

  const chartSubtitle = (() => {
    if (!activeWindow || !chart) return null;
    if (
      chart.windowStartMs !== null &&
      chart.resetsAtMs !== null &&
      chart.resetsAtMs > chart.windowStartMs
    ) {
      const spanMs = chart.resetsAtMs - chart.windowStartMs;
      if (spanMs > DAY_MS) {
        return gt`${{
          start: formatDayAwareTimestamp(
            new Date(chart.windowStartMs).toISOString(),
            timestampFormat,
            view.now,
            undefined,
            m,
          ),
        }} to ${{
          end: formatUpcomingTimestamp(
            new Date(chart.resetsAtMs).toISOString(),
            timestampFormat,
            view.now,
            undefined,
            m,
          ),
        }}`;
      }
      return gt`${{ start: formatClockMs(chart.windowStartMs, timestampFormat) }} to ${{ end: formatClockMs(chart.resetsAtMs, timestampFormat) }}`;
    }
    if (chart.hasUnknownDuration && chart.resetsAtMs !== null) {
      const resetWhen = formatUpcomingTimestamp(
        new Date(chart.resetsAtMs).toISOString(),
        timestampFormat,
        view.now,
        undefined,
        m,
      );
      return gt`Duration not reported · resets ${{ time: resetWhen }}`;
    }
    if (chart.resetsAtMs === null) {
      return gt`Reset time not reported`;
    }
    return null;
  })();

  const main = !selected ? (
    <section data-uc-allow="empty-main">
      <h2>{gt`No accounts connected`}</h2>
      <p>
        {gt`Connect a provider account to inspect its plan windows, measured history, and reset times.`}
      </p>
      <button
        type="button"
        data-uc-style="primary"
        disabled={!view.canAdd}
        onClick={() => view.onSettings("add")}
      >
        {gt`Add account`}
      </button>
    </section>
  ) : (
    <div data-uc-allow="main">
      <div data-uc-allow="primary-col">
        <section
          data-uc-allow="chart-panel"
          data-expanded={windows.weekly === null && windows.extra.length === 0 ? "true" : undefined}
        >
          <div data-uc-allow="panel-head">
            <h2>{activeWindow ? activeWindow.label : gt`Plan limits`}</h2>
            {chartSubtitle ? <span data-uc-allow="panel-sub">{chartSubtitle}</span> : null}
            {windows.extra.length > 0 && windows.all.length > 1 ? (
              <div data-uc-allow="window-tabs" role="group" aria-label={gt`Limit windows`}>
                {windows.all.map((candidate) => (
                  <button
                    key={candidate.id}
                    type="button"
                    data-uc-allow="window-tab"
                    aria-pressed={activeWindow?.id === candidate.id}
                    onClick={() => selectWindow(candidate.id)}
                  >
                    {candidate.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {activeWindow && chart ? (
            <LimitsChart
              window={activeWindow}
              chart={chart}
              timestampFormat={timestampFormat}
              now={view.now}
            />
          ) : (
            <div data-uc-allow="chart-inline-empty">
              {selected.entry.snapshot.usageLimits?.unavailable?.message ??
                (selected.billing === "metered"
                  ? gt`Billed per request. This account reports no plan window.`
                  : gt`No usage windows reported for this account.`)}
            </div>
          )}
        </section>

        {windows.weekly && weeklyBreakdown ? (
          <section data-uc-allow="week-panel">
            <div data-uc-allow="week-head">
              <h2>{gt`Weekly allowance`}</h2>
              <span data-uc-allow="panel-sub">
                {weeklyBreakdown.mode === "daily"
                  ? gt`Measured each day`
                  : gt`Total used this window`}
              </span>
              <span data-uc-allow="week-reset">
                <RotateCcwIcon size={13} aria-hidden />
                <span>
                  {windows.weekly.resetsAt
                    ? (() => {
                        const when = formatUpcomingTimestamp(
                          windows.weekly.resetsAt,
                          timestampFormat,
                          view.now,
                          undefined,
                          m,
                        );
                        const countdown = formatResetsIn(windows.weekly, view.now, m, "in");
                        return countdown
                          ? gt`Resets ${{ time: when }} · ${{ countdown }}`
                          : gt`Resets ${{ time: when }}`;
                      })()
                    : gt`Reset time not reported`}
                </span>
              </span>
            </div>

            <div data-uc-allow="week-bar" aria-hidden="true">
              {weeklyBreakdown.mode === "daily" ? (
                weeklyBreakdown.segments.map((segment, index) => (
                  <span
                    key={segment.dayKey ?? "earlier"}
                    data-uc-allow="week-seg"
                    data-kind={segment.kind}
                    data-alt={index % 2 === 0 ? "true" : undefined}
                    data-today={segment.isToday ? "true" : undefined}
                    style={{ width: `${segment.percent}%` }}
                  >
                    {segment.percent >= 7 ? (
                      <>
                        <b>
                          {segment.kind === "earlier"
                            ? gt`Earlier`
                            : segment.atMs !== null
                              ? formatWeekdayShort(segment.atMs)
                              : ""}
                        </b>
                        <em>{Math.round(segment.percent)}%</em>
                      </>
                    ) : null}
                  </span>
                ))
              ) : weeklyBreakdown.usedPercent > 0 ? (
                <span
                  data-uc-allow="week-seg"
                  data-today="true"
                  style={{ width: `${weeklyBreakdown.usedPercent}%` }}
                >
                  {weeklyBreakdown.usedPercent >= 12 ? (
                    <b>{gt`${{ pct: Math.round(weeklyBreakdown.usedPercent) }}% used`}</b>
                  ) : null}
                </span>
              ) : null}
              {weeklyBreakdown.remainingPercent > 0 ? (
                <span
                  data-uc-allow="week-left"
                  style={{ width: `${weeklyBreakdown.remainingPercent}%` }}
                >
                  {weeklyBreakdown.remainingPercent >= 14 ? (
                    <b>{gt`${{ pct: weeklyBreakdown.remainingPercent }}% left`}</b>
                  ) : null}
                </span>
              ) : null}
            </div>

            <div data-uc-allow="week-scale" aria-hidden="true">
              <span>0</span>
              <span
                data-used="true"
                style={{
                  left: `${Math.max(10, Math.min(88, weeklyBreakdown.usedPercent))}%`,
                }}
              >
                {gt`${{ pct: Math.round(weeklyBreakdown.usedPercent) }}% used`}
              </span>
              <span>100%</span>
            </div>

            <p data-uc-allow="sr-only">
              {weeklyBreakdown.mode === "daily"
                ? gt`Weekly allowance: ${{ used: Math.round(weeklyBreakdown.usedPercent) }}% used, ${{ left: weeklyBreakdown.remainingPercent }}% left across ${{ count: weeklyBreakdown.segments.length }} recorded segments.`
                : gt`Weekly allowance: ${{ used: Math.round(weeklyBreakdown.usedPercent) }}% used, ${{ left: weeklyBreakdown.remainingPercent }}% left.`}
            </p>
          </section>
        ) : (
          <section data-uc-allow="week-panel">
            <div data-uc-allow="week-head">
              <h2>{gt`Weekly allowance`}</h2>
              <span data-uc-allow="panel-sub">{gt`Not reported`}</span>
            </div>
            <p data-uc-allow="week-empty">
              {gt`This account did not report a weekly allowance window.`}
            </p>
          </section>
        )}
      </div>

      <aside data-uc-allow="side">
        <div data-uc-allow="account-head">
          <AccountStamp entry={selected.entry} width={37} />
          <div data-uc-allow="account-meta">
            <b>{selected.entry.displayName}</b>
            <span>{accountSubtitle(selected, gt)}</span>
          </div>
          {view.accounts.length > 2 ? (
            <select
              data-uc-allow="account-select"
              aria-label={gt`Inspect account`}
              value={selected.entry.instanceId}
              onChange={(event) => view.onSelectAccount(event.target.value as ProviderInstanceId)}
            >
              {view.accounts.map((account) => (
                <option key={account.entry.instanceId} value={account.entry.instanceId}>
                  {account.entry.displayName}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        {windows.primary || windows.weekly ? (
          <div data-uc-allow="readouts" data-cols={windows.primary && windows.weekly ? "2" : "1"}>
            {windows.primary ? (
              <div data-uc-allow="readout">
                <span data-uc-allow="readout-eye">{windows.primary.label}</span>
                <span data-uc-allow="big">
                  {Math.round(clampPercent(windows.primary.usedPercent))}
                  <small>%</small>
                </span>
                <span data-uc-allow="cap">
                  {gt`used`} · <b>{gt`${{ pct: remainingPercent(windows.primary) }}% left`}</b>
                </span>
                <span data-uc-allow="cap">
                  {formatResetSummary(windows.primary, timestampFormat, view.now, m, gt)}
                </span>
              </div>
            ) : null}
            {windows.weekly ? (
              <div data-uc-allow="readout">
                <span data-uc-allow="readout-eye">{windows.weekly.label}</span>
                <span data-uc-allow="big" data-tone="peri">
                  {Math.round(clampPercent(windows.weekly.usedPercent))}
                  <small>%</small>
                </span>
                <span data-uc-allow="cap">
                  {gt`used`} · <b>{gt`${{ pct: remainingPercent(windows.weekly) }}% left`}</b>
                </span>
                <span data-uc-allow="cap">
                  {formatResetSummary(windows.weekly, timestampFormat, view.now, m, gt)}
                </span>
              </div>
            ) : null}
            {windows.extra.length > 0 ? (
              <div data-uc-allow="extra-windows">
                {windows.extra.map((extra) => (
                  <button
                    key={extra.id}
                    type="button"
                    data-uc-allow="extra-row"
                    aria-pressed={activeWindow?.id === extra.id}
                    onClick={() => selectWindow(extra.id)}
                  >
                    <span>{extra.label}</span>
                    <b>{gt`${{ pct: Math.round(clampPercent(extra.usedPercent)) }}% used`}</b>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : windows.extra.length > 0 ? (
          <div data-uc-allow="readouts" data-cols="1">
            {activeWindow ? (
              <div data-uc-allow="readout">
                <span data-uc-allow="readout-eye">{activeWindow.label}</span>
                <span data-uc-allow="big">
                  {Math.round(clampPercent(activeWindow.usedPercent))}
                  <small>%</small>
                </span>
                <span data-uc-allow="cap">
                  {gt`used`} · <b>{gt`${{ pct: remainingPercent(activeWindow) }}% left`}</b>
                </span>
                <span data-uc-allow="cap">
                  {formatResetSummary(activeWindow, timestampFormat, view.now, m, gt)}
                </span>
              </div>
            ) : null}
            {windows.extra.length > 1 ? (
              <div data-uc-allow="extra-windows">
                {windows.extra.map((extra) => (
                  <button
                    key={extra.id}
                    type="button"
                    data-uc-allow="extra-row"
                    aria-pressed={activeWindow?.id === extra.id}
                    onClick={() => selectWindow(extra.id)}
                  >
                    <span>{extra.label}</span>
                    <b>{gt`${{ pct: Math.round(clampPercent(extra.usedPercent)) }}% used`}</b>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div data-uc-allow="readouts" data-cols="1">
            <div data-uc-allow="readout">
              <span data-uc-allow="readout-eye">
                {selected.billing === "metered" ? gt`Spend today` : gt`Plan limits`}
              </span>
              <span data-uc-allow="big" data-tone={selected.costUsd !== null ? "gold" : "dim"}>
                {selected.costUsd !== null ? formatUsd(selected.costUsd) : gt`Not reported`}
              </span>
              <span data-uc-allow="cap">
                {selected.billing === "metered"
                  ? gt`Billed per request · no plan window`
                  : gt`No limit windows reported yet`}
              </span>
            </div>
          </div>
        )}

        {comparison ? (
          <button
            type="button"
            data-uc-allow="alt-card"
            onClick={() => view.onSelectAccount(comparison.entry.instanceId)}
          >
            <span data-uc-allow="alt-head">
              <AccountStamp entry={comparison.entry} width={32} />
              <span data-uc-allow="alt-meta">
                <b>{comparison.entry.displayName}</b>
                <span>{accountSubtitle(comparison, gt)}</span>
              </span>
              <span
                data-uc-allow="pill"
                data-tone={
                  comparison.usedPercent === null
                    ? "dim"
                    : comparison.usedPercent >= 100
                      ? "coral"
                      : undefined
                }
              >
                {comparison.usedPercent === null
                  ? gt`Connected`
                  : comparison.usedPercent >= 100
                    ? gt`Limit reached`
                    : gt`Available now`}
              </span>
            </span>
            <span data-uc-allow="alt-track" aria-hidden="true">
              {comparison.usedPercent !== null ? (
                <i
                  data-tone={comparison.usedPercent >= 90 ? "coral" : undefined}
                  style={{ width: `${clampPercent(comparison.usedPercent)}%` }}
                />
              ) : null}
            </span>
            <span data-uc-allow="alt-foot">
              <span>
                {comparison.usedPercent !== null ? (
                  <>
                    <b>{Math.round(clampPercent(comparison.usedPercent))}%</b> {gt`used`}
                  </>
                ) : (
                  gt`Usage not reported`
                )}
              </span>
              <span>
                {comparison.usedPercent !== null ? (
                  <>
                    <b>
                      {gt`${{ pct: Math.round(100 - clampPercent(comparison.usedPercent)) }}% left`}
                    </b>
                    {comparison.primary?.resetsAt
                      ? ` · ${gt`resets ${{
                          time: formatUpcomingTimestamp(
                            comparison.primary.resetsAt,
                            timestampFormat,
                            view.now,
                            undefined,
                            m,
                          ),
                        }}`}`
                      : ""}
                  </>
                ) : comparison.primary?.resetsAt ? (
                  formatResetSummary(comparison.primary, timestampFormat, view.now, m, gt)
                ) : null}
              </span>
            </span>
          </button>
        ) : null}

        <span data-uc-allow="provenance">
          <RefreshCwIcon size={12} aria-hidden />
          <span>
            {gt`Usage reported by ${{ provider: PROVIDER_DISPLAY_NAMES[selected.entry.driverKind] ?? selected.entry.displayName }}`}
            {selected.stale ? ` · ${gt`stale`}` : ""}
          </span>
        </span>
      </aside>
    </div>
  );

  const detail = (
    <div data-uc-allow="detail">
      {!selected ? (
        <p data-uc-allow="cap">{gt`Connect an account to see alerts and resets.`}</p>
      ) : timeline.length > 0 ? (
        <ol data-uc-allow="log">
          {timeline.map((entry) => {
            const timeLabel = formatClockMs(entry.atMs, timestampFormat);
            return (
              <li key={entry.id} data-uc-allow="log-item" data-tone={entry.tone}>
                <time dateTime={new Date(entry.atMs).toISOString()}>{timeLabel}</time>
                <span>
                  {entry.kind === "alert" ? (
                    entry.label
                  ) : entry.kind === "status" ? (
                    <>
                      {gt`${{ label: entry.label }} at ${{ pct: entry.usedPercent ?? 0 }}%`}
                      {" · "}
                      {entry.alertsEnabled ? gt`alerts on` : gt`alerts off`}
                    </>
                  ) : (
                    <>
                      {gt`${{ label: entry.label }} resets`}
                      {entry.atMs > view.now ? (
                        <>
                          {" · "}
                          <b>{gt`in ${{ duration: formatDuration(entry.atMs - view.now, m) }}`}</b>
                        </>
                      ) : (
                        <>
                          {" · "}
                          <b>{gt`due now`}</b>
                        </>
                      )}
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        <p data-uc-allow="cap">{gt`No alerts or scheduled resets reported yet.`}</p>
      )}

      {comparison ? (
        <button
          type="button"
          data-uc-allow="dock-alt"
          onClick={() => view.onSelectAccount(comparison.entry.instanceId)}
        >
          <ProviderMark entry={comparison.entry} size={15} />
          <div>
            <b>{comparison.entry.displayName}</b>
            <span>
              {[
                accountSubtitle(comparison, gt),
                comparison.usedPercent !== null
                  ? gt`${{ pct: Math.round(100 - clampPercent(comparison.usedPercent)) }}% left`
                  : gt`Usage not reported`,
                comparison.primary?.resetsAt
                  ? gt`resets ${{
                      time: formatUpcomingTimestamp(
                        comparison.primary.resetsAt,
                        timestampFormat,
                        view.now,
                        undefined,
                        m,
                      ),
                    }}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        </button>
      ) : null}

      <p data-uc-allow="dock-fine">
        <InfoIcon size={12} aria-hidden />
        <span>
          {gt`See this chat’s tokens under`}{" "}
          <button
            type="button"
            data-uc-allow="dock-context-btn"
            onClick={() => view.onTab("context")}
          >
            {gt`Context & cost`}
          </button>
          .
        </span>
      </p>
    </div>
  );

  const resetSwitchSub = (() => {
    if (!selected) return gt`Select an account`;
    if (!nextResetWindow?.resetsAt) return gt`No reset scheduled`;
    const time = formatUpcomingTimestamp(
      nextResetWindow.resetsAt,
      timestampFormat,
      view.now,
      undefined,
      m,
    );
    return `${time}, ${selected.entry.displayName}`;
  })();

  const weeklySwitchSub = (() => {
    if (!windows.weekly) {
      return observations.settings.weekly ? gt`On · no weekly window` : gt`Off · no weekly window`;
    }
    const pct = Math.round(clampPercent(windows.weekly.usedPercent));
    return observations.settings.weekly ? gt`On · now ${{ pct }}%` : gt`Off · now ${{ pct }}%`;
  })();

  const actions = (
    <div data-uc-allow="actions">
      <label
        htmlFor={switchSessionId}
        data-uc-allow="switch-row"
        data-disabled={!selected ? "true" : undefined}
      >
        <input
          id={switchSessionId}
          type="checkbox"
          role="switch"
          data-uc-allow="switch-input"
          checked={observations.settings.session}
          disabled={!selected}
          onChange={() => observations.toggle("session")}
        />
        <span data-uc-allow="switch-copy">
          <b>{gt`Alert at 95%`}</b>
          <span>{windows.primary?.label ?? gt`Session window`}</span>
        </span>
      </label>

      <label
        htmlFor={switchResetId}
        data-uc-allow="switch-row"
        data-disabled={!selected ? "true" : undefined}
      >
        <input
          id={switchResetId}
          type="checkbox"
          role="switch"
          data-uc-allow="switch-input"
          checked={observations.settings.reset}
          disabled={!selected}
          onChange={() => observations.toggle("reset")}
        />
        <span data-uc-allow="switch-copy">
          <b>{gt`When it resets`}</b>
          <span>{resetSwitchSub}</span>
        </span>
      </label>

      <label
        htmlFor={switchWeeklyId}
        data-uc-allow="switch-row"
        data-disabled={!selected ? "true" : undefined}
      >
        <input
          id={switchWeeklyId}
          type="checkbox"
          role="switch"
          data-uc-allow="switch-input"
          checked={observations.settings.weekly}
          disabled={!selected}
          onChange={() => observations.toggle("weekly")}
        />
        <span data-uc-allow="switch-copy">
          <b>{gt`Weekly at 80%`}</b>
          <span>{weeklySwitchSub}</span>
        </span>
      </label>

      <div data-uc-allow="action-pair">
        <button
          type="button"
          data-uc-style="secondary"
          disabled={view.refreshing}
          onClick={view.onRefresh}
        >
          <RefreshCwIcon size={14} aria-hidden />
          <span>{view.refreshing ? gt`Refreshing…` : gt`Refresh usage`}</span>
        </button>
        <button type="button" data-uc-style="link" onClick={() => view.onSettings("limits")}>
          <BellIcon size={14} aria-hidden />
          <span>{gt`Limit settings`}</span>
        </button>
      </div>
    </div>
  );

  return (
    <UsageStageBody
      main={main}
      detail={detail}
      actions={actions}
      detailTitle={gt`Alerts and resets`}
      detailEnd={updatedText ? gt`Updated ${{ time: updatedText }}` : undefined}
      actionTitle={gt`Alert settings`}
      actionEnd={updatedText ?? undefined}
    />
  );
}
