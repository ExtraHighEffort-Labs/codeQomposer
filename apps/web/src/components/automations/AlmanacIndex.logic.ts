import { MIN_SCHEDULED_TASK_INTERVAL_MS } from "@t3tools/contracts";
import type {
  ScheduledTask,
  ScheduledTaskRunSummary,
  ScheduledTaskWebhookDeliverySummary,
} from "@t3tools/contracts";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type { AlmanacMachine, AlmanacTask, AlmanacView } from "./AlmanacTypes";

export type AlmanacStatusFilter = "all" | "needs" | "running" | "paused";

export interface AlmanacYearMonth {
  readonly year: number;
  readonly month: number;
}

export interface AlmanacDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: number;
  readonly hour: number;
  readonly minute: number;
  readonly key: string;
}

export interface AlmanacCalendarDay {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: number;
  readonly col: number;
  readonly key: string;
  readonly inMonth: boolean;
  readonly isWeekend: boolean;
  readonly isToday: boolean;
  readonly isPast: boolean;
}

export interface AlmanacBandRange {
  readonly startCol: number;
  readonly endCol: number;
}

export interface AlmanacTaskGroup {
  readonly key: string;
  readonly environmentId: AlmanacTask["environmentId"];
  readonly project: string;
  readonly machine: string;
  readonly stamp: AlmanacTask["stamp"];
  readonly tasks: readonly AlmanacTask[];
}

export interface AlmanacMachineOption {
  readonly environmentId: string;
  readonly name: string;
}

export interface AlmanacInboxSummary {
  readonly approvals: number;
  readonly failures: number;
  readonly finished: number;
  readonly needsYou: number;
  readonly total: number;
  readonly allFinishedAreWebhooks: boolean;
  readonly firstApproval: AlmanacTask | null;
  readonly firstFailure: AlmanacTask | null;
  readonly firstFinished: AlmanacTask | null;
  readonly alertDateCounts: ReadonlyMap<string, number>;
}

export interface AlmanacDayMark {
  readonly dot?: undefined | "run" | "plan" | "sun" | "hook" | "alert" | "live";
  readonly glyph?: "ok" | "bad";
  readonly badge?: { readonly count: number; readonly kind: "alert" | "hook" };
  readonly isNext?: boolean;
  readonly isRan?: boolean;
  readonly isRanBad?: boolean;
  readonly runCount: number;
  readonly deliveryCount: number;
  readonly alertCount: number;
}

export interface AlmanacCalendarData {
  readonly marks: ReadonlyMap<string, AlmanacDayMark>;
  readonly activeCols: ReadonlySet<number>;
  readonly bands: readonly AlmanacBandRange[];
  readonly todayRunCount: number;
  readonly todayDeliveryCount: number;
}

export type AlmanacRunState = "live" | "waiting" | "passed" | "failed" | "stopped";
export type AlmanacDeliveryState = "ok" | "skip" | "bad" | "test";

const MS_PER_DAY = 86_400_000;
const SHORT_WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatDateKey(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month + 1)}-${pad2(day)}`;
}

function parseDateKey(key: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function isValidTimeZone(timeZone: string | undefined): timeZone is string {
  if (!timeZone) return false;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone });
    return formatter.resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

export function getViewerTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(tz) ? tz : "UTC";
  } catch {
    return "UTC";
  }
}

export function scheduleTimeZone(
  schedule: ScheduledTask["schedule"],
  fallbackTimeZone: string,
): string {
  if (
    schedule.type === "fixed_time" &&
    "timeZone" in schedule &&
    typeof schedule.timeZone === "string" &&
    isValidTimeZone(schedule.timeZone)
  ) {
    return schedule.timeZone;
  }
  return isValidTimeZone(fallbackTimeZone) ? fallbackTimeZone : getViewerTimeZone();
}

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  const key = isValidTimeZone(timeZone) ? timeZone : "UTC";
  let formatter = partsFormatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: key,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    partsFormatterCache.set(key, formatter);
  }
  return formatter;
}

export function getDateParts(epochMs: number, timeZone?: string): AlmanacDateParts {
  const safeZone = isValidTimeZone(timeZone) ? timeZone : getViewerTimeZone();
  const date = new Date(epochMs);
  const parts = getPartsFormatter(safeZone).formatToParts(date);
  let year = date.getUTCFullYear();
  let month = date.getUTCMonth();
  let day = date.getUTCDate();
  let weekday = date.getUTCDay();
  let hour = 0;
  let minute = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value) - 1;
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "weekday") weekday = SHORT_WEEKDAYS[part.value] ?? weekday;
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
  }
  return {
    year,
    month,
    day,
    weekday,
    hour,
    minute,
    key: formatDateKey(year, month, day),
  };
}

export function isoToDateKey(iso: string | null | undefined, timeZone?: string): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return getDateParts(ms, timeZone).key;
}

export function shiftYearMonth(ym: AlmanacYearMonth, deltaMonths: number): AlmanacYearMonth {
  const total = ym.year * 12 + ym.month + deltaMonths;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  return { year, month };
}

export function sameYearMonth(a: AlmanacYearMonth, b: AlmanacYearMonth): boolean {
  return a.year === b.year && a.month === b.month;
}

function mondayIndex(weekday: number): number {
  return (weekday + 6) % 7;
}

export function buildCalendarGrid(
  ym: AlmanacYearMonth,
  todayKey: string,
): { readonly days: readonly AlmanacCalendarDay[]; readonly weekCount: number } {
  const firstWeekday = new Date(Date.UTC(ym.year, ym.month, 1)).getUTCDay();
  const leading = mondayIndex(firstWeekday);
  const daysInMonth = new Date(Date.UTC(ym.year, ym.month + 1, 0)).getUTCDate();
  const weekCount = Math.ceil((leading + daysInMonth) / 7);
  const totalCells = weekCount * 7;
  const days: AlmanacCalendarDay[] = [];
  for (let i = 0; i < totalCells; i++) {
    const date = new Date(Date.UTC(ym.year, ym.month, 1 - leading + i));
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const day = date.getUTCDate();
    const weekday = date.getUTCDay();
    const col = i % 7;
    const key = formatDateKey(year, month, day);
    days.push({
      year,
      month,
      day,
      weekday,
      col,
      key,
      inMonth: year === ym.year && month === ym.month,
      isWeekend: col >= 5,
      isToday: key === todayKey,
      isPast: key < todayKey,
    });
  }
  return { days, weekCount };
}

function parseTimeOfDay(timeOfDay: string): { hour: number; minute: number } | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(timeOfDay.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function activeWeekdaysForSchedule(schedule: ScheduledTask["schedule"]): readonly number[] {
  if (schedule.type === "interval") return [0, 1, 2, 3, 4, 5, 6];
  if (schedule.type !== "fixed_time") return [];
  const raw = schedule.weekdays ?? [];
  if (raw.length === 0) return [0, 1, 2, 3, 4, 5, 6];
  return [...new Set(raw.filter((day) => day >= 0 && day <= 6))].toSorted((a, b) => a - b);
}

export function activeMondayCols(schedule: ScheduledTask["schedule"]): readonly number[] {
  return activeWeekdaysForSchedule(schedule)
    .map(mondayIndex)
    .toSorted((a, b) => a - b);
}

export function computeBandRanges(cols: readonly number[]): readonly AlmanacBandRange[] {
  if (cols.length === 0) return [];
  const sorted = [...new Set(cols.filter((col) => col >= 0 && col <= 6))].toSorted((a, b) => a - b);
  const ranges: AlmanacBandRange[] = [];
  let start = sorted[0]!;
  let prev = sorted[0]!;
  for (let i = 1; i < sorted.length; i++) {
    const col = sorted[i]!;
    if (col === prev + 1) {
      prev = col;
    } else {
      ranges.push({ startCol: start + 1, endCol: prev + 2 });
      start = col;
      prev = col;
    }
  }
  ranges.push({ startCol: start + 1, endCol: prev + 2 });
  return ranges;
}

/**
 * Converts a local wall-clock instant in `timeZone` to epoch milliseconds using
 * two-pass offset adjustment so DST boundaries resolve accurately.
 */
export function zonedWallTimeToEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone?: string,
): number {
  const targetUtc = Date.UTC(year, month, day, hour, minute, 0, 0);
  let guess = targetUtc;
  for (let pass = 0; pass < 2; pass++) {
    const parts = getDateParts(guess, timeZone);
    const asUtc = Date.UTC(parts.year, parts.month, parts.day, parts.hour, parts.minute, 0, 0);
    const diff = targetUtc - asUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export function computeNextRunDateKeys(
  schedule: ScheduledTask["schedule"],
  now: number,
  taskTimeZone: string,
  viewerTimeZone: string,
  count = 3,
  anchorNextRunAt?: string | null,
): readonly string[] {
  if (count <= 0 || schedule.type === "webhook") return [];
  const result: string[] = [];
  const seen = new Set<string>();
  const pushKey = (key: string) => {
    if (seen.has(key) || result.length >= count) return;
    seen.add(key);
    result.push(key);
  };

  if (schedule.type === "once") {
    const key = isoToDateKey(schedule.runAt, viewerTimeZone);
    if (key) pushKey(key);
    return result;
  }

  if (schedule.type === "interval") {
    const everyMs = Math.max(schedule.everyMs, MIN_SCHEDULED_TASK_INTERVAL_MS);
    const anchorMs = anchorNextRunAt ? Date.parse(anchorNextRunAt) : Number.NaN;
    let cursor = Number.isFinite(anchorMs) && anchorMs > now ? anchorMs : now + everyMs;
    if (everyMs < MS_PER_DAY) {
      const startParts = getDateParts(cursor, viewerTimeZone);
      pushKey(startParts.key);
      for (let step = 1; result.length < count && step <= count + 1; step++) {
        const nextDate = new Date(
          Date.UTC(startParts.year, startParts.month, startParts.day + step),
        );
        pushKey(
          formatDateKey(nextDate.getUTCFullYear(), nextDate.getUTCMonth(), nextDate.getUTCDate()),
        );
      }
      return result;
    }
    for (let step = 0; step < 30 && result.length < count; step++) {
      pushKey(getDateParts(cursor, viewerTimeZone).key);
      cursor += everyMs;
    }
    return result;
  }

  const time = parseTimeOfDay(schedule.timeOfDay);
  if (!time) return [];
  const activeSet = new Set(activeWeekdaysForSchedule(schedule));
  const zone = scheduleTimeZone(schedule, taskTimeZone);
  const startParts = getDateParts(now, zone);
  for (let offset = 0; offset < 21 && result.length < count; offset++) {
    const candidate = new Date(
      Date.UTC(startParts.year, startParts.month, startParts.day + offset),
    );
    const y = candidate.getUTCFullYear();
    const mo = candidate.getUTCMonth();
    const d = candidate.getUTCDate();
    if (!activeSet.has(candidate.getUTCDay())) continue;
    const instant = zonedWallTimeToEpochMs(y, mo, d, time.hour, time.minute, zone);
    if (instant > now) {
      pushKey(getDateParts(instant, viewerTimeZone).key);
    }
  }
  return result;
}

export function classifyRunStatus(status: string): AlmanacRunState {
  const normalized = status.trim().toLowerCase();
  if (normalized === "waiting") return "waiting";
  if (
    normalized === "preparing" ||
    normalized === "queued" ||
    normalized === "starting" ||
    normalized === "running"
  ) {
    return "live";
  }
  if (normalized === "completed" || normalized === "succeeded") return "passed";
  if (normalized === "failed" || normalized === "interrupted") return "failed";
  return "stopped";
}

export function classifyDeliveryOutcome(outcome: string): AlmanacDeliveryState {
  const normalized = outcome.trim().toLowerCase();
  if (normalized === "accepted") return "ok";
  if (normalized === "test") return "test";
  if (normalized === "dispatch_failed" || normalized === "rejected_signature") return "bad";
  return "skip";
}

export function sortRunsNewestFirst(
  runs: readonly ScheduledTaskRunSummary[],
): readonly ScheduledTaskRunSummary[] {
  return [...runs].toSorted((a, b) => {
    const ta = Date.parse(a.startedAt);
    const tb = Date.parse(b.startedAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    return b.number - a.number;
  });
}

export function sortDeliveriesNewestFirst(
  deliveries: readonly ScheduledTaskWebhookDeliverySummary[],
): readonly ScheduledTaskWebhookDeliverySummary[] {
  return [...deliveries].toSorted((a, b) => {
    const ta = Date.parse(a.receivedAt);
    const tb = Date.parse(b.receivedAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

function taskNeedsAttention(row: AlmanacTask): boolean {
  return (
    row.status === "waiting" || row.status === "failed" || (row.latest?.approvalCount ?? 0) > 0
  );
}

function matchesStatusFilter(row: AlmanacTask, filter: AlmanacStatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "needs") return taskNeedsAttention(row);
  if (filter === "running") return row.status === "running";
  return row.status === "paused";
}

function matchesSearchQuery(row: AlmanacTask, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  const haystacks = [
    row.task.title,
    row.project,
    row.machine,
    row.agent,
    row.scheduleLabel,
    row.task.prompt,
    row.status,
    row.task.lastRunError ?? "",
    row.latest?.status ?? "",
  ];
  return haystacks.some((text) => text.toLowerCase().includes(query));
}

function matchesDateFilter(
  row: AlmanacTask,
  dateKey: string,
  now: number,
  viewerTimeZone: string,
  selectedDeliveries: readonly ScheduledTaskWebhookDeliverySummary[],
  selectedKey: string,
): boolean {
  const todayKey = getDateParts(now, viewerTimeZone).key;
  for (const run of row.runs) {
    if (isoToDateKey(run.startedAt, viewerTimeZone) === dateKey) return true;
    if (isoToDateKey(run.completedAt, viewerTimeZone) === dateKey) return true;
  }
  if (isoToDateKey(row.task.lastRunAt, viewerTimeZone) === dateKey) return true;
  if (isoToDateKey(row.task.nextRunAt, viewerTimeZone) === dateKey) return true;
  if (row.key === selectedKey && row.task.schedule.type === "webhook") {
    for (const delivery of selectedDeliveries) {
      if (isoToDateKey(delivery.receivedAt, viewerTimeZone) === dateKey) return true;
    }
  }
  if (row.task.enabled && dateKey >= todayKey) {
    const schedule = row.task.schedule;
    if (schedule.type === "once") {
      return isoToDateKey(schedule.runAt, viewerTimeZone) === dateKey;
    }
    if (schedule.type === "fixed_time") {
      const parsed = parseDateKey(dateKey);
      if (!parsed) return false;
      const weekday = new Date(Date.UTC(parsed.year, parsed.month, parsed.day)).getUTCDay();
      return activeWeekdaysForSchedule(schedule).includes(weekday);
    }
    if (schedule.type === "interval" && schedule.everyMs <= MS_PER_DAY) {
      return true;
    }
  }
  return false;
}

export function collectMachineOptions(
  machines: readonly AlmanacMachine[],
  tasks: readonly AlmanacTask[],
): readonly AlmanacMachineOption[] {
  const seen = new Map<string, string>();
  for (const machine of machines) {
    seen.set(machine.environmentId, machine.name);
  }
  for (const row of tasks) {
    if (!seen.has(row.environmentId)) {
      seen.set(row.environmentId, row.machine);
    }
  }
  return [...seen.entries()].map(([environmentId, name]) => ({ environmentId, name }));
}

export function filterAndCountTasks(input: {
  readonly tasks: readonly AlmanacTask[];
  readonly machineFilter: string;
  readonly searchQuery: string;
  readonly statusFilter: AlmanacStatusFilter;
  readonly selectedDate: string | null;
  readonly now: number;
  readonly viewerTimeZone: string;
  readonly selectedDeliveries: readonly ScheduledTaskWebhookDeliverySummary[];
  readonly selectedKey: string;
}): {
  readonly counts: Readonly<Record<AlmanacStatusFilter, number>>;
  readonly visible: readonly AlmanacTask[];
} {
  const base = input.tasks.filter((row) => {
    if (input.machineFilter !== "all" && row.environmentId !== input.machineFilter) return false;
    if (!matchesSearchQuery(row, input.searchQuery)) return false;
    if (
      input.selectedDate &&
      !matchesDateFilter(
        row,
        input.selectedDate,
        input.now,
        input.viewerTimeZone,
        input.selectedDeliveries,
        input.selectedKey,
      )
    ) {
      return false;
    }
    return true;
  });

  let needs = 0;
  let running = 0;
  let paused = 0;
  for (const row of base) {
    if (taskNeedsAttention(row)) needs++;
    if (row.status === "running") running++;
    if (row.status === "paused") paused++;
  }

  return {
    counts: { all: base.length, needs, running, paused },
    visible: base.filter((row) => matchesStatusFilter(row, input.statusFilter)),
  };
}

export function groupTasksByProject(tasks: readonly AlmanacTask[]): readonly AlmanacTaskGroup[] {
  const groups = new Map<string, AlmanacTask[]>();
  const meta = new Map<string, Omit<AlmanacTaskGroup, "tasks">>();
  for (const row of tasks) {
    const key = `${row.environmentId}::${row.task.projectId}`;
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
      meta.set(key, {
        key,
        environmentId: row.environmentId,
        project: row.project,
        machine: row.machine,
        stamp: row.stamp,
      });
    }
    list.push(row);
  }
  return [...groups.entries()].map(([key, list]) => ({
    ...meta.get(key)!,
    tasks: list,
  }));
}

export function summarizeInbox(
  tasks: readonly AlmanacTask[],
  todayKey: string,
  viewerTimeZone: string,
): AlmanacInboxSummary {
  let approvals = 0;
  let failures = 0;
  let finished = 0;
  let nonWebhookFinished = 0;
  let firstApproval: AlmanacTask | null = null;
  let firstFailure: AlmanacTask | null = null;
  let firstFinished: AlmanacTask | null = null;
  const alertDateCounts = new Map<string, number>();

  const bumpDate = (key: string | null) => {
    const target = key ?? todayKey;
    alertDateCounts.set(target, (alertDateCounts.get(target) ?? 0) + 1);
  };

  for (const row of tasks) {
    const pendingApprovals = row.latest?.approvalCount ?? 0;
    if (pendingApprovals > 0 || row.status === "waiting") {
      const count = pendingApprovals > 0 ? pendingApprovals : 1;
      approvals += count;
      if (!firstApproval) firstApproval = row;
      bumpDate(isoToDateKey(row.latest?.startedAt ?? row.task.lastRunAt, viewerTimeZone));
      continue;
    }
    if (row.status === "failed") {
      failures += 1;
      if (!firstFailure) firstFailure = row;
      bumpDate(
        isoToDateKey(
          row.latest?.completedAt ?? row.latest?.startedAt ?? row.task.lastRunAt,
          viewerTimeZone,
        ),
      );
      continue;
    }
    if (row.status === "passed") {
      const finishedKey = isoToDateKey(
        row.latest?.completedAt ?? row.latest?.startedAt ?? row.task.lastRunAt,
        viewerTimeZone,
      );
      if (finishedKey === todayKey) {
        finished += 1;
        if (row.task.schedule.type !== "webhook") nonWebhookFinished += 1;
        if (!firstFinished) firstFinished = row;
        bumpDate(finishedKey);
      }
    }
  }

  return {
    approvals,
    failures,
    finished,
    needsYou: approvals + failures,
    total: approvals + failures + finished,
    allFinishedAreWebhooks: finished > 0 && nonWebhookFinished === 0,
    firstApproval,
    firstFailure,
    firstFinished,
    alertDateCounts,
  };
}

export function buildCalendarData(input: {
  readonly view: AlmanacView;
  readonly ym: AlmanacYearMonth;
  readonly days: readonly AlmanacCalendarDay[];
  readonly tasks: readonly AlmanacTask[];
  readonly selected: AlmanacTask;
  readonly draft: ScheduledTask["schedule"] | null;
  readonly deliveries: readonly ScheduledTaskWebhookDeliverySummary[];
  readonly inbox: AlmanacInboxSummary;
  readonly now: number;
  readonly viewerTimeZone: string;
}): AlmanacCalendarData {
  const todayKey = getDateParts(input.now, input.viewerTimeZone).key;
  const marks = new Map<string, AlmanacDayMark>();
  const ensure = (key: string) => {
    let entry = marks.get(key);
    if (!entry) {
      entry = { runCount: 0, deliveryCount: 0, alertCount: 0 };
      marks.set(key, entry);
    }
    return entry;
  };

  let todayRunCount = 0;
  let todayDeliveryCount = 0;
  const activeRunDates = new Set<string>();
  const waitingRunDates = new Set<string>();

  for (const row of input.tasks) {
    if (row.status === "waiting") waitingRunDates.add(todayKey);
    if (row.status === "running") activeRunDates.add(todayKey);
    for (const run of row.runs) {
      const key = isoToDateKey(run.startedAt, input.viewerTimeZone);
      if (!key) continue;
      if (key === todayKey) todayRunCount += 1;
      const entry = ensure(key);
      marks.set(key, { ...entry, runCount: entry.runCount + 1 });
      const state = classifyRunStatus(run.status);
      if (state === "live") activeRunDates.add(key);
      if (state === "waiting" || run.approvalCount > 0) waitingRunDates.add(key);
    }
  }

  for (const delivery of input.deliveries) {
    const key = isoToDateKey(delivery.receivedAt, input.viewerTimeZone);
    if (!key) continue;
    if (key === todayKey) todayDeliveryCount += 1;
    const entry = ensure(key);
    marks.set(key, { ...entry, deliveryCount: entry.deliveryCount + 1 });
  }

  for (const [key, count] of input.inbox.alertDateCounts) {
    const entry = ensure(key);
    marks.set(key, { ...entry, alertCount: count });
  }

  if (input.view === "schedule") {
    const schedule = input.draft ?? input.selected.task.schedule;
    const activeCols = new Set(activeMondayCols(schedule));
    const bands = schedule.type === "fixed_time" ? computeBandRanges([...activeCols]) : [];
    const nextKeys = new Set(
      computeNextRunDateKeys(
        schedule,
        input.now,
        input.selected.timeZone,
        input.viewerTimeZone,
        3,
        input.draft === null ? input.selected.task.nextRunAt : null,
      ),
    );
    for (const day of input.days) {
      const base = marks.get(day.key) ?? { runCount: 0, deliveryCount: 0, alertCount: 0 };
      const isNext = nextKeys.has(day.key);
      const isRuleDay = schedule.type === "fixed_time" && activeCols.has(day.col);
      let dot: AlmanacDayMark["dot"];
      if (
        day.isToday &&
        (waitingRunDates.has(day.key) || activeRunDates.has(day.key) || base.runCount > 0)
      ) {
        dot = "sun";
      } else if (day.isToday && isRuleDay) {
        dot = "sun";
      } else if (!isNext && isRuleDay && day.inMonth) {
        dot = day.isPast ? "run" : "plan";
      } else if (!isNext && base.runCount > 0 && day.inMonth) {
        dot = "run";
      }
      marks.set(day.key, { ...base, isNext, dot });
    }
    return { marks, activeCols, bands, todayRunCount, todayDeliveryCount };
  }

  if (input.view === "webhook") {
    for (const day of input.days) {
      if (!day.inMonth) continue;
      const base = marks.get(day.key) ?? { runCount: 0, deliveryCount: 0, alertCount: 0 };
      if (base.deliveryCount === 0) continue;
      if (day.isToday || base.deliveryCount > 1) {
        marks.set(day.key, { ...base, badge: { count: base.deliveryCount, kind: "hook" } });
      } else {
        marks.set(day.key, { ...base, dot: "hook" });
      }
    }
    return { marks, activeCols: new Set(), bands: [], todayRunCount, todayDeliveryCount };
  }

  if (input.view === "inbox") {
    for (const day of input.days) {
      if (!day.inMonth) continue;
      const base = marks.get(day.key) ?? { runCount: 0, deliveryCount: 0, alertCount: 0 };
      if (base.alertCount === 0) continue;
      if (day.isToday || base.alertCount > 1) {
        marks.set(day.key, { ...base, badge: { count: base.alertCount, kind: "alert" } });
      } else {
        marks.set(day.key, { ...base, dot: "alert" });
      }
    }
    return { marks, activeCols: new Set(), bands: [], todayRunCount, todayDeliveryCount };
  }

  if (input.view === "runs") {
    const byDate = new Map<string, AlmanacRunState[]>();
    for (const run of input.selected.runs) {
      const key = isoToDateKey(run.startedAt, input.viewerTimeZone);
      if (!key) continue;
      const list = byDate.get(key) ?? [];
      list.push(classifyRunStatus(run.status));
      byDate.set(key, list);
    }
    const passedOnlyDates = [...byDate.entries()]
      .filter(([, states]) => states.every((state) => state === "passed"))
      .map(([key]) => key)
      .filter((key) => key < todayKey)
      .toSorted((a, b) => (a < b ? 1 : a > b ? -1 : 0));
    const highlightedPassed = new Set(passedOnlyDates.slice(0, 2));

    for (const day of input.days) {
      if (!day.inMonth) continue;
      const base = marks.get(day.key) ?? { runCount: 0, deliveryCount: 0, alertCount: 0 };
      const states = byDate.get(day.key);
      if (!states || states.length === 0) continue;
      if (states.some((state) => state === "live" || state === "waiting")) {
        marks.set(day.key, { ...base, dot: "live" });
      } else if (states.some((state) => state === "failed")) {
        marks.set(day.key, { ...base, isRan: true, isRanBad: true, glyph: "bad" });
      } else if (highlightedPassed.has(day.key)) {
        marks.set(day.key, { ...base, isRan: true, glyph: "ok" });
      } else {
        marks.set(day.key, { ...base, dot: "run" });
      }
    }
    return { marks, activeCols: new Set(), bands: [], todayRunCount, todayDeliveryCount };
  }

  // Overview: dots for past actual runs, warm sun on today, hollow rings for upcoming scheduled days.
  const plannedDates = new Set<string>();
  for (const row of input.tasks) {
    if (!row.task.enabled) continue;
    const nextKey = isoToDateKey(row.task.nextRunAt, input.viewerTimeZone);
    if (nextKey && nextKey > todayKey) plannedDates.add(nextKey);
    if (row.task.schedule.type === "fixed_time") {
      const activeCols = new Set(activeMondayCols(row.task.schedule));
      for (const day of input.days) {
        if (day.inMonth && day.key > todayKey && activeCols.has(day.col)) {
          plannedDates.add(day.key);
        }
      }
    } else if (row.task.schedule.type === "interval" && row.task.schedule.everyMs <= MS_PER_DAY) {
      for (const day of input.days) {
        if (day.inMonth && day.key > todayKey) plannedDates.add(day.key);
      }
    }
  }

  for (const day of input.days) {
    if (!day.inMonth) continue;
    const base = marks.get(day.key) ?? { runCount: 0, deliveryCount: 0, alertCount: 0 };
    if (day.isToday) {
      const dot =
        waitingRunDates.has(day.key) || activeRunDates.has(day.key) || base.runCount > 0
          ? "sun"
          : plannedDates.has(day.key)
            ? "plan"
            : undefined;
      marks.set(day.key, { ...base, dot });
    } else if (day.isPast && base.runCount > 0) {
      marks.set(day.key, { ...base, dot: "run" });
    } else if (!day.isPast && plannedDates.has(day.key)) {
      marks.set(day.key, { ...base, dot: "plan" });
    }
  }

  return { marks, activeCols: new Set(), bands: [], todayRunCount, todayDeliveryCount };
}

function formatTimeOfDayShort(timeOfDay: string): string {
  const parsed = parseTimeOfDay(timeOfDay);
  if (!parsed) return timeOfDay;
  return `${parsed.hour}:${pad2(parsed.minute)}`;
}

export function formatTimeOfDay(timeOfDay: string, locale: string): string {
  const parsed = parseTimeOfDay(timeOfDay);
  if (!parsed) return timeOfDay;
  const date = new Date(Date.UTC(2024, 0, 1, parsed.hour, parsed.minute));
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(date);
}

export function formatViewerHeaderDate(now: number, locale: string, timeZone?: string): string {
  const safeZone = isValidTimeZone(timeZone) ? timeZone : getViewerTimeZone();
  const date = new Date(now);
  const dayPart = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: safeZone,
  }).format(date);
  const timePart = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: safeZone,
  }).format(date);
  return `${dayPart} · ${timePart}`;
}

export function formatClockTime(value: string | number, locale: string, timeZone?: string): string {
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  const safeZone = isValidTimeZone(timeZone) ? timeZone : getViewerTimeZone();
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: safeZone,
  }).format(new Date(ms));
}

export function formatClockShort(
  value: string | number,
  locale: string,
  timeZone?: string,
): string {
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  const safeZone = isValidTimeZone(timeZone) ? timeZone : getViewerTimeZone();
  const parts = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: safeZone,
  }).formatToParts(new Date(ms));
  return parts
    .filter(
      (part) =>
        part.type === "hour" ||
        part.type === "minute" ||
        (part.type === "literal" && /[:.]/.test(part.value)),
    )
    .map((part) => part.value)
    .join("")
    .trim();
}

export function formatShortDate(keyOrIso: string, locale: string, timeZone?: string): string {
  const parsed = parseDateKey(keyOrIso);
  if (parsed) {
    return new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(parsed.year, parsed.month, parsed.day)));
  }
  const ms = Date.parse(keyOrIso);
  if (!Number.isFinite(ms)) return "";
  const safeZone = isValidTimeZone(timeZone) ? timeZone : getViewerTimeZone();
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: safeZone,
  }).format(new Date(ms));
}

export function formatRunDateShort(
  iso: string,
  todayKey: string,
  locale: string,
  timeZone?: string,
  resolve: MessageResolver = mSource,
): string {
  const key = isoToDateKey(iso, timeZone);
  if (key === todayKey) return resolve(msg("Today"));
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const safeZone = isValidTimeZone(timeZone) ? timeZone : getViewerTimeZone();
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    timeZone: safeZone,
  }).format(new Date(ms));
}

export function formatMonthName(ym: AlmanacYearMonth, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(ym.year, ym.month, 1)),
  );
}

export function formatFullDateLabel(day: AlmanacCalendarDay, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(day.year, day.month, day.day)));
}

export function weekdayNarrowLabels(locale: string): readonly string[] {
  const formatter = new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" });
  // 2024-01-01 was a Monday.
  return Array.from({ length: 7 }, (_, col) =>
    formatter.format(new Date(Date.UTC(2024, 0, 1 + col))),
  );
}

export function formatElapsedCompact(
  startedAt: string,
  now: number,
  resolve: MessageResolver = mSource,
): string {
  const ms = Date.parse(startedAt);
  if (!Number.isFinite(ms)) return "";
  const diffMin = Math.max(0, Math.floor((now - ms) / 60_000));
  if (diffMin < 1) return resolve(msg("<1 min"));
  if (diffMin < 60) return resolve(msg`${{ minutes: diffMin }} min`);
  const hours = Math.floor(diffMin / 60);
  const minutes = diffMin % 60;
  if (hours < 24) {
    return minutes === 0
      ? resolve(msg`${{ hours }}h`)
      : resolve(msg`${{ hours }}h ${{ minutes }}m`);
  }
  const days = Math.floor(hours / 24);
  return resolve(msg`${{ days }}d`);
}

export function formatCompactDraftNote(
  schedule: ScheduledTask["schedule"],
  locale: string,
  resolve: MessageResolver = mSource,
): string {
  if (schedule.type === "webhook") return resolve(msg("Webhook"));
  if (schedule.type === "once") {
    return formatShortDate(schedule.runAt, locale);
  }
  if (schedule.type === "interval") {
    const minutes = schedule.everyMs / 60_000;
    if (!Number.isInteger(minutes)) {
      return resolve(msg`Every ${{ seconds: Math.round(schedule.everyMs / 1000) }}s`);
    }
    if (minutes >= 60 && minutes % 60 === 0) {
      return resolve(msg`Every ${{ hours: minutes / 60 }}h`);
    }
    return resolve(msg`Every ${{ minutes }}m`);
  }
  const cols = activeMondayCols(schedule);
  const time = formatTimeOfDayShort(schedule.timeOfDay);
  if (cols.length === 7) return resolve(msg`Daily ${{ time }}`);
  if (cols.length === 5 && cols.every((col) => col < 5)) {
    return resolve(msg`Weekdays ${{ time }}`);
  }
  const formatter = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  const days = cols.map((col) => formatter.format(new Date(Date.UTC(2024, 0, 1 + col)))).join(", ");
  return resolve(msg`${{ days }} ${{ time }}`);
}
