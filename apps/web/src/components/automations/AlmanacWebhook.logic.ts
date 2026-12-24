import type {
  ScheduledTask,
  ScheduledTaskWebhookDeliverySummary,
  ScheduledTaskWebhookFilter,
  ScheduledTaskWebhookSignature,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { mSource, msg, plural, part } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { formatDayAwareTimestamp, parseTimestampDate } from "../../timestampFormat";
import type { AlmanacTask } from "./AlmanacTypes";

export type WebhookChipTone = "ok" | "wait" | "fail" | "run" | "mute";
export type WebhookEndpointTone = "safe" | "mute" | "warn";
export type WebhookOutcomeIcon =
  | "check"
  | "clock"
  | "alert"
  | "copy"
  | "layers"
  | "shieldAlert"
  | "pause"
  | "filter"
  | "send"
  | "webhook";

export interface WebhookStatusChip {
  readonly tone: WebhookChipTone;
  readonly label: string;
  readonly icon: "ban" | "pause" | "activity" | "clock";
}

export interface WebhookEndpointState {
  readonly kind: "blocked" | "paused" | "unsigned" | "missing_secret" | "signed" | "configured";
  readonly tone: WebhookEndpointTone;
  readonly title: string;
  readonly detail: string;
}

export interface WebhookTriggerFact {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly labelCode?: boolean;
  readonly valueCode?: boolean;
  readonly isFilter?: boolean;
}

export interface WebhookChartModel {
  readonly sourceTag: string;
  readonly gateLabel: string;
  readonly filterLabel: string;
  readonly signatureLabel: string;
  readonly signatureState: "signed" | "configured" | "missing_secret" | "unsigned";
  readonly latestAccepted: { readonly label: string; readonly time: string } | null;
  readonly latestSkipped: { readonly label: string; readonly time: string } | null;
}

export interface WebhookDeliveryPresentation {
  readonly id: ScheduledTaskWebhookDeliverySummary["id"];
  readonly timeLabel: string;
  readonly title: string;
  readonly subtitle: string;
  readonly chipLabel: string;
  readonly chipTone: WebhookChipTone;
  readonly chipIcon: WebhookOutcomeIcon;
  readonly highlight: boolean;
  readonly outcomeLabel: string;
  readonly signatureLabel: string;
  readonly hasError: boolean;
}

export const INITIAL_VISIBLE_FILTER_ROWS = 3;

export function getWebhookSchedule(task: ScheduledTask) {
  return task.schedule.type === "webhook" ? task.schedule : null;
}

export function sortDeliveriesNewestFirst(
  deliveries: readonly ScheduledTaskWebhookDeliverySummary[],
): readonly ScheduledTaskWebhookDeliverySummary[] {
  return deliveries
    .map((delivery, index) => ({
      delivery,
      index,
      ms: parseTimestampDate(delivery.receivedAt)?.getTime() ?? Number.NEGATIVE_INFINITY,
    }))
    .toSorted((left, right) => right.ms - left.ms || left.index - right.index)
    .map((entry) => entry.delivery);
}

export function formatByteCount(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

function formatMaxAge(minutes: number, resolve: MessageResolver = mSource): string {
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return resolve(
      msg`${plural(
        { hours },
        {
          one: "1 hour",
          other: part`${{ hours }} hours`,
        },
      )}`,
    );
  }
  return resolve(
    msg`${plural(
      { minutes },
      {
        one: "1 min",
        other: part`${{ minutes }} min`,
      },
    )}`,
  );
}

function formatFilterSummary(
  filter: ScheduledTaskWebhookFilter,
  resolve: MessageResolver = mSource,
): string {
  switch (filter.op) {
    case "equals":
      return resolve(msg`equals ${{ value: filter.value }}`);
    case "notEquals":
      return resolve(msg`not ${{ value: filter.value }}`);
    case "in":
      return resolve(msg`in ${{ values: filter.value.join(", ") }}`);
    case "startsWith":
      return resolve(msg`starts with ${{ value: filter.value }}`);
    case "exists":
      return resolve(msg("exists"));
  }
}

function resolveSignatureState(
  signature: ScheduledTaskWebhookSignature | null,
  hasSecret: boolean | undefined,
): WebhookChartModel["signatureState"] {
  if (signature === null) return "unsigned";
  if (hasSecret === false) return "missing_secret";
  if (hasSecret === true) return "signed";
  return "configured";
}

export function resolveWebhookStatusChip(
  selected: AlmanacTask,
  resolve: MessageResolver = mSource,
): WebhookStatusChip {
  const { task } = selected;
  if (task.blockedByPolicy) {
    return { tone: "fail", label: resolve(msg("Blocked")), icon: "ban" };
  }
  if (!task.enabled) {
    return { tone: "mute", label: resolve(msg("Paused")), icon: "pause" };
  }
  if (selected.status === "running") {
    return { tone: "run", label: resolve(msg("Running")), icon: "activity" };
  }
  if (task.webhook !== undefined) {
    return { tone: "ok", label: resolve(msg("Listening")), icon: "activity" };
  }
  return { tone: "mute", label: resolve(msg("Pending")), icon: "clock" };
}

function pullRequestRules(schedule: ReturnType<typeof getWebhookSchedule>) {
  const filters = schedule?.filters ?? [];
  const event = filters.find((filter) => filter.path === "headers.x-github-event");
  if (event?.op !== "equals" || event.value !== "pull_request") return null;
  const action = filters.find((filter) => filter.path === "body.action");
  const branch = filters.find((filter) => filter.path === "body.pull_request.base.ref");
  const draft = filters.find((filter) => filter.path === "body.pull_request.draft");
  return {
    actions: action?.op === "in" ? action.value : action?.op === "equals" ? [action.value] : [],
    branch: branch?.op === "equals" ? branch.value : null,
    skipDrafts: draft?.op === "equals" && draft.value === "false",
    simple: filters.length === 4,
  };
}

export function resolveWebhookEyebrow(
  selected: AlmanacTask,
  resolve: MessageResolver = mSource,
): string {
  const schedule = getWebhookSchedule(selected.task);
  if (schedule === null) {
    return resolve(msg`Webhook · ${{ machine: selected.machine }}`);
  }
  if (pullRequestRules(schedule))
    return resolve(msg`Webhook · GitHub to ${{ machine: selected.machine }}`);
  const auth =
    schedule.signature === null
      ? resolve(msg("URL token"))
      : selected.task.webhook?.hasSecret === false
        ? resolve(msg("Secret missing"))
        : resolve(msg("Signed"));
  return resolve(msg`Webhook · ${{ auth }} to ${{ machine: selected.machine }}`);
}

export function resolveWebhookSubtitle(
  selected: AlmanacTask,
  resolve: MessageResolver = mSource,
): string {
  const { task } = selected;
  if (task.blockedByPolicy) return task.blockedByPolicy;
  const schedule = getWebhookSchedule(task);
  if (schedule === null) {
    return resolve(msg("This automation does not use a webhook trigger."));
  }
  const filterCount = schedule.filters?.length ?? 0;
  if (!task.enabled) {
    return resolve(
      msg`${{ agent: selected.agent }} is paused and ignores incoming requests for ${{ project: selected.project }}.`,
    );
  }
  const rules = pullRequestRules(schedule);
  if (
    rules?.simple &&
    rules.skipDrafts &&
    rules.branch &&
    rules.actions.length === 2 &&
    rules.actions.includes("opened") &&
    rules.actions.includes("reopened")
  ) {
    return resolve(
      msg`${{ agent: selected.agent }} runs on pull requests opened or reopened against ${{ branch: rules.branch }}, excluding drafts.`,
    );
  }
  if (filterCount > 0) {
    return resolve(
      msg`${plural(
        { count: filterCount },
        {
          one: part`${{ agent: selected.agent }} runs in ${{ project: selected.project }} when requests match 1 filter.`,
          other: part`${{ agent: selected.agent }} runs in ${{ project: selected.project }} when requests match ${{ count: filterCount }} filters.`,
        },
      )}`,
    );
  }
  return resolve(
    msg`${{ agent: selected.agent }} runs in ${{ project: selected.project }} on each incoming webhook request.`,
  );
}

export function resolveWebhookEndpointState(
  task: ScheduledTask,
  resolve: MessageResolver = mSource,
): WebhookEndpointState {
  if (task.blockedByPolicy) {
    return {
      kind: "blocked",
      tone: "warn",
      title: resolve(msg("Blocked by policy")),
      detail: task.blockedByPolicy,
    };
  }
  const schedule = getWebhookSchedule(task);
  if (schedule === null) {
    return {
      kind: "unsigned",
      tone: "mute",
      title: resolve(msg("No webhook endpoint")),
      detail: resolve(msg("Edit this automation to configure a webhook trigger.")),
    };
  }
  if (schedule.signature !== null && task.webhook?.hasSecret === false) {
    return {
      kind: "missing_secret",
      tone: "warn",
      title: resolve(msg("Signing secret missing")),
      detail: resolve(
        msg(
          "Signature verification is on, but no signing secret is stored. The address stays hidden here.",
        ),
      ),
    };
  }
  if (!task.enabled) {
    return {
      kind: "paused",
      tone: "mute",
      title: resolve(msg("Task paused")),
      detail: resolve(
        msg(
          "Live requests are logged and ignored until resumed. The address and secret stay hidden here.",
        ),
      ),
    };
  }
  if (schedule.signature === null) {
    return {
      kind: "unsigned",
      tone: "mute",
      title: resolve(msg("Unsigned endpoint")),
      detail: resolve(
        msg("Requests are checked by the hidden URL token only. No signing secret is configured."),
      ),
    };
  }
  if (task.webhook?.hasSecret === true) {
    return {
      kind: "signed",
      tone: "safe",
      title: resolve(msg("Protected endpoint")),
      detail: resolve(msg("Signing secret set. The address and secret stay hidden here.")),
    };
  }
  return {
    kind: "configured",
    tone: "safe",
    title: resolve(msg("Signature checks on")),
    detail: resolve(
      msg("HMAC-SHA256 verification is configured. The address and secret stay hidden here."),
    ),
  };
}

function dedupeLabel(
  dedupe:
    | {
        readonly replayKey?: string | undefined;
        readonly coalesceKey?: string | undefined;
        readonly coalesceWindowSeconds?: number | undefined;
      }
    | undefined,
  resolve: MessageResolver,
): string {
  const hasReplay = Boolean(dedupe?.replayKey?.trim());
  const hasCoalesce = Boolean(dedupe?.coalesceKey?.trim());
  const windowSeconds = dedupe?.coalesceWindowSeconds ?? 120;
  if (hasReplay && hasCoalesce) {
    return resolve(msg`Dedupe & combine (${{ seconds: windowSeconds }}s)`);
  }
  if (hasReplay) return resolve(msg("One run per replay key"));
  if (hasCoalesce) return resolve(msg`Combine within ${{ seconds: windowSeconds }}s`);
  return resolve(msg("Every matching request"));
}

export function buildTriggerFacts(
  task: ScheduledTask,
  resolve: MessageResolver = mSource,
): readonly WebhookTriggerFact[] {
  const schedule = getWebhookSchedule(task);
  if (schedule === null) return [];
  const signatureState = resolveSignatureState(schedule.signature, task.webhook?.hasSecret);
  const rules = pullRequestRules(schedule);
  const facts: WebhookTriggerFact[] = [
    {
      key: "signature",
      label: resolve(msg("Signature")),
      value:
        signatureState === "signed"
          ? resolve(msg("HMAC-SHA256"))
          : signatureState === "configured"
            ? resolve(msg("Configured"))
            : signatureState === "missing_secret"
              ? resolve(msg("Missing secret"))
              : resolve(msg("Unsigned (URL token)")),
    },
  ];
  if (schedule.signature !== null) {
    facts.push({
      key: "signature-header",
      label: resolve(msg("Header")),
      value: schedule.signature.header,
      valueCode: true,
    });
  }
  if (
    rules &&
    signatureState === "signed" &&
    schedule.signature?.header.toLowerCase() === "x-hub-signature-256"
  )
    facts.length = 0;
  const filters = schedule.filters ?? [];
  if (filters.length === 0) {
    facts.push({
      key: "filters-none",
      label: resolve(msg("Filters")),
      value: resolve(msg("All requests")),
    });
  } else {
    for (const [index, filter] of filters.entries()) {
      const key = `filter-${index}-${filter.path}-${filter.op}`;
      if (rules && filter.path === "headers.x-github-event" && filter.op === "equals") {
        facts.push({ key, label: resolve(msg("Event")), value: filter.value, valueCode: true });
        continue;
      }
      if (
        rules &&
        filter.path === "body.action" &&
        (filter.op === "in" || filter.op === "equals")
      ) {
        facts.push({
          key,
          label: resolve(msg("Actions")),
          value: (filter.op === "in" ? filter.value : [filter.value]).join(", "),
        });
        continue;
      }
      if (rules && filter.path === "body.pull_request.base.ref" && filter.op === "equals") {
        facts.push({
          key,
          label: resolve(msg("Base branch")),
          value: filter.value,
          valueCode: true,
        });
        continue;
      }
      if (
        rules &&
        filter.path === "body.pull_request.draft" &&
        filter.op === "equals" &&
        filter.value === "false"
      ) {
        facts.push({ key, label: resolve(msg("Drafts")), value: resolve(msg("Ignored")) });
        continue;
      }
      facts.push({
        key,
        label: filter.path,
        value: formatFilterSummary(filter, resolve),
        labelCode: true,
        isFilter: true,
      });
    }
  }
  facts.push({
    key: "repeats",
    label: resolve(msg("Repeats")),
    value:
      rules &&
      schedule.dedupe?.replayKey === "{{headers.x-github-delivery}}" &&
      !schedule.dedupe.coalesceKey
        ? resolve(msg("One run per delivery"))
        : dedupeLabel(schedule.dedupe, resolve),
  });
  if (schedule.maxDeliveryAgeMinutes != null) {
    facts.push({
      key: "max-age",
      label: resolve(msg("Max age")),
      value: formatMaxAge(schedule.maxDeliveryAgeMinutes, resolve),
    });
  }
  return facts;
}

function calendarDayKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function calendarDayIndex(date: Date, timeZone: string): number {
  const [year = 0, month = 1, day = 1] = calendarDayKey(date, timeZone).split("-").map(Number);
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

export function formatDeliveryTimestamp(
  iso: string,
  timestampFormat: TimestampFormat,
  timeZone: string,
): string {
  const date = parseTimestampDate(iso);
  if (date === null) return "";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
    ...(timestampFormat === "locale" ? {} : { hour12: timestampFormat === "12-hour" }),
  }).format(date);
}

function shortTimeLabel(
  iso: string,
  timestampFormat: TimestampFormat,
  nowMs: number,
  timeZone: string,
  resolve: MessageResolver,
): string {
  const date = parseTimestampDate(iso);
  if (date === null) return resolve(msg("Unknown"));
  if (calendarDayIndex(new Date(nowMs), timeZone) - calendarDayIndex(date, timeZone) === 1) {
    return resolve(msg("Yesterday"));
  }
  const formatted = formatDayAwareTimestamp(iso, timestampFormat, nowMs, timeZone, resolve);
  return formatted || resolve(msg("Unknown"));
}

function shortOutcomeForChart(
  delivery: ScheduledTaskWebhookDeliverySummary,
  resolve: MessageResolver,
): string {
  if (delivery.outcome === "accepted") {
    return delivery.pendingWindow ? resolve(msg("Queued")) : resolve(msg("Accepted"));
  }
  switch (delivery.outcome) {
    case "filtered":
      return resolve(msg("Skipped"));
    case "duplicate":
      return resolve(msg("Duplicate"));
    case "coalesced":
      return resolve(msg("Combined"));
    case "rejected_signature":
      return resolve(msg("Rejected"));
    case "disabled":
      return resolve(msg("Paused"));
    case "rate_limited":
      return resolve(msg("Rate limited"));
    case "expired":
      return resolve(msg("Expired"));
    case "dispatch_failed":
      return resolve(msg("Failed"));
    default:
      return delivery.outcome.replaceAll("_", " ");
  }
}

export function buildWebhookChartModel(
  selected: AlmanacTask,
  deliveries: readonly ScheduledTaskWebhookDeliverySummary[],
  options: {
    readonly now: number;
    readonly timestampFormat: TimestampFormat;
    readonly resolve?: MessageResolver;
  },
): WebhookChartModel {
  const resolve = options.resolve ?? mSource;
  const { task } = selected;
  const schedule = getWebhookSchedule(task);
  const signatureState = resolveSignatureState(
    schedule?.signature ?? null,
    task.webhook?.hasSecret,
  );
  const filters = schedule?.filters ?? [];
  const firstFilter = filters[0];
  const rules = pullRequestRules(schedule);
  const describePullRequest =
    rules?.simple &&
    rules.skipDrafts &&
    rules.branch &&
    rules.actions.length === 2 &&
    rules.actions.includes("opened") &&
    rules.actions.includes("reopened");
  const filterLabel = describePullRequest
    ? resolve(msg`Against ${{ branch: rules.branch }}, not a draft`)
    : filters.length === 0
      ? resolve(msg("All requests match"))
      : filters.length === 1 && firstFilter !== undefined
        ? `${firstFilter.path} ${formatFilterSummary(firstFilter, resolve)}`
        : resolve(msg`${{ count: filters.length }} filters must match`);
  const gateLabel = task.blockedByPolicy
    ? resolve(msg("Blocked by policy"))
    : !task.enabled
      ? resolve(msg("Paused · rejects live"))
      : schedule?.maxDeliveryAgeMinutes != null
        ? resolve(
            msg`Fresh within ${{ age: formatMaxAge(schedule.maxDeliveryAgeMinutes, resolve) }}`,
          )
        : describePullRequest
          ? resolve(msg("Opened or reopened"))
          : resolve(msg("Endpoint listening"));
  const signatureLabel =
    signatureState === "signed"
      ? resolve(msg("Signature checked"))
      : signatureState === "configured"
        ? resolve(msg("Signature configured"))
        : signatureState === "missing_secret"
          ? resolve(msg("Missing signing secret"))
          : resolve(msg("Unsigned · URL token"));
  const ordered = sortDeliveriesNewestFirst(deliveries);
  const accepted = ordered.find((item) => item.outcome === "accepted");
  const skipped = ordered.find((item) => item.outcome !== "accepted" && item.outcome !== "test");
  return {
    sourceTag: rules
      ? "pull_request"
      : signatureState === "unsigned"
        ? resolve(msg("URL token"))
        : resolve(msg("HTTP POST")),
    gateLabel,
    filterLabel,
    signatureLabel,
    signatureState,
    latestAccepted: accepted
      ? {
          label: shortOutcomeForChart(accepted, resolve),
          time: shortTimeLabel(
            accepted.receivedAt,
            options.timestampFormat,
            options.now,
            selected.timeZone,
            resolve,
          ),
        }
      : null,
    latestSkipped: skipped
      ? {
          label: shortOutcomeForChart(skipped, resolve),
          time: shortTimeLabel(
            skipped.receivedAt,
            options.timestampFormat,
            options.now,
            selected.timeZone,
            resolve,
          ),
        }
      : null,
  };
}

function deliverySignatureStatus(
  delivery: ScheduledTaskWebhookDeliverySummary,
  signatureConfigured: boolean,
  resolve: MessageResolver,
): { readonly short: string; readonly full: string } {
  if (delivery.signatureVerified) {
    return {
      short: resolve(msg("Signature verified")),
      full: resolve(msg("Verified")),
    };
  }
  if (delivery.outcome === "rejected_signature") {
    return {
      short: resolve(msg("Signature check failed")),
      full: resolve(msg("Failed")),
    };
  }
  if (signatureConfigured) {
    return {
      short: resolve(msg("Signature not verified")),
      full: resolve(msg("Not verified")),
    };
  }
  return {
    short: resolve(msg("Unsigned · URL token")),
    full: resolve(msg("Not configured")),
  };
}

export function presentWebhookDelivery(
  delivery: ScheduledTaskWebhookDeliverySummary,
  options: {
    readonly signatureConfigured: boolean;
    readonly now: number;
    readonly timeZone: string;
    readonly timestampFormat: TimestampFormat;
    readonly resolve?: MessageResolver;
  },
): WebhookDeliveryPresentation {
  const resolve = options.resolve ?? mSource;
  const sig = deliverySignatureStatus(delivery, options.signatureConfigured, resolve);
  const timeLabel = shortTimeLabel(
    delivery.receivedAt,
    options.timestampFormat,
    options.now,
    options.timeZone,
    resolve,
  );
  const hasError = delivery.error !== null && delivery.error.trim().length > 0;
  let title: string;
  let subtitle: string;
  let chipLabel: string;
  let chipTone: WebhookChipTone;
  let chipIcon: WebhookOutcomeIcon;
  let highlight = false;
  let outcomeLabel: string;

  switch (delivery.outcome) {
    case "accepted":
      if (delivery.pendingWindow) {
        title = resolve(msg("Queued to combine"));
        subtitle = resolve(msg`${{ sig: sig.short }} · waiting window`);
        chipLabel = resolve(msg("Waiting"));
        chipTone = "wait";
        chipIcon = "clock";
        outcomeLabel = resolve(msg("Waiting to combine"));
      } else {
        title = resolve(msg("Delivery accepted"));
        subtitle = resolve(msg`${{ sig: sig.short }} · run started`);
        chipLabel = resolve(msg("Accepted"));
        chipTone = "ok";
        chipIcon = "check";
        highlight = true;
        outcomeLabel = resolve(msg("Accepted"));
      }
      break;
    case "dispatch_failed":
      title = resolve(msg("Run failed to start"));
      subtitle = hasError
        ? resolve(msg("Error recorded · open for details"))
        : resolve(msg("Could not start run"));
      chipLabel = resolve(msg("Failed"));
      chipTone = "fail";
      chipIcon = "alert";
      outcomeLabel = resolve(msg("Run failed"));
      break;
    case "duplicate":
      title = resolve(msg("Repeat delivery ignored"));
      subtitle = resolve(msg("Same replay key · no second run"));
      chipLabel = resolve(msg("Ignored"));
      chipTone = "mute";
      chipIcon = "copy";
      outcomeLabel = resolve(msg("Already ran"));
      break;
    case "coalesced":
      title = resolve(msg("Combined with queued run"));
      subtitle = resolve(msg("Same coalesce key · no extra run"));
      chipLabel = resolve(msg("Combined"));
      chipTone = "mute";
      chipIcon = "layers";
      outcomeLabel = resolve(msg("Combined"));
      break;
    case "rejected_signature":
      title = resolve(msg("Signature rejected"));
      subtitle = resolve(msg`${{ sig: sig.short }} · no run`);
      chipLabel = resolve(msg("Rejected"));
      chipTone = "fail";
      chipIcon = "shieldAlert";
      outcomeLabel = resolve(msg("Wrong signature"));
      break;
    case "disabled":
      title = resolve(msg("Ignored while paused"));
      subtitle = resolve(msg("Task was paused · no run"));
      chipLabel = resolve(msg("Paused"));
      chipTone = "mute";
      chipIcon = "pause";
      outcomeLabel = resolve(msg("Task paused"));
      break;
    case "rate_limited":
      title = resolve(msg("Rate limited"));
      subtitle = resolve(msg("Too many requests · no run"));
      chipLabel = resolve(msg("Limited"));
      chipTone = "wait";
      chipIcon = "clock";
      outcomeLabel = resolve(msg("Too many requests"));
      break;
    case "expired":
      title = resolve(msg("Delivery expired"));
      subtitle = resolve(msg("Held past max age · no run"));
      chipLabel = resolve(msg("Expired"));
      chipTone = "mute";
      chipIcon = "clock";
      outcomeLabel = resolve(msg("Too old"));
      break;
    case "filtered":
      title = resolve(msg("Skipped by filter"));
      subtitle = hasError ? delivery.error! : resolve(msg("Did not match filters · no run"));
      chipLabel = resolve(msg("Skipped"));
      chipTone = "wait";
      chipIcon = "filter";
      outcomeLabel = resolve(msg("Skipped by a filter"));
      break;
    case "test":
      title = resolve(msg("Test delivery"));
      subtitle = hasError
        ? resolve(msg`${{ sig: sig.short }} · checks reported issues`)
        : resolve(msg`${{ sig: sig.short }} · local only, no run`);
      chipLabel = resolve(msg("Test"));
      chipTone = hasError ? "wait" : "mute";
      chipIcon = "send";
      outcomeLabel = resolve(msg("Test delivery"));
      break;
    default: {
      const readable = delivery.outcome.replaceAll("_", " ");
      title = readable;
      subtitle = resolve(msg`${{ sig: sig.short }} · ${{ method: delivery.method }}`);
      chipLabel = readable;
      chipTone = "mute";
      chipIcon = "webhook";
      outcomeLabel = readable;
      break;
    }
  }

  return {
    id: delivery.id,
    timeLabel,
    title,
    subtitle,
    chipLabel,
    chipTone,
    chipIcon,
    highlight,
    outcomeLabel,
    signatureLabel: sig.full,
    hasError,
  };
}

export function countStartedRuns(
  deliveries: readonly ScheduledTaskWebhookDeliverySummary[],
): number {
  let count = 0;
  for (const delivery of deliveries) {
    if (delivery.outcome === "accepted" && !delivery.pendingWindow) count += 1;
  }
  return count;
}

export function areAllDeliveriesToday(
  deliveries: readonly ScheduledTaskWebhookDeliverySummary[],
  nowMs: number,
  timeZone: string,
): boolean {
  if (deliveries.length === 0) return false;
  const todayKey = calendarDayKey(new Date(nowMs), timeZone);
  return deliveries.every((delivery) => {
    const date = parseTimestampDate(delivery.receivedAt);
    return date !== null && calendarDayKey(date, timeZone) === todayKey;
  });
}

export function canSendWebhookTest(
  selected: AlmanacTask,
  options: {
    readonly hasPermission: boolean;
    readonly busy: boolean;
    readonly testing: boolean;
  },
): boolean {
  return (
    options.hasPermission &&
    selected.canEdit &&
    selected.task.schedule.type === "webhook" &&
    selected.task.webhook !== undefined &&
    !selected.task.blockedByPolicy &&
    !options.busy &&
    !options.testing
  );
}
