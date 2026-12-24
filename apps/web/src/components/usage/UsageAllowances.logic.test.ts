import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ConsoleAccount } from "./consoleView";
import {
  CHART_BOTTOM,
  CHART_LEFT,
  CHART_RIGHT,
  buildTimelineEntries,
  computeChartModel,
  computeWeeklyBreakdown,
  filterWindowSamples,
  partitionAccountWindows,
  pickComparisonAccount,
  type UsageObservationSample,
} from "./UsageAllowances.logic";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const BASE_MS = Date.UTC(2026, 11, 18, 12, 0, 0);

const iso = (ms: number) => new Date(ms).toISOString();

function makeWindow(overrides: Partial<ServerProviderUsageWindow> = {}): ServerProviderUsageWindow {
  return {
    id: "five_hour",
    kind: "session",
    label: "5-hour window",
    usedPercent: 92,
    resetsAt: iso(BASE_MS + 5 * HOUR),
    windowDurationMins: 300,
    ...overrides,
  };
}

function makeAccount(
  id: string,
  driver: string,
  usedPercent: number | null,
  overrides: Partial<ConsoleAccount> = {},
): ConsoleAccount {
  const instanceId = ProviderInstanceId.make(id);
  const driverKind = ProviderDriverKind.make(driver);
  const snapshot = {
    instanceId,
    driver: driverKind,
    displayName: id,
    enabled: true,
    installed: true,
    status: "ready",
    availability: "available",
    auth: { status: "authenticated" },
    models: [],
  } as unknown as ServerProvider;
  return {
    entry: {
      instanceId,
      driverKind,
      displayName: id,
      enabled: true,
      installed: true,
      status: "ready",
      isDefault: false,
      isAvailable: true,
      snapshot,
      models: [],
    },
    plan: "Team",
    billing: "subscription",
    auth: "Signed in",
    windows: [],
    primary: null,
    weekly: null,
    usedPercent,
    checkedAt: iso(BASE_MS + 4 * HOUR),
    stale: false,
    costUsd: null,
    ...overrides,
  };
}

const utcDayKey = (ms: number) => iso(ms).slice(0, 10);

describe("filterWindowSamples", () => {
  it("drops previous reset cycles, other windows, and deduplicates equal timestamps", () => {
    const current = makeWindow({ resetsAt: iso(BASE_MS + 5 * HOUR) });
    const samples: UsageObservationSample[] = [
      {
        at: BASE_MS + 10 * MINUTE,
        windowId: "seven_day",
        resetsAt: current.resetsAt ?? null,
        usedPercent: 10,
      },
      {
        at: BASE_MS + 20 * MINUTE,
        windowId: "five_hour",
        resetsAt: iso(BASE_MS + 30 * MINUTE),
        usedPercent: 80,
      },
      {
        at: BASE_MS + 60 * MINUTE,
        windowId: "five_hour",
        resetsAt: iso(BASE_MS + 5 * HOUR + 2 * MINUTE),
        usedPercent: 12,
      },
      {
        at: BASE_MS + 60 * MINUTE,
        windowId: "five_hour",
        resetsAt: current.resetsAt ?? null,
        usedPercent: 18,
      },
      {
        at: BASE_MS + 90 * MINUTE,
        windowId: "five_hour",
        resetsAt: current.resetsAt ?? null,
        usedPercent: 140,
      },
    ];

    expect(filterWindowSamples(current, samples)).toEqual([
      {
        at: BASE_MS + 60 * MINUTE,
        windowId: "five_hour",
        resetsAt: current.resetsAt ?? null,
        usedPercent: 18,
      },
      {
        at: BASE_MS + 90 * MINUTE,
        windowId: "five_hour",
        resetsAt: current.resetsAt ?? null,
        usedPercent: 100,
      },
    ]);
  });
});

describe("computeChartModel", () => {
  it("does not fabricate a line from 0% when history is empty or has only one sample", () => {
    const window = makeWindow();
    const empty = computeChartModel({
      window,
      samples: [],
      alerts: [],
      now: BASE_MS + 4 * HOUR,
      checkedAtMs: BASE_MS + 4 * HOUR,
    });
    expect(empty.historyState).toBe("empty");
    expect(empty.linePath).toBeNull();
    expect(empty.areaPath).toBeNull();
    expect(empty.currentPoint?.syntheticFromSnapshot).toBe(true);
    expect(empty.hatchWidth).toBeGreaterThan(0);

    const single = computeChartModel({
      window,
      samples: [
        {
          at: BASE_MS + 4 * HOUR,
          windowId: window.id,
          resetsAt: window.resetsAt ?? null,
          usedPercent: 92,
        },
      ],
      alerts: [],
      now: BASE_MS + 4 * HOUR,
      checkedAtMs: BASE_MS + 4 * HOUR,
    });
    expect(single.historyState).toBe("single");
    expect(single.linePath).toBeNull();
    expect(single.areaPath).toBeNull();
    expect(single.points).toHaveLength(1);
    expect(single.currentPoint?.syntheticFromSnapshot).toBe(false);
  });

  it("starts the plotted line and shaded area at the first measured sample, not window start", () => {
    const window = makeWindow();
    const t1 = BASE_MS + 3 * HOUR;
    const t2 = BASE_MS + 4 * HOUR;
    const model = computeChartModel({
      window,
      samples: [
        { at: t1, windowId: window.id, resetsAt: window.resetsAt ?? null, usedPercent: 60 },
        { at: t2, windowId: window.id, resetsAt: window.resetsAt ?? null, usedPercent: 92 },
      ],
      alerts: [
        { at: t1 + 30 * SECOND, label: "Near limit" },
        { at: BASE_MS + 30 * MINUTE, label: "Unmatched alert" },
        { at: t1 + 45 * SECOND, label: "Updated alert" },
      ],
      now: t2,
      checkedAtMs: t2,
    });

    expect(model.historyState).toBe("series");
    expect(model.points[0]!.x).toBeGreaterThan(CHART_LEFT);
    expect(model.linePath?.startsWith(`M${model.points[0]!.x.toFixed(1)} `)).toBe(true);
    expect(
      model.areaPath?.endsWith(`L${model.points[0]!.x.toFixed(1)} ${CHART_BOTTOM.toFixed(1)}Z`),
    ).toBe(true);
    expect(model.alertMarkers).toHaveLength(1);
    expect(model.alertMarkers[0]!.label).toBe("Updated alert");
  });

  it("handles unknown duration, missing resets, and overdue resets without invented spans or NaN", () => {
    const unknownDuration = makeWindow({ windowDurationMins: undefined });
    const withResetOnly = computeChartModel({
      window: unknownDuration,
      samples: [
        {
          at: BASE_MS + 4 * HOUR,
          windowId: unknownDuration.id,
          resetsAt: unknownDuration.resetsAt ?? null,
          usedPercent: 70,
        },
      ],
      alerts: [],
      now: BASE_MS + 4 * HOUR,
      checkedAtMs: BASE_MS + 4 * HOUR,
    });
    expect(withResetOnly.hasUnknownDuration).toBe(true);
    expect(withResetOnly.domainStartMs).toBe(BASE_MS + 4 * HOUR);
    expect(withResetOnly.domainEndMs).toBe(BASE_MS + 5 * HOUR);
    expect(Number.isFinite(withResetOnly.points[0]!.x)).toBe(true);

    const noReset = makeWindow({ resetsAt: undefined, windowDurationMins: undefined });
    const singleNoReset = computeChartModel({
      window: noReset,
      samples: [{ at: BASE_MS, windowId: noReset.id, resetsAt: null, usedPercent: 40 }],
      alerts: [],
      now: BASE_MS,
      checkedAtMs: BASE_MS,
    });
    expect(singleNoReset.hasResetLine).toBe(false);
    expect(singleNoReset.countdownMs).toBeNull();
    expect(singleNoReset.linePath).toBeNull();
    expect(singleNoReset.points[0]!.x).toBeCloseTo((CHART_LEFT + CHART_RIGHT) / 2);

    const overdue = computeChartModel({
      window: makeWindow(),
      samples: [],
      alerts: [],
      now: BASE_MS + 6 * HOUR,
      checkedAtMs: BASE_MS + 4 * HOUR,
    });
    expect(overdue.resetOverdue).toBe(true);
    expect(overdue.hatchWidth).toBe(0);
    expect(overdue.countdownMs).toBeNull();
  });
});

const SECOND = 1_000;

describe("computeWeeklyBreakdown", () => {
  it("falls back to total mode for empty, single-day, decreasing, or stale observations", () => {
    const weekly = makeWindow({
      id: "seven_day",
      kind: "weekly",
      label: "Weekly",
      usedPercent: 61,
      windowDurationMins: 7 * 24 * 60,
      resetsAt: iso(BASE_MS + 5 * DAY),
    });

    expect(computeWeeklyBreakdown(weekly, [], BASE_MS, utcDayKey)).toEqual({
      mode: "total",
      usedPercent: 61,
      remainingPercent: 39,
      segments: [],
    });

    const oneDay: UsageObservationSample[] = [
      { at: BASE_MS, windowId: "seven_day", resetsAt: weekly.resetsAt ?? null, usedPercent: 20 },
      {
        at: BASE_MS + 2 * HOUR,
        windowId: "seven_day",
        resetsAt: weekly.resetsAt ?? null,
        usedPercent: 61,
      },
    ];
    expect(computeWeeklyBreakdown(weekly, oneDay, BASE_MS + 2 * HOUR, utcDayKey).mode).toBe(
      "total",
    );

    const decreasing: UsageObservationSample[] = [
      { at: BASE_MS, windowId: "seven_day", resetsAt: weekly.resetsAt ?? null, usedPercent: 40 },
      {
        at: BASE_MS + DAY,
        windowId: "seven_day",
        resetsAt: weekly.resetsAt ?? null,
        usedPercent: 30,
      },
    ];
    expect(computeWeeklyBreakdown(weekly, decreasing, BASE_MS + DAY, utcDayKey).mode).toBe("total");

    const stale: UsageObservationSample[] = [
      { at: BASE_MS, windowId: "seven_day", resetsAt: weekly.resetsAt ?? null, usedPercent: 10 },
      {
        at: BASE_MS + DAY,
        windowId: "seven_day",
        resetsAt: weekly.resetsAt ?? null,
        usedPercent: 40,
      },
    ];
    expect(computeWeeklyBreakdown(weekly, stale, BASE_MS + DAY, utcDayKey).mode).toBe("total");
  });

  it("separates unattributed prior spend from measured daily deltas", () => {
    const weekly = makeWindow({
      id: "seven_day",
      kind: "weekly",
      label: "Weekly",
      usedPercent: 61,
      windowDurationMins: 7 * 24 * 60,
      resetsAt: iso(BASE_MS + 5 * DAY),
    });
    const samples: UsageObservationSample[] = [
      { at: BASE_MS, windowId: "seven_day", resetsAt: weekly.resetsAt ?? null, usedPercent: 25 },
      {
        at: BASE_MS + 2 * HOUR,
        windowId: "seven_day",
        resetsAt: weekly.resetsAt ?? null,
        usedPercent: 36,
      },
      {
        at: BASE_MS + DAY,
        windowId: "seven_day",
        resetsAt: weekly.resetsAt ?? null,
        usedPercent: 50,
      },
      {
        at: BASE_MS + 2 * DAY,
        windowId: "seven_day",
        resetsAt: weekly.resetsAt ?? null,
        usedPercent: 61,
      },
    ];

    const breakdown = computeWeeklyBreakdown(weekly, samples, BASE_MS + 2 * DAY, utcDayKey);
    expect(breakdown.mode).toBe("daily");
    expect(breakdown.remainingPercent).toBe(39);
    expect(
      breakdown.segments.map((segment) => [segment.kind, segment.percent, segment.isToday]),
    ).toEqual([
      ["earlier", 25, false],
      ["day", 11, false],
      ["day", 14, false],
      ["day", 11, true],
    ]);
  });
});

describe("pickComparisonAccount, partitionAccountWindows, and buildTimelineEntries", () => {
  it("picks the same-driver account with most headroom before unknown or exhausted accounts", () => {
    const selected = makeAccount("claude-work", "claudeAgent", 92);
    const exhaustedSame = makeAccount("claude-empty", "claudeAgent", 100);
    const unknownOther = makeAccount("gemini", "gemini", null);
    const healthyOther = makeAccount("codex", "codex", 10);
    const healthySame = makeAccount("claude-main", "claudeAgent", 32);

    expect(pickComparisonAccount([selected], selected.entry.instanceId)).toBeNull();
    expect(
      pickComparisonAccount(
        [selected, exhaustedSame, unknownOther, healthyOther, healthySame],
        selected.entry.instanceId,
      )?.entry.instanceId,
    ).toBe(healthySame.entry.instanceId);
    expect(
      pickComparisonAccount([selected, exhaustedSame, unknownOther], selected.entry.instanceId)
        ?.entry.instanceId,
    ).toBe(unknownOther.entry.instanceId);
  });

  it("keeps extra model windows and handles absent weekly windows cleanly", () => {
    const primary = makeWindow({ id: "gemini-5h", label: "Gemini 5h" });
    const extra = makeWindow({ id: "claude-5h", label: "Claude 5h", usedPercent: 20 });
    const account = makeAccount("ag", "antigravity", 92, {
      primary,
      weekly: null,
      windows: [primary, extra],
    });

    expect(partitionAccountWindows(account)).toEqual({
      primary,
      weekly: null,
      extra: [extra],
      all: [primary, extra],
    });

    const timeline = buildTimelineEntries({
      alerts: [],
      primary,
      weekly: null,
      checkedAtMs: BASE_MS + 4 * HOUR,
      weeklyAlertsEnabled: false,
      sessionAlertsEnabled: true,
      now: BASE_MS + 4 * HOUR,
    });
    expect(timeline.map((entry) => [entry.kind, entry.alertsEnabled])).toEqual([
      ["status", true],
      ["reset", undefined],
    ]);
  });
});
