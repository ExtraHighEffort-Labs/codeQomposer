import { memo, use, useContext, useState } from "react";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { summarizeSubagentStatuses } from "@t3tools/client-runtime/state/subagent-display";
import { WorkLogBlock } from "./WorkLog";
import { AgentRunsContext } from "./AgentRuns";
import { AgentRunGroup } from "./AgentRunGroup";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { FeedbackRequestCard } from "./FeedbackRequestCard";
import { HandoffRequestCard } from "./HandoffRequestCard";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";
import { ThreadWorkCard } from "./ThreadWorkCard";
import { threadWorkCardOf } from "../../session-logic";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";

export function V2EventTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const ctx = use(TimelineRowCtx);
  const { item, visibility } = row.projectedItem;
  const retryRunId =
    visibility === "local" &&
    item.type === "run_interrupt_result" &&
    item.runId !== null &&
    ctx.retryableWorkspacePreparationRunIds.has(item.runId)
      ? item.runId
      : null;
  if (item.type === "subagent") {
    return <V2SubagentGroup key={row.id} row={row} />;
  }
  if (item.type === "secret_request") {
    return (
      <SecretRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  const work = threadWorkCardOf(item);
  if (work !== undefined) {
    return <ThreadWorkCard key={row.id} rowId={row.id} projected={row.projectedItem} work={work} />;
  }
  if (item.type === "feedback_request") {
    return (
      <FeedbackRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "handoff_request") {
    return (
      <HandoffRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "link_request") {
    return (
      <LinkRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  return (
    <V2LifecycleRow
      environmentId={ctx.activeThreadEnvironmentId}
      item={item}
      resourceSummary={row.resourceSummary}
      stoppedBy={row.stoppedBy}
      runs={ctx.runs}
      onOpenThread={ctx.onOpenThread}
      onRetryWorkspacePreparation={
        retryRunId === null ? undefined : () => ctx.onRetryWorkspacePreparation?.(retryRunId)
      }
    />
  );
}

const V2SubagentGroup = memo(function V2SubagentGroup({
  row,
}: {
  row: Extract<TimelineRow, { kind: "event" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const groupId = `subagent-group:${row.id}`;
  const family = useContext(AgentRunsContext);
  const entries = ctx.workGroupViewState.expandedEntries;
  const [override, setOverride] = useState(() =>
    entries.has(groupId) ? true : entries.has(groupId + ":closed") ? false : null,
  );
  const members = (row.subagents ?? [row.projectedItem]).flatMap(({ item }) =>
    item.type === "subagent" ? [item] : [],
  );
  const inMain =
    family !== null &&
    !family.selected &&
    family.main.environmentId === ctx.activeThreadEnvironmentId &&
    family.main.threadId === row.projectedItem.item.threadId;
  const byId = new Map(inMain ? family.runs.map((run) => [run.agent.id, run]) : []);
  const agents = members.map((item) => {
    const match = byId.get(item.subagentId);
    const run = match?.ref && !match.agent.workflow ? match : null;
    return {
      item,
      run,
      status: run?.status ?? match?.agent.status ?? item.status,
      startedAt: match?.agent.startedAt ?? item.startedAt,
      completedAt: match?.agent.completedAt ?? item.completedAt,
    };
  });
  const disclosure = row.agentDisclosure;
  const showMore = disclosure ? (
    <button
      type="button"
      aria-expanded={disclosure.expanded}
      data-scroll-anchor-ignore
      onClick={() => ctx.onToggleWorkGroup(disclosure.groupId, row.id)}
      className="mh-worked"
    >
      <ChevronRightIcon aria-hidden />
      <span>
        {disclosure.expanded ? gt`Show less` : gt`Show ${{ count: disclosure.count }} more`}
      </span>
    </button>
  ) : null;
  if (inMain && agents.some(({ run }) => run)) {
    const latest = family.runs.findLast((run) => run.ref !== null);
    const expanded =
      override ?? (agents.length <= 8 && agents.some(({ run }) => run === latest || run?.needs));
    return (
      <>
        <AgentRunGroup
          row={row}
          agents={agents}
          family={family}
          expanded={expanded}
          onToggle={(open) => {
            ctx.onToggleWorkEntry(row.id);
            entries.delete(open ? groupId + ":closed" : groupId);
            entries.add(open ? groupId : groupId + ":closed");
            setOverride(open);
          }}
          statusSummary={summarizeSubagentStatuses(
            agents.map(({ status }) => status),
            m,
          )}
        />
        {showMore}
      </>
    );
  }
  return (
    <WorkLogBlock continues={row.continuesWorkLog}>
      {members.map((item) => (
        <V2LifecycleRow
          key={item.id}
          environmentId={ctx.activeThreadEnvironmentId}
          item={item}
          runs={ctx.runs}
          onOpenThread={ctx.onOpenThread}
        />
      ))}
      {showMore}
    </WorkLogBlock>
  );
});
