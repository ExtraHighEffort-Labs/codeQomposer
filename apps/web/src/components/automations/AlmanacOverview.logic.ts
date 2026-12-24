import {
  scheduledTaskThreadMode,
  type ScheduledTask,
  type ScheduledTaskRunSummary,
} from "@t3tools/contracts";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import { mSource, getLocale, msg, plural, part as gtPart } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type {
  AlmanacApproval,
  AlmanacEvidence,
  AlmanacMachine,
  AlmanacStatus,
  AlmanacTask,
} from "./AlmanacTypes";

export type OverviewChipTone = "wait" | "run" | "ok" | "fail" | "mute";
export type OverviewStatusIcon =
  | "hourglass"
  | "loader"
  | "check"
  | "alert"
  | "pause"
  | "clock"
  | "square"
  | "shield";

export type OverviewEyebrowIcon = "sunrise" | "clock" | "calendar" | "webhook" | "pause" | "shield";

export interface OverviewStatusMeta {
  readonly tone: OverviewChipTone;
  readonly label: string;
  readonly icon: OverviewStatusIcon;
}

export interface OverviewHeroPin {
  readonly task: AlmanacTask;
  readonly targetView: "overview" | "inbox" | "runs" | "schedule" | "webhook";
  readonly targetRun: ScheduledTaskRunSummary | null;
  readonly dotTone: OverviewChipTone;
  readonly title: string;
  readonly subtitle: string;
}

export interface OverviewHeroContent {
  readonly eyebrowIcon: OverviewEyebrowIcon;
  readonly eyebrowText: string;
  readonly lede: string;
  readonly primaryPin: OverviewHeroPin;
  readonly secondaryPin: OverviewHeroPin | null;
}

export type OverviewStepKind = "done" | "wait" | "run" | "fail" | "todo";

export interface OverviewStep {
  readonly id: string;
  readonly kind: OverviewStepKind;
  readonly when: string;
  readonly title: string;
  readonly subtitle: string;
  readonly codeSnippet?: string;
  readonly action?: undefined | "review" | "retry" | "inspect" | "resume";
  readonly actionLabel?: string | undefined;
}

export interface OverviewRibbonTick {
  readonly hour: number;
  readonly leftPercent: number;
  readonly label: string | null;
}

export interface OverviewRibbonMarker {
  readonly id: string;
  readonly task: AlmanacTask;
  readonly run: ScheduledTaskRunSummary | null;
  readonly targetView: "overview" | "inbox" | "runs";
  readonly tone: OverviewChipTone | "next";
  readonly leftPercent: number;
  readonly topPx: number;
  readonly ariaLabel: string;
  readonly title: string;
}

export interface OverviewRibbonModel {
  readonly startHour: number;
  readonly endHour: number;
  readonly ticks: readonly OverviewRibbonTick[];
  readonly bandLeftPercent: number;
  readonly bandWidthPercent: number;
  readonly nowPercent: number;
  readonly nowLabel: string;
  readonly nowLabelFlipped: boolean;
  readonly markers: readonly OverviewRibbonMarker[];
}

export interface OverviewAgendaMeta {
  readonly subtitle: string;
  readonly when: string;
}

const RIBBON_LANES = [14, 6, 18, 10] as const;

const STATUS_PRIORITY: Readonly<Record<AlmanacStatus, number>> = {
  waiting: 0,
  running: 1,
  failed: 2,
  passed: 3,
  ready: 4,
  stopped: 5,
  paused: 6,
};

interface DateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

export function parseIsoMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function resolveValidTimeZone(timeZone: string | undefined): string | undefined {
  if (!timeZone) return undefined;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone });
    return formatter.resolvedOptions().timeZone ? timeZone : undefined;
  } catch {
    return undefined;
  }
}

export function resolveViewerTimeZone(): string | undefined {
  try {
    return resolveValidTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return undefined;
  }
}

export function hasMultipleTimeZones(
  machines: readonly AlmanacMachine[],
  tasks: readonly AlmanacTask[],
): boolean {
  const zones = new Set<string>();
  const viewerZone = resolveViewerTimeZone();
  if (viewerZone) zones.add(viewerZone);
  for (const machine of machines) {
    const valid = resolveValidTimeZone(machine.timeZone);
    if (valid) zones.add(valid);
  }
  for (const row of tasks) {
    const valid = resolveValidTimeZone(row.timeZone);
    if (valid) zones.add(valid);
  }
  return zones.size > 1;
}

function datePartsInZone(ms: number, timeZone: string | undefined): DateParts | null {
  if (!Number.isFinite(ms)) return null;
  const safeZone = resolveValidTimeZone(timeZone);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: safeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    }).formatToParts(ms);
    const read = (type: Intl.DateTimeFormatPartTypes) => {
      const raw = parts.find((part) => part.type === type)?.value;
      const num = raw ? Number(raw) : Number.NaN;
      return Number.isFinite(num) ? num : Number.NaN;
    };
    const year = read("year");
    const month = read("month");
    const day = read("day");
    const hour = read("hour") % 24;
    const minute = read("minute");
    if (
      !Number.isFinite(year) ||
      !Number.isFinite(month) ||
      !Number.isFinite(day) ||
      !Number.isFinite(hour) ||
      !Number.isFinite(minute)
    ) {
      return null;
    }
    return { year, month, day, hour, minute };
  } catch {
    return null;
  }
}

function daySerial(parts: DateParts): number {
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000);
}

function dayRelation(
  targetMs: number,
  nowMs: number,
  timeZone: string | undefined,
): "today" | "yesterday" | "tomorrow" | "other" {
  const target = datePartsInZone(targetMs, timeZone);
  const now = datePartsInZone(nowMs, timeZone);
  if (!target || !now) return "other";
  const diff = daySerial(target) - daySerial(now);
  if (diff === 0) return "today";
  if (diff === -1) return "yesterday";
  if (diff === 1) return "tomorrow";
  return "other";
}

function formatClockTime(
  ms: number | null,
  locale: string = getLocale(),
  timeZone?: string,
  includeZone = false,
  isoForZone?: string | null,
): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  const safeZone = resolveValidTimeZone(timeZone);
  try {
    const formatted = new Intl.DateTimeFormat(locale, {
      timeZone: safeZone,
      hour: "numeric",
      minute: "2-digit",
    }).format(ms);
    if (!includeZone || !safeZone) return formatted;
    const zoneLabel = scheduleTimeZoneLabel(safeZone, isoForZone ?? new Date(ms).toISOString());
    return zoneLabel ? `${formatted} ${zoneLabel}` : formatted;
  } catch {
    return "";
  }
}

function formatCompactClock(ms: number, locale: string = getLocale(), timeZone?: string): string {
  const parts = datePartsInZone(ms, timeZone);
  if (!parts) return "";
  try {
    const formatted = new Intl.DateTimeFormat(locale, {
      timeZone: resolveValidTimeZone(timeZone),
      hour: "numeric",
      minute: "2-digit",
      hourCycle: "h12",
    })
      .formatToParts(ms)
      .filter((part) => part.type === "hour" || part.type === "literal" || part.type === "minute")
      .map((part) => part.value)
      .join("")
      .trim();
    return formatted || `${parts.hour}:${String(parts.minute).padStart(2, "0")}`;
  } catch {
    return `${parts.hour}:${String(parts.minute).padStart(2, "0")}`;
  }
}

function formatHourTick(hour: number, locale: string = getLocale()): string {
  const normalized = ((hour % 24) + 24) % 24;
  if (locale.toLowerCase().startsWith("en")) {
    if (normalized === 0) return "12 AM";
    if (normalized === 12) return "12 PM";
    return normalized < 12 ? `${normalized} AM` : `${normalized - 12} PM`;
  }
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone: "UTC",
      hour: "numeric",
    }).format(Date.UTC(2024, 0, 1, normalized));
  } catch {
    return `${normalized}:00`;
  }
}

export function formatDayHeader(
  nowMs: number,
  locale: string = getLocale(),
  timeZone?: string,
): string {
  if (!Number.isFinite(nowMs)) return "";
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone: resolveValidTimeZone(timeZone),
      weekday: "long",
      month: "short",
      day: "numeric",
    }).format(nowMs);
  } catch {
    return "";
  }
}

function formatShortDate(
  ms: number | null,
  locale: string = getLocale(),
  timeZone?: string,
): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone: resolveValidTimeZone(timeZone),
      month: "short",
      day: "numeric",
    }).format(ms);
  } catch {
    return "";
  }
}

function formatDateWithWeekday(
  ms: number | null,
  locale: string = getLocale(),
  timeZone?: string,
): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone: resolveValidTimeZone(timeZone),
      weekday: "short",
      month: "short",
      day: "numeric",
    }).format(ms);
  } catch {
    return "";
  }
}

function formatRunTimestamp(
  ms: number | null,
  nowMs: number,
  locale: string = getLocale(),
  timeZone?: string,
  includeZone = false,
  isoForZone?: string | null,
  resolve: MessageResolver = mSource,
): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  const time = formatClockTime(ms, locale, timeZone, includeZone, isoForZone);
  const relation = dayRelation(ms, nowMs, timeZone);
  if (relation === "today") return time;
  if (relation === "yesterday") {
    return time ? resolve(msg`Yesterday, ${{ time }}`) : resolve(msg("Yesterday"));
  }
  if (relation === "tomorrow") {
    return time ? resolve(msg`Tomorrow, ${{ time }}`) : resolve(msg("Tomorrow"));
  }
  const date = formatDateWithWeekday(ms, locale, timeZone);
  return date && time ? `${date}, ${time}` : date || time;
}

export function formatDurationLabel(
  durationMs: number | null,
  resolve: MessageResolver = mSource,
): string | null {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) return null;
  const totalSeconds = Math.round(durationMs / 1_000);
  if (totalSeconds < 60) {
    return totalSeconds < 1 ? resolve(msg("< 1s")) : resolve(msg`${{ seconds: totalSeconds }}s`);
  }
  const totalMinutes = Math.round(totalSeconds / 60);
  if (totalMinutes < 60) {
    return resolve(msg`${{ minutes: totalMinutes }} min`);
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0
    ? resolve(msg`${{ hours }} hr`)
    : resolve(msg`${{ hours }} hr ${{ minutes }} min`);
}

function firstLine(value: string | null | undefined): string | null {
  if (!value) return null;
  const lines = value.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

export function mapRawStatusToAlmanac(status: string | undefined): AlmanacStatus | null {
  if (!status) return null;
  const normalized = status.trim().toLowerCase();
  if (
    normalized === "waiting" ||
    normalized === "awaiting_approval" ||
    normalized === "approval" ||
    normalized === "pending_approval" ||
    normalized === "needs_attention" ||
    normalized === "needs_you"
  ) {
    return "waiting";
  }
  if (
    normalized === "running" ||
    normalized === "preparing" ||
    normalized === "in_progress" ||
    normalized === "active" ||
    normalized === "queued" ||
    normalized === "starting" ||
    normalized === "started"
  ) {
    return "running";
  }
  if (
    normalized === "passed" ||
    normalized === "succeeded" ||
    normalized === "completed" ||
    normalized === "complete" ||
    normalized === "done" ||
    normalized === "ok"
  ) {
    return "passed";
  }
  if (
    normalized === "failed" ||
    normalized === "error" ||
    normalized === "errored" ||
    normalized === "declined"
  ) {
    return "failed";
  }
  if (
    normalized === "stopped" ||
    normalized === "cancelled" ||
    normalized === "canceled" ||
    normalized === "interrupted" ||
    normalized === "aborted"
  ) {
    return "stopped";
  }
  if (normalized === "paused" || normalized === "disabled") return "paused";
  if (normalized === "ready" || normalized === "idle" || normalized === "pending") return "ready";
  return null;
}

export function resolveOverviewRunStatus(
  row: AlmanacTask,
  activeRun: ScheduledTaskRunSummary | null,
  approval: AlmanacApproval | null,
): AlmanacStatus {
  if (activeRun) {
    if (approval !== null || activeRun.approvalCount > 0) return "waiting";
    const mapped = mapRawStatusToAlmanac(activeRun.status);
    if (mapped) return mapped;
  }
  return row.status;
}

export function statusChipMeta(
  status: AlmanacStatus,
  blockedByPolicy: string | undefined,
  resolve: MessageResolver = mSource,
): OverviewStatusMeta {
  if (blockedByPolicy) {
    return { tone: "fail", label: resolve(msg("Blocked")), icon: "shield" };
  }
  switch (status) {
    case "waiting":
      return { tone: "wait", label: resolve(msg("Needs you")), icon: "hourglass" };
    case "running":
      return { tone: "run", label: resolve(msg("Running")), icon: "loader" };
    case "passed":
      return { tone: "ok", label: resolve(msg("Completed")), icon: "check" };
    case "failed":
      return { tone: "fail", label: resolve(msg("Failed")), icon: "alert" };
    case "paused":
      return { tone: "mute", label: resolve(msg("Paused")), icon: "pause" };
    case "stopped":
      return { tone: "mute", label: resolve(msg("Stopped")), icon: "square" };
    case "ready":
      return { tone: "mute", label: resolve(msg("Ready")), icon: "clock" };
  }
}

export function isUnboundNewThread(task: Pick<ScheduledTask, "threadId" | "threadMode">): boolean {
  return task.threadId === null && scheduledTaskThreadMode(task) === "new_thread";
}

export function hasOpenableThread(
  row: AlmanacTask,
  activeRun: ScheduledTaskRunSummary | null,
): boolean {
  return Boolean(activeRun?.threadId || row.task.threadId);
}

export function formatRunCardHeading(
  activeRun: ScheduledTaskRunSummary | null,
  status: AlmanacStatus,
  nowMs: number,
  locale: string = getLocale(),
  timeZone?: string,
  resolve: MessageResolver = mSource,
): { readonly label: string; readonly title: string } {
  if (!activeRun) {
    return {
      label: status === "running" ? resolve(msg("Latest run")) : resolve(msg("History")),
      title: status === "running" ? resolve(msg("In progress")) : resolve(msg("No runs yet")),
    };
  }
  const startedMs = parseIsoMs(activeRun.startedAt);
  let label = resolve(msg("Run"));
  if (startedMs !== null) {
    const relation = dayRelation(startedMs, nowMs, timeZone);
    if (relation === "today") label = resolve(msg("Today's run"));
    else if (relation === "yesterday") label = resolve(msg("Yesterday's run"));
    else {
      const date = formatShortDate(startedMs, locale, timeZone);
      label = date ? resolve(msg`${{ date }} run`) : resolve(msg("Latest run"));
    }
  }
  return {
    label,
    title: resolve(msg`Run #${{ number: activeRun.number }}`),
  };
}

function buildWorkspaceNote(task: AlmanacTask["task"], resolve: MessageResolver = mSource): string {
  const mode = scheduledTaskThreadMode(task);
  const threadText =
    mode === "new_thread"
      ? task.threadId === null
        ? resolve(msg("Fresh thread"))
        : resolve(msg("Run thread"))
      : mode === "fresh_session"
        ? resolve(msg("Fresh session"))
        : resolve(msg("Bound thread"));

  const strategy = task.workspaceStrategy;
  if (strategy.type === "worktree") {
    const baseRef = "baseRef" in strategy && strategy.baseRef ? strategy.baseRef : null;
    return baseRef
      ? resolve(msg`${{ thread: threadText }} in a new worktree from ${{ base: baseRef }}`)
      : resolve(msg`${{ thread: threadText }} in a new worktree`);
  }
  if (strategy.type === "existing_worktree") {
    return resolve(msg`${{ thread: threadText }} in an existing worktree`);
  }
  return resolve(msg`${{ thread: threadText }} in the project root`);
}

export function sortOtherTasks(
  tasks: readonly AlmanacTask[],
  selectedKey: string,
): readonly AlmanacTask[] {
  return tasks
    .filter((row) => row.key !== selectedKey)
    .toSorted((left, right) => {
      const priorityDiff = STATUS_PRIORITY[left.status] - STATUS_PRIORITY[right.status];
      if (priorityDiff !== 0) return priorityDiff;

      const leftLatest = parseIsoMs(left.latest?.startedAt ?? left.task.lastRunAt);
      const rightLatest = parseIsoMs(right.latest?.startedAt ?? right.task.lastRunAt);
      if (leftLatest !== null || rightLatest !== null) {
        if (leftLatest === null) return 1;
        if (rightLatest === null) return -1;
        if (leftLatest !== rightLatest) return rightLatest - leftLatest;
      }

      const leftNext = parseIsoMs(left.task.nextRunAt);
      const rightNext = parseIsoMs(right.task.nextRunAt);
      if (leftNext !== null || rightNext !== null) {
        if (leftNext === null) return 1;
        if (rightNext === null) return -1;
        if (leftNext !== rightNext) return leftNext - rightNext;
      }

      return left.task.title.localeCompare(right.task.title);
    });
}

export function pickSecondaryPin(
  otherTasks: readonly AlmanacTask[],
  selectedMachine: string,
): AlmanacTask | null {
  const first = otherTasks[0];
  if (!first) return null;
  const firstPriority = STATUS_PRIORITY[first.status];
  const differentMachine = otherTasks.find(
    (row) => STATUS_PRIORITY[row.status] === firstPriority && row.machine !== selectedMachine,
  );
  return differentMachine ?? first;
}

function pinSubtitleForSelected(
  row: AlmanacTask,
  activeRun: ScheduledTaskRunSummary | null,
  status: AlmanacStatus,
  nowMs: number,
  locale: string,
  showZone: boolean,
  resolve: MessageResolver,
): string {
  if (row.task.blockedByPolicy) return resolve(msg("Blocked by policy"));
  if (status === "waiting") {
    return activeRun
      ? resolve(msg`Run #${{ number: activeRun.number }} needs you`)
      : resolve(msg("Needs your approval"));
  }
  if (status === "running") {
    return activeRun
      ? resolve(msg`Run #${{ number: activeRun.number }} running`)
      : resolve(msg("Running now"));
  }
  if (status === "failed") {
    return activeRun
      ? resolve(msg`Run #${{ number: activeRun.number }} failed`)
      : resolve(msg("Last run failed"));
  }
  if (status === "paused") return resolve(msg("Paused"));
  if (status === "passed") {
    return activeRun
      ? resolve(msg`Run #${{ number: activeRun.number }} completed`)
      : resolve(msg("Last run completed"));
  }
  if (status === "stopped") {
    return activeRun
      ? resolve(msg`Run #${{ number: activeRun.number }} stopped`)
      : resolve(msg("Last run stopped"));
  }
  const nextMs = parseIsoMs(row.task.nextRunAt);
  if (nextMs !== null && row.task.enabled) {
    const nextLabel = formatRunTimestamp(
      nextMs,
      nowMs,
      locale,
      row.timeZone,
      showZone,
      row.task.nextRunAt,
      resolve,
    );
    if (nextLabel) return resolve(msg`Next ${{ time: nextLabel }}`);
  }
  if (row.task.schedule.type === "webhook") return resolve(msg("Listening for webhooks"));
  return resolve(msg("No runs yet"));
}

function dotToneForStatus(
  status: AlmanacStatus,
  blockedByPolicy: string | undefined,
): OverviewChipTone {
  if (blockedByPolicy) return "fail";
  switch (status) {
    case "waiting":
      return "wait";
    case "running":
      return "run";
    case "passed":
      return "ok";
    case "failed":
      return "fail";
    case "paused":
    case "stopped":
    case "ready":
      return "mute";
  }
}

export function buildHeroContent(args: {
  readonly selected: AlmanacTask;
  readonly activeRun: ScheduledTaskRunSummary | null;
  readonly status: AlmanacStatus;
  readonly evidence: AlmanacEvidence;
  readonly otherTasks: readonly AlmanacTask[];
  readonly nowMs: number;
  readonly showZone: boolean;
  readonly locale?: string;
  readonly resolve?: MessageResolver;
}): OverviewHeroContent {
  const {
    selected,
    activeRun,
    status,
    evidence,
    otherTasks,
    nowMs,
    showZone,
    locale = getLocale(),
    resolve = mSource,
  } = args;

  const eyebrowIcon: OverviewEyebrowIcon = selected.task.blockedByPolicy
    ? "shield"
    : !selected.task.enabled
      ? "pause"
      : selected.task.schedule.type === "webhook"
        ? "webhook"
        : selected.task.schedule.type === "interval"
          ? "clock"
          : selected.task.schedule.type === "once"
            ? "calendar"
            : "sunrise";

  const eyebrowParts = [selected.scheduleLabel];
  if (selected.agent) eyebrowParts.push(selected.agent);
  if (!selected.task.enabled && !selected.task.blockedByPolicy) {
    eyebrowParts.push(resolve(msg("Paused")));
  }
  const eyebrowText = eyebrowParts.join(" · ");

  const startedMs = parseIsoMs(activeRun?.startedAt ?? selected.task.lastRunAt);
  const completedMs = parseIsoMs(activeRun?.completedAt);
  const nextMs = parseIsoMs(selected.task.nextRunAt);
  const startedLabel = formatRunTimestamp(
    startedMs,
    nowMs,
    locale,
    selected.timeZone,
    showZone,
    activeRun?.startedAt ?? selected.task.lastRunAt,
    resolve,
  );
  const nextLabel = formatRunTimestamp(
    nextMs,
    nowMs,
    locale,
    selected.timeZone,
    showZone,
    selected.task.nextRunAt,
    resolve,
  );
  const isLatestOrNoRun = activeRun === null || selected.latest?.runId === activeRun.runId;
  const errorLine = isLatestOrNoRun ? firstLine(selected.task.lastRunError) : null;
  const completedStepCount = evidence.steps.filter(
    (step) => mapRawStatusToAlmanac(step.status) === "passed",
  ).length;
  const unbound = isUnboundNewThread(selected.task);

  let lede: string;
  if (selected.task.blockedByPolicy) {
    lede = resolve(
      msg`Blocked on ${{ machine: selected.machine }}: ${{ reason: selected.task.blockedByPolicy }}`,
    );
  } else if (status === "waiting" && activeRun) {
    const startPart = startedLabel
      ? resolve(
          msg`Run #${{ number: activeRun.number }} started ${{ time: startedLabel }} on ${{ machine: selected.machine }}.`,
        )
      : resolve(
          msg`Run #${{ number: activeRun.number }} is active on ${{ machine: selected.machine }}.`,
        );
    const approvalPart = evidence.approval
      ? evidence.approval.title
      : activeRun.approvalCount > 1
        ? resolve(msg`${{ count: activeRun.approvalCount }} approvals are waiting for you.`)
        : resolve(msg("Waiting for your approval before continuing."));
    lede = `${startPart} ${approvalPart}`;
  } else if (status === "running" && activeRun) {
    const elapsed = formatDurationLabel(startedMs !== null ? nowMs - startedMs : null, resolve);
    const startPart = startedLabel
      ? resolve(
          msg`Run #${{ number: activeRun.number }} started ${{ time: startedLabel }} on ${{ machine: selected.machine }}.`,
        )
      : resolve(
          msg`Run #${{ number: activeRun.number }} is running on ${{ machine: selected.machine }}.`,
        );
    const progressPart =
      completedStepCount > 0
        ? resolve(
            msg`${plural(
              { count: completedStepCount },
              {
                one: "1 step completed so far.",
                other: gtPart`${{ count: completedStepCount }} steps completed so far.`,
              },
            )}`,
          )
        : elapsed
          ? resolve(msg`In progress for ${{ elapsed }}.`)
          : resolve(msg("Currently in progress."));
    lede = `${startPart} ${progressPart}`;
  } else if (status === "failed") {
    if (activeRun) {
      const prefix = startedLabel
        ? resolve(
            msg`Run #${{ number: activeRun.number }} failed on ${{ machine: selected.machine }} (${{ time: startedLabel }}).`,
          )
        : resolve(
            msg`Run #${{ number: activeRun.number }} failed on ${{ machine: selected.machine }}.`,
          );
      lede = errorLine
        ? `${prefix} ${errorLine}`
        : `${prefix} ${resolve(msg("Inspect the run to see what happened."))}`;
    } else {
      lede = errorLine
        ? resolve(msg`Last run failed on ${{ machine: selected.machine }}: ${{ error: errorLine }}`)
        : resolve(msg`Last run failed on ${{ machine: selected.machine }}.`);
    }
  } else if (status === "passed" && activeRun) {
    const elapsed = formatDurationLabel(
      startedMs !== null && completedMs !== null ? completedMs - startedMs : null,
      resolve,
    );
    const resultLine = firstLine(evidence.result);
    const base = startedLabel
      ? elapsed
        ? resolve(
            msg`Run #${{ number: activeRun.number }} completed on ${{ machine: selected.machine }} (${{ time: startedLabel }}, ${{ elapsed }}).`,
          )
        : resolve(
            msg`Run #${{ number: activeRun.number }} completed on ${{ machine: selected.machine }} (${{ time: startedLabel }}).`,
          )
      : resolve(
          msg`Run #${{ number: activeRun.number }} completed on ${{ machine: selected.machine }}.`,
        );
    const detail = evidence.steps.some((step) => stepKindFromStatus(step.status) === "fail")
      ? resolve(msg("A step failed. Open the run for details."))
      : resultLine;
    lede = detail ? `${base} ${detail}` : base;
  } else if (status === "stopped" && activeRun) {
    lede = startedLabel
      ? resolve(
          msg`Run #${{ number: activeRun.number }} stopped on ${{ machine: selected.machine }} (${{ time: startedLabel }}).`,
        )
      : resolve(
          msg`Run #${{ number: activeRun.number }} stopped on ${{ machine: selected.machine }}.`,
        );
  } else if (!selected.task.enabled) {
    lede = activeRun
      ? resolve(
          msg`Paused on ${{ machine: selected.machine }}. Showing run #${{ number: activeRun.number }} from ${{ time: startedLabel || resolve(msg("earlier")) }}.`,
        )
      : resolve(
          msg`Paused on ${{ machine: selected.machine }}. Resume this automation to put it back on schedule.`,
        );
  } else if (selected.task.schedule.type === "webhook") {
    lede = unbound
      ? resolve(
          msg`Listening for webhooks on ${{ machine: selected.machine }}. No runs yet; the first call starts a fresh thread.`,
        )
      : resolve(
          msg`Listening for webhooks on ${{ machine: selected.machine }}. No runs recorded yet.`,
        );
  } else if (nextLabel) {
    lede = unbound
      ? resolve(
          msg`No runs yet on ${{ machine: selected.machine }}. Next run ${{ time: nextLabel }}, starting a fresh thread.`,
        )
      : resolve(
          msg`No runs yet on ${{ machine: selected.machine }}. Next run ${{ time: nextLabel }}.`,
        );
  } else {
    lede = unbound
      ? resolve(
          msg`No runs yet on ${{ machine: selected.machine }}. The first run starts a fresh thread.`,
        )
      : resolve(msg`No runs yet on ${{ machine: selected.machine }}.`);
  }

  const primaryPin: OverviewHeroPin = {
    task: selected,
    targetView: selected.task.blockedByPolicy
      ? selected.canEdit
        ? "schedule"
        : "overview"
      : status === "waiting"
        ? "inbox"
        : activeRun
          ? "runs"
          : selected.task.schedule.type === "webhook"
            ? "webhook"
            : selected.canEdit
              ? "schedule"
              : "overview",
    targetRun: status === "waiting" ? null : activeRun,
    dotTone: dotToneForStatus(status, selected.task.blockedByPolicy),
    title: selected.machine,
    subtitle: pinSubtitleForSelected(selected, activeRun, status, nowMs, locale, showZone, resolve),
  };

  const secondaryRow = pickSecondaryPin(otherTasks, selected.machine);
  const secondaryPin: OverviewHeroPin | null = secondaryRow
    ? {
        task: secondaryRow,
        targetView: secondaryRow.status === "waiting" ? "inbox" : "overview",
        targetRun: null,
        dotTone: dotToneForStatus(secondaryRow.status, secondaryRow.task.blockedByPolicy),
        title: secondaryRow.machine,
        subtitle: secondaryRow.task.title,
      }
    : null;

  return { eyebrowIcon, eyebrowText, lede, primaryPin, secondaryPin };
}

function stepKindFromStatus(status: string | undefined): OverviewStepKind {
  const mapped = mapRawStatusToAlmanac(status);
  if (mapped === "passed") return "done";
  if (mapped === "waiting") return "wait";
  if (mapped === "running") return "run";
  if (mapped === "failed") return "fail";
  return "todo";
}

export function buildTimelineSteps(args: {
  readonly row: AlmanacTask;
  readonly activeRun: ScheduledTaskRunSummary | null;
  readonly status: AlmanacStatus;
  readonly evidence: AlmanacEvidence;
  readonly nowMs: number;
  readonly showZone: boolean;
  readonly locale?: string;
  readonly resolve?: MessageResolver;
}): readonly OverviewStep[] {
  const {
    row,
    activeRun,
    status,
    evidence,
    nowMs,
    showZone,
    locale = getLocale(),
    resolve = mSource,
  } = args;

  const steps: OverviewStep[] = [];
  const nextMs = parseIsoMs(row.task.nextRunAt);
  const nextInFuture =
    nextMs !== null && nextMs > nowMs && row.task.enabled && !row.task.blockedByPolicy;

  if (!activeRun) {
    if (row.task.blockedByPolicy) {
      steps.push({
        id: "blocked",
        kind: "fail",
        when: resolve(msg("Blocked")),
        title: resolve(msg("Blocked by policy")),
        subtitle: row.task.blockedByPolicy,
      });
    } else if (!row.task.enabled) {
      steps.push({
        id: "paused",
        kind: "todo",
        when: resolve(msg("Paused")),
        title: resolve(msg("Schedule is paused")),
        subtitle: resolve(msg("Resume to put this automation back on schedule.")),
        ...(row.canEdit ? { action: "resume" as const, actionLabel: resolve(msg("Resume")) } : {}),
      });
    } else {
      steps.push({
        id: "empty",
        kind: "todo",
        when: resolve(msg("Ready")),
        title: resolve(msg("No runs recorded yet")),
        subtitle: buildWorkspaceNote(row.task, resolve),
      });
    }

    if (nextInFuture && nextMs !== null) {
      steps.push({
        id: "next-run",
        kind: "todo",
        when: resolve(msg("Next")),
        title: resolve(msg("Next scheduled run")),
        subtitle: formatRunTimestamp(
          nextMs,
          nowMs,
          locale,
          row.timeZone,
          showZone,
          row.task.nextRunAt,
          resolve,
        ),
      });
    } else if (
      row.task.schedule.type === "webhook" &&
      row.task.enabled &&
      !row.task.blockedByPolicy
    ) {
      steps.push({
        id: "webhook-wait",
        kind: "todo",
        when: resolve(msg("Next")),
        title: resolve(msg("Waiting for a matching webhook")),
        subtitle: isUnboundNewThread(row.task)
          ? resolve(msg("First delivery opens a fresh thread."))
          : resolve(msg("Runs when a verified delivery arrives.")),
      });
    }
    return steps;
  }

  const startedMs = parseIsoMs(activeRun.startedAt);
  steps.push({
    id: "started",
    kind: "done",
    when: formatClockTime(startedMs, locale, row.timeZone, showZone, activeRun.startedAt),
    title: resolve(msg`Started on ${{ machine: row.machine }}`),
    subtitle: buildWorkspaceNote(row.task, resolve),
  });

  if (evidence.loading && evidence.steps.length === 0) {
    steps.push({
      id: "loading",
      kind: "run",
      when: "",
      title: resolve(msg("Loading run activity")),
      subtitle: resolve(msg`Fetching steps from ${{ machine: row.machine }}`),
    });
  }

  if (evidence.error) {
    steps.push({
      id: "evidence-error",
      kind: "fail",
      when: "",
      title: resolve(msg("Could not load run activity")),
      subtitle: evidence.error,
      action: "retry",
      actionLabel: resolve(msg("Retry")),
    });
  }

  for (let index = 0; index < evidence.steps.length; index++) {
    const step = evidence.steps[index];
    if (!step) continue;
    const stepMs = parseIsoMs(step.at);
    const currentApproval =
      step.approvalId && step.approvalId === evidence.approval?.id ? evidence.approval : null;
    const kind = currentApproval ? "wait" : stepKindFromStatus(step.status);
    const outputLine = firstLine(step.output);
    const duration = formatDurationLabel(step.durationMs, resolve);
    const subParts: string[] = [];
    if (duration) subParts.push(duration);
    if (outputLine) subParts.push(outputLine);
    const fallbackSub =
      kind === "wait"
        ? resolve(msg("Waiting for your approval"))
        : kind === "run"
          ? resolve(msg("Running"))
          : kind === "fail"
            ? resolve(msg("Failed"))
            : "";

    steps.push({
      id: `step-${index}`,
      kind,
      when: formatClockTime(stepMs, locale, row.timeZone, false, step.at),
      title: currentApproval?.title ?? step.title,
      subtitle: subParts.join(" · ") || fallbackSub,
      action: kind === "wait" ? "review" : step.output ? "inspect" : undefined,
      actionLabel: kind === "wait" ? resolve(msg("Review")) : undefined,
    });
  }

  if (evidence.approval) {
    const normalizedTitle = evidence.approval.title.trim().toLowerCase();
    const alreadyShown = steps.some(
      (step) => step.kind === "wait" && step.title.trim().toLowerCase() === normalizedTitle,
    );
    if (!alreadyShown) {
      const approvalMs = parseIsoMs(evidence.approval.at);
      steps.push({
        id: `approval-${evidence.approval.id}`,
        kind: "wait",
        when: formatClockTime(approvalMs, locale, row.timeZone, false, evidence.approval.at),
        title: evidence.approval.title,
        subtitle: firstLine(evidence.approval.detail) || resolve(msg("Waiting for your approval")),
        action: "review",
        actionLabel: resolve(msg("Review")),
      });
    }
  } else if (activeRun.approvalCount > 0 && !steps.some((step) => step.kind === "wait")) {
    steps.push({
      id: "approval-pending",
      kind: "wait",
      when: "",
      title:
        activeRun.approvalCount === 1
          ? resolve(msg("1 approval waiting"))
          : resolve(msg`${{ count: activeRun.approvalCount }} approvals waiting`),
      subtitle: resolve(msg("Waiting for your approval")),
      action: "review",
      actionLabel: resolve(msg("Review")),
    });
  }

  const isLatest = row.latest?.runId === activeRun.runId;
  const errorLine = isLatest ? firstLine(row.task.lastRunError) : null;
  const resultLine = firstLine(evidence.result);
  const completedMs = parseIsoMs(activeRun.completedAt);

  if (status === "failed") {
    const duplicate =
      errorLine !== null &&
      steps.some((step) => step.kind === "fail" && step.subtitle.includes(errorLine));
    if (!duplicate && (errorLine || resultLine || evidence.steps.length === 0)) {
      steps.push({
        id: "failed-summary",
        kind: "fail",
        when: formatClockTime(completedMs, locale, row.timeZone, false, activeRun.completedAt),
        title: resolve(msg("Run failed")),
        subtitle: errorLine || resultLine || resolve(msg("Open the run for details.")),
        action: "inspect",
      });
    }
  } else if (status === "stopped" && evidence.steps.length === 0) {
    steps.push({
      id: "stopped-summary",
      kind: "todo",
      when: formatClockTime(completedMs, locale, row.timeZone, false, activeRun.completedAt),
      title: resolve(msg("Run stopped")),
      subtitle: resultLine || resolve(msg("Stopped before completion.")),
    });
  } else if (resultLine && !steps.some((step) => step.kind === "fail")) {
    steps.push({
      id: "result-summary",
      kind: status === "passed" ? "done" : "todo",
      when: formatClockTime(completedMs, locale, row.timeZone, false, activeRun.completedAt),
      title: status === "passed" ? resolve(msg("Completed")) : resolve(msg("Latest note")),
      subtitle: resultLine,
      action: "inspect",
    });
  } else if (status === "passed" && evidence.steps.length === 0 && !evidence.loading) {
    const elapsed = formatDurationLabel(
      startedMs !== null && completedMs !== null ? completedMs - startedMs : null,
      resolve,
    );
    steps.push({
      id: "passed-summary",
      kind: "done",
      when: formatClockTime(completedMs, locale, row.timeZone, false, activeRun.completedAt),
      title: resolve(msg("Run finished")),
      subtitle: elapsed ? resolve(msg`Completed in ${{ elapsed }}`) : resolve(msg("Completed")),
    });
  }

  if (nextInFuture && nextMs !== null) {
    steps.push({
      id: "next-run",
      kind: "todo",
      when: resolve(msg("Next")),
      title: resolve(msg("Next scheduled run")),
      subtitle: formatRunTimestamp(
        nextMs,
        nowMs,
        locale,
        row.timeZone,
        showZone,
        row.task.nextRunAt,
        resolve,
      ),
    });
  }

  return steps;
}

export function buildRibbonModel(args: {
  readonly tasks: readonly AlmanacTask[];
  readonly nowMs: number;
  readonly viewerTimeZone: string | undefined;
  readonly showZone: boolean;
  readonly locale?: string;
  readonly resolve?: MessageResolver;
}): OverviewRibbonModel {
  const { tasks, nowMs, viewerTimeZone, showZone, locale = getLocale(), resolve = mSource } = args;

  const nowParts = datePartsInZone(nowMs, viewerTimeZone);
  const nowHour = nowParts ? nowParts.hour + nowParts.minute / 60 : 12;

  interface RawMarker {
    readonly id: string;
    readonly task: AlmanacTask;
    readonly run: ScheduledTaskRunSummary | null;
    readonly targetView: "overview" | "inbox" | "runs";
    readonly tone: OverviewChipTone | "next";
    readonly hour: number;
    readonly ms: number;
  }

  const rawMarkers: RawMarker[] = [];
  const seenRuns = new Set<string>();
  const taskHasMarkerAtMinute = new Set<string>();

  for (const row of tasks) {
    const candidates: ScheduledTaskRunSummary[] = [...row.runs];
    if (row.latest && !candidates.some((entry) => entry.runId === row.latest?.runId)) {
      candidates.push(row.latest);
    }

    for (const entry of candidates) {
      const dedupeKey = `${row.key}:${entry.runId}`;
      if (seenRuns.has(dedupeKey)) continue;
      seenRuns.add(dedupeKey);

      const startedMs = parseIsoMs(entry.startedAt);
      const completedMs = parseIsoMs(entry.completedAt);
      const plotMs =
        startedMs !== null && dayRelation(startedMs, nowMs, viewerTimeZone) === "today"
          ? startedMs
          : completedMs !== null && dayRelation(completedMs, nowMs, viewerTimeZone) === "today"
            ? completedMs
            : null;
      if (plotMs === null) continue;
      const parts = datePartsInZone(plotMs, viewerTimeZone);
      if (!parts) continue;

      const status = resolveOverviewRunStatus(row, entry, null);
      const tone = dotToneForStatus(status, row.task.blockedByPolicy);
      const minuteKey = `${row.key}:${parts.hour}:${parts.minute}`;
      taskHasMarkerAtMinute.add(minuteKey);

      rawMarkers.push({
        id: `run-${dedupeKey}`,
        task: row,
        run: entry,
        targetView: status === "waiting" ? "inbox" : "runs",
        tone,
        hour: parts.hour + parts.minute / 60,
        ms: plotMs,
      });
    }

    if (row.task.enabled && !row.task.blockedByPolicy) {
      const nextMs = parseIsoMs(row.task.nextRunAt);
      if (
        nextMs !== null &&
        nextMs > nowMs &&
        dayRelation(nextMs, nowMs, viewerTimeZone) === "today"
      ) {
        const parts = datePartsInZone(nextMs, viewerTimeZone);
        if (parts) {
          const minuteKey = `${row.key}:${parts.hour}:${parts.minute}`;
          if (!taskHasMarkerAtMinute.has(minuteKey)) {
            rawMarkers.push({
              id: `next-${row.key}`,
              task: row,
              run: null,
              targetView: "overview",
              tone: "next",
              hour: parts.hour + parts.minute / 60,
              ms: nextMs,
            });
          }
        }
      }
    }
  }

  rawMarkers.sort((left, right) => left.hour - right.hour);

  const hasAfterNine = rawMarkers.some((marker) => marker.hour > 9);
  const startHour = 0;
  const endHour = nowHour <= 9 && !hasAfterNine ? 9 : 24;
  const span = endHour - startHour;
  const toPercent = (hour: number) => Math.max(0, Math.min(100, ((hour - startHour) / span) * 100));

  const ticks: OverviewRibbonTick[] = [];
  const step = endHour === 9 ? 1 : 2;
  const labelStep = endHour === 9 ? 3 : 6;
  for (let hour = startHour; hour <= endHour; hour += step) {
    ticks.push({
      hour,
      leftPercent: toPercent(hour),
      label: hour % labelStep === 0 ? formatHourTick(hour, locale) : null,
    });
  }

  const bandStart = endHour === 9 ? 6.5 : Math.max(startHour, nowHour - 1);
  const bandEnd = endHour === 9 ? 9 : Math.min(endHour, nowHour + 2);
  const bandLeftPercent = toPercent(bandStart);
  const bandWidthPercent = Math.max(0, toPercent(bandEnd) - bandLeftPercent);

  const nowPercent = toPercent(nowHour);
  const nowLabel = formatCompactClock(nowMs, locale, viewerTimeZone);
  const nowLabelFlipped = nowPercent > 82;

  const placed: OverviewRibbonMarker[] = [];
  for (let index = 0; index < rawMarkers.length; index++) {
    const marker = rawMarkers[index];
    if (!marker) continue;
    const leftPercent = toPercent(marker.hour);
    let laneIndex = index % RIBBON_LANES.length;
    const nearbyCount = placed.filter(
      (item) => Math.abs(item.leftPercent - leftPercent) < 8,
    ).length;
    if (nearbyCount > 0) laneIndex = nearbyCount % RIBBON_LANES.length;
    const topPx = RIBBON_LANES[laneIndex] ?? 14;
    const timeText = formatClockTime(
      marker.ms,
      locale,
      viewerTimeZone,
      showZone && viewerTimeZone !== marker.task.timeZone,
      new Date(marker.ms).toISOString(),
    );
    const statusText =
      marker.tone === "next"
        ? resolve(msg("Scheduled"))
        : statusChipMeta(
            marker.run
              ? resolveOverviewRunStatus(marker.task, marker.run, null)
              : marker.task.status,
            marker.task.task.blockedByPolicy,
            resolve,
          ).label;
    const runPrefix = marker.run ? resolve(msg`Run #${{ number: marker.run.number }}`) : "";
    const detail = [marker.task.task.title, runPrefix, timeText, marker.task.machine, statusText]
      .filter((part) => part.length > 0)
      .join(" · ");

    placed.push({
      id: marker.id,
      task: marker.task,
      run: marker.run,
      targetView: marker.targetView,
      tone: marker.tone,
      leftPercent,
      topPx,
      ariaLabel: detail,
      title: detail,
    });
  }

  return {
    startHour,
    endHour,
    ticks,
    bandLeftPercent,
    bandWidthPercent,
    nowPercent,
    nowLabel,
    nowLabelFlipped,
    markers: placed,
  };
}

export function buildAgendaMeta(args: {
  readonly row: AlmanacTask;
  readonly nowMs: number;
  readonly viewerTimeZone: string | undefined;
  readonly showZone: boolean;
  readonly locale?: string;
  readonly resolve?: MessageResolver;
}): OverviewAgendaMeta {
  const { row, nowMs, viewerTimeZone, showZone, locale = getLocale(), resolve = mSource } = args;

  const lastRunIso = row.latest?.startedAt ?? row.task.lastRunAt;
  const lastRunMs = parseIsoMs(lastRunIso);
  const nextRunMs = parseIsoMs(row.task.nextRunAt);
  const timeZoneForRow = showZone ? row.timeZone : (viewerTimeZone ?? row.timeZone);
  const includeZone = showZone && row.timeZone !== viewerTimeZone;

  const errorLine = firstLine(row.task.lastRunError);
  let when = "";
  const parts: string[] = [];

  if (row.status === "running" && lastRunMs !== null) {
    const startText = formatClockTime(lastRunMs, locale, timeZoneForRow, includeZone, lastRunIso);
    if (startText) parts.push(resolve(msg`Since ${{ time: startText }}`));
    parts.push(row.machine);
    const elapsed = formatDurationLabel(nowMs - lastRunMs, resolve);
    when = elapsed ?? "";
  } else if (row.status === "paused") {
    parts.push(row.scheduleLabel);
    parts.push(row.machine);
    when = lastRunMs !== null ? formatShortDate(lastRunMs, locale, timeZoneForRow) : "";
  } else if (lastRunMs !== null) {
    const isToday = dayRelation(lastRunMs, nowMs, timeZoneForRow) === "today";
    when = isToday
      ? formatClockTime(lastRunMs, locale, timeZoneForRow, includeZone, lastRunIso)
      : formatShortDate(lastRunMs, locale, timeZoneForRow);
    parts.push(row.machine);
    if (row.status === "failed" && errorLine) {
      parts.push(errorLine);
    } else if (row.project) {
      parts.push(row.project);
    } else {
      parts.push(row.scheduleLabel);
    }
  } else {
    parts.push(row.scheduleLabel);
    parts.push(row.machine);
    if (row.task.enabled && !row.task.blockedByPolicy && nextRunMs !== null && nextRunMs > nowMs) {
      when =
        dayRelation(nextRunMs, nowMs, timeZoneForRow) === "today"
          ? formatClockTime(nextRunMs, locale, timeZoneForRow, includeZone, row.task.nextRunAt)
          : formatShortDate(nextRunMs, locale, timeZoneForRow);
    }
  }

  return {
    subtitle: parts.filter((part) => part.length > 0).join(" · "),
    when,
  };
}
