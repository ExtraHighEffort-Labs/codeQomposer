import {
  EnvironmentId,
  ProjectId,
  RunId,
  type ScheduledTask,
  ScheduledTaskId,
  type ScheduledTaskRunSummary,
  ScheduledTaskWebhookDeliveryId,
  type ScheduledTaskWebhookDeliverySummary,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  activeMondayCols,
  buildCalendarData,
  buildCalendarGrid,
  classifyDeliveryOutcome,
  classifyRunStatus,
  collectMachineOptions,
  computeBandRanges,
  computeNextRunDateKeys,
  filterAndCountTasks,
  formatClockShort,
  formatCompactDraftNote,
  formatElapsedCompact,
  groupTasksByProject,
  scheduleTimeZone,
  shiftYearMonth,
  sortDeliveriesNewestFirst,
  sortRunsNewestFirst,
  summarizeInbox,
  zonedWallTimeToEpochMs,
} from "./AlmanacIndex.logic";
import type { AlmanacMachine, AlmanacTask } from "./AlmanacTypes";

// Wed Jan 13, 2027 12:12 UTC == Wed Jan 13, 2027 7:12 AM America/New_York
const NOW_JAN_13_NY = Date.parse("2027-01-13T12:12:00.000Z");
const NY = "America/New_York";

function makeRun(
  overrides: Partial<Omit<ScheduledTaskRunSummary, "runId" | "taskId">> & {
    readonly runId: string;
    readonly taskId: string;
    readonly number: number;
    readonly startedAt: string;
  },
): ScheduledTaskRunSummary {
  return {
    threadId: ThreadId.make("thread-1"),
    status: "completed",
    completedAt: overrides.startedAt,
    approvalCount: 0,
    ...overrides,
    runId: RunId.make(overrides.runId),
    taskId: ScheduledTaskId.make(overrides.taskId),
  };
}

function makeTask(overrides: {
  readonly key: string;
  readonly title: string;
  readonly environmentId?: string;
  readonly machine?: string;
  readonly projectId?: string;
  readonly project?: string;
  readonly stamp?: AlmanacTask["stamp"];
  readonly status?: AlmanacTask["status"];
  readonly enabled?: boolean;
  readonly schedule?: ScheduledTask["schedule"];
  readonly scheduleLabel?: string;
  readonly timeZone?: string;
  readonly runs?: readonly ScheduledTaskRunSummary[];
  readonly latest?: ScheduledTaskRunSummary | null;
  readonly lastRunAt?: string | null;
  readonly lastRunError?: string | null;
  readonly nextRunAt?: string | null;
}): AlmanacTask {
  const id = ScheduledTaskId.make(overrides.key);
  const runs = overrides.runs ?? [];
  const task = {
    id,
    title: overrides.title,
    prompt: `Run ${overrides.title}`,
    enabled: overrides.enabled ?? true,
    schedule: overrides.schedule ?? {
      type: "fixed_time",
      timeOfDay: "07:00",
      weekdays: [1, 2, 3, 4, 5],
    },
    projectId: ProjectId.make(overrides.projectId ?? "proj-1"),
    threadId: null,
    workspaceStrategy: { kind: "project_root" },
    modelSelection: { instanceId: "claude", model: "sonnet" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2027-01-01T12:00:00.000Z",
    updatedAt: "2027-01-01T12:00:00.000Z",
    nextRunAt: overrides.nextRunAt ?? null,
    lastRunAt: overrides.lastRunAt ?? null,
    lastRunStatus: "never",
    lastRunError: overrides.lastRunError ?? null,
    runCount: runs.length,
  } as unknown as ScheduledTask;
  return {
    key: overrides.key,
    task,
    environmentId: EnvironmentId.make(overrides.environmentId ?? "env-1"),
    machine: overrides.machine ?? "HomeStudio",
    project: overrides.project ?? "North Pier",
    agent: "Claude Work",
    timeZone: overrides.timeZone ?? NY,
    stamp: overrides.stamp ?? "np",
    status: overrides.status ?? "passed",
    scheduleLabel: overrides.scheduleLabel ?? "Weekdays · 7:00 AM",
    runs,
    latest: overrides.latest === undefined ? (runs[0] ?? null) : overrides.latest,
    canEdit: true,
    canRun: true,
  };
}

function makeDelivery(
  id: string,
  receivedAt: string,
  outcome: string,
  error: string | null = null,
): ScheduledTaskWebhookDeliverySummary {
  return {
    id: ScheduledTaskWebhookDeliveryId.make(id),
    taskId: ScheduledTaskId.make("review"),
    receivedAt: receivedAt as ScheduledTaskWebhookDeliverySummary["receivedAt"],
    method: "POST",
    contentType: "application/json",
    bodyBytes: 120,
    outcome,
    signatureVerified: outcome === "accepted" || outcome === "test",
    missingFields: [],
    error,
  };
}

describe("AlmanacIndex.logic", () => {
  it("rolls months across year boundaries and builds 4, 5, and 6 week Monday-first grids", () => {
    expect(shiftYearMonth({ year: 2027, month: 0 }, -1)).toEqual({ year: 2026, month: 11 });
    expect(shiftYearMonth({ year: 2026, month: 11 }, 1)).toEqual({ year: 2027, month: 0 });
    expect(shiftYearMonth({ year: 2027, month: 0 }, -14)).toEqual({ year: 2025, month: 10 });

    const jan2027 = buildCalendarGrid({ year: 2027, month: 0 }, "2027-01-13");
    expect(jan2027.weekCount).toBe(5);
    expect(jan2027.days).toHaveLength(35);
    expect(jan2027.days[0]?.key).toBe("2026-12-28");
    expect(jan2027.days[0]?.inMonth).toBe(false);
    expect(jan2027.days.find((d) => d.key === "2027-01-13")?.isToday).toBe(true);
    expect(jan2027.days.find((d) => d.key === "2027-01-12")?.isPast).toBe(true);

    // Feb 2027 starts on Monday with 28 days -> exact 4-week grid.
    const feb2027 = buildCalendarGrid({ year: 2027, month: 1 }, "2027-01-13");
    expect(feb2027.weekCount).toBe(4);
    expect(feb2027.days).toHaveLength(28);

    // May 2027 starts on Saturday with 31 days -> 6-week grid, trailing June days filled.
    const may2027 = buildCalendarGrid({ year: 2027, month: 4 }, "2027-01-13");
    expect(may2027.weekCount).toBe(6);
    expect(may2027.days).toHaveLength(42);
    expect(may2027.days[41]?.key).toBe("2027-06-06");
  });

  it("computes contiguous band ranges and live draft upcoming run dates across time zones and DST", () => {
    const weekdaySchedule: ScheduledTask["schedule"] = {
      type: "fixed_time",
      timeOfDay: "07:00",
      weekdays: [1, 2, 3, 4, 5],
    };
    expect(computeBandRanges(activeMondayCols(weekdaySchedule))).toEqual([
      { startCol: 1, endCol: 6 },
    ]);
    expect(
      computeBandRanges(
        activeMondayCols({ type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 3, 5] }),
      ),
    ).toEqual([
      { startCol: 1, endCol: 2 },
      { startCol: 3, endCol: 4 },
      { startCol: 5, endCol: 6 },
    ]);
    expect(computeBandRanges(activeMondayCols({ type: "fixed_time", timeOfDay: "09:00" }))).toEqual(
      [{ startCol: 1, endCol: 8 }],
    );

    // After 7:00 AM on Wed Jan 13, next 3 weekday runs are Thu 14, Fri 15, Mon 18.
    expect(computeNextRunDateKeys(weekdaySchedule, NOW_JAN_13_NY, NY, NY, 3)).toEqual([
      "2027-01-14",
      "2027-01-15",
      "2027-01-18",
    ]);

    // DST spring-forward day in America/New_York (2027-03-14): 09:00 EDT == 13:00 UTC.
    expect(new Date(zonedWallTimeToEpochMs(2027, 2, 14, 9, 0, NY)).toISOString()).toBe(
      "2027-03-14T13:00:00.000Z",
    );

    expect(
      scheduleTimeZone(
        {
          type: "fixed_time",
          timeOfDay: "09:00",
          timeZone: "Europe/London",
        } as ScheduledTask["schedule"],
        NY,
      ),
    ).toBe("Europe/London");
    expect(
      scheduleTimeZone(
        {
          type: "fixed_time",
          timeOfDay: "09:00",
          timeZone: "Invalid/Zone",
        } as ScheduledTask["schedule"],
        NY,
      ),
    ).toBe(NY);

    expect(
      computeNextRunDateKeys(
        { type: "once", runAt: "2027-01-20T15:00:00.000Z" },
        NOW_JAN_13_NY,
        NY,
        NY,
        3,
      ),
    ).toEqual(["2027-01-20"]);
    expect(
      computeNextRunDateKeys({ type: "interval", everyMs: 3_600_000 }, NOW_JAN_13_NY, NY, NY, 3),
    ).toEqual(["2027-01-13", "2027-01-14", "2027-01-15"]);
    expect(
      computeNextRunDateKeys({ type: "webhook", signature: null }, NOW_JAN_13_NY, NY, NY, 3),
    ).toEqual([]);
  });

  it("filters by machine, search, date, and status while keeping tab counts aligned", () => {
    const morning = makeTask({
      key: "morning",
      title: "Morning checkout",
      status: "waiting",
      runs: [
        makeRun({
          runId: "r42",
          taskId: "morning",
          number: 42,
          status: "waiting",
          startedAt: "2027-01-13T12:00:00.000Z",
          completedAt: null,
          approvalCount: 1,
        }),
        makeRun({
          runId: "r41",
          taskId: "morning",
          number: 41,
          status: "completed",
          startedAt: "2027-01-12T12:00:00.000Z",
        }),
      ],
    });
    const backup = makeTask({
      key: "backup",
      title: "Nightly backup",
      environmentId: "env-2",
      machine: "Studio",
      projectId: "proj-2",
      project: "Fjord",
      stamp: "fj",
      status: "failed",
      lastRunError: "Disk full",
      runs: [
        makeRun({
          runId: "b1",
          taskId: "backup",
          number: 8,
          status: "failed",
          startedAt: "2027-01-13T07:10:00.000Z",
        }),
      ],
    });
    const refresh = makeTask({
      key: "refresh",
      title: "Refresh catalog",
      environmentId: "env-2",
      machine: "Studio",
      projectId: "proj-3",
      project: "Glasshouse",
      stamp: "gh",
      status: "running",
      schedule: { type: "interval", everyMs: 3_600_000 },
      runs: [
        makeRun({
          runId: "c1",
          taskId: "refresh",
          number: 3,
          status: "running",
          startedAt: "2027-01-13T12:09:00.000Z",
          completedAt: null,
        }),
      ],
    });
    const digest = makeTask({
      key: "digest",
      title: "Weekly digest",
      status: "paused",
      enabled: false,
      schedule: { type: "fixed_time", timeOfDay: "16:00", weekdays: [5] },
    });
    const tasks = [morning, backup, refresh, digest];

    const allResult = filterAndCountTasks({
      tasks,
      machineFilter: "all",
      searchQuery: "",
      statusFilter: "all",
      selectedDate: null,
      now: NOW_JAN_13_NY,
      viewerTimeZone: NY,
      selectedDeliveries: [],
      selectedKey: morning.key,
    });
    expect(allResult.counts).toEqual({ all: 4, needs: 2, running: 1, paused: 1 });
    expect(allResult.visible).toHaveLength(4);

    // Search matches failure errors as well as titles, and keeps status counts scoped.
    const diskResult = filterAndCountTasks({
      tasks,
      machineFilter: "all",
      searchQuery: "disk full",
      statusFilter: "needs",
      selectedDate: null,
      now: NOW_JAN_13_NY,
      viewerTimeZone: NY,
      selectedDeliveries: [],
      selectedKey: morning.key,
    });
    expect(diskResult.counts).toEqual({ all: 1, needs: 1, running: 0, paused: 0 });
    expect(diskResult.visible.map((row) => row.key)).toEqual(["backup"]);

    // Date filter shows tasks that ran on Tue Jan 12, excluding paused/unrelated tasks.
    const jan12Result = filterAndCountTasks({
      tasks,
      machineFilter: "all",
      searchQuery: "",
      statusFilter: "all",
      selectedDate: "2027-01-12",
      now: NOW_JAN_13_NY,
      viewerTimeZone: NY,
      selectedDeliveries: [],
      selectedKey: morning.key,
    });
    expect(jan12Result.visible.map((row) => row.key)).toEqual(["morning"]);

    const machines: readonly AlmanacMachine[] = [
      {
        environmentId: EnvironmentId.make("env-1"),
        name: "HomeStudio",
        timeZone: NY,
        canEdit: true,
        projects: [],
      },
    ];
    expect(collectMachineOptions(machines, tasks).map((m) => m.name)).toEqual([
      "HomeStudio",
      "Studio",
    ]);
    expect(
      groupTasksByProject([morning, digest, backup]).map((g) => [g.project, g.tasks.length]),
    ).toEqual([
      ["North Pier", 2],
      ["Fjord", 1],
    ]);
  });

  it("summarizes Inbox and calendar marks for webhook, inbox, runs, and live schedule views", () => {
    const morning = makeTask({
      key: "morning",
      title: "Morning checkout",
      status: "waiting",
      runs: [
        makeRun({
          runId: "r42",
          taskId: "morning",
          number: 42,
          status: "waiting",
          startedAt: "2027-01-13T12:00:00.000Z",
          completedAt: null,
          approvalCount: 1,
        }),
        makeRun({
          runId: "r41",
          taskId: "morning",
          number: 41,
          status: "completed",
          startedAt: "2027-01-12T12:00:00.000Z",
        }),
        makeRun({
          runId: "r40",
          taskId: "morning",
          number: 40,
          status: "failed",
          startedAt: "2027-01-11T12:00:00.000Z",
        }),
        makeRun({
          runId: "r39",
          taskId: "morning",
          number: 39,
          status: "completed",
          startedAt: "2027-01-08T12:00:00.000Z",
        }),
        makeRun({
          runId: "r38",
          taskId: "morning",
          number: 38,
          status: "completed",
          startedAt: "2027-01-07T12:00:00.000Z",
        }),
      ],
    });
    const review = makeTask({
      key: "review",
      title: "Review pull requests",
      status: "passed",
      schedule: { type: "webhook", signature: null },
      runs: [
        makeRun({
          runId: "w1",
          taskId: "review",
          number: 9,
          status: "completed",
          startedAt: "2027-01-13T11:48:00.000Z",
        }),
      ],
    });
    const backup = makeTask({
      key: "backup",
      title: "Nightly backup",
      status: "failed",
      runs: [
        makeRun({
          runId: "b1",
          taskId: "backup",
          number: 5,
          status: "failed",
          startedAt: "2027-01-13T07:10:00.000Z",
        }),
      ],
    });
    const deliveries = [
      makeDelivery("d1", "2027-01-13T11:42:00.000Z", "accepted"),
      makeDelivery("d2", "2027-01-13T11:28:00.000Z", "filtered"),
      makeDelivery("d3", "2027-01-11T14:00:00.000Z", "accepted"),
    ];
    const tasks = [morning, review, backup];
    const inbox = summarizeInbox(tasks, "2027-01-13", NY);
    expect(inbox.approvals).toBe(1);
    expect(inbox.failures).toBe(1);
    expect(inbox.finished).toBe(1);
    expect(inbox.needsYou).toBe(2);
    expect(inbox.total).toBe(3);
    expect(inbox.allFinishedAreWebhooks).toBe(true);

    const { days } = buildCalendarGrid({ year: 2027, month: 0 }, "2027-01-13");

    const webhookCal = buildCalendarData({
      view: "webhook",
      ym: { year: 2027, month: 0 },
      days,
      tasks,
      selected: review,
      draft: null,
      deliveries,
      inbox,
      now: NOW_JAN_13_NY,
      viewerTimeZone: NY,
    });
    expect(webhookCal.marks.get("2027-01-13")?.badge).toEqual({ count: 2, kind: "hook" });
    expect(webhookCal.marks.get("2027-01-11")?.dot).toBe("hook");

    const inboxCal = buildCalendarData({
      view: "inbox",
      ym: { year: 2027, month: 0 },
      days,
      tasks,
      selected: morning,
      draft: null,
      deliveries,
      inbox,
      now: NOW_JAN_13_NY,
      viewerTimeZone: NY,
    });
    expect(inboxCal.marks.get("2027-01-13")?.badge).toEqual({ count: 3, kind: "alert" });

    const runsCal = buildCalendarData({
      view: "runs",
      ym: { year: 2027, month: 0 },
      days,
      tasks,
      selected: morning,
      draft: null,
      deliveries: [],
      inbox,
      now: NOW_JAN_13_NY,
      viewerTimeZone: NY,
    });
    expect(runsCal.marks.get("2027-01-13")?.dot).toBe("live");
    expect(runsCal.marks.get("2027-01-12")?.glyph).toBe("ok");
    expect(runsCal.marks.get("2027-01-11")?.glyph).toBe("bad");
    expect(runsCal.marks.get("2027-01-08")?.glyph).toBe("ok");
    // Older passed-only dates collapse back to subtle dots.
    expect(runsCal.marks.get("2027-01-07")?.dot).toBe("run");

    const draftCal = buildCalendarData({
      view: "schedule",
      ym: { year: 2027, month: 0 },
      days,
      tasks,
      selected: morning,
      draft: { type: "fixed_time", timeOfDay: "08:30", weekdays: [1, 4] },
      deliveries: [],
      inbox,
      now: NOW_JAN_13_NY,
      viewerTimeZone: NY,
    });
    expect(draftCal.bands).toEqual([
      { startCol: 1, endCol: 2 },
      { startCol: 4, endCol: 5 },
    ]);
    expect(draftCal.marks.get("2027-01-14")?.isNext).toBe(true);
    expect(draftCal.marks.get("2027-01-15")?.isNext).toBe(false);
    expect(draftCal.marks.get("2027-01-18")?.isNext).toBe(true);
  });

  it("classifies run/delivery statuses, sorts newest first, and formats short strings", () => {
    expect(classifyRunStatus("preparing")).toBe("live");
    expect(classifyRunStatus("waiting")).toBe("waiting");
    expect(classifyRunStatus("completed")).toBe("passed");
    expect(classifyRunStatus("interrupted")).toBe("failed");
    expect(classifyRunStatus("cancelled")).toBe("stopped");

    expect(classifyDeliveryOutcome("accepted")).toBe("ok");
    expect(classifyDeliveryOutcome("test")).toBe("test");
    expect(classifyDeliveryOutcome("rejected_signature")).toBe("bad");
    expect(classifyDeliveryOutcome("filtered")).toBe("skip");

    const sortedRuns = sortRunsNewestFirst([
      makeRun({ runId: "a", taskId: "t", number: 1, startedAt: "2027-01-10T10:00:00.000Z" }),
      makeRun({ runId: "b", taskId: "t", number: 3, startedAt: "2027-01-13T10:00:00.000Z" }),
      makeRun({ runId: "c", taskId: "t", number: 2, startedAt: "2027-01-12T10:00:00.000Z" }),
    ]);
    expect(sortedRuns.map((r) => r.number)).toEqual([3, 2, 1]);

    const sortedDeliveries = sortDeliveriesNewestFirst([
      makeDelivery("d1", "2027-01-13T11:28:00.000Z", "filtered"),
      makeDelivery("d2", "2027-01-13T11:42:00.000Z", "accepted"),
    ]);
    expect(sortedDeliveries.map((d) => d.id)).toEqual(["d2", "d1"]);

    expect(formatClockShort("2027-01-13T11:42:00.000Z", "en-US", NY)).toBe("6:42");
    expect(formatElapsedCompact("2027-01-13T12:09:00.000Z", NOW_JAN_13_NY)).toBe("3 min");
    expect(
      formatCompactDraftNote(
        { type: "fixed_time", timeOfDay: "07:00", weekdays: [1, 2, 3, 4, 5] },
        "en-US",
      ),
    ).toBe("Weekdays 7:00");
  });
});
