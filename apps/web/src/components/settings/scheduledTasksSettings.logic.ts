import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { isWebhookDedupeTemplate } from "@t3tools/contracts";
import {
  EnvironmentId,
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  MAX_WEBHOOK_FILTERS,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  type ProjectId,
  ScheduledTaskId,
  type ScheduledTask,
  type ScheduledTaskSchedule,
  type ScheduledTaskThreadMode,
  type ScheduledTaskSendMode,
  type ScheduledTaskUpsertSchedule,
  scheduledTaskThreadMode,
  type ModelSelection,
  type RuntimeMode,
  type ProviderInteractionMode,
} from "@t3tools/contracts";
import {
  parseMaxDeliveryAge,
  parseWebhookFilterDrafts,
  webhookDedupeDraft,
  webhookDedupeDraftChanged,
  webhookFilterDrafts,
  webhookFilterDraftsChanged,
  type WebhookDedupeDraft,
  type WebhookFilterDraft,
} from "@t3tools/client-runtime/scheduled-task-webhook";
import type { ScheduledTaskTemplate } from "@t3tools/client-runtime/scheduled-task-templates";
import { scheduledTaskPromptError } from "@t3tools/client-runtime/scheduled-task-prompt";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import { weekdayShortLabel as sharedWeekdayShortLabel } from "@t3tools/client-runtime/weekday-label";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { msg, plural, part, type Msg, mSource, getLocale } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { formatDateTimeTimestamp, formatTimeOfDay } from "../../timestampFormat";

import type { ResolvedSettingsScope } from "./settingsScope";

/** Abbreviated weekday name, 0 = Sunday. */
export function weekdayShortLabel(day: number, locale: string = getLocale()): string {
  return sharedWeekdayShortLabel(day, locale);
}

export function scheduleLabel(
  schedule: ScheduledTaskSchedule,
  timestampFormat: TimestampFormat,
  timeZone?: string,
  runAt?: string | null,
  resolve: MessageResolver = mSource,
  locale: string = getLocale(),
): string {
  if (schedule.type === "webhook") return resolve(msg("When a service calls"));
  if (schedule.type === "once") {
    return resolve(
      msg`Once, ${{ time: formatDateTimeTimestamp(schedule.runAt, timestampFormat) }}`,
    );
  }
  if (schedule.type === "interval") {
    const minutes = schedule.everyMs / 60_000;
    if (!Number.isInteger(minutes))
      return resolve(msg`Every ${{ seconds: Math.round(schedule.everyMs / 1000) }} seconds`);
    return minutes >= 60 && minutes % 60 === 0
      ? resolve(
          msg`${plural(
            { hours: minutes / 60 },
            {
              one: "Every hour",
              other: part`Every ${{ hours: minutes / 60 }} hours`,
            },
          )}`,
        )
      : resolve(
          msg`${plural(
            { minutes },
            {
              one: "Every minute",
              other: part`Every ${{ minutes }} minutes`,
            },
          )}`,
        );
  }
  const weekdays = [...new Set(schedule.weekdays ?? [])]
    .filter((day) => day >= 0 && day <= 6)
    .toSorted((a, b) => a - b);
  const time = formatTimeOfDay(schedule.timeOfDay, timestampFormat);
  const zone = scheduleTimeZoneLabel(schedule.timeZone ?? timeZone, runAt);
  if (weekdays.length === 0 || weekdays.length === 7) {
    return zone === undefined
      ? resolve(msg`Every day at ${{ time }}`)
      : resolve(msg`Every day at ${{ time }} ${{ zone }}`);
  }
  if (weekdays.length === 5 && weekdays.every((day) => day >= 1 && day <= 5)) {
    return zone === undefined
      ? resolve(msg`Weekdays at ${{ time }}`)
      : resolve(msg`Weekdays at ${{ time }} ${{ zone }}`);
  }
  const days = weekdays.map((day) => weekdayShortLabel(day, locale)).join(", ");
  return zone === undefined
    ? resolve(msg`${{ days }} at ${{ time }}`)
    : resolve(msg`${{ days }} at ${{ time }} ${{ zone }}`);
}

export function matchesScheduledTaskScope(
  scope: ResolvedSettingsScope,
  environmentId: EnvironmentId,
  projectId: ProjectId,
): boolean {
  if (scope.kind === "unavailable" || !scope.environmentIds.includes(environmentId)) return false;
  if (scope.kind === "project" || scope.kind === "checkout") {
    return scope.members.some(
      (member) => member.environmentId === environmentId && member.id === projectId,
    );
  }
  return true;
}

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeScheduledTaskId = Schema.decodeUnknownOption(ScheduledTaskId);

export function validateScheduledTasksSearch(raw: Record<string, unknown>): {
  environmentId?: EnvironmentId | undefined;
  taskId?: ScheduledTaskId | undefined;
} {
  // A present but invalid key decodes to explicit undefined so the router's search merge cannot
  // keep the raw value; an absent key stays absent so retainSettingsScope still carries the scope.
  return {
    ...(Object.hasOwn(raw, "environmentId")
      ? { environmentId: Option.getOrUndefined(decodeEnvironmentId(raw.environmentId)) }
      : {}),
    ...(Object.hasOwn(raw, "taskId")
      ? { taskId: Option.getOrUndefined(decodeScheduledTaskId(raw.taskId)) }
      : {}),
  };
}

export type ScheduleMode = "fixed" | "once" | "interval" | "webhook";
export type WorkspaceMode = "root" | "worktree" | "existing_worktree";

export interface DraftState extends WebhookDedupeDraft {
  readonly editingId: string | null;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly scheduleMode: ScheduleMode;
  readonly intervalMinutes: string;
  readonly timeOfDay: string;
  /** Local date and time as a `datetime-local` input value, such as 2026-11-02T15:00. */
  readonly runAt: string;
  /** The stored ISO run time, sent back unchanged when the field was not edited. */
  readonly savedRunAt: string;
  readonly weekdays: ReadonlySet<number>;
  readonly timeZone?: string | undefined;
  readonly skipIfRunning?: boolean | undefined;
  readonly projectId: string;
  readonly threadId: string;
  /** The thread the form opened with, so a save can tell a cleared destination from an unbound one. */
  readonly savedThreadId: string;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly sendMode: ScheduledTaskSendMode;
  readonly workspaceMode: WorkspaceMode;
  readonly baseRef: string;
  readonly startFromOrigin: boolean;
  readonly existingWorktreePath: string;
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly gateScript: string;
  readonly signatureEnabled: boolean;
  readonly signatureHeader: string;
  readonly signatureEncoding: "hex" | "base64";
  readonly signaturePrefix: string;
  /** Write-only: empty keeps the secret already stored on the server. */
  readonly signatureSecret: string;
  readonly maxDeliveryAgeMinutes: string;
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
  /** The filter rows the form opened with. */
  readonly savedFilters: ReadonlyArray<WebhookFilterDraft>;
}

export const WEBHOOK_SIGNATURE_DEFAULTS = {
  signatureHeader: "x-hub-signature-256",
  signatureEncoding: "hex",
  signaturePrefix: "sha256=",
} as const;

export function scheduledTaskExampleDraft(
  { schedule, title, description }: ScheduledTaskTemplate,
  resolve: MessageResolver = mSource,
): Partial<DraftState> {
  return {
    ...(schedule.type === "interval"
      ? { scheduleMode: "interval", intervalMinutes: String(schedule.everyMs / 60_000) }
      : {
          scheduleMode: "fixed",
          timeOfDay: schedule.timeOfDay,
          weekdays: new Set(schedule.weekdays ?? []),
        }),
    title: resolve(title),
    prompt: description,
  };
}

/** Formats a date as a `datetime-local` input value in the browser's time zone. */
export function toDateTimeLocalValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A field of the task form that can be wrong. Filter rows are named by their own id. */
export type TaskDraftField =
  | "title"
  | "prompt"
  | "project"
  | "checkout"
  | "scheduleMode"
  | "runAt"
  | "timeOfDay"
  | "interval"
  | "model"
  | "maxAge"
  | "filters"
  | "replayKey"
  | "coalesceKey"
  | "coalesceWindow"
  | "signatureHeader"
  | "signatureSecret"
  | `filterPath:${string}`
  | `filterValue:${string}`;

/** What is wrong with each field and how to fix it. A field that is fine has no entry. */
export type TaskDraftErrors = ReadonlyMap<TaskDraftField, string>;

/** Fields kept under Advanced, which opens when one of them is wrong. */
export function isAdvancedTaskField(field: TaskDraftField): boolean {
  return (
    field === "maxAge" ||
    field === "filters" ||
    field === "replayKey" ||
    field === "coalesceKey" ||
    field === "coalesceWindow" ||
    field === "signatureHeader" ||
    field === "signatureSecret" ||
    field.startsWith("filterPath:") ||
    field.startsWith("filterValue:")
  );
}

function webhookFilterErrors(
  filters: ReadonlyArray<WebhookFilterDraft>,
  resolve: MessageResolver,
): ReadonlyArray<readonly [TaskDraftField, string]> {
  const tooMany: ReadonlyArray<readonly [TaskDraftField, string]> =
    filters.length > MAX_WEBHOOK_FILTERS
      ? [["filters", resolve(msg`Use at most ${{ max: MAX_WEBHOOK_FILTERS }} filters.`)]]
      : [];
  return [
    ...tooMany,
    ...filters.flatMap((filter): ReadonlyArray<readonly [TaskDraftField, string]> => {
      if (!("error" in parseWebhookFilterDrafts([filter]))) return [];
      // Only the path is read when a filter asks whether something exists.
      return "error" in parseWebhookFilterDrafts([{ ...filter, op: "exists" }])
        ? [
            [
              `filterPath:${filter.id}`,
              resolve(msg("Start with body, headers or query, such as body.action.")),
            ],
          ]
        : [
            [
              `filterValue:${filter.id}`,
              resolve(
                filter.op === "in"
                  ? msg("Enter at least one value.")
                  : msg("Enter the value to compare."),
              ),
            ],
          ];
    }),
  ];
}

/** Untouched filters stay with the server, so an older rule's leftovers do not block a save. */
function sendsWebhookFilters(draft: DraftState, sendWebhookSettings: boolean): boolean {
  return sendWebhookSettings || webhookFilterDraftsChanged(draft.savedFilters, draft.filters);
}

function scheduleDraftErrors(
  draft: DraftState,
  sendWebhookSettings: boolean,
  resolve: MessageResolver = mSource,
): TaskDraftErrors {
  const errors = new Map<TaskDraftField, string>();
  if (draft.scheduleMode === "once") {
    const runAt = new Date(draft.runAt);
    if (Number.isNaN(runAt.getTime())) {
      errors.set("runAt", resolve(msg("Pick a date and time.")));
    } else if (toDateTimeLocalValue(runAt) !== draft.runAt) {
      // A time skipped by a daylight saving change parses to a different clock time.
      errors.set(
        "runAt",
        resolve(msg("Clocks skip that time in your time zone. Pick another one.")),
      );
    }
    return errors;
  }
  if (draft.scheduleMode === "fixed") {
    if (!draft.timeOfDay) errors.set("timeOfDay", resolve(msg("Pick a time.")));
    return errors;
  }
  if (draft.scheduleMode === "interval") {
    const everyMs = intervalDraftMs(draft);
    if (!Number.isSafeInteger(everyMs) || everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS)
      errors.set("interval", resolve(msg("Enter at least 1 minute.")));
    return errors;
  }
  if (parseMaxDeliveryAge(draft.maxDeliveryAgeMinutes) === undefined)
    errors.set(
      "maxAge",
      resolve(
        msg`Enter whole minutes from 1 to ${{ max: MAX_WEBHOOK_DELIVERY_AGE_MINUTES }}, or leave it blank.`,
      ),
    );
  if (sendsWebhookFilters(draft, sendWebhookSettings))
    for (const [field, message] of webhookFilterErrors(draft.filters, resolve))
      errors.set(field, message);
  for (const [field, value, example] of [
    ["replayKey", draft.replayKey, "{{headers.delivery-id}}"],
    ["coalesceKey", draft.coalesceKey, "{{body.id}}"],
  ] as const) {
    if (value.trim() && !isWebhookDedupeTemplate(value.trim()))
      errors.set(
        field,
        resolve(msg`Name a part of the request, such as ${{ example }}, or leave it blank.`),
      );
  }
  const window = draft.coalesceWindowSeconds.trim();
  if (window && (!Number.isInteger(Number(window)) || Number(window) < 10 || Number(window) > 3600))
    errors.set(
      "coalesceWindow",
      resolve(msg("Enter whole seconds from 10 to 3600, or leave it blank.")),
    );
  return errors;
}

/** Everything that keeps a draft from being saved, by the field that fixes it. */
export function scheduledTaskDraftErrors(
  draft: DraftState,
  context: {
    readonly projectKnown: boolean;
    readonly modelKnown: boolean;
    readonly offersOnce: boolean;
    /** The server already keeps a signing secret for this task. */
    readonly hasStoredSecret: boolean;
    /** Nothing stored is the form's to keep, so its filters must be valid even if untouched. */
    readonly sendWebhookSettings: boolean;
  },
  resolve: MessageResolver = mSource,
): TaskDraftErrors {
  const errors = new Map(scheduleDraftErrors(draft, context.sendWebhookSettings, resolve));
  if (!draft.title.trim()) errors.set("title", resolve(msg("Give the task a name.")));
  const promptError = scheduledTaskPromptError(draft.prompt, resolve);
  if (promptError) errors.set("prompt", promptError);
  if (!context.projectKnown) errors.set("project", resolve(msg("Choose a project.")));
  if (!context.modelKnown)
    errors.set(
      "model",
      resolve(msg("No model is ready here. Sign in to a provider, then choose a model.")),
    );
  if (draft.workspaceMode === "existing_worktree" && !draft.existingWorktreePath.trim())
    errors.set("checkout", resolve(msg("Enter the path of the checkout to run in.")));
  if (draft.scheduleMode === "once" && !context.offersOnce)
    errors.set(
      "scheduleMode",
      resolve(
        msg(
          "This environment runs an older codeQomposer. Update it to run a task once, or choose another schedule.",
        ),
      ),
    );
  if (draft.scheduleMode === "webhook" && draft.signatureEnabled) {
    if (!draft.signatureHeader.trim())
      errors.set("signatureHeader", resolve(msg("Enter the header that carries the signature.")));
    if (!draft.signatureSecret.trim() && !context.hasStoredSecret)
      errors.set(
        "signatureSecret",
        resolve(msg("Enter the secret the calling service signs with.")),
      );
  }
  return errors;
}

function intervalDraftMs(draft: DraftState): number {
  return Math.round(Number(draft.intervalMinutes) * 60_000);
}

const WEBHOOK_DELIVERY_LABELS: Record<string, string | Msg> = {
  dispatch_failed: msg("Run failed"),
  duplicate: msg({ context: "webhook delivery outcome" })`Already ran`,
  coalesced: msg({ context: "webhook delivery outcome" })`Combined`,
  filtered: msg("Skipped by a filter"),
  rejected_signature: msg("Wrong signature"),
  disabled: msg("Task paused"),
  rate_limited: msg("Too many requests"),
  expired: msg("Too old"),
};

export function webhookDeliveryLabel(
  delivery: {
    readonly outcome: string;
    readonly pendingWindow?: boolean | undefined;
  },
  resolve: MessageResolver = mSource,
) {
  if (delivery.outcome === "accepted") {
    return delivery.pendingWindow
      ? resolve(msg("Waiting to combine"))
      : resolve(msg({ context: "webhook delivery outcome" })`Ran`);
  }
  const label = WEBHOOK_DELIVERY_LABELS[delivery.outcome];
  return label ? resolve(label) : delivery.outcome.replaceAll("_", " ");
}

/** `sendWebhookSettings` sends filters and dedupe whole, for a task with nothing stored to keep. */
export function scheduleFromDraft(
  draft: DraftState,
  sendWebhookSettings = false,
): ScheduledTaskUpsertSchedule | null {
  if (scheduleDraftErrors(draft, sendWebhookSettings).size > 0) return null;
  if (draft.scheduleMode === "once") {
    const saved = draft.savedRunAt ? new Date(draft.savedRunAt) : null;
    if (saved !== null && toDateTimeLocalValue(saved) === draft.runAt)
      return { type: "once", runAt: draft.savedRunAt };
    // A `datetime-local` value has no offset. In an hour that repeats when clocks go
    // back, keep the saved time's offset; otherwise Date reads it as local time.
    const withSavedOffset =
      saved === null
        ? null
        : new Date(Date.parse(`${draft.runAt}Z`) + saved.getTimezoneOffset() * 60_000);
    return {
      type: "once",
      runAt:
        withSavedOffset !== null && toDateTimeLocalValue(withSavedOffset) === draft.runAt
          ? withSavedOffset.toISOString()
          : new Date(draft.runAt).toISOString(),
    };
  }
  if (draft.scheduleMode === "webhook") {
    const maxDeliveryAgeMinutes = parseMaxDeliveryAge(draft.maxDeliveryAgeMinutes);
    const replayKey = draft.replayKey.trim();
    const coalesceKey = draft.coalesceKey.trim();
    const coalesceWindowSeconds = draft.coalesceWindowSeconds.trim()
      ? Number(draft.coalesceWindowSeconds)
      : undefined;
    if (maxDeliveryAgeMinutes === undefined) return null;
    const parsedFilters = sendsWebhookFilters(draft, sendWebhookSettings)
      ? parseWebhookFilterDrafts(draft.filters)
      : null;
    if (parsedFilters !== null && !("filters" in parsedFilters)) return null;
    const secret = draft.signatureSecret.trim();
    return {
      type: "webhook",
      signature: draft.signatureEnabled
        ? {
            header: draft.signatureHeader.trim(),
            encoding: draft.signatureEncoding,
            prefix: draft.signaturePrefix,
            ...(secret ? { secret } : {}),
          }
        : null,
      maxDeliveryAgeMinutes,
      ...(sendWebhookSettings || webhookDedupeDraftChanged(draft)
        ? {
            dedupe: {
              ...(replayKey ? { replayKey } : {}),
              ...(coalesceKey ? { coalesceKey } : {}),
              ...(coalesceWindowSeconds === undefined ? {} : { coalesceWindowSeconds }),
            },
          }
        : {}),
      // Only edited filters are sent; the server keeps the stored ones otherwise.
      ...(parsedFilters !== null ? { filters: parsedFilters.filters } : {}),
    };
  }
  if (draft.scheduleMode === "interval") {
    return { type: "interval", everyMs: intervalDraftMs(draft) };
  }
  const selectedEveryDay = draft.weekdays.size === 0 || draft.weekdays.size === 7;
  return {
    type: "fixed_time",
    ...(draft.timeZone ? { timeZone: draft.timeZone } : {}),
    ...(draft.skipIfRunning !== undefined ? { skipIfRunning: draft.skipIfRunning } : {}),
    timeOfDay: draft.timeOfDay,
    ...(selectedEveryDay ? {} : { weekdays: [...draft.weekdays].toSorted() }),
  };
}

function workspaceDraft(strategy: ScheduledTask["workspaceStrategy"]) {
  return {
    workspaceMode: strategy.type,
    baseRef: strategy.type === "worktree" ? strategy.baseRef : "",
    startFromOrigin: strategy.type === "worktree" ? (strategy.startFromOrigin ?? false) : true,
    existingWorktreePath: strategy.type === "existing_worktree" ? strategy.worktreePath : "",
  } satisfies Partial<DraftState>;
}

export function taskToDraft(task: ScheduledTask): DraftState {
  const schedule = task.schedule;
  const filters = webhookFilterDrafts(schedule.type === "webhook" ? schedule.filters : undefined);
  const weekdays =
    schedule.type === "fixed_time" && schedule.weekdays && schedule.weekdays.length > 0
      ? new Set(schedule.weekdays)
      : new Set([0, 1, 2, 3, 4, 5, 6]);
  return {
    editingId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    scheduleMode: schedule.type === "fixed_time" ? "fixed" : schedule.type,
    intervalMinutes:
      schedule.type === "interval" ? String(Math.max(1, schedule.everyMs / 60_000)) : "15",
    // A time input shows nothing for an unpadded hour such as 9:05, which agents may save.
    timeOfDay: schedule.type === "fixed_time" ? schedule.timeOfDay.padStart(5, "0") : "09:00",
    runAt: schedule.type === "once" ? toDateTimeLocalValue(new Date(schedule.runAt)) : "",
    savedRunAt: schedule.type === "once" ? schedule.runAt : "",
    weekdays,
    ...(schedule.type === "fixed_time"
      ? { timeZone: schedule.timeZone, skipIfRunning: schedule.skipIfRunning }
      : {}),
    projectId: task.projectId,
    threadId: task.threadId ?? "",
    savedThreadId: task.threadId ?? "",
    threadMode: scheduledTaskThreadMode(task),
    sendMode: task.sendMode,
    ...workspaceDraft(task.workspaceStrategy),
    modelSelection: task.modelSelection,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
    gateScript: task.gateScript ?? "",
    ...(schedule.type === "webhook" && schedule.signature !== null
      ? {
          signatureEnabled: true,
          signatureHeader: schedule.signature.header,
          signatureEncoding: schedule.signature.encoding,
          signaturePrefix: schedule.signature.prefix,
        }
      : { signatureEnabled: false, ...WEBHOOK_SIGNATURE_DEFAULTS }),
    signatureSecret: "",
    ...webhookDedupeDraft(schedule.type === "webhook" ? schedule.dedupe : undefined),
    maxDeliveryAgeMinutes:
      schedule.type === "webhook" && schedule.maxDeliveryAgeMinutes != null
        ? String(schedule.maxDeliveryAgeMinutes)
        : "",
    filters,
    savedFilters: filters,
  };
}

/** Leaves the thread but keeps the mode. Matches MCP: new threads stay out of the shared checkout. */
export function unbindDraftFromThread<
  T extends Pick<DraftState, "threadId" | "workspaceMode" | "startFromOrigin">,
>(draft: T): T {
  if (!draft.threadId) return draft;
  return {
    ...draft,
    threadId: "",
    ...(draft.workspaceMode === "root"
      ? { workspaceMode: "worktree" as const, startFromOrigin: true }
      : {}),
  };
}

/** Back in the task's own project, its saved thread and workspace return; a read-only picker can't offer them. */
export function changeDraftProject(
  draft: DraftState,
  projectId: string,
  saved: Pick<ScheduledTask, "projectId" | "threadId" | "workspaceStrategy"> | null = null,
): DraftState {
  if (projectId === draft.projectId) return draft;
  if (saved && projectId === saved.projectId) {
    const restored = {
      ...draft,
      ...workspaceDraft(saved.workspaceStrategy),
      projectId,
      threadId: saved.threadId ?? "",
    };
    return draft.threadMode === "new_thread" ? unbindDraftFromThread(restored) : restored;
  }
  return { ...unbindDraftFromThread(draft), projectId, baseRef: "", existingWorktreePath: "" };
}

/**
 * A new task's project: a pinned open project, then any open one. An archived
 * project only when Settings is scoped to it, so that scope can still save.
 */
export function defaultScheduledTaskProjectId<
  TProject extends {
    readonly id: ProjectId;
    readonly pinnedAt?: string | null | undefined;
    readonly archivedAt?: string | null | undefined;
  },
>(scopedProjects: ReadonlyArray<TProject>, scope: ResolvedSettingsScope): ProjectId | "" {
  const open = scopedProjects.filter((project) => project.archivedAt == null);
  const scopedToProject = scope.kind === "project" || scope.kind === "checkout";
  return (
    (
      open.find((project) => project.pinnedAt != null) ??
      open[0] ??
      (scopedToProject ? scopedProjects[0] : undefined)
    )?.id ?? ""
  );
}

/** formatRelativeTimeLabel handles only the past; upcoming runs need future labels. */
export function scheduledRelativeLabel(
  value: string | null,
  nowMs: number,
  resolve: MessageResolver = mSource,
): string {
  if (!value) return resolve(msg("Not scheduled"));
  const diffMs = new Date(value).getTime() - nowMs;
  if (diffMs <= 0) {
    return formatRelativeTimeLabel(value, resolve, nowMs) || resolve(msg("Not scheduled"));
  }
  const minutes = Math.ceil(diffMs / 60_000);
  if (minutes < 2) return resolve(msg("in under a minute"));
  if (minutes < 60) return resolve(msg`in ${{ minutes }}m`);
  const hours = Math.round(minutes / 60);
  if (hours < 24) return resolve(msg`in ${{ hours }}h`);
  return resolve(msg`in ${{ days: Math.round(hours / 24) }}d`);
}
