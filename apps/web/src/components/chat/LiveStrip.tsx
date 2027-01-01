import "./LiveStrip.css";

import type {
  HeadroomEntry,
  ProjectId,
  ScopedThreadRef,
  TicketState,
  TicketStatus,
} from "@t3tools/contracts";
import { useGT, plural, part, n } from "gt-react";
import { ChevronUp } from "lucide-react";
import {
  lazy,
  Suspense,
  useId,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { ThreadHeadroom } from "../headroom/ThreadHeadroom";
import { isVerified, liveTickets, readyForReview } from "../tickets/TicketsPanel.logic";
import { useTickets } from "../tickets/useTickets";
import { DockedAgentRuns } from "./AgentRunGroup";
import type { AgentActions, AgentRun } from "./AgentRuns";
import { runsOutsideTickets } from "./agentFamily.logic";
import type { LiveAgentStatus } from "./LiveRunDetails.logic";
import { useTicketLead } from "./useTicketsMode";

const TicketRelay = lazy(async () => ({
  default: (await import("../tickets/TicketsPanel")).TicketRelay,
}));

const ACTIVE_TICKETS: readonly TicketStatus[] = ["working", "talking_to_lead", "reviewing"];

/** What the thread has going besides its own run. */
export interface StripSource {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly agents: {
    readonly family: AgentActions;
    readonly runs: readonly AgentRun[];
    readonly onViewAll: (filter?: "pending" | "all", agentId?: string) => void;
  } | null;
  readonly headroom: readonly HeadroomEntry[];
  /** Where the Side question button and earlier side questions go while the strip shows. */
  readonly sideActionRef: (node: HTMLElement | null) => void;
  readonly sideListRef: (node: HTMLElement | null) => void;
}

export interface StripWork extends StripSource {
  readonly swarm: TicketState | null;
  readonly runs: readonly AgentRun[];
  readonly busy: boolean;
}

export function useStripWork(source: StripSource | null): StripWork | null {
  const lead = useTicketLead(source?.threadRef ?? null);
  const { board } = useTickets(
    lead && source ? { threadRef: source.threadRef, projectId: source.projectId } : null,
  );
  if (!source) return null;
  const swarm = board?.spec && board.closedAt === undefined ? board : null;
  const all = source.agents?.runs ?? [];
  const runs = board ? runsOutsideTickets(all, source.threadRef, board.tickets) : all;
  return {
    ...source,
    swarm,
    runs,
    busy: swarm !== null || runs.length > 0 || source.headroom.length > 0,
  };
}

export interface StripFact {
  readonly key: string;
  readonly text: string;
  readonly status: LiveAgentStatus;
}

type Translate = ReturnType<typeof useGT>;

function swarmFact(board: TicketState, gt: Translate): Omit<StripFact, "key"> {
  const version = board.spec?.version ?? 0;
  const tickets = liveTickets(board.tickets);
  const blocked = tickets.find((ticket) => ticket.status === "blocked");
  if (blocked) return { text: gt`${{ task: blocked.id }} needs you`, status: "waiting" };
  if (board.paused) return { text: gt`Swarm paused`, status: "waiting" };
  if (readyForReview(board)) return { text: gt`Swarm ready to review`, status: "done" };
  const status = tickets.some((ticket) => ACTIVE_TICKETS.includes(ticket.status))
    ? "working"
    : "idle";
  if (tickets.length === 0) return { text: gt`Swarm`, status };
  const verified = tickets.filter((ticket) => isVerified(version, ticket)).length;
  return { text: gt`Swarm ${{ verified }}/${{ total: tickets.length }} verified`, status };
}

/** One short phrase per kind of work, the most pressing kind first. */
export function workFacts(work: StripWork | null, gt: Translate): StripFact[] {
  if (!work) return [];
  const facts: StripFact[] = [];
  if (work.swarm) facts.push({ key: "swarm", ...swarmFact(work.swarm, gt) });
  if (work.headroom.length > 0)
    facts.push({
      key: "headroom",
      text: gt`${plural(
        { count: work.headroom.length },
        { one: "Waiting for resources", other: part`${n} waiting for resources` },
      )}`,
      status: "waiting",
    });
  if (work.runs.length > 0)
    facts.push({
      key: "agents",
      text: gt`${plural(
        { count: work.runs.length },
        { one: part`${n} subagent`, other: part`${n} subagents` },
      )}`,
      status: "working",
    });
  return facts;
}

/** Keeps the caret, and a phone's keyboard, in the composer while its strip is used. */
export function keepFocus(event: PointerEvent) {
  event.preventDefault();
}

/** The one row above the composer. Its details open upwards, so the row itself never moves. */
export function LiveStrip({
  work,
  status,
  title,
  clock,
  steps,
  facts,
  actions,
  expandable,
  open,
  onOpenChange,
  children,
}: {
  work: StripWork | null;
  status: LiveAgentStatus;
  title: string;
  clock?: ReactNode;
  steps?: ReactNode;
  facts: readonly StripFact[];
  actions?: ReactNode;
  /** False while there is nothing to open yet. */
  expandable: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children?: ReactNode;
}) {
  const gt = useGT();
  const foldId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  // Side questions render through a portal. Its contents decide whether the last toggle is visible.
  const canExpand = expandable || work !== null;
  const shown = open && canExpand;
  const agents = work?.agents;
  const pending = work?.runs.filter((run) => run.needs).length ?? 0;
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (
      !shown ||
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      // Menus opened from the strip render elsewhere and close themselves.
      !event.currentTarget.contains(event.target as Node)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    toggle.current?.focus({ preventScroll: true });
    onOpenChange(false);
  };
  return (
    <div
      data-live-dock=""
      data-side-only={!expandable || undefined}
      data-open={shown || undefined}
      onKeyDown={closeOnEscape}
    >
      <div id={foldId} data-live-fold="" inert={!shown}>
        {work?.swarm && (
          <Suspense fallback={null}>
            <div data-ticket-dock="">
              <TicketRelay
                board={work.swarm}
                threadRef={work.threadRef}
                projectId={work.projectId}
              />
            </div>
          </Suspense>
        )}
        {work && (
          <ThreadHeadroom threadRef={work.threadRef} entries={work.headroom} runs={agents?.runs} />
        )}
        {agents && work.runs.length > 0 && (
          <DockedAgentRuns family={agents.family} runs={work.runs} onViewAll={agents.onViewAll} />
        )}
        <div ref={work?.sideListRef} data-live-side="" />
        {children}
      </div>
      <div data-live-dock-head="">
        <div data-live-task="" data-status={status} ref={observeVisibleAnimation}>
          <b role="status" dir="auto">
            {title}
          </b>
          {clock}
        </div>
        {facts.length > 0 && (
          <div data-live-facts="">
            {facts.map((fact) => (
              <span key={fact.key} data-live-fact={fact.key} data-status={fact.status}>
                {fact.text}
              </span>
            ))}
          </div>
        )}
        {steps}
        {agents && pending > 0 && !shown && (
          <button
            type="button"
            data-live-need=""
            aria-haspopup="dialog"
            onClick={() => agents.onViewAll("pending")}
          >
            {gt`${plural(
              { count: pending },
              { one: part`${n} needs you`, other: part`${n} need you` },
            )}`}
          </button>
        )}
        <div ref={work?.sideActionRef} data-live-side-action="" />
        {actions}
        {canExpand && (
          <button
            ref={toggle}
            type="button"
            data-live-strip-toggle=""
            aria-label={gt`Live details`}
            aria-expanded={shown}
            aria-controls={foldId}
            onPointerDown={keepFocus}
            onClick={() => onOpenChange(!open)}
          >
            <ChevronUp size={15} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

/** The strip between runs, while a Swarm, subagents or a wait for resources go on. */
export function IdleStrip({
  work,
  open,
  onOpenChange,
}: {
  work: StripWork;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const [lead, ...facts] = workFacts(work, gt);
  if (!lead) return null;
  return (
    <LiveStrip
      work={work}
      status={work.runs.some((run) => run.needs) ? "waiting" : lead.status}
      title={lead.text}
      facts={facts}
      expandable
      open={open}
      onOpenChange={onOpenChange}
    />
  );
}
