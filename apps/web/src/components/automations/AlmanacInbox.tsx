/* oxlint-disable shadcn/no-unknown-classes -- Approved AlmanacInbox.css and parent Almanac sheet supply ap-* and ar-* classes. */
import "./AlmanacInbox.css";

import { useId } from "react";
import { useGT, useLocale, useMessages, plural, part } from "gt-react";
import {
  BellRing,
  Check,
  CircleAlert,
  Copy,
  Hourglass,
  Inbox,
  LoaderCircle,
  Lock,
  MessagesSquare,
  Monitor,
  RefreshCw,
  RotateCcw,
  SquareTerminal,
  X,
} from "lucide-react";

import type { ScheduledTaskRunSummary } from "@t3tools/contracts";
import {
  ALMANAC_NOTICE_ORDER,
  canDecideApproval,
  canRetryTask,
  deriveAlmanacInboxModel,
  describeSkippedOutcome,
  formatInboxDay,
  formatInboxTime,
  isCommandDetail,
  updateAlmanacPreference,
  type AlmanacInboxChannel,
  type AlmanacInboxEarlierItem,
  type AlmanacInboxFocal,
  type AlmanacInboxInputProps,
  type AlmanacStepSummary,
} from "./AlmanacInbox.logic";
import type { AlmanacNotice, AlmanacTask } from "./AlmanacTypes";

function focalToneClass(kind: AlmanacInboxFocal["kind"]): string {
  if (kind === "failure" || kind === "error") return "ap-letter-fail";
  if (kind === "done") return "ap-letter-ok";
  if (kind === "loading" || kind === "empty") return "ap-letter-mute";
  return "";
}

function noticeLabel(gt: ReturnType<typeof useGT>, notice: AlmanacNotice): string {
  switch (notice) {
    case "approval":
      return gt`Approvals`;
    case "failure":
      return gt`Failed runs`;
    case "finished":
      return gt`Finished runs`;
    case "skipped":
      return gt`Skipped deliveries`;
  }
}

function hasConversation(row: AlmanacTask, run: ScheduledTaskRunSummary | null): boolean {
  return run !== null || row.task.threadId !== null;
}

function FocalCardHeader(props: {
  readonly row: AlmanacTask;
  readonly run: ScheduledTaskRunSummary | null;
  readonly timeLabel: string | null;
  readonly chip: React.ReactNode;
  readonly onOpenRun: (row: AlmanacTask, run: ScheduledTaskRunSummary) => void;
}) {
  const gt = useGT();
  const { row, run, timeLabel, chip, onOpenRun } = props;
  const sublineParts = [row.project, row.machine];
  if (timeLabel) sublineParts.push(timeLabel);

  return (
    <div className="ap-from">
      <span className={`ap-stamp ar-ap-st-${row.stamp}`} aria-hidden="true" />
      <span className="ap-from-meta">
        <span className="ap-from-title">
          <span className="ap-from-name">{row.task.title}</span>
          {run !== null && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                className="ap-from-run"
                aria-label={gt`Open run ${{ number: run.number }} for ${{ title: row.task.title }}`}
                onClick={() => onOpenRun(row, run)}
              >
                {gt`Run #${{ number: run.number }}`}
              </button>
            </>
          )}
        </span>
        <small>{sublineParts.join(" · ")}</small>
      </span>
      {chip}
    </div>
  );
}

const TICK_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

function StepEvidenceRow(props: {
  readonly summary: AlmanacStepSummary;
  readonly scopeNote?: string | undefined;
}) {
  const gt = useGT();
  const { summary, scopeNote } = props;

  return (
    <div className="ap-evidence">
      <span className="ap-ticks" aria-hidden="true">
        {TICK_SLOTS.slice(0, summary.ticks.length).map((slot) => {
          const state = summary.ticks[slot - 1];
          return (
            <i key={`tick-${slot}`} className={state === "pending" ? "ap-tick-pending" : undefined}>
              {state === "done" ? <Check size={10} strokeWidth={3} aria-hidden="true" /> : null}
            </i>
          );
        })}
      </span>
      <span>
        {gt`${{ passed: summary.passed }} of ${{ total: summary.total }} steps completed`}
      </span>
      {scopeNote !== undefined && <span className="ap-small ap-once">{scopeNote}</span>}
    </div>
  );
}

export function AlmanacInbox(props: AlmanacInboxInputProps) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const prefIdPrefix = useId();

  const model = deriveAlmanacInboxModel(props);
  const { focal } = model;
  const decideAllowed = canDecideApproval(props);
  const dayLabel = formatInboxDay(props.now, locale);

  const headline =
    focal.kind === "loading" && model.needsYouCount === 0
      ? gt`Checking your inbox`
      : model.needsYouCount === 0
        ? gt`Nothing needs you right now`
        : gt`${plural(
            { count: model.needsYouCount },
            {
              one: "One thing needs you",
              other: part`${{ count: model.needsYouCount }} things need you`,
            },
          )}`;

  const handleOpenRun = (row: AlmanacTask, run: ScheduledTaskRunSummary | null) => {
    if (run !== null) {
      props.open(row, "runs", run);
      return;
    }
    props.open(row, "runs");
  };

  const handleOpenThread = (row: AlmanacTask, run: ScheduledTaskRunSummary | null) => {
    if (!hasConversation(row, run)) return;
    if (run !== null) {
      props.onThread(row, run);
      return;
    }
    props.onThread(row);
  };

  const handleDecide = (allow: boolean) => {
    if (!decideAllowed || props.evidence.approval === null) return;
    props.evidence.decide(props.evidence.approval.id, allow);
  };

  const handleRetry = (row: AlmanacTask) => {
    if (!canRetryTask(row, props.busy)) return;
    props.onRun(row);
  };

  const handlePreferenceChange = (
    notice: AlmanacNotice,
    channel: AlmanacInboxChannel,
    checked: boolean,
  ) => {
    props.onPreferences(updateAlmanacPreference(props.preferences, notice, channel, checked));
  };

  const renderFocalContent = () => {
    switch (focal.kind) {
      case "approval": {
        const timeLabel = formatInboxTime(focal.at, props.now, focal.row.timeZone, locale);
        const detail = focal.approval.detail.trim();
        const showCommand = isCommandDetail(detail);
        const scopeNote =
          focal.run !== null
            ? gt`Approve once covers this request in run #${{ number: focal.run.number }} only`
            : gt`Approve once covers this request only`;
        const readOnly = !focal.approval.canDecide;
        const unavailableReason = readOnly
          ? (focal.approval.unavailableReason ??
            gt`Review this approval in the original conversation.`)
          : props.evidence.busy
            ? gt`Sending your decision…`
            : props.busy
              ? gt`Wait for the current action to finish.`
              : null;

        return (
          <div className="ap-lettertext" aria-busy={props.evidence.busy || undefined}>
            <FocalCardHeader
              row={focal.row}
              run={focal.run}
              timeLabel={timeLabel}
              chip={
                <span className="ap-chip ap-wait">
                  <Hourglass size={12.5} aria-hidden="true" />
                  {gt`Needs you`}
                </span>
              }
              onOpenRun={(row, run) => handleOpenRun(row, run)}
            />
            <h2 className="ap-h2l">{focal.approval.title}</h2>
            {showCommand ? (
              <>
                <p className="ap-body">
                  {gt`Waiting for your approval before continuing on ${{ machine: focal.row.machine }}.`}
                </p>
                <div className="ap-cmd">
                  <SquareTerminal size={15} aria-hidden="true" />
                  <code className="ap-code">{detail}</code>
                  <span className="ap-grow" />
                  <span className="ap-on">
                    <Monitor size={12} aria-hidden="true" />
                    {gt`on ${{ machine: focal.row.machine }}`}
                  </span>
                </div>
              </>
            ) : (
              <p className="ap-body">
                {detail.length > 0
                  ? detail
                  : gt`Waiting for your approval before continuing on ${{ machine: focal.row.machine }}.`}
              </p>
            )}
            {model.stepSummary !== null ? (
              <StepEvidenceRow summary={model.stepSummary} scopeNote={scopeNote} />
            ) : (
              <div className="ap-evidence">
                <span className="ap-small ap-once">{scopeNote}</span>
              </div>
            )}
            {unavailableReason !== null && (
              <div className="ap-readonly-note">
                {readOnly ? (
                  <Lock size={12} aria-hidden="true" />
                ) : (
                  <LoaderCircle size={12} aria-hidden="true" />
                )}
                <span>{unavailableReason}</span>
              </div>
            )}
            {props.evidence.error !== null && (
              <div className="ap-error-note" role="alert">
                <CircleAlert size={14} aria-hidden="true" />
                <span>{props.evidence.error}</span>
              </div>
            )}
            <div className="ap-row ap-actions">
              {hasConversation(focal.row, focal.run) && (
                <button
                  type="button"
                  className="ap-link"
                  onClick={() => handleOpenThread(focal.row, focal.run)}
                >
                  <MessagesSquare size={14} aria-hidden="true" />
                  {gt`Open conversation`}
                </button>
              )}
              <span className="ap-grow" />
              <button
                type="button"
                className="ap-btn ap-ghost"
                disabled={!decideAllowed}
                onClick={() => handleDecide(false)}
              >
                <X size={15} aria-hidden="true" />
                {gt`Decline`}
              </button>
              <button
                type="button"
                className="ap-btn ap-primary"
                disabled={!decideAllowed}
                onClick={() => handleDecide(true)}
              >
                {props.evidence.busy ? (
                  <LoaderCircle size={15} aria-hidden="true" />
                ) : (
                  <Check size={15} aria-hidden="true" />
                )}
                {props.evidence.busy ? gt`Sending…` : gt`Approve once`}
              </button>
            </div>
          </div>
        );
      }

      case "approval_unavailable": {
        const timeLabel = formatInboxTime(focal.at, props.now, focal.row.timeZone, locale);
        return (
          <div className="ap-lettertext">
            <FocalCardHeader
              row={focal.row}
              run={focal.run}
              timeLabel={timeLabel}
              chip={
                <span className="ap-chip ap-wait">
                  <Hourglass size={12.5} aria-hidden="true" />
                  {gt`Needs you`}
                </span>
              }
              onOpenRun={(row, run) => handleOpenRun(row, run)}
            />
            <h2 className="ap-h2l">{gt`Approval waiting for review`}</h2>
            <p className="ap-body">
              {gt`Approval details are not available in this view. Open the conversation or run to review the request.`}
            </p>
            <div className="ap-row ap-actions">
              {hasConversation(focal.row, focal.run) && (
                <button
                  type="button"
                  className="ap-link"
                  onClick={() => handleOpenThread(focal.row, focal.run)}
                >
                  <MessagesSquare size={14} aria-hidden="true" />
                  {gt`Open conversation`}
                </button>
              )}
              <span className="ap-grow" />
              <button
                type="button"
                className="ap-btn ap-ghost"
                disabled={props.busy}
                onClick={() => props.refresh()}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {gt`Refresh`}
              </button>
              {focal.run !== null && (
                <button
                  type="button"
                  className="ap-btn ap-primary"
                  onClick={() => handleOpenRun(focal.row, focal.run)}
                >
                  {gt`View run`}
                </button>
              )}
            </div>
          </div>
        );
      }

      case "loading": {
        const timeLabel = formatInboxTime(focal.at, props.now, focal.row.timeZone, locale);
        return (
          <div className="ap-lettertext" aria-busy="true">
            <FocalCardHeader
              row={focal.row}
              run={focal.run}
              timeLabel={timeLabel}
              chip={
                <span className="ap-chip ap-mute">
                  <LoaderCircle size={12.5} aria-hidden="true" />
                  {gt`Loading`}
                </span>
              }
              onOpenRun={(row, run) => handleOpenRun(row, run)}
            />
            <h2 className="ap-h2l">{gt`Checking run details`}</h2>
            <p className="ap-body">
              {gt`Loading the latest evidence for ${{ title: focal.row.task.title }}.`}
            </p>
            <div className="ap-row ap-actions">
              {hasConversation(focal.row, focal.run) && (
                <button
                  type="button"
                  className="ap-link"
                  onClick={() => handleOpenThread(focal.row, focal.run)}
                >
                  <MessagesSquare size={14} aria-hidden="true" />
                  {gt`Open conversation`}
                </button>
              )}
              <span className="ap-grow" />
              {focal.run !== null && (
                <button
                  type="button"
                  className="ap-btn ap-ghost"
                  onClick={() => handleOpenRun(focal.row, focal.run)}
                >
                  {gt`View run`}
                </button>
              )}
            </div>
          </div>
        );
      }

      case "error": {
        const timeLabel = formatInboxTime(focal.at, props.now, focal.row.timeZone, locale);
        return (
          <div className="ap-lettertext">
            <FocalCardHeader
              row={focal.row}
              run={focal.run}
              timeLabel={timeLabel}
              chip={
                <span className="ap-chip ap-fail">
                  <CircleAlert size={12.5} aria-hidden="true" />
                  {gt`Unavailable`}
                </span>
              }
              onOpenRun={(row, run) => handleOpenRun(row, run)}
            />
            <h2 className="ap-h2l">{gt`Could not load run details`}</h2>
            <div className="ap-error-note" role="alert">
              <CircleAlert size={14} aria-hidden="true" />
              <span>{focal.error}</span>
            </div>
            <div className="ap-row ap-actions">
              {hasConversation(focal.row, focal.run) && (
                <button
                  type="button"
                  className="ap-link"
                  onClick={() => handleOpenThread(focal.row, focal.run)}
                >
                  <MessagesSquare size={14} aria-hidden="true" />
                  {gt`Open conversation`}
                </button>
              )}
              <span className="ap-grow" />
              <button
                type="button"
                className="ap-btn ap-ghost"
                disabled={props.busy}
                onClick={() => props.refresh()}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {gt`Refresh`}
              </button>
            </div>
          </div>
        );
      }

      case "failure": {
        const timeLabel = formatInboxTime(focal.at, props.now, focal.row.timeZone, locale);
        const retryAllowed = canRetryTask(focal.row, props.busy);
        const retryReason = focal.row.task.blockedByPolicy
          ? focal.row.task.blockedByPolicy
          : !focal.row.canRun
            ? gt`Read-only access: you cannot retry this automation.`
            : null;
        return (
          <div className="ap-lettertext">
            <FocalCardHeader
              row={focal.row}
              run={focal.run}
              timeLabel={timeLabel}
              chip={
                <span className="ap-chip ap-fail">
                  <CircleAlert size={12.5} aria-hidden="true" />
                  {gt`Needs you`}
                </span>
              }
              onOpenRun={(row, run) => handleOpenRun(row, run)}
            />
            <h2 className="ap-h2l">{gt`${{ title: focal.row.task.title }} failed`}</h2>
            <p className="ap-body">
              {focal.detail ??
                gt`${{ project: focal.row.project }} on ${{ machine: focal.row.machine }} stopped with an error. Open the run to see details.`}
            </p>
            {model.stepSummary !== null && <StepEvidenceRow summary={model.stepSummary} />}
            {retryReason !== null && (
              <div className="ap-readonly-note">
                <Lock size={12} aria-hidden="true" />
                <span>{retryReason}</span>
              </div>
            )}
            <div className="ap-row ap-actions">
              {hasConversation(focal.row, focal.run) && (
                <button
                  type="button"
                  className="ap-link"
                  onClick={() => handleOpenThread(focal.row, focal.run)}
                >
                  <MessagesSquare size={14} aria-hidden="true" />
                  {gt`Open conversation`}
                </button>
              )}
              <span className="ap-grow" />
              <button
                type="button"
                className="ap-btn ap-ghost"
                onClick={() => handleOpenRun(focal.row, focal.run)}
              >
                {gt`See details`}
              </button>
              <button
                type="button"
                className="ap-btn ap-primary"
                disabled={!retryAllowed}
                onClick={() => handleRetry(focal.row)}
              >
                <RotateCcw size={15} aria-hidden="true" />
                {gt`Retry`}
              </button>
            </div>
          </div>
        );
      }

      case "done": {
        const timeLabel = formatInboxTime(focal.at, props.now, focal.row.timeZone, locale);
        return (
          <div className="ap-lettertext">
            <FocalCardHeader
              row={focal.row}
              run={focal.run}
              timeLabel={timeLabel}
              chip={
                <span className="ap-chip ap-ok">
                  <Check size={12.5} aria-hidden="true" />
                  {gt`Completed`}
                </span>
              }
              onOpenRun={(row, run) => handleOpenRun(row, run)}
            />
            <h2 className="ap-h2l">
              {focal.run !== null
                ? gt`${{ title: focal.row.task.title }} finished · Run #${{ number: focal.run.number }}`
                : gt`${{ title: focal.row.task.title }} finished`}
            </h2>
            <p className="ap-body">
              {focal.detail ??
                gt`Finished on ${{ machine: focal.row.machine }}. Open the run to review what happened.`}
            </p>
            {model.stepSummary !== null && <StepEvidenceRow summary={model.stepSummary} />}
            <div className="ap-row ap-actions">
              {hasConversation(focal.row, focal.run) && (
                <button
                  type="button"
                  className="ap-link"
                  onClick={() => handleOpenThread(focal.row, focal.run)}
                >
                  <MessagesSquare size={14} aria-hidden="true" />
                  {gt`Open conversation`}
                </button>
              )}
              <span className="ap-grow" />
              <button
                type="button"
                className="ap-btn ap-ghost"
                onClick={() => handleOpenRun(focal.row, focal.run)}
              >
                {gt`Open run`}
              </button>
            </div>
          </div>
        );
      }

      case "empty":
        return (
          <div className="ap-lettertext">
            <div className="ap-from">
              <span className="ap-stamp ar-ap-st-ib" aria-hidden="true" />
              <span className="ap-from-meta">
                <span className="ap-from-title">
                  <span className="ap-from-name">{gt`Inbox`}</span>
                </span>
                <small>{dayLabel}</small>
              </span>
              <span className="ap-chip ap-mute">
                <Check size={12.5} aria-hidden="true" />
                {gt`Caught up`}
              </span>
            </div>
            <h2 className="ap-h2l">{gt`Nothing needs you right now`}</h2>
            <p className="ap-body">
              {gt`Pending approvals, failed runs, and recent automation updates will appear here.`}
            </p>
            <div className="ap-row ap-actions">
              <button
                type="button"
                className="ap-link"
                onClick={() => props.open(props.selected, "overview")}
              >
                {gt`Open overview`}
              </button>
              <span className="ap-grow" />
              <button
                type="button"
                className="ap-btn ap-ghost"
                disabled={props.busy}
                onClick={() => props.refresh()}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {gt`Refresh`}
              </button>
            </div>
          </div>
        );
    }
  };

  const renderEarlierItem = (item: AlmanacInboxEarlierItem) => {
    const timeLabel = formatInboxTime(item.at, props.now, item.row.timeZone, locale);

    if (item.kind === "approval") {
      return (
        <article key={item.key} className="ap-note ap-notewait">
          <span className={`ap-stamp ar-ap-st-${item.row.stamp}`} aria-hidden="true" />
          <div>
            <div className="ap-notehead">
              <b>{gt`${{ title: item.row.task.title }} needs approval`}</b>
              {timeLabel !== null && <span className="ap-when">{timeLabel}</span>}
            </div>
            <p>
              {item.run !== null
                ? gt`${{ project: item.row.project }} on ${{ machine: item.row.machine }} · Run #${{ number: item.run.number }} is waiting for your approval.`
                : gt`${{ project: item.row.project }} on ${{ machine: item.row.machine }} is waiting for your approval.`}
            </p>
            <div className="ap-row ap-gap14 ap-note-actions">
              <span className="ap-chip ap-wait">
                <Hourglass size={12.5} aria-hidden="true" />
                {gt`Needs you`}
              </span>
              <button
                type="button"
                className="ap-link"
                aria-label={gt`Review ${{ title: item.row.task.title }}`}
                onClick={() =>
                  item.run !== null
                    ? props.open(item.row, "inbox", item.run)
                    : props.open(item.row, "inbox")
                }
              >
                {gt`Review`}
              </button>
              {item.run !== null && (
                <button
                  type="button"
                  className="ap-link"
                  aria-label={gt`View run for ${{ title: item.row.task.title }}`}
                  onClick={() => handleOpenRun(item.row, item.run)}
                >
                  {gt`View run`}
                </button>
              )}
            </div>
          </div>
        </article>
      );
    }

    if (item.kind === "failure") {
      const retryAllowed = canRetryTask(item.row, props.busy);
      return (
        <article key={item.key} className="ap-note ap-notefail">
          <span className={`ap-stamp ar-ap-st-${item.row.stamp}`} aria-hidden="true" />
          <div>
            <div className="ap-notehead">
              <b>{gt`${{ title: item.row.task.title }} failed`}</b>
              {timeLabel !== null && <span className="ap-when">{timeLabel}</span>}
            </div>
            <p>
              {item.detail ??
                gt`${{ project: item.row.project }} on ${{ machine: item.row.machine }} stopped with an error.`}
            </p>
            <div className="ap-row ap-gap14 ap-note-actions">
              <span className="ap-chip ap-fail">
                <CircleAlert size={12.5} aria-hidden="true" />
                {gt`Needs you`}
              </span>
              <button
                type="button"
                className="ap-link"
                aria-label={gt`See details for ${{ title: item.row.task.title }}`}
                onClick={() => handleOpenRun(item.row, item.run)}
              >
                {gt`See details`}
              </button>
              {retryAllowed ? (
                <button
                  type="button"
                  className="ap-link"
                  aria-label={gt`Retry ${{ title: item.row.task.title }}`}
                  onClick={() => handleRetry(item.row)}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  {gt`Retry`}
                </button>
              ) : item.row.task.blockedByPolicy ? (
                <span className="ap-small">{gt`Blocked by policy`}</span>
              ) : !item.row.canRun ? (
                <span className="ap-small">
                  <Lock size={12} aria-hidden="true" />
                  {gt`Read-only`}
                </span>
              ) : (
                <button
                  type="button"
                  className="ap-link"
                  disabled
                  aria-label={gt`Retry ${{ title: item.row.task.title }}`}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  {gt`Retry`}
                </button>
              )}
            </div>
          </div>
        </article>
      );
    }

    if (item.kind === "finished") {
      return (
        <article key={item.key} className="ap-note">
          <span className={`ap-stamp ar-ap-st-${item.row.stamp}`} aria-hidden="true" />
          <div>
            <div className="ap-notehead">
              <b>
                {item.run !== null
                  ? gt`${{ title: item.row.task.title }} finished · Run #${{ number: item.run.number }}`
                  : gt`${{ title: item.row.task.title }} finished`}
              </b>
              {timeLabel !== null && <span className="ap-when">{timeLabel}</span>}
            </div>
            <p>
              {gt`${{ project: item.row.project }} finished on ${{ machine: item.row.machine }}.`}
            </p>
            <div className="ap-row ap-gap14 ap-note-actions">
              <span className="ap-chip ap-ok">
                <Check size={12.5} aria-hidden="true" />
                {gt`Completed`}
              </span>
              <button
                type="button"
                className="ap-link"
                aria-label={gt`Open run for ${{ title: item.row.task.title }}`}
                onClick={() => handleOpenRun(item.row, item.run)}
              >
                {gt`Open run`}
              </button>
            </div>
          </div>
        </article>
      );
    }

    const skippedInfo = describeSkippedOutcome(item.delivery, m);
    return (
      <article key={item.key} className="ap-note">
        <span className={`ap-stamp ar-ap-st-${item.row.stamp}`} aria-hidden="true" />
        <div>
          <div className="ap-notehead">
            <b>{gt`${{ title: item.row.task.title }} skipped delivery`}</b>
            {timeLabel !== null && <span className="ap-when">{timeLabel}</span>}
          </div>
          <p>{skippedInfo.detail}</p>
          <div className="ap-row ap-gap14 ap-note-actions">
            <span className={`ap-chip ap-${skippedInfo.tone}`}>
              {skippedInfo.tone === "wait" ? (
                <CircleAlert size={12.5} aria-hidden="true" />
              ) : (
                <Copy size={12.5} aria-hidden="true" />
              )}
              {skippedInfo.chip}
            </span>
            <button
              type="button"
              className="ap-link"
              aria-label={gt`Open webhook for ${{ title: item.row.task.title }}`}
              onClick={() => props.open(item.row, "webhook")}
            >
              {gt`Open webhook`}
            </button>
          </div>
        </div>
      </article>
    );
  };

  const earlierBadge =
    model.todayEarlierCount > 0
      ? gt`${{ count: model.todayEarlierCount }} today`
      : model.totalMatchingEarlier > 0
        ? gt`${plural(
            { count: model.totalMatchingEarlier },
            {
              one: "1 item",
              other: part`${{ count: model.totalMatchingEarlier }} items`,
            },
          )}`
        : null;

  const focalTone = focalToneClass(focal.kind);
  return (
    <div className="ap-s4-page">
      <div className="ap-titleblock ap-tb4">
        <div className="ap-eyebrow">
          <Inbox size={13} aria-hidden="true" />
          {dayLabel}
        </div>
        <h1 className="ap-h1 ap-h1s">{headline}</h1>
      </div>

      <section className={focalTone ? `ap-letter ${focalTone}` : "ap-letter"}>
        {renderFocalContent()}
        <span className="ap-pic ap-mastart ar-ap-mast" aria-hidden="true" />
      </section>

      <div className="ap-lower">
        <section className="ap-earlier">
          <div className="ap-cardhead">
            <h2 className="ap-h3">{gt`Earlier`}</h2>
            <span className="ap-grow" />
            {earlierBadge !== null && <span className="ap-small">{earlierBadge}</span>}
          </div>
          {model.earlier.length > 0 ? (
            model.earlier.map(renderEarlierItem)
          ) : (
            <div className="ap-note ap-noteempty">
              {model.hiddenByPreferencesCount > 0
                ? gt`No items match your inbox preferences.`
                : gt`Nothing else to show here yet.`}
            </div>
          )}
          {model.totalMatchingEarlier > model.earlier.length && (
            <div className="ap-earlier-more">
              {gt`Showing ${{ shown: model.earlier.length }} of ${{ total: model.totalMatchingEarlier }}`}
            </div>
          )}
        </section>

        <section className="ap-prefs">
          <div className="ap-cardhead">
            <h2 className="ap-h3">{gt`What reaches you`}</h2>
          </div>
          <table className="ap-prefgrid">
            <caption className="ap-sr-only">{gt`Notification preferences`}</caption>
            <colgroup>
              <col />
              <col className="ap-prefcol-check" />
              <col className="ap-prefcol-check" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">
                  <span className="ap-sr-only">{gt`Event`}</span>
                </th>
                <th scope="col">{gt`Inbox`}</th>
                <th scope="col">{gt`Notify`}</th>
              </tr>
            </thead>
            <tbody>
              {ALMANAC_NOTICE_ORDER.map((notice) => {
                const label = noticeLabel(gt, notice);
                const pref = props.preferences[notice];
                const inboxId = `${prefIdPrefix}-${notice}-inbox`;
                const notifyId = `${prefIdPrefix}-${notice}-notify`;

                return (
                  <tr key={notice}>
                    <th scope="row" className="ap-pl">
                      {label}
                    </th>
                    <td>
                      <label htmlFor={inboxId} className="ap-check">
                        <input
                          id={inboxId}
                          type="checkbox"
                          className="ap-check-input"
                          checked={pref.inbox}
                          onChange={(event) =>
                            handlePreferenceChange(notice, "inbox", event.target.checked)
                          }
                        />
                        <Check
                          size={11}
                          strokeWidth={3}
                          className="ap-check-mark"
                          aria-hidden="true"
                        />
                        <span className="ap-sr-only">{gt`${{ category: label }} in inbox`}</span>
                      </label>
                    </td>
                    <td>
                      <label htmlFor={notifyId} className="ap-check">
                        <input
                          id={notifyId}
                          type="checkbox"
                          className="ap-check-input"
                          checked={pref.notify}
                          onChange={(event) =>
                            handlePreferenceChange(notice, "notify", event.target.checked)
                          }
                        />
                        <Check
                          size={11}
                          strokeWidth={3}
                          className="ap-check-mark"
                          aria-hidden="true"
                        />
                        <span className="ap-sr-only">
                          {gt`${{ category: label }} notifications`}
                        </span>
                      </label>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="ap-prefnote">
            <BellRing size={14} aria-hidden="true" />
            <span>
              {model.anyNotifyEnabled
                ? props.viewer
                  ? gt`Notifications go to ${{ viewer: props.viewer }}`
                  : gt`Notifications apply on this device`
                : gt`Device notifications are off`}
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
