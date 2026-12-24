import { Link } from "@tanstack/react-router";
import { T, msg, useGT, plural, part, mSource, useMessages } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { MessageResolver } from "~/i18n/messages";
import {
  type EnvironmentId,
  type OrchestrationV2LimitRecovery,
  type OrchestrationV2LimitRecoveryUpdate,
  type RunId,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import { deadlineStore, toServerClock } from "@t3tools/client-runtime/clock";
import { limitRecoveryOwnsSnooze } from "@t3tools/client-runtime/state/thread-execution";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
  evaluateQuotaGuard,
  type QuotaObservation,
} from "@t3tools/shared/usageLimits";
import { Clock3Icon, CopyIcon, GaugeIcon, PlayIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { OpenAI } from "../Icons";
import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { copyAdminRequest } from "./ThreadErrorBanner";

type RecoveryProps = {
  runId: RunId;
  errorCode: string | null;
  resetAt: string | null;
  isRetry: boolean;
  stoppedAt: string;
  settled: boolean;
  requestPending: boolean;
  snoozedUntil: string | null;
  recovery: OrchestrationV2LimitRecovery | null;
  timestampFormat: TimestampFormat;
  /** The auto-resume quota guard's reading once the reset has passed; null when it lets the resume run. */
  quotaHold?: {
    readonly percent: number;
    readonly observed: QuotaObservation;
    readonly nowMs: number;
  } | null;
  resetPassed?: boolean;
  displayPassed?: boolean;
  onChange: (recovery: OrchestrationV2LimitRecoveryUpdate) => Promise<void>;
};

function parseEpochMs(isoDate: string | null): number | null {
  if (isoDate === null) return null;
  const parsed = Date.parse(isoDate);
  return Number.isFinite(parsed) ? parsed : null;
}

function limitRecoveryScheduleState(
  props: Pick<
    RecoveryProps,
    "runId" | "resetAt" | "stoppedAt" | "settled" | "requestPending" | "recovery" | "snoozedUntil"
  >,
) {
  // The server refuses recovery changes while a request is pending.
  const canSchedule =
    !props.settled &&
    !props.requestPending &&
    props.resetAt !== null &&
    Date.parse(props.resetAt) > Date.parse(props.stoppedAt);
  const resumes =
    canSchedule &&
    props.recovery?.runId === props.runId &&
    props.recovery.resetAt === props.resetAt &&
    props.recovery.autoResume;
  const displayAt =
    resumes &&
    props.resetAt &&
    props.snoozedUntil &&
    Date.parse(props.snoozedUntil) > Date.parse(props.resetAt)
      ? props.snoozedUntil
      : props.resetAt;
  return { canSchedule, resumes, displayAt };
}

export function useUsageLimitRecoveryBannerItem(
  props: RecoveryProps | null,
  providedResolve?: MessageResolver,
): ComposerBannerStackItem | null {
  const currentMessages = useMessages();
  const resolve = providedResolve ?? currentMessages;
  const displayAt = props === null ? null : limitRecoveryScheduleState(props).displayAt;
  const resetPassed = useDeadlinePassed(props === null ? null : parseEpochMs(props.resetAt));
  const displayPassed = useDeadlinePassed(parseEpochMs(displayAt));
  if (props === null) return null;
  return usageLimitRecoveryBannerItem({ ...props, resetPassed, displayPassed }, resolve);
}

export function usageLimitRecoveryBannerItem(
  props: RecoveryProps,
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  const {
    runId,
    errorCode,
    resetAt,
    settled,
    requestPending,
    timestampFormat,
    quotaHold = null,
  } = props;
  const { canSchedule, resumes, displayAt } = limitRecoveryScheduleState(props);
  const resetAtMs = parseEpochMs(resetAt);
  const displayAtMs = parseEpochMs(displayAt);
  const resetPassed = props.resetPassed ?? (resetAtMs !== null && resetAtMs <= Date.now());
  const displayPassed = props.displayPassed ?? (displayAtMs !== null && displayAtMs <= Date.now());
  const workspaceLimit = errorCode === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE;
  const chatGptLimit = workspaceLimit || errorCode === CHATGPT_USAGE_LIMIT_CODE;
  const recoveryActions =
    !settled && !requestPending ? (
      <>
        <Link className="cq-recovery-secondary" to="/usage" hash="fallback">
          {resolve(msg("Choose how to continue"))}
        </Link>
        {canSchedule && <RecoveryActions key={`${runId}:${resetAt}`} {...props} />}
      </>
    ) : null;
  const resumesUpcoming = resumes && !displayPassed;
  const shownAt = resumesUpcoming ? displayAt : resetAt;
  const formattedTime = shownAt
    ? formatUpcomingTimestamp(shownAt, timestampFormat, undefined, undefined, resolve)
    : null;
  const resetDescription =
    resumes && quotaHold !== null
      ? quotaHoldDescription(quotaHold, resolve)
      : props.isRetry && displayPassed
        ? resolve(msg("Waiting to retry"))
        : formattedTime !== null
          ? resumesUpcoming
            ? resolve(msg`Resumes ${{ time: formattedTime }}`)
            : resetPassed
              ? resolve(msg`Reset ${{ time: formattedTime }}`)
              : resolve(msg`Resets ${{ time: formattedTime }}`)
          : resolve(msg("Reset time unavailable; retry manually"));
  if (!chatGptLimit) {
    return {
      id: `usage-limit-recovery:${runId}`,
      recovery: true,
      variant: "warning",
      group: "environment",
      icon: <GaugeIcon />,
      title: resolve(msg("Usage limit reached")),
      description: resetDescription,
      actions: recoveryActions,
    };
  }
  // OpenAI's partner guidelines specify this ChatGPT notice and its actions.
  return {
    id: `usage-limit-recovery:${runId}`,
    recovery: true,
    variant: "warning",
    group: "environment",
    icon: <OpenAI aria-hidden="true" />,
    title: resolve(msg("ChatGPT usage limit reached")),
    description: workspaceLimit
      ? resolve(
          msg("You've reached your workspace's limit for using your ChatGPT plan in other apps."),
        )
      : resetDescription,
    actions: (
      <>
        {workspaceLimit && props.isRetry && resumes ? (
          <span className="text-muted-foreground">{resetDescription}</span>
        ) : null}
        {recoveryActions}
        {workspaceLimit ? (
          <button
            type="button"
            className={canSchedule ? "cq-recovery-secondary" : "cq-recovery-primary"}
            onClick={copyAdminRequest}
          >
            <CopyIcon size={15} aria-hidden />
            <T>Copy request for admin</T>
          </button>
        ) : (
          <ChatGptUsageButton size="xs" variant="ghost" />
        )}
      </>
    ),
  };
}

/**
 * The server's auto-resume quota guard, judged the same way on the provider reading this window
 * has, at the environment's exact time; only the reading's age is shown in whole minutes.
 */
export function autoResumeQuotaHold(input: {
  readonly percent: number | null;
  readonly resetAt: string | null;
  readonly usageLimits: ServerProviderUsageLimits | undefined;
  readonly environmentId: EnvironmentId;
  // Set so the hold is judged again each minute.
  readonly clockMinute: string;
}): NonNullable<RecoveryProps["quotaHold"]> | null {
  const { percent, resetAt } = input;
  if (percent === null || resetAt === null) return null;
  // The minute clock would date a reading from later in this minute in the future.
  const nowMs = toServerClock(input.environmentId, Date.now());
  if (Date.parse(resetAt) > nowMs) return null;
  const observed = evaluateQuotaGuard(percent, input.usageLimits, nowMs);
  return observed.status === "ok" ? null : { percent, observed, nowMs };
}

/** Why the quota guard holds an auto-resume, with how old the provider's reading is. */
function quotaHoldDescription(
  hold: NonNullable<RecoveryProps["quotaHold"]>,
  resolve: MessageResolver,
): string {
  const { observed, percent, nowMs } = hold;
  const minutes =
    observed.checkedAt === null
      ? null
      : Math.max(0, Math.floor((nowMs - Date.parse(observed.checkedAt)) / 60_000));
  const age =
    minutes === null
      ? null
      : minutes < 1
        ? resolve(msg("just now"))
        : resolve(
            msg`${plural(
              { minutes },
              {
                one: part`${{ minutes }} minute ago`,
                other: part`${{ minutes }} minutes ago`,
              },
            )}`,
          );
  switch (observed.status) {
    case "near_limit":
      return resolve(
        msg`Auto-resume waits: provider usage is at ${{ used: Math.round(observed.highestUsedPercent ?? 0) }}% of a window, past the ${{ percent }}% guard. Checked ${{ age: age ?? "" }}.`,
      );
    case "stale":
      return resolve(
        msg`Auto-resume waits for a current provider usage reading. The last one is from ${{ age: age ?? "" }}.`,
      );
    case "unknown":
    case "ok":
      return resolve(
        msg`Auto-resume waits: provider usage cannot be read, so the ${{ percent }}% guard holds it.`,
      );
  }
}

function RecoveryActions({ runId, resetAt, recovery, snoozedUntil, onChange }: RecoveryProps) {
  const m = useMessages();
  const gt = useGT();
  const [pendingAction, setPendingAction] = useState<"resume" | "snooze" | null>(null);
  const pending = pendingAction !== null;

  const scheduled =
    recovery?.runId === runId && recovery.resetAt === resetAt && recovery.autoResume;
  // The server leaves snoozedUntil in place after the timer wakes the thread,
  // so a snooze whose reset has passed is no longer active.
  const resetPassed = useDeadlinePassed(resetAt === null ? null : Date.parse(resetAt));
  const snoozed =
    limitRecoveryOwnsSnooze({ runId, resetAt, recovery, snoozedUntil }) && !resetPassed;
  async function toggle(action: "resume" | "snooze") {
    if (pending || resetAt === null) return;
    if (action === "snooze" && !snoozed && Date.parse(resetAt) <= Date.now()) {
      toastManager.add({
        type: "error",
        title: m(msg("Could not snooze thread")),
        description: m(msg("The reset time has passed. Retry the thread manually.")),
      });
      // The deadline timer can lag after a throttled tab or sleep; disable now.
      deadlineStore(Date.parse(resetAt)).refresh();
      return;
    }
    setPendingAction(action);
    try {
      await onChange({
        runId,
        resetAt,
        ...(action === "resume" ? { autoResume: !scheduled } : { snooze: !snoozed }),
      });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title:
          action === "resume"
            ? m(msg("Could not change auto-resume"))
            : m(msg("Could not snooze thread")),
        description: thrownErrorMessage(cause, m) ?? m(msg("An error occurred.")),
      });
    }
    setPendingAction(null);
  }
  return (
    <>
      <button
        type="button"
        className="cq-recovery-primary"
        disabled={pending}
        onClick={() => void toggle("resume")}
      >
        {scheduled ? <XIcon size={15} aria-hidden /> : <PlayIcon size={15} aria-hidden />}
        {pendingAction === "resume"
          ? gt`Saving...`
          : scheduled
            ? gt`Cancel auto-resume`
            : resetPassed
              ? gt`Resume now`
              : gt`Resume at reset`}
      </button>
      <button
        type="button"
        className="cq-recovery-secondary"
        disabled={pending || (!snoozed && resetPassed)}
        onClick={() => void toggle("snooze")}
      >
        {snoozed ? <XIcon size={15} aria-hidden /> : <Clock3Icon size={15} aria-hidden />}
        {pendingAction === "snooze"
          ? gt`Saving...`
          : snoozed
            ? gt`Wake now`
            : gt`Snooze until reset`}
      </button>
    </>
  );
}
