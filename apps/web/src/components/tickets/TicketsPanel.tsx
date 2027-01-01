import { useAtomValue } from "@effect/atom-react";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import type { TicketBoards, TicketState } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon, FileDiffIcon, FileTextIcon, OrbitIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { create } from "zustand";

import { useFeatures } from "~/state/features";

import { ApproveButton } from "../GitApprove";
import { SaveToKnowledge } from "../knowledge/KnowledgePanel";
import { useTerminalActions } from "../terminal/TerminalCommand";
import { Button } from "../ui/button";
import { CloseSwarm, SwarmClosedNote } from "./CloseSwarm";
import { openTickets } from "./openTickets";
import { TicketCard } from "./TicketCard";
import { TicketDetail } from "./TicketDetail";
import { TicketReviewerSetting } from "./TicketReviewerSetting";
import {
  type BoardProps,
  type TaskTab,
  type TicketTarget,
  isVerified,
  liveTickets,
  readyForReview,
} from "./TicketsPanel.logic";
import { SwarmPicker, TicketSharing } from "./TicketSharing";
import { ResumeTickets, TicketSpecView, useSpecDraft } from "./TicketSpecView";
import { MessageAuthor } from "./TicketSummary";
import { TicketWalkthrough, TicketWalkthroughButton } from "./TicketWalkthrough";
import {
  showWalkthrough,
  walkthroughsAtom,
  walkthroughBoardKey,
} from "@t3tools/client-runtime/state/ticket-walkthrough";
import { useVisibleTickets } from "./useTickets";

function boardKey({ threadRef, board }: BoardProps) {
  return walkthroughBoardKey(threadRef, board.runId);
}

const useSelection = create<{
  readonly key: string;
  readonly id: string;
  readonly tab: TaskTab;
  readonly revision: number;
}>(() => ({ key: "", id: "", tab: "chat", revision: 0 }));

function selectTicket(props: BoardProps, id: string, tab: TaskTab = "chat") {
  showWalkthrough(appAtomRegistry, boardKey(props), null);
  useSelection.setState(({ revision }) => ({
    key: boardKey(props),
    id,
    tab,
    revision: revision + 1,
  }));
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
  const total = liveTickets(board.tickets).length;
  const checking = !!board.reconciliation;
  const ready = !draft && !board.paused && readyForReview(board);
  const id = blocked?.id ?? last?.ticketId;
  const showMessage = !!id && !board.paused && !ready && !checking;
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
          {blocked && (
            <>
              <strong className="font-medium text-warning-foreground">{gt`Needs you`}</strong>{" "}
              ·{" "}
            </>
          )}
          {checking ? (
            gt`Checking tasks against Spec v${{ version }}`
          ) : blocked ? (
            blocked.issue || blocked.title
          ) : board.paused ? (
            gt`Dispatch paused`
          ) : ready ? (
            gt`${{ total }} verified · Review changes`
          ) : last ? (
            <>
              <strong className="font-medium text-foreground">
                <MessageAuthor from={last.from} />
              </strong>{" "}
              · {last.text}
            </>
          ) : (
            gt`· ${{ verified: verifiedCount(board) }}/${{ total }} verified`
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
  const features = useFeatures(threadRef.environmentId);
  if (draft || board.paused || !board.spec || !readyForReview(board)) return null;
  // Review, approval and saved notes act on the Lead's own checkout and chat.
  const leads = !props.viewerRef;
  return (
    <section className="grid grid-cols-1 gap-2 rounded-lg border border-success/30 bg-success/5 px-3 py-2">
      <h3 className="text-xs font-semibold text-success-foreground">{gt`All tasks verified against Spec v${{ version: board.spec.version }}`}</h3>
      <div className="flex flex-wrap items-center gap-2">
        {review && (
          <Button size="xs" variant="outline" onClick={review}>
            <FileDiffIcon aria-hidden="true" />
            {gt`Review changes`}
          </Button>
        )}
        {leads && <ApproveButton showReason onReview={review ?? null} />}
        <TicketWalkthroughButton threadRef={threadRef} projectId={projectId} board={board} />
        {leads && features.knowledge && (
          <SaveToKnowledge
            threadRef={threadRef}
            projectId={projectId}
            source="tickets"
            board={board}
          />
        )}
      </div>
    </section>
  );
}

function TicketBoard({ swarms, ...props }: BoardProps & { readonly swarms: TicketBoards | null }) {
  const gt = useGT();
  const { board, threadRef, viewerRef } = props;
  const current = useSelection((selection) =>
    selection.key === boardKey(props) ? selection : null,
  );
  const selected = board.tickets.find((ticket) => ticket.id === current?.id);
  const walkthrough = useAtomValue(walkthroughsAtom, (state) => state.open.get(boardKey(props)));
  const focus = useRef<HTMLDivElement>(null);
  const backTo = useRef<string | null>(null);
  // Held here so a card is still unfolded after its task or a walkthrough took the board's place.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Move keyboard focus between the ticket card and the detail back button.
  useLayoutEffect(() => {
    if (current?.id) focus.current?.querySelector("button")?.focus();
    else if (backTo.current) {
      focus.current?.querySelector<HTMLButtonElement>(`[data-ticket="${backTo.current}"]`)?.focus();
      backTo.current = null;
    }
  }, [current]);
  if (walkthrough) {
    return <TicketWalkthrough {...props} ticketId={walkthrough.ticketId} />;
  }
  if (selected) {
    return (
      <div ref={focus} className="flex h-full min-h-0 min-w-0 flex-col gap-3">
        <TicketDetail
          {...props}
          key={current?.revision}
          ticket={selected}
          initialTab={current?.tab ?? "chat"}
          onBack={() => {
            backTo.current = selected.id;
            selectTicket(props, "");
          }}
        />
      </div>
    );
  }
  const closed = board.closedAt !== undefined;
  const live = liveTickets(board.tickets);
  const cancelled = board.tickets.filter((ticket) => ticket.status === "cancelled");
  function fold(id: string, open: boolean) {
    setUnfolded((ids) => {
      const next = new Set(ids);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  return (
    <div ref={focus} className="mx-auto grid w-full max-w-5xl grid-cols-1 content-start gap-2.5">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">{gt`Swarm`}</h2>
        <span
          className="me-auto text-xs font-medium text-muted-foreground tabular-nums"
          role="status"
        >
          {gt`${{ verified: verifiedCount(board) }}/${{ total: live.length }} verified`}
        </span>
        <Button
          size="compact"
          variant="outline"
          onClick={() => openTickets(viewerRef ?? threadRef, "spec")}
        >
          <FileTextIcon aria-hidden="true" />
          {gt`Spec v${{ version: board.spec?.version }}`}
        </Button>
        <CloseSwarm {...props} />
      </header>
      {closed && <SwarmClosedNote />}
      <ResumeTickets {...props} />
      {board.reconciliation && (
        <p role="status" className="rounded-lg border border-info/30 bg-info/5 px-3 py-2 text-xs">
          <strong className="font-medium">
            {gt`Checking tasks against Spec v${{ version: board.spec?.version }}`}
          </strong>{" "}
          <span className="text-muted-foreground">
            {gt`New work and verification wait until the Lead has checked every task.`}
          </span>
        </p>
      )}
      <TicketReview {...props} />
      {!closed && <TicketReviewerSetting {...props} />}
      {!closed && swarms && <TicketSharing target={props} board={board} swarms={swarms} />}
      {board.tickets.length ? (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,26rem),1fr))] items-start gap-2">
          {[...live, ...cancelled].map((ticket) => (
            <TicketCard
              key={ticket.id}
              {...props}
              ticket={ticket}
              open={unfolded.has(ticket.id)}
              onOpenChange={(open) => fold(ticket.id, open)}
              onView={(tab) => selectTicket(props, ticket.id, tab)}
            />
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
  ...viewer
}: TicketTarget & { readonly view: "tickets" | "spec" }) {
  const gt = useGT();
  const { allowed, query, board, target, swarms, loading } = useVisibleTickets(viewer);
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
        {swarms && (
          <SwarmPicker viewer={viewer} shown={target.threadRef.threadId} swarms={swarms} />
        )}
        {viewer.draft ? (
          <p>{gt`Choose Swarm or ask “swarm this” in Code to start a spec.`}</p>
        ) : !allowed ? (
          <p>{gt`Thread access is required to view the Swarm.`}</p>
        ) : query.error ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert">{query.error}</p>
            <Button size="compact" variant="outline" onClick={query.refresh}>{gt`Retry`}</Button>
          </div>
        ) : loading || !query.isSuccess ? (
          <p role="status">{gt`Loading tasks…`}</p>
        ) : !board ? (
          <p>{gt`Choose Swarm or ask “swarm this” in Code to start a spec.`}</p>
        ) : !board.spec && board.closedAt !== undefined ? (
          <SwarmClosedNote />
        ) : !board.spec ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <p role="status" className="me-auto">{gt`Waiting for the lead to write the spec…`}</p>
              <CloseSwarm {...target} board={board} />
            </div>
            {view === "tickets" && <TicketReviewerSetting {...target} board={board} />}
            {swarms && <TicketSharing target={target} board={board} swarms={swarms} />}
          </>
        ) : view === "spec" ? (
          <TicketSpecView {...target} board={board} spec={board.spec} />
        ) : (
          <TicketBoard
            key={boardKey({ ...target, board })}
            {...target}
            board={board}
            swarms={swarms}
          />
        )}
      </div>
    </section>
  );
}
