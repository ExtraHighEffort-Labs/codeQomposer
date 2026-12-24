import type {
  ScheduledTaskRunSummary,
  ScheduledTaskWebhookDeliverySummary,
} from "@t3tools/contracts";
import { mSource, getLocale, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type {
  AlmanacApproval,
  AlmanacInboxProps,
  AlmanacNotice,
  AlmanacPreferences,
  AlmanacTask,
} from "./AlmanacTypes";

export const MAX_EARLIER_ITEMS = 20;

export interface AlmanacInboxSkipped {
  readonly row: AlmanacTask;
  readonly delivery: ScheduledTaskWebhookDeliverySummary;
}

export type AlmanacInboxInputProps = AlmanacInboxProps & {
  readonly skipped?: readonly AlmanacInboxSkipped[] | undefined;
};

export type AlmanacInboxChannel = "inbox" | "notify";

export const ALMANAC_NOTICE_ORDER: readonly AlmanacNotice[] = [
  "approval",
  "failure",
  "finished",
  "skipped",
];

export type AlmanacInboxFocal =
  | {
      readonly kind: "approval";
      readonly row: AlmanacTask;
      readonly run: ScheduledTaskRunSummary | null;
      readonly approval: AlmanacApproval;
      readonly at: string | null;
    }
  | {
      readonly kind: "approval_unavailable";
      readonly row: AlmanacTask;
      readonly run: ScheduledTaskRunSummary | null;
      readonly at: string | null;
    }
  | {
      readonly kind: "loading";
      readonly row: AlmanacTask;
      readonly run: ScheduledTaskRunSummary | null;
      readonly at: string | null;
    }
  | {
      readonly kind: "error";
      readonly row: AlmanacTask;
      readonly run: ScheduledTaskRunSummary | null;
      readonly at: string | null;
      readonly error: string;
    }
  | {
      readonly kind: "failure";
      readonly row: AlmanacTask;
      readonly run: ScheduledTaskRunSummary | null;
      readonly at: string | null;
      readonly detail: string | null;
    }
  | {
      readonly kind: "done";
      readonly row: AlmanacTask;
      readonly run: ScheduledTaskRunSummary | null;
      readonly at: string | null;
      readonly detail: string | null;
    }
  | { readonly kind: "empty" };

export type AlmanacInboxEarlierItem =
  | {
      readonly key: string;
      readonly kind: "approval";
      readonly row: AlmanacTask;
      readonly run: ScheduledTaskRunSummary | null;
      readonly at: string | null;
    }
  | {
      readonly key: string;
      readonly kind: "failure";
      readonly row: AlmanacTask;
      readonly run: ScheduledTaskRunSummary | null;
      readonly at: string | null;
      readonly detail: string | null;
    }
  | {
      readonly key: string;
      readonly kind: "finished";
      readonly row: AlmanacTask;
      readonly run: ScheduledTaskRunSummary | null;
      readonly at: string | null;
    }
  | {
      readonly key: string;
      readonly kind: "skipped";
      readonly row: AlmanacTask;
      readonly delivery: ScheduledTaskWebhookDeliverySummary;
      readonly at: string | null;
    };

export interface AlmanacStepSummary {
  readonly passed: number;
  readonly total: number;
  readonly ticks: readonly ("done" | "pending")[];
}

export interface AlmanacInboxModel {
  readonly focal: AlmanacInboxFocal;
  readonly earlier: readonly AlmanacInboxEarlierItem[];
  readonly totalMatchingEarlier: number;
  readonly todayEarlierCount: number;
  readonly hiddenByPreferencesCount: number;
  readonly needsYouCount: number;
  readonly stepSummary: AlmanacStepSummary | null;
  readonly anyNotifyEnabled: boolean;
}

const FAILURE_STATUSES = new Set(["failed", "error"]);
const FINISHED_STATUSES = new Set(["completed", "succeeded", "passed", "done"]);
const MAX_VISIBLE_TICKS = 8;

function parseIsoMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isSameCalendarDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function isFailureStatus(status: string | null | undefined): boolean {
  return status !== null && status !== undefined && FAILURE_STATUSES.has(status.toLowerCase());
}

function isFinishedStatus(status: string | null | undefined): boolean {
  return status !== null && status !== undefined && FINISHED_STATUSES.has(status.toLowerCase());
}

function nonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function runTimestamp(run: ScheduledTaskRunSummary | null): string | null {
  if (!run) return null;
  return run.completedAt ?? run.startedAt;
}

function taskRunIdKey(rowKey: string, run: ScheduledTaskRunSummary | null): string {
  return `${rowKey}::${run ? run.runId : "task"}`;
}

function collectPool(props: AlmanacInboxInputProps): AlmanacInboxEarlierItem[] {
  const items: AlmanacInboxEarlierItem[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (item: AlmanacInboxEarlierItem) => {
    if (seenKeys.has(item.key)) return;
    seenKeys.add(item.key);
    items.push(item);
  };

  for (const row of props.tasks) {
    const latest = row.latest;

    // Surface older runs that still hold pending approvals even when a newer run exists.
    for (const run of row.runs) {
      if (run.approvalCount > 0 && run.runId !== latest?.runId) {
        pushUnique({
          key: `approval:${taskRunIdKey(row.key, run)}`,
          kind: "approval",
          row,
          run,
          at: run.startedAt,
        });
      }
    }

    if (latest) {
      if (latest.approvalCount > 0 || row.status === "waiting") {
        pushUnique({
          key: `approval:${taskRunIdKey(row.key, latest)}`,
          kind: "approval",
          row,
          run: latest,
          at: latest.startedAt,
        });
      } else if (isFailureStatus(latest.status) || row.status === "failed") {
        pushUnique({
          key: `failure:${taskRunIdKey(row.key, latest)}`,
          kind: "failure",
          row,
          run: latest,
          at: runTimestamp(latest) ?? row.task.lastRunAt,
          detail: nonEmpty(row.task.lastRunError),
        });
      } else if (isFinishedStatus(latest.status) || row.status === "passed") {
        pushUnique({
          key: `finished:${taskRunIdKey(row.key, latest)}`,
          kind: "finished",
          row,
          run: latest,
          at: runTimestamp(latest) ?? row.task.lastRunAt,
        });
      }
    } else if (row.status === "waiting") {
      pushUnique({
        key: `approval:${taskRunIdKey(row.key, null)}`,
        kind: "approval",
        row,
        run: null,
        at: row.task.lastRunAt,
      });
    } else if (row.status === "failed" || row.task.lastRunStatus === "failed") {
      pushUnique({
        key: `failure:${taskRunIdKey(row.key, null)}`,
        kind: "failure",
        row,
        run: null,
        at: row.task.lastRunAt,
        detail: nonEmpty(row.task.lastRunError),
      });
    } else if (row.status === "passed" && row.task.lastRunAt !== null) {
      pushUnique({
        key: `finished:${taskRunIdKey(row.key, null)}`,
        kind: "finished",
        row,
        run: null,
        at: row.task.lastRunAt,
      });
    }
  }

  for (const entry of props.skipped ?? []) {
    pushUnique({
      key: `skipped:${entry.row.key}:${entry.delivery.id}`,
      kind: "skipped",
      row: entry.row,
      delivery: entry.delivery,
      at: entry.delivery.receivedAt,
    });
  }

  items.sort((a, b) => {
    const aMs = parseIsoMs(a.at);
    const bMs = parseIsoMs(b.at);
    if (aMs !== null && bMs !== null) {
      if (bMs !== aMs) return bMs - aMs;
    } else if (aMs !== null) {
      return -1;
    } else if (bMs !== null) {
      return 1;
    }
    return a.key.localeCompare(b.key);
  });

  return items;
}

function resolveFocalRun(props: AlmanacInboxInputProps): ScheduledTaskRunSummary | null {
  if (props.run && props.run.taskId === props.selected.task.id) {
    return props.run;
  }
  return props.selected.latest;
}

function selectedFocal(
  props: AlmanacInboxInputProps,
  focalRun: ScheduledTaskRunSummary | null,
): AlmanacInboxFocal | null {
  const { selected, evidence } = props;

  if (evidence.approval !== null) {
    return {
      kind: "approval",
      row: selected,
      run: focalRun,
      approval: evidence.approval,
      at: evidence.approval.at ?? focalRun?.startedAt ?? selected.task.lastRunAt,
    };
  }

  if (evidence.loading) {
    return {
      kind: "loading",
      row: selected,
      run: focalRun,
      at: focalRun?.startedAt ?? selected.task.lastRunAt,
    };
  }

  if (evidence.error !== null) {
    return {
      kind: "error",
      row: selected,
      run: focalRun,
      at: runTimestamp(focalRun) ?? selected.task.lastRunAt,
      error: evidence.error,
    };
  }

  const explicitRun = props.run !== null && props.run.taskId === selected.task.id;
  if (explicitRun && focalRun !== null) {
    if (focalRun.approvalCount > 0) {
      return {
        kind: "approval_unavailable",
        row: selected,
        run: focalRun,
        at: focalRun.startedAt,
      };
    }
    if (isFailureStatus(focalRun.status)) {
      return {
        kind: "failure",
        row: selected,
        run: focalRun,
        at: runTimestamp(focalRun),
        detail: nonEmpty(evidence.result) ?? nonEmpty(selected.task.lastRunError),
      };
    }
    if (isFinishedStatus(focalRun.status)) {
      return {
        kind: "done",
        row: selected,
        run: focalRun,
        at: runTimestamp(focalRun),
        detail: nonEmpty(evidence.result),
      };
    }
  } else {
    if (selected.status === "waiting" || (focalRun?.approvalCount ?? 0) > 0) {
      return {
        kind: "approval_unavailable",
        row: selected,
        run: focalRun,
        at: focalRun?.startedAt ?? selected.task.lastRunAt,
      };
    }
    if (
      selected.status === "failed" ||
      isFailureStatus(focalRun?.status) ||
      (focalRun === null && selected.task.lastRunStatus === "failed")
    ) {
      return {
        kind: "failure",
        row: selected,
        run: focalRun,
        at: runTimestamp(focalRun) ?? selected.task.lastRunAt,
        detail: nonEmpty(selected.task.lastRunError) ?? nonEmpty(evidence.result),
      };
    }
    if (
      selected.status === "passed" ||
      isFinishedStatus(focalRun?.status) ||
      (focalRun === null &&
        selected.task.lastRunStatus === "succeeded" &&
        selected.task.lastRunAt !== null)
    ) {
      return {
        kind: "done",
        row: selected,
        run: focalRun,
        at: runTimestamp(focalRun) ?? selected.task.lastRunAt,
        detail: nonEmpty(evidence.result),
      };
    }
  }

  return null;
}

function selectFocal(
  props: AlmanacInboxInputProps,
  focalRun: ScheduledTaskRunSummary | null,
  enabledPool: readonly AlmanacInboxEarlierItem[],
): AlmanacInboxFocal {
  const selected = selectedFocal(props, focalRun);
  if (selected) {
    switch (selected.kind) {
      case "approval":
      case "approval_unavailable":
        if (props.preferences.approval.inbox) return selected;
        break;
      case "failure":
        if (props.preferences.failure.inbox) return selected;
        break;
      case "done":
        if (props.preferences.finished.inbox) return selected;
        break;
      default:
        return selected;
    }
  }

  const fallbackFailure = enabledPool.find((item) => item.kind === "failure");
  if (fallbackFailure) {
    return {
      kind: "failure",
      row: fallbackFailure.row,
      run: fallbackFailure.run,
      at: fallbackFailure.at,
      detail: fallbackFailure.detail,
    };
  }

  const fallbackDone = enabledPool.find((item) => item.kind === "finished");
  if (fallbackDone) {
    return {
      kind: "done",
      row: fallbackDone.row,
      run: fallbackDone.run,
      at: fallbackDone.at,
      detail: null,
    };
  }

  return { kind: "empty" };
}

function focalExclusionKey(focal: AlmanacInboxFocal): string | null {
  if (focal.kind === "empty" || focal.kind === "loading" || focal.kind === "error") {
    return null;
  }
  return taskRunIdKey(focal.row.key, focal.run);
}

function summarizeSteps(steps: AlmanacInboxProps["evidence"]["steps"]): AlmanacStepSummary | null {
  if (steps.length === 0) return null;
  let passed = 0;
  for (const step of steps) {
    if (isFinishedStatus(step.status)) {
      passed += 1;
    }
  }
  const tickCount = Math.min(steps.length, MAX_VISIBLE_TICKS);
  const doneTicks =
    steps.length <= MAX_VISIBLE_TICKS ? passed : Math.round((passed / steps.length) * tickCount);
  const ticks: ("done" | "pending")[] = Array.from({ length: tickCount }, (_, index) =>
    index < doneTicks ? "done" : "pending",
  );
  return { passed, total: steps.length, ticks };
}

function focalNeedsYou(focal: AlmanacInboxFocal): boolean {
  return (
    focal.kind === "approval" || focal.kind === "approval_unavailable" || focal.kind === "failure"
  );
}

export function deriveAlmanacInboxModel(props: AlmanacInboxInputProps): AlmanacInboxModel {
  const pool = collectPool(props);
  const enabledPool = pool.filter((item) => props.preferences[item.kind].inbox);
  const focalRun = resolveFocalRun(props);
  const focal = selectFocal(props, focalRun, enabledPool);
  const excludedKey = focalExclusionKey(focal);

  const withoutFocal = pool.filter((item) => {
    if (item.kind === "skipped") return true;
    return excludedKey === null || taskRunIdKey(item.row.key, item.run) !== excludedKey;
  });

  const matchingEarlier = withoutFocal.filter((item) => props.preferences[item.kind].inbox);
  const hiddenByPreferencesCount = withoutFocal.length - matchingEarlier.length;

  let todayEarlierCount = 0;
  for (const item of matchingEarlier) {
    const ms = parseIsoMs(item.at);
    if (ms !== null && isSameCalendarDay(ms, props.now)) {
      todayEarlierCount += 1;
    }
  }

  let needsYouCount = focalNeedsYou(focal) ? 1 : 0;
  for (const item of matchingEarlier) {
    if (item.kind === "approval" || item.kind === "failure") {
      needsYouCount += 1;
    }
  }

  const focalUsesSelectedEvidence =
    focal.kind !== "empty" &&
    focal.row.key === props.selected.key &&
    (focal.run?.runId ?? null) === (focalRun?.runId ?? null);

  const stepSummary = focalUsesSelectedEvidence ? summarizeSteps(props.evidence.steps) : null;

  const anyNotifyEnabled = ALMANAC_NOTICE_ORDER.some((notice) => props.preferences[notice].notify);

  return {
    focal,
    earlier: matchingEarlier.slice(0, MAX_EARLIER_ITEMS),
    totalMatchingEarlier: matchingEarlier.length,
    todayEarlierCount,
    hiddenByPreferencesCount,
    needsYouCount,
    stepSummary,
    anyNotifyEnabled,
  };
}

export function canDecideApproval(props: AlmanacInboxInputProps): boolean {
  return (
    props.preferences.approval.inbox &&
    props.evidence.approval !== null &&
    props.evidence.approval.canDecide &&
    !props.busy &&
    !props.evidence.busy
  );
}

export function canRetryTask(row: AlmanacTask, busy: boolean): boolean {
  return row.canRun && !row.task.blockedByPolicy && !busy;
}

export function isCommandDetail(detail: string): boolean {
  const trimmed = detail.trim();
  if (trimmed.length === 0 || trimmed.length > 100) return false;
  if (trimmed.includes("\n")) return false;
  return !/[.!?]$/.test(trimmed);
}

export function updateAlmanacPreference(
  preferences: AlmanacPreferences,
  notice: AlmanacNotice,
  channel: AlmanacInboxChannel,
  checked: boolean,
): AlmanacPreferences {
  const current = preferences[notice];
  return {
    ...preferences,
    [notice]: {
      ...current,
      [channel]: checked,
    },
  };
}

export function formatInboxDay(now: number, locale: string = getLocale()): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date(now));
}

export function formatInboxTime(
  at: string | null | undefined,
  now: number,
  timeZone?: string,
  locale: string = getLocale(),
): string | null {
  const ms = parseIsoMs(at);
  if (ms === null) return null;
  const sameDay = isSameCalendarDay(ms, now);
  const options: Intl.DateTimeFormatOptions = sameDay
    ? { hour: "numeric", minute: "2-digit" }
    : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };

  if (timeZone) {
    try {
      const dateKey = new Intl.DateTimeFormat("en-CA", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        timeZone,
      });
      const zonedOptions: Intl.DateTimeFormatOptions =
        dateKey.format(new Date(ms)) === dateKey.format(new Date(now))
          ? { hour: "numeric", minute: "2-digit", timeZone }
          : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone };
      return new Intl.DateTimeFormat(locale, zonedOptions).format(new Date(ms));
    } catch {
      // Invalid IANA zone falls back to the viewer's local time zone.
    }
  }
  return new Intl.DateTimeFormat(locale, options).format(new Date(ms));
}

export function describeSkippedOutcome(
  delivery: ScheduledTaskWebhookDeliverySummary,
  resolve: MessageResolver = mSource,
): { readonly chip: string; readonly tone: "mute" | "wait"; readonly detail: string } {
  const err = nonEmpty(delivery.error);
  switch (delivery.outcome) {
    case "duplicate":
      return {
        chip: resolve(msg("Duplicate")),
        tone: "mute",
        detail: err ?? resolve(msg("Ignored as a repeat delivery.")),
      };
    case "coalesced":
      return {
        chip: resolve(msg("Coalesced")),
        tone: "mute",
        detail: err ?? resolve(msg("Combined into an earlier delivery window.")),
      };
    case "rejected_signature":
      return {
        chip: resolve(msg("Rejected")),
        tone: "wait",
        detail: err ?? resolve(msg("Signature verification failed.")),
      };
    case "disabled":
      return {
        chip: resolve(msg("Paused")),
        tone: "mute",
        detail: err ?? resolve(msg("Skipped while this automation was paused.")),
      };
    case "rate_limited":
      return {
        chip: resolve(msg("Rate limited")),
        tone: "wait",
        detail: err ?? resolve(msg("Skipped because the webhook hit its rate limit.")),
      };
    case "expired":
      return {
        chip: resolve(msg("Expired")),
        tone: "mute",
        detail: err ?? resolve(msg("Skipped because the delivery arrived too late.")),
      };
    case "filtered":
      return {
        chip: resolve(msg("Filtered")),
        tone: "mute",
        detail: err ?? resolve(msg("Skipped because the webhook filters did not match.")),
      };
    default:
      return {
        chip: resolve(msg("Skipped")),
        tone: "mute",
        detail: err ?? resolve(msg`Delivery outcome: ${{ outcome: delivery.outcome }}.`),
      };
  }
}
