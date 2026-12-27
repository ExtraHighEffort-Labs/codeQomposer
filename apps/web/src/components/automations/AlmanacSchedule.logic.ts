import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import {
  ProviderInstanceId,
  clampManagedRuntimeMode,
  type EnvironmentId,
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ScheduledTask,
  type ScheduledTaskId,
  type ScheduledTaskThreadMode,
  type ScheduledTaskUpsertInput,
  type ThreadId,
  scheduledTaskThreadMode,
} from "@t3tools/contracts";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import { scheduledTaskPromptError } from "@t3tools/client-runtime/scheduled-task-prompt";
import { mSource, getLocale, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { weekdayShortLabel, type WorkspaceMode } from "../settings/scheduledTasksSettings.logic";

export type FixedTimeSchedule = Extract<ScheduledTask["schedule"], { readonly type: "fixed_time" }>;

export const ALMANAC_WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

const FALLBACK_IANA_ZONES = [
  "Etc/UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
  "America/Toronto",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Dublin",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Madrid",
  "Europe/Rome",
  "Europe/Amsterdam",
  "Europe/Stockholm",
  "Europe/Warsaw",
  "Europe/Athens",
  "Europe/Istanbul",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Shanghai",
  "Asia/Seoul",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Australia/Melbourne",
  "Pacific/Auckland",
] as const;

export interface AlmanacScheduleDraft {
  readonly title: string;
  readonly prompt: string;
  readonly timeOfDay: string;
  readonly weekdays: ReadonlySet<number>;
  /** Empty string follows the environment's default time zone. */
  readonly timeZone: string;
  readonly skipIfRunning: boolean;
  readonly projectId: string;
  readonly threadId: string;
  readonly savedThreadId: string;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly workspaceMode: WorkspaceMode;
  readonly baseRef: string;
  readonly startFromOrigin: boolean;
  readonly existingWorktreePath: string;
  readonly modelKey: string;
  readonly baseModelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

export type AlmanacScheduleField =
  | "timeOfDay"
  | "timeZone"
  | "weekdays"
  | "prompt"
  | "project"
  | "checkout"
  | "model";

export type AlmanacScheduleErrors = ReadonlyMap<AlmanacScheduleField, string>;

export type DstAdjustment = "none" | "spring_forward" | "fall_back";

export interface AlmanacRunPreview {
  readonly number: number;
  readonly iso: string;
  readonly weekday: string;
  readonly day: string;
  readonly month: string;
  readonly year: string;
  readonly time: string;
  readonly zoneAbbr: string;
  readonly dateKey: string;
  readonly dstAdjustment: DstAdjustment;
  readonly requestedTime: string;
}

export function splitModelKey(value: string): ModelSelection | null {
  const index = value.indexOf(":");
  if (index <= 0 || index === value.length - 1) return null;
  return {
    instanceId: ProviderInstanceId.make(value.slice(0, index)),
    model: value.slice(index + 1),
  };
}

function parseTimeOfDay(value: string): { hour: number; minute: number } | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

export function isValidIanaTimeZone(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /^[+-]/.test(trimmed)) return false;
  return Option.isSome(DateTime.zoneMakeNamed(trimmed));
}

export function listIanaTimeZones(
  extraZones: ReadonlyArray<string | null | undefined> = [],
): readonly string[] {
  const zones = new Set<string>();
  const supported =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  for (const zone of supported.length > 0 ? supported : FALLBACK_IANA_ZONES) {
    if (isValidIanaTimeZone(zone)) zones.add(zone);
  }
  for (const zone of extraZones) {
    const trimmed = zone?.trim();
    if (trimmed && isValidIanaTimeZone(trimmed)) zones.add(trimmed);
  }
  return [...zones].toSorted((left, right) => left.localeCompare(right));
}

export function resolveEffectiveTimeZone(
  scheduleTimeZone: string | undefined,
  machineTimeZone: string | undefined,
): string {
  if (scheduleTimeZone && isValidIanaTimeZone(scheduleTimeZone)) return scheduleTimeZone.trim();
  if (machineTimeZone && isValidIanaTimeZone(machineTimeZone)) return machineTimeZone.trim();
  return FALLBACK_IANA_ZONES[0];
}

export function formatTimeZoneLongLabel(timeZone: string, locale: string = getLocale()): string {
  if (timeZone === "Etc/UTC" || timeZone === "UTC" || timeZone === "GMT") return "UTC";
  try {
    return (
      new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "longGeneric" })
        .formatToParts(new Date(Date.UTC(2027, 0, 15, 12, 0)))
        .find((part) => part.type === "timeZoneName")?.value ?? timeZone
    );
  } catch {
    return timeZone;
  }
}

function formatTimeInZone(iso: string, timeZone: string, locale: string = getLocale()): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function formatDatePartsInZone(
  iso: string,
  timeZone: string,
  locale: string = getLocale(),
): { weekday: string; day: string; month: string; year: string; dateKey: string } {
  const date = new Date(iso);
  const parts = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const isoParts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const getIso = (type: Intl.DateTimeFormatPartTypes) =>
    isoParts.find((part) => part.type === type)?.value ?? "";
  return {
    weekday: get("weekday"),
    day: get("day"),
    month: get("month"),
    year: get("year"),
    dateKey: `${getIso("year")}-${getIso("month")}-${getIso("day")}`,
  };
}

function zoneWallParts(
  epochMs: number,
  zone: DateTime.TimeZone.Named,
): { year: number; month: number; day: number; hour: number; minute: number; weekDay: number } {
  return DateTime.toParts(DateTime.setZone(DateTime.makeUnsafe(epochMs), zone));
}

function detectDstAdjustment(
  candidateMs: number,
  zone: DateTime.TimeZone.Named,
  requested: { hour: number; minute: number },
): DstAdjustment {
  const parts = zoneWallParts(candidateMs, zone);
  if (parts.hour !== requested.hour || parts.minute !== requested.minute) {
    return "spring_forward";
  }
  const hourMs = 3_600_000;
  for (const delta of [-hourMs, hourMs]) {
    const neighbor = zoneWallParts(candidateMs + delta, zone);
    if (
      neighbor.year === parts.year &&
      neighbor.month === parts.month &&
      neighbor.day === parts.day &&
      neighbor.hour === requested.hour &&
      neighbor.minute === requested.minute
    ) {
      return "fall_back";
    }
  }
  return "none";
}

/**
 * Mirrors server `nextScheduledRunAt` using `DateTime.setParts` in the target IANA zone
 * so preview tickets match dispatch instants across DST transitions.
 */
export function nextFixedTimeRuns(
  input: {
    readonly timeOfDay: string;
    readonly weekdays: ReadonlyArray<number> | undefined;
    readonly timeZone: string | undefined;
    readonly machineTimeZone: string | undefined;
    readonly fromMs: number;
    readonly firstRunNumber: number;
    readonly count?: number;
  },
  locale: string = getLocale(),
): readonly AlmanacRunPreview[] {
  const parsed = parseTimeOfDay(input.timeOfDay);
  if (parsed === null) return [];
  const effectiveZone = resolveEffectiveTimeZone(input.timeZone, input.machineTimeZone);
  const zoneOption = DateTime.zoneMakeNamed(effectiveZone);
  if (Option.isNone(zoneOption)) return [];
  const zone = zoneOption.value;
  const count = input.count ?? 3;
  const allowed =
    input.weekdays && input.weekdays.length > 0 && input.weekdays.length < 7
      ? new Set(input.weekdays)
      : null;
  const zonedFrom = DateTime.setZone(DateTime.makeUnsafe(input.fromMs), zone);
  const seen = new Set<number>();
  const results: AlmanacRunPreview[] = [];
  const requestedTime = `${String(parsed.hour).padStart(2, "0")}:${String(parsed.minute).padStart(2, "0")}`;

  for (let offset = 0; offset <= 45 && results.length < count; offset += 1) {
    const candidate = DateTime.setParts(DateTime.add(zonedFrom, { days: offset }), {
      hour: parsed.hour,
      minute: parsed.minute,
      second: 0,
      millisecond: 0,
    });
    const candidateMs = DateTime.toEpochMillis(candidate);
    if (candidateMs <= input.fromMs || seen.has(candidateMs)) continue;
    const candidateParts = DateTime.toParts(candidate);
    if (allowed !== null && !allowed.has(candidateParts.weekDay)) continue;
    seen.add(candidateMs);
    const iso = DateTime.formatIso(DateTime.toUtc(candidate));
    const dateParts = formatDatePartsInZone(iso, effectiveZone, locale);
    results.push({
      number: input.firstRunNumber + results.length,
      iso,
      weekday: dateParts.weekday,
      day: dateParts.day,
      month: dateParts.month,
      year: dateParts.year,
      time: formatTimeInZone(iso, effectiveZone, locale),
      zoneAbbr: scheduleTimeZoneLabel(effectiveZone, iso) ?? effectiveZone,
      dateKey: dateParts.dateKey,
      dstAdjustment: detectDstAdjustment(candidateMs, zone, parsed),
      requestedTime,
    });
  }
  return results;
}

function normalizeWeekdaysForSchedule(
  weekdays: ReadonlySet<number>,
): ReadonlyArray<number> | undefined {
  const valid = [...weekdays].filter((day) => day >= 0 && day <= 6).toSorted((a, b) => a - b);
  if (valid.length === 0 || valid.length === 7) return undefined;
  return valid;
}

export function weekdaysKey(weekdays: ReadonlySet<number>): string {
  const normalized = normalizeWeekdaysForSchedule(weekdays);
  return normalized ? normalized.join(",") : "daily";
}

export function taskToAlmanacDraft(task: ScheduledTask): AlmanacScheduleDraft {
  const schedule = task.schedule;
  const weekdays =
    schedule.type === "fixed_time" && schedule.weekdays && schedule.weekdays.length > 0
      ? new Set(schedule.weekdays)
      : new Set([0, 1, 2, 3, 4, 5, 6]);
  return {
    title: task.title,
    prompt: task.prompt,
    timeOfDay: schedule.type === "fixed_time" ? schedule.timeOfDay.padStart(5, "0") : "09:00",
    weekdays,
    timeZone: schedule.type === "fixed_time" ? (schedule.timeZone ?? "") : "",
    skipIfRunning: schedule.type === "fixed_time" ? schedule.skipIfRunning === true : false,
    projectId: task.projectId,
    threadId: task.threadId ?? "",
    savedThreadId: task.threadId ?? "",
    threadMode: scheduledTaskThreadMode(task),
    workspaceMode: task.workspaceStrategy.type,
    baseRef: task.workspaceStrategy.type === "worktree" ? task.workspaceStrategy.baseRef : "",
    startFromOrigin:
      task.workspaceStrategy.type === "worktree"
        ? (task.workspaceStrategy.startFromOrigin ?? false)
        : true,
    existingWorktreePath:
      task.workspaceStrategy.type === "existing_worktree"
        ? task.workspaceStrategy.worktreePath
        : "",
    modelKey: `${task.modelSelection.instanceId}:${task.modelSelection.model}`,
    baseModelSelection: task.modelSelection,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
  };
}

export function toggleDraftWeekday(
  weekdays: ReadonlySet<number>,
  day: number,
): ReadonlySet<number> {
  if (day < 0 || day > 6) return weekdays;
  const next = new Set(weekdays);
  if (next.has(day)) {
    if (next.size <= 1) return weekdays;
    next.delete(day);
  } else {
    next.add(day);
  }
  return next;
}

export function describeRepeats(
  weekdays: ReadonlySet<number>,
  resolve: MessageResolver = mSource,
  locale: string = getLocale(),
): string {
  const normalized = normalizeWeekdaysForSchedule(weekdays);
  if (!normalized) return resolve(msg("Every day"));
  if (normalized.length === 5 && normalized.every((day) => day >= 1 && day <= 5)) {
    return resolve(msg("Every weekday"));
  }
  if (normalized.length === 2 && normalized[0] === 0 && normalized[1] === 6) {
    return resolve(msg("Weekends only"));
  }
  return normalized.map((day) => weekdayShortLabel(day, locale)).join(", ");
}

export function describeSkippedDays(
  weekdays: ReadonlySet<number>,
  resolve: MessageResolver = mSource,
  locale: string = getLocale(),
): string {
  const normalized = normalizeWeekdaysForSchedule(weekdays);
  if (!normalized) return resolve(msg("Runs every day"));
  const skipped = ALMANAC_WEEKDAY_ORDER.filter((day) => !normalized.includes(day));
  if (skipped.length === 2 && skipped.includes(0) && skipped.includes(6)) {
    return resolve(msg("Saturday and Sunday are skipped"));
  }
  const names = skipped.map((day) =>
    new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
      new Date(Date.UTC(2024, 0, 7 + day)),
    ),
  );
  if (names.length === 1) return resolve(msg`${{ day: names[0]! }} is skipped`);
  if (names.length === 2) {
    return resolve(msg`${{ first: names[0]! }} and ${{ second: names[1]! }} are skipped`);
  }
  return resolve(msg`${{ days: names.join(", ") }} are skipped`);
}

export function fixedScheduleFromDraft(draft: AlmanacScheduleDraft): FixedTimeSchedule | null {
  if (parseTimeOfDay(draft.timeOfDay) === null) return null;
  if (draft.timeZone.trim() && !isValidIanaTimeZone(draft.timeZone)) return null;
  const weekdays = normalizeWeekdaysForSchedule(draft.weekdays);
  const timeZone = draft.timeZone.trim();
  return {
    type: "fixed_time",
    timeOfDay: draft.timeOfDay.trim().padStart(5, "0"),
    ...(weekdays ? { weekdays } : {}),
    ...(timeZone ? { timeZone } : {}),
    ...(draft.skipIfRunning ? { skipIfRunning: true } : {}),
  };
}

export function validateAlmanacScheduleDraft(
  draft: AlmanacScheduleDraft,
  context: {
    readonly projectKnown: boolean;
    readonly modelKnown: boolean;
    readonly bound: boolean;
  },
  resolve: MessageResolver = mSource,
): AlmanacScheduleErrors {
  const errors = new Map<AlmanacScheduleField, string>();
  if (parseTimeOfDay(draft.timeOfDay) === null) {
    errors.set("timeOfDay", resolve(msg("Pick a valid time.")));
  }
  if (draft.timeZone.trim() && !isValidIanaTimeZone(draft.timeZone)) {
    errors.set("timeZone", resolve(msg("Choose a valid IANA time zone.")));
  }
  if (draft.weekdays.size === 0) {
    errors.set("weekdays", resolve(msg("Pick at least one day.")));
  }
  const promptError = scheduledTaskPromptError(draft.prompt, resolve);
  if (promptError) errors.set("prompt", promptError);
  if (!context.projectKnown) {
    errors.set("project", resolve(msg("Choose a project.")));
  }
  if (!context.bound && !context.modelKnown) {
    errors.set(
      "model",
      resolve(msg("No model is ready here. Sign in to a provider, then choose a model.")),
    );
  }
  if (draft.workspaceMode === "existing_worktree" && !draft.existingWorktreePath.trim()) {
    errors.set("checkout", resolve(msg("Enter the path of the checkout to run in.")));
  }
  return errors;
}

export function hasAlmanacScheduleChanges(
  draft: AlmanacScheduleDraft,
  baseline: AlmanacScheduleDraft,
): boolean {
  return (
    draft.title.trim() !== baseline.title.trim() ||
    draft.prompt.trim() !== baseline.prompt.trim() ||
    draft.timeOfDay.padStart(5, "0") !== baseline.timeOfDay.padStart(5, "0") ||
    weekdaysKey(draft.weekdays) !== weekdaysKey(baseline.weekdays) ||
    draft.timeZone.trim() !== baseline.timeZone.trim() ||
    draft.skipIfRunning !== baseline.skipIfRunning ||
    draft.projectId !== baseline.projectId ||
    draft.threadId !== baseline.threadId ||
    draft.threadMode !== baseline.threadMode ||
    draft.workspaceMode !== baseline.workspaceMode ||
    draft.baseRef.trim() !== baseline.baseRef.trim() ||
    draft.startFromOrigin !== baseline.startFromOrigin ||
    draft.existingWorktreePath.trim() !== baseline.existingWorktreePath.trim() ||
    draft.modelKey !== baseline.modelKey ||
    draft.runtimeMode !== baseline.runtimeMode ||
    draft.interactionMode !== baseline.interactionMode
  );
}

function resolveModelSelectionForSave(
  draft: AlmanacScheduleDraft,
  activeSelection: ModelSelection,
): ModelSelection {
  if (
    draft.baseModelSelection !== null &&
    draft.baseModelSelection.instanceId === activeSelection.instanceId &&
    draft.baseModelSelection.model === activeSelection.model
  ) {
    return draft.baseModelSelection;
  }
  return activeSelection;
}

function buildWorkspaceStrategyForSave(
  draft: AlmanacScheduleDraft,
  worktreeBaseRef: string,
): OrchestrationV2ThreadLaunchWorkspaceStrategy {
  if (draft.workspaceMode === "root") return { type: "root" };
  if (draft.workspaceMode === "existing_worktree") {
    return { type: "existing_worktree", worktreePath: draft.existingWorktreePath.trim() };
  }
  return {
    type: "worktree",
    baseRef: worktreeBaseRef,
    startFromOrigin: draft.startFromOrigin,
  };
}

export function buildAlmanacUpsertInput(params: {
  readonly taskId: ScheduledTaskId;
  readonly draft: AlmanacScheduleDraft;
  readonly schedule: FixedTimeSchedule;
  readonly enabled: boolean;
  readonly projectId: ProjectId;
  readonly activeSelection: ModelSelection;
  readonly worktreeBaseRef: string;
  readonly storedWorkspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  readonly hasCheckoutError: boolean;
  readonly offersThreadModes: boolean;
  readonly managedPolicy: ManagedPolicySummary | undefined;
}): ScheduledTaskUpsertInput {
  const { draft } = params;
  const bound = draft.threadId !== "";
  // Bound runs ignore workspace and model on execution; preserve stored values to avoid lossy saves.
  const modelSelection =
    bound && draft.baseModelSelection !== null
      ? draft.baseModelSelection
      : resolveModelSelectionForSave(draft, params.activeSelection);
  const workspaceStrategy =
    bound && !params.hasCheckoutError
      ? params.storedWorkspaceStrategy
      : buildWorkspaceStrategyForSave(draft, params.worktreeBaseRef);
  const runtimeMode =
    clampManagedRuntimeMode(params.managedPolicy, draft.runtimeMode) ?? draft.runtimeMode;
  return {
    id: params.taskId,
    requireExisting: true,
    title: draft.title.trim(),
    prompt: draft.prompt.trim(),
    enabled: params.enabled,
    schedule: params.schedule,
    projectId: params.projectId,
    threadId: bound ? (draft.threadId as ThreadId) : null,
    ...(draft.threadId === "" && draft.savedThreadId !== "" ? { unbindThread: true } : {}),
    ...(params.offersThreadModes ? { threadMode: draft.threadMode } : {}),
    workspaceStrategy,
    modelSelection,
    runtimeMode,
    interactionMode: draft.interactionMode,
    creationSource: "web",
  };
}

/**
 * Schedules belong to one environment's database and cannot move transparently across hosts.
 * Copies create a new unbound task on the destination without mutating or deleting the source.
 */
export function buildCopyToMachineInput(params: {
  readonly draft: AlmanacScheduleDraft;
  /** Copied too, so the task never runs without its check. */
  readonly gateScript: string | null;
  readonly schedule: FixedTimeSchedule;
  readonly startPaused: boolean;
  readonly destinationProjectId: ProjectId;
  readonly destinationModelSelection: ModelSelection;
  readonly destinationWorktreeBaseRef: string;
  readonly destinationOffersThreadModes: boolean;
  readonly destinationManagedPolicy: ManagedPolicySummary | undefined;
}): ScheduledTaskUpsertInput {
  const { draft } = params;
  const workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy =
    draft.workspaceMode === "root"
      ? { type: "root" }
      : {
          type: "worktree",
          baseRef: params.destinationWorktreeBaseRef,
          startFromOrigin: true,
        };
  const runtimeMode =
    clampManagedRuntimeMode(params.destinationManagedPolicy, draft.runtimeMode) ??
    draft.runtimeMode;
  return {
    title: draft.title.trim(),
    prompt: draft.prompt.trim(),
    enabled: !params.startPaused,
    schedule: params.schedule,
    projectId: params.destinationProjectId,
    threadId: null,
    ...(params.destinationOffersThreadModes ? { threadMode: "new_thread" as const } : {}),
    workspaceStrategy,
    modelSelection: params.destinationModelSelection,
    runtimeMode,
    interactionMode: draft.interactionMode,
    ...(params.gateScript === null ? {} : { gateScript: params.gateScript }),
    creationSource: "web",
  };
}

export function canSwitchEnvironmentSilently(
  sourceEnvironmentId: EnvironmentId,
  targetEnvironmentId: EnvironmentId,
): boolean {
  return sourceEnvironmentId === targetEnvironmentId;
}
