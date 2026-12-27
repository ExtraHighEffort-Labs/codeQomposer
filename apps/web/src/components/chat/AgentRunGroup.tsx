import { use, useState } from "react";
import { useGT, useMessages, plural, part, n } from "gt-react";
import {
  ArrowRightIcon,
  NetworkIcon,
  ScanIcon,
  MessageSquarePlusIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "lucide-react";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { useQuietThreadShell, useThreadVisibleTurnItems } from "../../state/entities";
import { useTickets } from "../tickets/useTickets";
import { completedChildReply, runsOutsideTickets } from "./agentFamily.logic";
import { useTicketLead } from "./useTicketsMode";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { ThreadHoverCardPopup } from "../ThreadHoverCard";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";
import type { AgentActions, AgentRun } from "./AgentRuns";
import { runMark } from "./AgentRunStrip";
import { AgentElapsed } from "./AgentElapsed";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import {
  EnvironmentSubagentAvatar,
  SubagentTimelineTooltip,
  subagentStatusVisual,
  V2LifecycleRow,
} from "./V2LifecycleRow";
import { subagentGroupTiming } from "./TimelineV2EventRow.logic";
import { WorkLogBlock, WorkLogChevron } from "./WorkLog";
import "./AgentRunGroup.css";

type RunSummary = Parameters<typeof subagentGroupTiming>[0][number] & {
  run: AgentRun | null;
};

type Member = RunSummary & {
  item: Extract<OrchestrationV2TurnItem, { type: "subagent" }>;
};

function RunGroupHeader({
  agents,
  expanded,
  statusSummary,
}: {
  agents: readonly RunSummary[];
  expanded: boolean;
  statusSummary: string;
}) {
  const gt = useGT();
  const pending = agents.filter(({ run }) => run?.needs).length;
  return (
    <CollapsibleTrigger data-run-header="">
      <NetworkIcon size={14} aria-hidden />
      <strong>
        {gt`${plural(
          { count: agents.length },
          {
            one: part`${{ count: agents.length }} run`,
            other: part`${{ count: agents.length }} runs`,
          },
        )}`}
      </strong>
      <span className="truncate">{statusSummary}</span>
      <span data-run-fact="">
        {pending ? (
          <strong data-run-need="">
            {gt`${plural(
              { count: pending },
              {
                one: part`${{ count: pending }} needs you`,
                other: part`${{ count: pending }} need you`,
              },
            )}`}
          </strong>
        ) : agents.some(({ run }) => run && run.agent.startedAt !== run.taskStartedAt) ? null : (
          <AgentElapsed agent={subagentGroupTiming(agents)} />
        )}
      </span>
      <WorkLogChevron open={expanded} />
    </CollapsibleTrigger>
  );
}

export function DockedAgentRuns({
  family,
  runs: allRuns,
  onViewAll,
}: {
  family: AgentActions;
  runs: readonly AgentRun[];
  onViewAll: (filter?: "pending" | "all", agentId?: string) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(true);
  const lead = useTicketLead(family.main);
  const main = useQuietThreadShell(lead ? family.main : null);
  const { board } = useTickets(main ? { threadRef: family.main, projectId: main.projectId } : null);
  const runs = board?.spec ? runsOutsideTickets(allRuns, family.main, board.tickets) : allRuns;
  if (!runs.length) return null;
  const pending = runs.filter((run) => run.needs);
  const pinned = [
    ...pending,
    ...runs.filter((run) => !run.needs && run.status === "waiting"),
    ...runs.filter((run) => !run.needs && run.status !== "waiting"),
  ].slice(0, 2);
  return (
    <Collapsible open={expanded} onOpenChange={setExpanded} data-agent-runs="dock">
      <div data-dock-controls="">
        <CollapsibleTrigger data-run-header="">
          {expanded ? (
            <ChevronDownIcon size={15} aria-hidden />
          ) : (
            <ChevronRightIcon size={15} aria-hidden />
          )}
          <strong>
            {gt`${plural(
              { count: runs.length },
              {
                one: part`${n} subagent`,
                other: part`${n} subagents`,
              },
            )}`}
          </strong>
          <span>{expanded ? gt`Hide` : gt`Show`}</span>
        </CollapsibleTrigger>
        {pending.length > 0 && (
          <button
            type="button"
            data-run-need=""
            aria-haspopup="dialog"
            onClick={() => onViewAll("pending")}
          >
            {gt`${plural(
              { count: pending.length },
              {
                one: part`${n} needs you`,
                other: part`${n} need you`,
              },
            )}`}
          </button>
        )}
        <button type="button" aria-haspopup="dialog" onClick={() => onViewAll()}>
          {gt`View all`}
        </button>
      </div>
      <CollapsiblePanel animate={false}>
        {pinned.map((run) => {
          const state = runMark(run.needs ?? run.status, gt).label;
          const action = !run.ref
            ? gt`Details`
            : run.needs === "answer"
              ? gt`Answer`
              : run.needs
                ? gt`Review`
                : gt`Follow`;
          return (
            <button
              key={run.agent.id}
              type="button"
              data-run-row=""
              data-needs={run.needs ?? undefined}
              aria-label={[run.title, run.provider, state, run.detail, action]
                .filter(Boolean)
                .join(" · ")}
              onClick={() => (run.ref ? family.onFollow(run) : onViewAll("all", run.agent.id))}
            >
              <ProviderInstanceIcon
                driverKind={run.agent.driver}
                displayName={run.provider}
                showBadge={false}
                size="compact"
              />
              <strong dir="auto">{run.title}</strong>
              <span data-run-description="" dir="auto">
                {run.detail || state}
              </span>
              <span data-run-follow="">
                {action}
                <ChevronRightIcon size={13} aria-hidden />
              </span>
            </button>
          );
        })}
      </CollapsiblePanel>
    </Collapsible>
  );
}

export function AgentRunGroup({
  row,
  agents,
  family,
  expanded,
  onToggle,
  statusSummary,
}: {
  row: Extract<TimelineRow, { kind: "event" }>;
  agents: readonly Member[];
  family: AgentActions;
  expanded: boolean;
  onToggle: (open: boolean) => void;
  statusSummary: string;
}) {
  const gt = useGT();
  const ctx = use(TimelineRowCtx);
  const [choice, setChoice] = useState<string | null>(null);
  const pending = agents.filter(({ run }) => run?.needs);
  const ordered = pending.length
    ? [...pending, ...agents.filter(({ run }) => !run?.needs)]
    : agents;
  const results = agents.flatMap(({ run }) =>
    run?.status === "completed" &&
    !run.needs &&
    (run.agent.result?.trim() || run.detail || run.latestRunId)
      ? [run]
      : [],
  );
  const selectable = new Set(results);
  const complete = agents.every(({ status }) => status === "completed") && !pending.length;
  const selected =
    results.find((run) => run.agent.id === choice) ??
    results.find((run) => run.agent.id === family.lastVisitedId) ??
    (complete ? results[0] : undefined);
  // A follow-up can finish without updating the parent's original delegation record.
  const saved = selected?.agent.result?.trim();
  const items = useThreadVisibleTurnItems(
    expanded && !saved && selected?.latestRunId ? selected.ref : null,
  );
  const result = saved || (selected && (completedChildReply(selected, items) ?? selected.detail));
  return (
    <WorkLogBlock continues={row.continuesWorkLog}>
      <Collapsible
        open={expanded}
        onOpenChange={onToggle}
        data-subagent-group
        data-agent-runs=""
        data-complete={complete}
      >
        <RunGroupHeader agents={agents} expanded={expanded} statusSummary={statusSummary} />
        <CollapsiblePanel animate={false}>
          {expanded && (
            <>
              {ordered.map(({ item, run }) =>
                run ? (
                  <RunRow
                    key={item.id}
                    run={run}
                    family={family}
                    selected={selected === run}
                    select={selectable.has(run) ? () => setChoice(run.agent.id) : null}
                  />
                ) : (
                  <V2LifecycleRow
                    key={item.id}
                    item={item}
                    environmentId={ctx.activeThreadEnvironmentId}
                    runs={ctx.runs}
                    onOpenThread={ctx.onOpenThread}
                  />
                ),
              )}
              {selected && (
                <div data-run-result="">
                  <strong>{selected.title}</strong>
                  {result && (
                    <p key={selected.agent.id} tabIndex={0}>
                      {result}
                    </p>
                  )}
                  <div>
                    <button type="button" onClick={() => family.onFollow(selected)}>
                      <ScanIcon size={14} aria-hidden />
                      {gt`Inspect result`}
                    </button>
                    <button type="button" onClick={() => family.onFollowUp(selected)}>
                      <MessageSquarePlusIcon size={14} aria-hidden />
                      {gt`Ask a follow-up`}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </CollapsiblePanel>
      </Collapsible>
    </WorkLogBlock>
  );
}

function RunRow({
  run,
  family,
  selected,
  select,
}: {
  run: AgentRun;
  family: AgentActions;
  selected: boolean;
  select: (() => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { agent, status, needs, title } = run;
  const state =
    needs === "approval"
      ? gt`Needs approval`
      : needs === "answer"
        ? gt`Needs an answer`
        : m(subagentStatusVisual(status).label);
  const detail = run.detail;
  const timing = subagentGroupTiming([{ ...agent, status }]);
  return (
    <Tooltip>
      <TooltipTrigger
        delay={200}
        render={
          <button
            type="button"
            data-v2-item-type="subagent"
            data-run-row=""
            data-needs={needs ?? undefined}
            data-status={status}
            aria-pressed={select ? selected : undefined}
            aria-disabled={(!select && !run.ref) || undefined}
            onClick={select ?? (run.ref ? () => family.onFollow(run) : undefined)}
          >
            <EnvironmentSubagentAvatar
              environmentId={family.main.environmentId}
              providerInstanceId={agent.providerInstanceId}
              driver={agent.driver}
              remote={agent.remoteChild}
              status={status}
            />
            <span data-run-body="">
              <span data-run-title="">
                <strong className="truncate">{title}</strong>
                <span className="truncate">{run.provider}</span>
              </span>
              <span data-run-description="">
                <span data-run-state="">{state}</span>
                {detail && <> · {detail}</>}
              </span>
            </span>
            {needs && run.ref ? (
              <strong data-run-follow="">
                {gt`Follow`} <ArrowRightIcon size={13} aria-hidden />
              </strong>
            ) : (
              <span data-run-fact="">
                <AgentElapsed agent={timing} />
              </span>
            )}
          </button>
        }
      />
      <ThreadHoverCardPopup>
        <SubagentTimelineTooltip
          parentRef={family.main}
          threadId={agent.childThreadId}
          title={title}
          providerInstanceId={agent.providerInstanceId}
          origin={agent.origin}
          driver={agent.driver}
          status={status}
          model={agent.executedModel ?? agent.model}
          modelSelection={agent.modelSelection}
          result={agent.result}
          progress={agent.progress}
          elapsed={<AgentElapsed agent={timing} />}
        />
      </ThreadHoverCardPopup>
    </Tooltip>
  );
}
