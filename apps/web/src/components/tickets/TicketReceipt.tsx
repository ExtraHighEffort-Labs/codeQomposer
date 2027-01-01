import {
  isPassingTicketCheck,
  type TicketReview,
  type TicketVerification,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  FileDiffIcon,
  HourglassIcon,
} from "lucide-react";
import type { MouseEvent } from "react";

import { Button } from "../ui/button";
import {
  commandDisplayText,
  withVisibleControlCharacters,
} from "@t3tools/client-runtime/work-log/command-label";
import { TicketFiles } from "./TicketNotes";
import { type DetailProps, isCurrentReview } from "./TicketsPanel.logic";
import { TicketThreadLink } from "./TicketThreadLink";

export function ReceiptCheck({ check }: { readonly check: TicketVerification["checks"][number] }) {
  const gt = useGT();
  const passed = isPassingTicketCheck(check);
  const Icon = passed ? CircleCheckIcon : CircleXIcon;
  const row = "flex min-w-0 items-start gap-2 px-2.5 py-2 pointer-coarse:py-3";
  const result = (
    <>
      <Icon
        aria-hidden="true"
        className={`size-4 shrink-0 ${passed ? "text-success-foreground" : "text-destructive-foreground"}`}
      />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <code dir="ltr" className="font-mono wrap-anywhere">
          {commandDisplayText(check.command)}
        </code>
        <span className={passed ? "text-muted-foreground" : "text-destructive-foreground"}>
          {check.exitCode === null
            ? gt`Passed · Confirmed by Claude`
            : passed
              ? gt`Passed`
              : gt`Failed with exit code ${{ code: check.exitCode }}`}
        </span>
      </span>
    </>
  );
  if (!check.outputTail.trim()) return <div className={row}>{result}</div>;
  return (
    <details className="group motion-disclosure">
      <summary
        className={`${row} cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring`}
      >
        {result}
        <ChevronRightIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground motion-chevron group-open:rotate-90"
        />
      </summary>
      <pre
        dir="ltr"
        tabIndex={0}
        className="max-h-60 overflow-auto border-t bg-muted/20 p-2.5 whitespace-pre-wrap wrap-anywhere"
      >
        {withVisibleControlCharacters(check.outputTail)}
      </pre>
    </details>
  );
}

function ReviewResult({
  board,
  ticket,
  threadRef,
  review,
}: Pick<DetailProps, "board" | "ticket" | "threadRef"> & { readonly review: TicketReview }) {
  const gt = useGT();
  const verdicts = {
    pass: { label: gt`Passed`, Icon: CircleCheckIcon, tone: "text-success-foreground" },
    changes_requested: {
      label: gt`Changes requested`,
      Icon: CircleAlertIcon,
      tone: "text-warning-foreground",
    },
    inconclusive: {
      label: gt`Inconclusive`,
      Icon: CircleHelpIcon,
      tone: "text-warning-foreground",
    },
    running: { label: gt`In progress`, Icon: HourglassIcon, tone: "text-muted-foreground" },
  };
  const { label, Icon, tone } = verdicts[review.verdict ?? "running"];
  const current = isCurrentReview(board.spec?.version ?? 0, ticket, review);
  return (
    <div className="grid grid-cols-1 gap-2">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Icon aria-hidden="true" className={`size-4 shrink-0 ${tone}`} />
        <span className="font-medium">{label}</span>
        {review.role && <bdi className="font-medium">@{review.role.name}</bdi>}
        {review.model && <bdi className="text-muted-foreground">{review.model}</bdi>}
        {!current && (
          <span className="rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground">
            {gt`From an earlier version (Spec v${{ version: review.specVersion }})`}
          </span>
        )}
      </p>
      {review.summary && (
        <p className="whitespace-pre-wrap wrap-anywhere" dir="auto">
          {review.summary}
        </p>
      )}
      <div>
        <TicketThreadLink environmentId={threadRef.environmentId} threadId={review.threadId}>
          {gt`Open reviewer thread`}
        </TicketThreadLink>
      </div>
    </div>
  );
}

export function TicketReceipt({
  onViewDiff,
  ...props
}: Pick<DetailProps, "board" | "ticket" | "threadRef"> & {
  readonly onViewDiff: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const gt = useGT();
  const { ticket } = props;
  const { verification, review } = ticket;
  const latest = review?.taskId === verification?.review?.taskId ? undefined : review;
  return (
    <>
      {verification && (
        <section className="grid grid-cols-1 gap-2.5 rounded-xl border bg-muted/20 p-3 text-xs">
          <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="me-auto text-sm font-semibold">{gt`Verification receipt`}</h3>
            <span className="text-muted-foreground">
              {gt`Spec v${{ version: ticket.verifiedSpecVersion ?? ticket.specVersion }}`}
            </span>
            <span className="text-muted-foreground">
              {gt`Commit`}{" "}
              <code dir="ltr" className="font-mono text-foreground">
                {verification.headSha.slice(0, 7)}
              </code>
            </span>
            <time className="text-muted-foreground tabular-nums" dateTime={verification.verifiedAt}>
              {new Date(verification.verifiedAt).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
          </header>
          {verification.checks.length > 0 && (
            <ul className="grid grid-cols-1 gap-1.5">
              {verification.checks.map((check) => (
                <li key={check.itemId} className="min-w-0 rounded-lg border bg-background">
                  <ReceiptCheck check={check} />
                </li>
              ))}
            </ul>
          )}
          {verification.waiverReason && (
            <div className="rounded-lg border border-warning/30 bg-warning/5 px-2.5 py-2">
              <p className="flex items-center gap-2 font-medium text-warning-foreground">
                <CircleAlertIcon aria-hidden="true" className="size-4 shrink-0" />
                {gt`Checks waived by the Lead`}
              </p>
              <p className="mt-1 whitespace-pre-wrap wrap-anywhere" dir="auto">
                {verification.waiverReason}
              </p>
            </div>
          )}
          {!verification.checks.length && !verification.waiverReason && (
            <p className="text-muted-foreground">{gt`No checks recorded.`}</p>
          )}
          {verification.review && (
            <div className="grid grid-cols-1 gap-1.5 border-t pt-2.5">
              <h4 className="font-semibold">{gt`Independent review`}</h4>
              <ReviewResult {...props} review={verification.review} />
            </div>
          )}
          <div className="flex flex-wrap items-start justify-between gap-2 border-t pt-2">
            {verification.files.length > 0 ? (
              <TicketFiles
                label={gt`Changed files · ${{ count: verification.files.length }}`}
                files={verification.files}
              />
            ) : (
              <p className="py-1 text-muted-foreground">{gt`No changed files.`}</p>
            )}
            {ticket.childThreadId && (
              <Button size="compact" variant="outline" onClick={onViewDiff}>
                <FileDiffIcon aria-hidden="true" />
                {gt`View diff`}
              </Button>
            )}
          </div>
        </section>
      )}
      {latest && (
        <section className="grid grid-cols-1 gap-1.5 rounded-xl border bg-muted/20 p-3 text-xs">
          <h3 className="text-sm font-semibold">{gt`Independent review`}</h3>
          <ReviewResult {...props} review={latest} />
        </section>
      )}
    </>
  );
}
