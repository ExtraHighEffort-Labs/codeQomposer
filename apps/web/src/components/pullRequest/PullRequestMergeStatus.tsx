import { pullRequestConversationThreads } from "@t3tools/contracts";
import type {
  PullRequestDetailView,
  PullRequestReviewDecision,
  PullRequestChecksState,
} from "@t3tools/contracts";
import { useGT, useMessages, plural, part } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  Clock3Icon,
  MessageSquareIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { resolvePullRequestState } from "./pullRequestPresentation";

export function PullRequestMergeStatus({
  detail,
  decision,
  checksState,
  checksSummary,
  checksIcon,
  primaryAction,
  approvalCount,
  activityAvailable,
  canWrite,
  onChecks,
  onTimeline,
}: {
  detail: PullRequestDetailView;
  decision: PullRequestReviewDecision | null | undefined;
  checksState: PullRequestChecksState | null;
  checksSummary: string | null;
  checksIcon: ReactNode;
  primaryAction: ReactNode;
  approvalCount: number;
  activityAvailable: boolean;
  canWrite: boolean;
  onChecks: () => void;
  onTimeline: () => void;
}) {
  const gt = useGT();
  const state = resolvePullRequestState(detail, useMessages());
  const open = detail.state === "open";
  const conflicts = detail.mergeability === "conflicting";
  const clear = detail.mergeability === "mergeable";
  const threads = pullRequestConversationThreads(detail).filter(
    (thread) => !thread.isResolved,
  ).length;
  const approval = decision === "approved" || (!decision && approvalCount > 0);
  const attention = conflicts || checksState === "failing" || decision === "changes-requested";
  const waiting =
    attention ||
    (!approval && detail.reviewers.length > 0) ||
    threads > 0 ||
    decision === "review-required" ||
    checksState === "pending" ||
    !clear;
  return (
    <section className="cq-pr-merge">
      <header>
        <h2>{gt`Merge status`}</h2>
        <span data-tone={open && waiting ? "pending" : "default"}>
          {!open || detail.isDraft
            ? state.label
            : !canWrite
              ? gt`Read only`
              : waiting
                ? gt`Waiting`
                : state.label}
        </span>
      </header>
      <div className="cq-pr-chain">
        <div>
          <i data-tone={open ? (clear ? "passing" : conflicts ? "failing" : "default") : "default"}>
            {!open ? (
              <state.Icon />
            ) : clear ? (
              <CheckIcon />
            ) : conflicts ? (
              <TriangleAlertIcon />
            ) : (
              <Clock3Icon />
            )}
          </i>
          {!open
            ? state.label
            : clear
              ? gt`No merge conflicts`
              : conflicts
                ? gt`Merge conflicts`
                : gt`Merge status unknown`}
        </div>
        <div>
          {checksIcon ?? (
            <i>
              <Clock3Icon />
            </i>
          )}
          <button type="button" onClick={onChecks}>
            {checksSummary || gt`No checks reported`}
            <ChevronRightIcon aria-hidden />
          </button>
        </div>
        {activityAvailable ? (
          <div>
            <i data-tone={threads ? "pending" : "passing"}>
              {threads ? <MessageSquareIcon /> : <CheckIcon />}
            </i>
            <button type="button" onClick={onTimeline}>
              {threads
                ? gt`${plural(
                    { count: threads },
                    {
                      one: part`${{ count: threads }} open thread`,
                      other: part`${{ count: threads }} open threads`,
                    },
                  )}`
                : gt`No open threads`}
              <ChevronRightIcon aria-hidden />
            </button>
          </div>
        ) : null}
        {decision || approval || detail.reviewers.length > 0 ? (
          <div>
            <i
              data-tone={
                approval ? "passing" : decision === "changes-requested" ? "pending" : "default"
              }
            >
              {approval ? <CheckIcon /> : <Clock3Icon />}
            </i>
            <button type="button" onClick={onTimeline}>
              {decision === "changes-requested"
                ? gt`Changes requested`
                : decision === "review-required"
                  ? gt`Approval required`
                  : approval
                    ? gt({ context: "review decision" })`Approved`
                    : gt`Review requested`}
              <ChevronRightIcon aria-hidden />
            </button>
          </div>
        ) : null}
      </div>
      <div className="cq-pr-primary">{primaryAction}</div>
    </section>
  );
}
