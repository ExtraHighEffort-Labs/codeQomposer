import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { subagentCardDetail } from "@t3tools/client-runtime/state/subagent-display";
import type { TicketRecord, TicketState } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon, FileDiffIcon, FileTextIcon, OrbitIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { create } from "zustand";

import { ApproveButton } from "../GitApprove";
import { SaveToKnowledge } from "../knowledge/KnowledgePanel";
import { useTerminalActions } from "../terminal/TerminalCommand";
import { Button } from "../ui/button";
import { openTickets } from "./openTickets";
import { useTicketActivity } from "./TicketActivity";
import { TicketDetail } from "./TicketDetail";
import {
  type BoardProps,
  type TicketTarget,
  isVerified,
  readyForReview,
} from "./TicketsPanel.logic";
import { ResumeTickets, TicketSpecView, useSpecDraft } from "./TicketSpecView";
import { MessageAuthor, TicketSummary, ticketTone } from "./TicketSummary";
import { useTickets } from "./useTickets";

function boardKey({ threadRef, board }: BoardProps) {
  return JSON.stringify([scopedThreadKey(threadRef), board.runId]);
}

const useSelection = create(() => ({ key: "", id: "", revision: 0 }));

function selectTicket(props: BoardProps, id: string) {
  useSelection.setState(({ revision }) => ({ key: boardKey(props), id, revision: revision + 1 }));
}

function verifiedCount(board: TicketState) {
  return board.tickets.filter((ticket) => isVerified(board.spec?.version ?? 0, ticket)).length;
}

export function TicketRelay(props: BoardProps) {
  const gt = useGT();
  const { board, threadRef } = props;
  const draft = useSpecDraft(props);
  const blocked = board.tickets.find((ticket) => ticket.status === "blocked");
  const last = board.messages.at(-1);
  const version = board.spec?.version ?? 0;
  const ready = !draft && !board.paused && readyForReview(version, board.tickets);
  const id = blocked?.id ?? last?.ticketId;
  const showMessage = !!id && !board.paused && !ready;
  const tone =
    blocked || board.paused
      ? "bg-warning/10 text-warning-foreground"
      : ready
        ? "bg-success/10 text-success-foreground"
        : "bg-info/10 text-info-foreground";
  return (
    <div className="@container flex min-w-0 items-center gap-1 rounded-xl border bg-card py-1 pe-2 ps-1 text-sm shadow-xs">
      <button
        type="button"
        className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-start hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => {
          selectTicket(props, showMessage ? id : "");
          openTickets(threadRef, "tickets");
        }}
      >
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-sm font-semibold ${tone}`}
        >
          <OrbitIcon aria-hidden="true" className="size-4 @max-xs:hidden" />
          {gt`Swarm`}
          {(showMessage || blocked) && <span className="font-mono">{id}</span>}
        </span>
        <span className="min-w-0 truncate text-muted-foreground" dir="auto" role="status">
          {blocked ? (
            <>
              <strong className="font-medium text-warning-foreground">{gt`Needs you`}</strong> ·{" "}
              {blocked.issue || blocked.title}
            </>
          ) : board.paused ? (
            gt`Dispatch paused`
          ) : ready ? (
            gt`${{ total: board.tickets.length }} verified · Review changes`
          ) : last ? (
            <>
              <strong className="font-medium text-foreground">
                <MessageAuthor from={last.from} />
              </strong>{" "}
              · {last.text}
            </>
          ) : (
            gt`· ${{ verified: verifiedCount(board) }}/${{ total: board.tickets.length }} verified`
          )}
        </span>
        <ChevronRightIcon
          aria-hidden="true"
          className="ms-auto size-3.5 shrink-0 text-muted-foreground"
        />
      </button>
      <Button size="compact" variant="ghost-muted" onClick={() => openTickets(threadRef, "spec")}>
        {gt`Spec v${{ version }}`}
      </Button>
    </div>
  );
}

function TicketReview(props: BoardProps) {
  const gt = useGT();
  const { threadRef, projectId, board } = props;
  const review = useTerminalActions(threadRef)?.review;
  const draft = useSpecDraft(props);
  if (draft || board.paused || !board.spec || !readyForReview(board.spec.version, board.tickets))
    return null;
  return (
    <section className="grid grid-cols-1 gap-2 rounded-lg border border-success/30 bg-success/5 p-3">
      <h3 className="font-semibold text-success-foreground">{gt`All tasks verified against Spec v${{ version: board.spec.version }}`}</h3>
      <div className="flex flex-wrap items-center gap-2">
        {review && (
          <Button size="xs" variant="outline" onClick={review}>
            <FileDiffIcon aria-hidden="true" />
            {gt`Review changes`}
          </Button>
        )}
        <ApproveButton showReason onReview={review ?? null} />
        <SaveToKnowledge threadRef={threadRef} projectId={projectId} source="tickets" />
      </div>
    </section>
  );
}

function TicketCard({ ticket, ...props }: BoardProps & { readonly ticket: TicketRecord }) {
  const gt = useGT();
  const { board, threadRef } = props;
  const version = board.spec?.version ?? 0;
  const tone = ticketTone(ticket, version);
  const latest = board.messages.findLast((message) => message.ticketId === ticket.id);
  const activity = useTicketActivity({ threadRef, ticket }, latest?.createdAt);
  const preview = ticket.issue || activity || latest?.text || ticket.summary || ticket.task;
  const author = activity ? "child" : (latest?.from ?? (ticket.summary ? "child" : "lead"));
  return (
    <li className="min-w-0">
      <button
        type="button"
        data-ticket={ticket.id}
        onClick={() => selectTicket(props, ticket.id)}
        className={`group flex h-full w-full min-w-0 cursor-pointer flex-col gap-3 rounded-xl border border-s-2 bg-card p-4 text-start text-card-foreground shadow-xs transition-colors hover:border-primary/55 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${tone.border}`}
      >
        <TicketSummary ticket={ticket} threadRef={threadRef} version={version} />
        <span className="mt-auto flex min-w-0 items-center gap-2 rounded-lg bg-muted/80 px-3 py-2.5 text-sm leading-relaxed text-muted-foreground">
          <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">
            <strong className="font-medium text-foreground">
              {ticket.issue ? gt`Blocked` : <MessageAuthor from={author} />}
            </strong>
            {" · "}
            <bdi>{subagentCardDetail(preview)?.slice(0, 280) || preview.slice(0, 280)}</bdi>
          </span>
          <ChevronRightIcon
            aria-hidden="true"
            className="size-4 shrink-0 group-hover:text-foreground"
          />
        </span>
      </button>
    </li>
  );
}

function TicketBoard(props: BoardProps) {
  const gt = useGT();
  const { board, threadRef } = props;
  const current = useSelection((selection) =>
    selection.key === boardKey(props) ? selection : null,
  );
  const selected = board.tickets.find((ticket) => ticket.id === current?.id);
  const focus = useRef<HTMLDivElement>(null);
  const backTo = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Move keyboard focus between the ticket card and the detail back button.
  useLayoutEffect(() => {
    if (current?.id) focus.current?.querySelector("button")?.focus();
    else if (backTo.current) {
      focus.current?.querySelector<HTMLButtonElement>(`[data-ticket="${backTo.current}"]`)?.focus();
      backTo.current = null;
    }
  }, [current]);
  if (selected) {
    return (
      <div ref={focus} className="flex h-full min-h-0 min-w-0 flex-col gap-3">
        <TicketDetail
          {...props}
          key={current?.revision}
          ticket={selected}
          onBack={() => {
            backTo.current = selected.id;
            selectTicket(props, "");
          }}
        />
      </div>
    );
  }
  return (
    <div ref={focus} className="mx-auto grid w-full max-w-5xl grid-cols-1 content-start gap-4">
      <header className="flex flex-wrap items-center gap-2.5">
        <h2 className="text-lg font-semibold">{gt`Swarm`}</h2>
        <span
          className="me-auto rounded-full bg-muted px-2.5 py-1 text-sm font-medium text-muted-foreground tabular-nums"
          role="status"
        >
          {gt`${{ verified: verifiedCount(board) }}/${{ total: board.tickets.length }} verified`}
        </span>
        <Button size="compact" variant="outline" onClick={() => openTickets(threadRef, "spec")}>
          <FileTextIcon aria-hidden="true" />
          {gt`Spec v${{ version: board.spec?.version }}`}
        </Button>
      </header>
      <ResumeTickets {...props} />
      <TicketReview {...props} />
      {board.tickets.length ? (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,26rem),1fr))] gap-3.5">
          {board.tickets.map((ticket) => (
            <TicketCard key={ticket.id} {...props} ticket={ticket} />
          ))}
        </ul>
      ) : (
        <p
          className="rounded-xl border border-dashed bg-muted/40 p-6 text-center text-muted-foreground"
          role="status"
        >{gt`No tasks yet.`}</p>
      )}
    </div>
  );
}

export function TicketsPanel({
  view,
  ...target
}: TicketTarget & { readonly view: "tickets" | "spec" }) {
  const gt = useGT();
  const { allowed, query, board } = useTickets(target);
  return (
    <section
      className="@container h-full min-h-0 min-w-0 overflow-y-auto overscroll-contain text-sm wrap-anywhere"
      aria-label={view === "tickets" ? gt`Swarm` : gt`Spec`}
    >
      <div
        className={
          view === "tickets"
            ? "flex h-full min-h-0 min-w-0 flex-col gap-3 p-3 @lg:p-5"
            : "grid grid-cols-1 gap-3 p-3 @lg:p-4"
        }
      >
        {target.draft ? (
          <p>{gt`Choose Swarm or ask “swarm this” in Code to start a spec.`}</p>
        ) : !allowed ? (
          <p>{gt`Thread access is required to view the Swarm.`}</p>
        ) : query.error ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert">{query.error}</p>
            <Button size="compact" variant="outline" onClick={query.refresh}>{gt`Retry`}</Button>
          </div>
        ) : !query.isSuccess ? (
          <p role="status">{gt`Loading tasks…`}</p>
        ) : !board ? (
          <p>{gt`Choose Swarm or ask “swarm this” in Code to start a spec.`}</p>
        ) : !board.spec ? (
          <p role="status">{gt`Waiting for the lead to write the spec…`}</p>
        ) : view === "spec" ? (
          <TicketSpecView {...target} board={board} spec={board.spec} />
        ) : (
          <TicketBoard key={boardKey({ ...target, board })} {...target} board={board} />
        )}
      </div>
    </section>
  );
}
