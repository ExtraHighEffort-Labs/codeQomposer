import type { ServerProviderUsageWindow } from "@t3tools/contracts";

import type { ConsoleAccount } from "./consoleView";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const RESET_MATCH_TOLERANCE_MS = 10 * MINUTE_MS;
const ALERT_MATCH_TOLERANCE_MS = 2 * MINUTE_MS;

export const CHART_VIEWBOX_WIDTH = 790;
export const CHART_VIEWBOX_HEIGHT = 260;
export const CHART_LEFT = 52;
export const CHART_RIGHT = 703;
export const CHART_TOP = 38;
export const CHART_BOTTOM = 224;
const CHART_PLOT_HEIGHT = CHART_BOTTOM - CHART_TOP;
const CHART_PLOT_WIDTH = CHART_RIGHT - CHART_LEFT;

export interface UsageObservationSample {
  readonly at: number;
  readonly windowId: string;
  readonly resetsAt: string | null;
  readonly usedPercent: number;
}

export interface UsageObservationAlert {
  readonly at: number;
  readonly label: string;
}

export interface ChartPoint {
  readonly at: number;
  readonly usedPercent: number;
  readonly x: number;
  readonly y: number;
  readonly syntheticFromSnapshot: boolean;
}

export interface ChartAxisTick {
  readonly at: number;
  readonly x: number;
  readonly major: boolean;
}

export interface ChartAlertMarker {
  readonly at: number;
  readonly usedPercent: number;
  readonly x: number;
  readonly y: number;
  readonly label: string;
  readonly align: "start" | "end";
}

export interface ChartModel {
  readonly historyState: "empty" | "single" | "series";
  readonly domainStartMs: number | null;
  readonly domainEndMs: number | null;
  readonly windowStartMs: number | null;
  readonly resetsAtMs: number | null;
  readonly hasResetLine: boolean;
  readonly resetOverdue: boolean;
  readonly resetX: number | null;
  readonly markerAtMs: number | null;
  readonly markerX: number | null;
  readonly markerUsedPercent: number | null;
  readonly hatchWidth: number;
  readonly linePath: string | null;
  readonly areaPath: string | null;
  readonly points: readonly ChartPoint[];
  readonly currentPoint: ChartPoint | null;
  readonly alertMarkers: readonly ChartAlertMarker[];
  readonly majorTicks: readonly ChartAxisTick[];
  readonly minorTicks: readonly ChartAxisTick[];
  readonly countdownMs: number | null;
  readonly hasUnknownDuration: boolean;
}

export interface WeeklyDailySegment {
  readonly kind: "earlier" | "day";
  readonly dayKey: string | null;
  readonly atMs: number | null;
  readonly percent: number;
  readonly isToday: boolean;
}

export interface WeeklyBreakdown {
  readonly mode: "daily" | "total";
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly segments: readonly WeeklyDailySegment[];
}

export interface AccountWindowsPartition {
  readonly primary: ServerProviderUsageWindow | null;
  readonly weekly: ServerProviderUsageWindow | null;
  readonly extra: readonly ServerProviderUsageWindow[];
  readonly all: readonly ServerProviderUsageWindow[];
}

export interface TimelineEntry {
  readonly id: string;
  readonly atMs: number;
  readonly tone: "warn" | "info" | "next";
  readonly kind: "alert" | "status" | "reset";
  readonly label: string;
  readonly usedPercent?: number;
  readonly alertsEnabled?: boolean;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export function parseEpochMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function resolveWindowStartMs(window: ServerProviderUsageWindow): number | null {
  const resetsAtMs = parseEpochMs(window.resetsAt);
  const durationMins = window.windowDurationMins;
  if (
    resetsAtMs === null ||
    durationMins === undefined ||
    !Number.isFinite(durationMins) ||
    durationMins <= 0
  ) {
    return null;
  }
  return resetsAtMs - durationMins * MINUTE_MS;
}

function defaultLocalDayKey(ms: number): string {
  const date = new Date(ms);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function filterWindowSamples(
  window: ServerProviderUsageWindow,
  samples: readonly UsageObservationSample[],
): readonly UsageObservationSample[] {
  const targetResetMs = parseEpochMs(window.resetsAt);
  const windowStartMs = resolveWindowStartMs(window);
  const byTimestamp = new Map<number, UsageObservationSample>();

  for (const sample of samples) {
    if (sample.windowId !== window.id) continue;
    if (!Number.isFinite(sample.at) || !Number.isFinite(sample.usedPercent)) continue;

    const sampleResetMs = parseEpochMs(sample.resetsAt);
    // Keep only observations belonging to the active reset cycle when reset timestamps are known.
    if (targetResetMs !== null && sampleResetMs !== null) {
      if (Math.abs(sampleResetMs - targetResetMs) > RESET_MATCH_TOLERANCE_MS) continue;
    } else if (windowStartMs !== null && sample.at < windowStartMs - RESET_MATCH_TOLERANCE_MS) {
      continue;
    } else if (targetResetMs !== null && sample.at > targetResetMs + RESET_MATCH_TOLERANCE_MS) {
      continue;
    }

    byTimestamp.set(sample.at, {
      ...sample,
      usedPercent: clampPercent(sample.usedPercent),
    });
  }

  return [...byTimestamp.values()].sort((left, right) => left.at - right.at);
}

export function chartY(usedPercent: number): number {
  return CHART_BOTTOM - (clampPercent(usedPercent) / 100) * CHART_PLOT_HEIGHT;
}

function chartX(at: number, domainStartMs: number, domainEndMs: number): number {
  const span = domainEndMs - domainStartMs;
  if (!Number.isFinite(span) || span <= 0) {
    return CHART_LEFT + CHART_PLOT_WIDTH / 2;
  }
  const ratio = (at - domainStartMs) / span;
  return CHART_LEFT + Math.max(0, Math.min(1, ratio)) * CHART_PLOT_WIDTH;
}

function buildAxisTicks(
  domainStartMs: number,
  domainEndMs: number,
): {
  readonly majorTicks: readonly ChartAxisTick[];
  readonly minorTicks: readonly ChartAxisTick[];
} {
  const span = domainEndMs - domainStartMs;
  if (!Number.isFinite(span) || span <= 0) {
    return { majorTicks: [], minorTicks: [] };
  }

  const majorStep =
    span <= 2 * 60 * MINUTE_MS
      ? 30 * MINUTE_MS
      : span <= 8 * 60 * MINUTE_MS
        ? 60 * MINUTE_MS
        : span <= 24 * 60 * MINUTE_MS
          ? 4 * 60 * MINUTE_MS
          : span <= 3 * DAY_MS
            ? 12 * 60 * MINUTE_MS
            : DAY_MS;

  const majorTicks: ChartAxisTick[] = [];
  const count = Math.floor(span / majorStep);
  if (count >= 1 && count <= 8 && Math.abs(count * majorStep - span) < MINUTE_MS) {
    for (let index = 0; index <= count; index += 1) {
      const at = domainStartMs + index * majorStep;
      majorTicks.push({ at, x: chartX(at, domainStartMs, domainEndMs), major: true });
    }
  } else {
    const divisions =
      span <= 2 * MINUTE_MS ? 1 : Math.min(5, Math.max(2, Math.round(span / majorStep)));
    for (let index = 0; index <= divisions; index += 1) {
      const at = domainStartMs + (span * index) / divisions;
      majorTicks.push({ at, x: chartX(at, domainStartMs, domainEndMs), major: true });
    }
  }

  const minorTicks: ChartAxisTick[] = [];
  const minorCount = 60;
  for (let index = 1; index < minorCount; index += 1) {
    const at = domainStartMs + (span * index) / minorCount;
    const x = chartX(at, domainStartMs, domainEndMs);
    const overlapsMajor = majorTicks.some((tick) => Math.abs(tick.x - x) < 4);
    if (!overlapsMajor) {
      minorTicks.push({ at, x, major: index % 3 === 0 });
    }
  }

  return { majorTicks, minorTicks };
}

function attachAlertMarkers(
  alerts: readonly UsageObservationAlert[],
  points: readonly ChartPoint[],
): readonly ChartAlertMarker[] {
  if (points.length === 0 || alerts.length === 0) return [];
  const byPointAt = new Map<number, ChartAlertMarker>();
  for (const alert of alerts) {
    if (!Number.isFinite(alert.at)) continue;
    let best: ChartPoint | null = null;
    let bestDiff = ALERT_MATCH_TOLERANCE_MS + 1;
    for (const point of points) {
      if (point.syntheticFromSnapshot) continue;
      const diff = Math.abs(point.at - alert.at);
      if (diff <= ALERT_MATCH_TOLERANCE_MS && diff < bestDiff) {
        best = point;
        bestDiff = diff;
      }
    }
    if (!best) continue;
    // One diamond per measured timestamp keeps overlapping alert labels legible in the chart.
    byPointAt.set(best.at, {
      at: best.at,
      usedPercent: best.usedPercent,
      x: best.x,
      y: best.y,
      label: alert.label,
      align: best.x < CHART_LEFT + 115 ? "start" : "end",
    });
  }
  return [...byPointAt.values()].sort((left, right) => left.at - right.at);
}

export function computeChartModel(input: {
  readonly window: ServerProviderUsageWindow;
  readonly samples: readonly UsageObservationSample[];
  readonly alerts: readonly UsageObservationAlert[];
  readonly now: number;
  readonly checkedAtMs: number | null;
}): ChartModel {
  const { window, samples, alerts, now, checkedAtMs } = input;
  const filtered = filterWindowSamples(window, samples);
  const resetsAtMs = parseEpochMs(window.resetsAt);
  const windowStartMs = resolveWindowStartMs(window);
  const hasUnknownDuration = windowStartMs === null;

  const firstSampleAt = filtered[0]?.at ?? null;
  const lastSampleAt = filtered[filtered.length - 1]?.at ?? null;
  const snapshotPointAt =
    filtered.length === 0 && checkedAtMs !== null && Number.isFinite(checkedAtMs)
      ? checkedAtMs
      : null;
  const latestMeasuredAt = lastSampleAt ?? snapshotPointAt;

  let domainStartMs: number | null = null;
  let domainEndMs: number | null = null;

  if (windowStartMs !== null && resetsAtMs !== null && resetsAtMs > windowStartMs) {
    domainStartMs = firstSampleAt !== null ? Math.min(windowStartMs, firstSampleAt) : windowStartMs;
    domainEndMs = latestMeasuredAt !== null ? Math.max(resetsAtMs, latestMeasuredAt) : resetsAtMs;
  } else if (resetsAtMs !== null) {
    const earliest = firstSampleAt ?? snapshotPointAt ?? (Number.isFinite(now) ? now : null);
    if (earliest !== null && earliest < resetsAtMs) {
      domainStartMs = earliest;
      domainEndMs = resetsAtMs;
    } else if (firstSampleAt !== null && lastSampleAt !== null && lastSampleAt > firstSampleAt) {
      domainStartMs = firstSampleAt;
      domainEndMs = Math.max(lastSampleAt, resetsAtMs);
    } else {
      domainStartMs = resetsAtMs;
      domainEndMs = resetsAtMs;
    }
  } else if (firstSampleAt !== null && lastSampleAt !== null && lastSampleAt > firstSampleAt) {
    domainStartMs = firstSampleAt;
    domainEndMs = lastSampleAt;
  } else if (latestMeasuredAt !== null) {
    domainStartMs = latestMeasuredAt;
    domainEndMs = latestMeasuredAt;
  }

  const hasSpan = domainStartMs !== null && domainEndMs !== null && domainEndMs > domainStartMs;
  const toX = (at: number) =>
    hasSpan && domainStartMs !== null && domainEndMs !== null
      ? chartX(at, domainStartMs, domainEndMs)
      : CHART_LEFT + CHART_PLOT_WIDTH / 2;

  const points: ChartPoint[] = filtered.map((sample) => ({
    at: sample.at,
    usedPercent: sample.usedPercent,
    x: toX(sample.at),
    y: chartY(sample.usedPercent),
    syntheticFromSnapshot: false,
  }));

  const currentPoint: ChartPoint | null =
    points.length > 0
      ? points[points.length - 1]!
      : snapshotPointAt !== null
        ? {
            at: snapshotPointAt,
            usedPercent: clampPercent(window.usedPercent),
            x: toX(snapshotPointAt),
            y: chartY(window.usedPercent),
            syntheticFromSnapshot: true,
          }
        : null;

  const hasSeries = points.length >= 2 && hasSpan;
  const historyState: ChartModel["historyState"] =
    points.length >= 2 ? "series" : points.length === 1 ? "single" : "empty";

  const linePath = hasSeries
    ? points
        .map(
          (point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`,
        )
        .join("")
    : null;
  const areaPath =
    linePath !== null && points.length >= 2
      ? `${linePath}L${points[points.length - 1]!.x.toFixed(1)} ${CHART_BOTTOM.toFixed(1)}L${points[0]!.x.toFixed(1)} ${CHART_BOTTOM.toFixed(1)}Z`
      : null;

  const hasResetLine = resetsAtMs !== null && domainStartMs !== null && domainEndMs !== null;
  const resetX =
    hasResetLine && resetsAtMs !== null ? (hasSpan ? toX(resetsAtMs) : CHART_RIGHT) : null;
  const resetOverdue = resetsAtMs !== null && Number.isFinite(now) && resetsAtMs <= now;
  const markerAtMs = currentPoint?.at ?? null;
  const markerX = currentPoint?.x ?? null;
  const markerUsedPercent = currentPoint?.usedPercent ?? null;
  const hatchWidth =
    resetX !== null && markerX !== null && !resetOverdue && resetX > markerX ? resetX - markerX : 0;
  const countdownMs =
    resetsAtMs !== null && Number.isFinite(now) && resetsAtMs > now ? resetsAtMs - now : null;

  const { majorTicks, minorTicks } =
    hasSpan && domainStartMs !== null && domainEndMs !== null
      ? buildAxisTicks(domainStartMs, domainEndMs)
      : { majorTicks: [], minorTicks: [] };

  return {
    historyState,
    domainStartMs,
    domainEndMs,
    windowStartMs,
    resetsAtMs,
    hasResetLine,
    resetOverdue,
    resetX,
    markerAtMs,
    markerX,
    markerUsedPercent,
    hatchWidth,
    linePath,
    areaPath,
    points,
    currentPoint,
    alertMarkers: attachAlertMarkers(alerts, points),
    majorTicks,
    minorTicks,
    countdownMs,
    hasUnknownDuration,
  };
}

export function computeWeeklyBreakdown(
  weekly: ServerProviderUsageWindow,
  samples: readonly UsageObservationSample[],
  now: number,
  dayKeyFn: (ms: number) => string = defaultLocalDayKey,
): WeeklyBreakdown {
  const usedPercent = clampPercent(weekly.usedPercent);
  const remainingPercent = Math.round(100 - usedPercent);
  const filtered = filterWindowSamples(weekly, samples);

  if (filtered.length < 2) {
    return {
      mode: "total",
      usedPercent,
      remainingPercent,
      segments: [],
    };
  }

  const endByDay = new Map<string, { readonly atMs: number; readonly used: number }>();
  for (const sample of filtered) {
    const key = dayKeyFn(sample.at);
    endByDay.set(key, { atMs: sample.at, used: sample.usedPercent });
  }

  if (endByDay.size < 2) {
    return {
      mode: "total",
      usedPercent,
      remainingPercent,
      segments: [],
    };
  }

  const todayKey = dayKeyFn(now);
  const orderedDays = [...endByDay.entries()];
  const firstSample = filtered[0]!;
  const segments: WeeklyDailySegment[] = [];

  let prevUsed = 0;
  // Unattributed spend before the earliest observation stays separate instead of inflating day one.
  if (firstSample.usedPercent > 0.05) {
    segments.push({
      kind: "earlier",
      dayKey: null,
      atMs: null,
      percent: Math.round(firstSample.usedPercent * 10) / 10,
      isToday: false,
    });
    prevUsed = firstSample.usedPercent;
  }

  for (const [dayKey, entry] of orderedDays) {
    const delta = entry.used - prevUsed;
    if (delta < -0.05) {
      return {
        mode: "total",
        usedPercent,
        remainingPercent,
        segments: [],
      };
    }
    if (delta >= 0.5) {
      segments.push({
        kind: "day",
        dayKey,
        atMs: entry.atMs,
        percent: Math.round(delta * 10) / 10,
        isToday: dayKey === todayKey,
      });
    }
    prevUsed = Math.max(prevUsed, entry.used);
  }

  const positiveDays = segments.filter((segment) => segment.kind === "day");
  if (positiveDays.length === 0) {
    return {
      mode: "total",
      usedPercent,
      remainingPercent,
      segments: [],
    };
  }

  // Keep segments consistent with the live used percent if the current reading moved ahead of observations.
  const summed = segments.reduce((total, segment) => total + segment.percent, 0);
  if (summed > usedPercent + 0.5 || usedPercent - summed >= 1) {
    return {
      mode: "total",
      usedPercent,
      remainingPercent,
      segments: [],
    };
  }

  return {
    mode: "daily",
    usedPercent,
    remainingPercent,
    segments,
  };
}

export function partitionAccountWindows(account: ConsoleAccount | null): AccountWindowsPartition {
  if (!account) {
    return { primary: null, weekly: null, extra: [], all: [] };
  }
  const primary = account.primary;
  const weekly = account.weekly && account.weekly.id !== primary?.id ? account.weekly : null;
  const extra = account.windows.filter(
    (window) => window.id !== primary?.id && window.id !== weekly?.id,
  );
  return { primary, weekly, extra, all: account.windows };
}

export function pickComparisonAccount(
  accounts: readonly ConsoleAccount[],
  selectedId: string | null,
): ConsoleAccount | null {
  const others = accounts.filter((account) => account.entry.instanceId !== selectedId);
  if (others.length === 0) return null;

  const selected = accounts.find((account) => account.entry.instanceId === selectedId) ?? null;

  const rank = (account: ConsoleAccount): readonly [number, number, number] => {
    const sameDriver =
      selected !== null && account.entry.driverKind === selected.entry.driverKind ? 0 : 1;
    const used = account.usedPercent;
    if (used !== null && used < 100) {
      return [
        sameDriver,
        used,
        parseEpochMs(account.primary?.resetsAt) ?? Number.POSITIVE_INFINITY,
      ];
    }
    if (used === null) {
      return [2 + sameDriver, 0, Number.POSITIVE_INFINITY];
    }
    return [
      4 + sameDriver,
      used,
      parseEpochMs(account.primary?.resetsAt) ?? Number.POSITIVE_INFINITY,
    ];
  };

  return (
    [...others].sort((left, right) => {
      const a = rank(left);
      const b = rank(right);
      return (
        a[0] - b[0] ||
        a[1] - b[1] ||
        a[2] - b[2] ||
        left.entry.displayName.localeCompare(right.entry.displayName)
      );
    })[0] ?? null
  );
}

export function buildTimelineEntries(input: {
  readonly alerts: readonly UsageObservationAlert[];
  readonly primary: ServerProviderUsageWindow | null;
  readonly weekly: ServerProviderUsageWindow | null;
  readonly checkedAtMs: number | null;
  readonly weeklyAlertsEnabled: boolean;
  readonly sessionAlertsEnabled: boolean;
  readonly now: number;
}): readonly TimelineEntry[] {
  const { alerts, primary, weekly, checkedAtMs, weeklyAlertsEnabled, sessionAlertsEnabled, now } =
    input;

  const recentAlerts = [...alerts]
    .filter((alert) => Number.isFinite(alert.at))
    .sort((left, right) => right.at - left.at)
    .slice(0, 2)
    .reverse()
    .map((alert, index): TimelineEntry => ({
      id: `alert-${alert.at}-${index}`,
      atMs: alert.at,
      tone: "warn",
      kind: "alert",
      label: alert.label,
    }));

  const resets: TimelineEntry[] = [];
  for (const window of [primary, weekly]) {
    if (!window) continue;
    const resetMs = parseEpochMs(window.resetsAt);
    if (resetMs === null) continue;
    resets.push({
      id: `reset-${window.id}`,
      atMs: resetMs,
      tone: "next",
      kind: "reset",
      label: window.label,
    });
  }
  resets.sort((left, right) => {
    const leftFuture = left.atMs > now ? 0 : 1;
    const rightFuture = right.atMs > now ? 0 : 1;
    return leftFuture - rightFuture || left.atMs - right.atMs;
  });

  const statusEntries: TimelineEntry[] = [];
  if (checkedAtMs !== null) {
    if (weekly && recentAlerts.length < 2) {
      statusEntries.push({
        id: `status-${weekly.id}`,
        atMs: checkedAtMs,
        tone: "info",
        kind: "status",
        label: weekly.label,
        usedPercent: Math.round(clampPercent(weekly.usedPercent)),
        alertsEnabled: weeklyAlertsEnabled,
      });
    } else if (!weekly && primary && recentAlerts.length === 0) {
      statusEntries.push({
        id: `status-${primary.id}`,
        atMs: checkedAtMs,
        tone: "info",
        kind: "status",
        label: primary.label,
        usedPercent: Math.round(clampPercent(primary.usedPercent)),
        alertsEnabled: sessionAlertsEnabled,
      });
    }
  }

  return [...recentAlerts, ...statusEntries, ...resets.slice(0, 1)].slice(0, 3);
}
