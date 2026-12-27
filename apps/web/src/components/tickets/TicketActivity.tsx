import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { subagentCardDetail } from "@t3tools/client-runtime/state/subagent-display";
import type { ScopedThreadRef, TicketRecord } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import { ActivityIcon } from "lucide-react";

import {
  useHiddenThreadKeys,
  useQuietThreadShell,
  useThreadVisibleTurnItems,
} from "~/state/entities";
import { environmentThreadDetails } from "~/state/threads";

interface ActivityProps {
  readonly threadRef: ScopedThreadRef;
  readonly ticket: TicketRecord;
}

export function useTicketAgent(threadRef: ScopedThreadRef, ticket: TicketRecord) {
  const hidden = useHiddenThreadKeys();
  const ref = ticket.childThreadId
    ? scopeThreadRef(threadRef.environmentId, ticket.childThreadId)
    : null;
  const visible = ref && !hidden.has(threadKey(ref));
  const child = useQuietThreadShell(visible ? ref : null);
  const agent = useAtomValue(environmentThreadDetails.quietThreadAtom(threadRef), (thread) =>
    thread?.projection.subagents.findLast(
      (item) =>
        item.id === ticket.taskId &&
        item.childThreadId === ticket.childThreadId &&
        !item.remoteChild,
    ),
  );
  if (!visible || child?.deletedAt || child?.archivedAt) return null;
  if (
    child &&
    (child.lineage.parentThreadId !== threadRef.threadId ||
      child.lineage.relationshipToParent !== "subagent" ||
      child.lineage.ticket?.ticketId !== ticket.id ||
      child.forkedFrom?.type !== "node" ||
      child.forkedFrom.nodeId !== ticket.taskId)
  )
    return null;
  return { child, agent };
}

export function useTicketActivity(
  { threadRef, ticket }: ActivityProps,
  after?: string,
  detail = false,
) {
  const gt = useGT();
  const { agent, child } = useTicketAgent(threadRef, ticket) ?? {};
  const active = ticket.status === "working" || ticket.status === "talking_to_lead";
  const live = useThreadVisibleTurnItems(
    active && detail && child ? scopeThreadRef(threadRef.environmentId, child.id) : null,
  );
  if (!active) return null;
  if (child?.hasPendingApprovals) return gt`Waiting for approval`;
  if (child?.hasPendingUserInput) return gt`Waiting for input`;

  const runId = child?.runtime?.activeRunId;
  const streaming =
    runId &&
    live.findLast(
      ({ item, visibility, sourceThreadId }) =>
        visibility === "local" &&
        sourceThreadId === child?.id &&
        item.runId === runId &&
        item.type === "assistant_message" &&
        item.streaming &&
        item.text.trim(),
    )?.item;
  if (streaming && streaming.type === "assistant_message") {
    return subagentCardDetail(streaming.text.slice(0, 640))?.slice(0, 280) || null;
  }

  const message = child?.source.latestVisibleMessage;
  const started = child?.source.latestRunStartedAt;
  const start = Math.max(
    started ? DateTime.toEpochMillis(started) : 0,
    after ? Date.parse(after) + 1 : 0,
  );
  const updated = agent ? DateTime.toEpochMillis(agent.updatedAt) : 0;
  const reply =
    message?.role === "assistant" && DateTime.toEpochMillis(message.updatedAt) >= start
      ? message
      : null;
  const progress = updated >= start ? agent?.progress : null;
  const latest =
    reply && updated > DateTime.toEpochMillis(reply.updatedAt)
      ? progress || reply.text
      : reply?.text || progress;
  return subagentCardDetail(latest)?.slice(0, 280) || null;
}

export function TicketActivity(props: ActivityProps) {
  const gt = useGT();
  const activity = useTicketActivity(props, undefined, true);
  if (!activity) return null;
  return (
    <span className="flex min-w-0 items-start gap-2 rounded-lg bg-info/6 px-3 py-2 text-sm leading-5">
      <ActivityIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-info-foreground" />
      <span className="line-clamp-3 min-w-0 wrap-anywhere" dir="auto">
        <span className="sr-only">{gt`Subagent activity`} </span>
        {activity}
      </span>
    </span>
  );
}
