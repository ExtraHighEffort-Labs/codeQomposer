import { subagentCardDetail } from "@t3tools/client-runtime/state/subagent-display";
import { type HeadroomEntry, ticketHold, ticketOverlaps } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleIcon,
  HourglassIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { HeadroomRunNow } from "../headroom/HeadroomRunNow";
import { useTicketHeadroom } from "../headroom/useHeadroom";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { useTicketActivity } from "./TicketActivity";
import { TicketNotes } from "./TicketNotes";
import { TicketReceipt } from "./TicketReceipt";
import { type DetailProps, type TaskTab, ticketSync } from "./TicketsPanel.logic";
import {
  MessageAuthor,
  ReviewerNote,
  TicketFacts,
  TicketModel,
  TicketStatus,
  TicketSyncNote,
  ticketTone,
} from "./TicketSummary";

interface CardProps extends DetailProps {
  readonly wait: HeadroomEntry | undefined;
}

/** What the task is doing or waiting for: one line while folded, all of it once open. */
function TicketNow({ board, ticket, threadRef, wait, open }: CardProps & { open: boolean }) {
  const gt = useGT();
  const hold = ticketHold(board.tickets, ticket);
  const unsent = ticket.rework?.sent === false;
  const latest = unsent
    ? undefined
    : board.messages.findLast((message) => message.ticketId === ticket.id);
  const current = useTicketActivity({ threadRef, ticket }, latest?.createdAt);
  const activity = unsent ? null : current;
  const waiting = !ticket.issue && (wait || hold);
  const reviewing =
    ticket.status === "reviewing" &&
    board.reviewer &&
    ticketSync(board, ticket)?.type !== "checking";
  const preview = ticket.issue || activity || latest?.text || ticket.summary || ticket.task;
  const author = activity ? "child" : (latest?.from ?? (ticket.summary ? "child" : "lead"));
  return (
    <span className="flex min-w-0 flex-1 items-start gap-1 text-muted-foreground">
      {waiting && <HourglassIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0" />}
      <span className={`min-w-0 ${open ? "line-clamp-4 wrap-anywhere" : "truncate"}`} dir="auto">
        {waiting ? (
          (wait?.reason ??
          (hold && gt`Waiting for ${{ ticketId: hold.ticket.id }}, which changes the same files`))
        ) : unsent && !ticket.issue ? (
          <TicketSyncNote board={board} ticket={ticket} />
        ) : reviewing && !ticket.issue ? (
          <ReviewerNote threadRef={threadRef} board={board} ticket={ticket} />
        ) : (
          <>
            <strong
              className={`font-medium ${ticket.issue ? "text-warning-foreground" : "text-foreground"}`}
            >
              {ticket.issue ? gt`Blocked` : <MessageAuthor from={author} />}
            </strong>
            {" · "}
            <bdi>{subagentCardDetail(preview)?.slice(0, 280) || preview.slice(0, 280)}</bdi>
          </>
        )}
      </span>
    </span>
  );
}

function TicketCardDetails({
  onView,
  wait,
  ...props
}: CardProps & { readonly onView: (tab: TaskTab) => void }) {
  const gt = useGT();
  const { board, ticket, threadRef } = props;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2.5 border-t px-3 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="compact" variant="outline" onClick={() => onView("chat")}>
          {gt`Open ${{ ticketId: ticket.id }}`}
        </Button>
        {wait && <HeadroomRunNow environmentId={threadRef.environmentId} entry={wait} />}
      </div>
      {ticket.status !== "cancelled" && <TicketFacts threadRef={threadRef} ticket={ticket} />}
      <TicketSyncNote
        board={board}
        ticket={ticket}
        className="text-muted-foreground wrap-anywhere"
      />
      <TicketNotes board={board} ticket={ticket} />
      {ticket.checklist.length > 0 && (
        <ul aria-label={gt`Checklist`} className="grid grid-cols-1 gap-1">
          {ticket.checklist.map((item, index) => {
            const Icon = item.done ? CircleCheckIcon : CircleIcon;
            return (
              // oxlint-disable-next-line react/no-array-index-key -- Ticket progress identifies each fixed criterion by position. Labels can repeat.
              <li key={index} className="flex min-w-0 items-start gap-2">
                <Icon
                  aria-hidden="true"
                  className={`mt-px size-3.5 shrink-0 ${item.done ? "text-success-foreground" : "text-muted-foreground"}`}
                />
                <span className="sr-only">{item.done ? gt`Done` : gt`Pending`}</span>
                <span className="min-w-0 wrap-anywhere" dir="auto">
                  {item.text}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <TicketReceipt
        board={board}
        ticket={ticket}
        threadRef={threadRef}
        onViewDiff={() => onView("diff")}
      />
      {/* Boards verified before receipts existed carry only this text. */}
      {!ticket.verification && ticket.evidence && (
        <div>
          <h3 className="mb-0.5 font-semibold">{gt`Review evidence`}</h3>
          <p className="whitespace-pre-wrap wrap-anywhere" dir="auto">
            {ticket.evidence}
          </p>
        </div>
      )}
    </div>
  );
}

export function TicketCard({
  open,
  onOpenChange,
  onView,
  ...props
}: DetailProps & {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onView: (tab: TaskTab) => void;
}) {
  const gt = useGT();
  const { board, ticket, threadRef } = props;
  const wait = useTicketHeadroom(threadRef, ticket);
  const tone = ticketTone(ticket, board);
  const cancelled = ticket.status === "cancelled";
  const overlaps = ticketOverlaps(board.tickets, ticket);
  const shared =
    overlaps.length > 0
      ? gt`Shares files with ${{ tickets: overlaps.map((overlap) => overlap.ticket.id).join(", ") }}`
      : null;
  const done = ticket.checklist.filter((item) => item.done).length;
  const total = ticket.checklist.length;
  return (
    <li
      className={`min-w-0 rounded-lg border border-s-2 text-card-foreground ${cancelled ? "bg-muted/30" : "bg-card"} ${tone.border}`}
    >
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <CollapsibleTrigger
          data-ticket={ticket.id}
          className="group flex w-full min-w-0 flex-col gap-0.5 rounded-lg px-3 py-2 text-start text-xs hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <span className="flex w-full min-w-0 items-center gap-2">
            <span className="shrink-0 font-mono font-semibold text-muted-foreground">
              {ticket.id}
            </span>
            <span className="flex min-w-0 flex-1">
              {!cancelled && <TicketModel compact threadRef={threadRef} ticket={ticket} />}
            </span>
            <TicketStatus board={board} ticket={ticket} wait={wait} />
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground motion-chevron group-hover:text-foreground group-data-panel-open:rotate-90 rtl:rotate-180"
            />
          </span>
          <span
            className={`w-full text-sm leading-snug ${open ? "text-pretty wrap-anywhere" : "truncate"} ${cancelled ? "font-medium text-muted-foreground" : "font-semibold"}`}
            dir="auto"
          >
            {ticket.title}
          </span>
          {!cancelled && (
            <span className="flex w-full min-w-0 items-center gap-2 leading-5">
              <TicketNow {...props} wait={wait} open={open} />
              {shared && (
                <span className="shrink-0">
                  <TriangleAlertIcon
                    aria-hidden="true"
                    className="size-3.5 text-warning-foreground"
                  />
                  <span className="sr-only">{shared}</span>
                </span>
              )}
              {total > 0 && (
                <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                  <span className="sr-only">{gt`Checklist`}</span>
                  <span
                    aria-hidden="true"
                    className="h-1 w-12 overflow-hidden rounded-full bg-foreground/10"
                  >
                    <span
                      className={`block h-full origin-left transition-transform duration-(--motion-size) rtl:origin-right ${wait ? "bg-muted-foreground" : tone.fill}`}
                      style={{ transform: `scaleX(${done / total})` }}
                    />
                  </span>
                  <span className="font-medium tabular-nums">
                    {done}/{total}
                  </span>
                </span>
              )}
            </span>
          )}
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <TicketCardDetails {...props} wait={wait} onView={onView} />
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}
