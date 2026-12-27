import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useGT, useMessages } from "gt-react";
import { ArrowUpRight, CircleCheck, GitBranch, History } from "lucide-react";

import { useClientSettings } from "../../hooks/useSettings";
import type { AttentionItem } from "../../state/attention";
import { formatChatTimestampTooltip } from "../../timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { InboxContext } from "./InboxContext";
import { useInboxDecisionLog } from "./InboxDecisions";
import { inboxHistory } from "./InboxHistory.logic";

export interface InboxHistoryRow {
  readonly item: AttentionItem;
  readonly timestamp: string;
  readonly reason: string;
}

export function useInboxHistory(
  threads: readonly EnvironmentThreadShell[],
): readonly InboxHistoryRow[] {
  const gt = useGT();
  const decisions = useInboxDecisionLog();
  const labels = {
    answered: gt`Answer sent`,
    allowed: gt`Allowed once`,
    declined: gt`Declined`,
    session: gt`Allowed for session`,
    thread: gt`Allowed for this thread`,
    always: gt`Always allowed`,
    cancelled: gt`Cancelled`,
  };
  return inboxHistory(threads, decisions).map(({ item, timestamp, outcome }) => ({
    item,
    timestamp,
    reason: labels[outcome],
  }));
}

export function InboxHistoryDetail({
  row,
  open,
}: {
  row: InboxHistoryRow;
  open: (keepPanel?: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const format = useClientSettings((s) => s.timestampFormat);
  const { thread, kind } = row.item;
  return (
    <div className="cq-letter-body">
      <div className="cq-letter-content">
        <div className="cq-letter-source" data-tone="done">
          <span className="cq-letter-agent">
            <History size={18} aria-hidden="true" />
            <strong>{kind === "question" ? gt`Question` : gt`Permission request`}</strong>
          </span>
          <span className="cq-letter-kind">{row.reason}</span>
          {thread.branch && (
            <Tooltip>
              <TooltipTrigger render={<span className="cq-letter-branch" />}>
                <GitBranch size={13} aria-hidden="true" />
                <span>{thread.branch}</span>
              </TooltipTrigger>
              <TooltipPopup>{thread.branch}</TooltipPopup>
            </Tooltip>
          )}
        </div>
        <h3 className="cq-letter-heading" tabIndex={-1}>
          {thread.title}
        </h3>
        <div className="cq-history-result">
          <CircleCheck size={20} aria-hidden="true" />
          <div>
            <strong>{row.reason}</strong>
            <time dateTime={row.timestamp}>
              {formatChatTimestampTooltip(row.timestamp, format, m)}
            </time>
          </div>
        </div>
        <footer className="cq-letter-actions">
          <span className="cq-history-cleared">
            <CircleCheck size={16} aria-hidden="true" />
            {row.reason}
          </span>
          <button type="button" className="cq-letter-primary" onClick={() => open()}>
            {gt`Open conversation`}
            <ArrowUpRight size={16} aria-hidden="true" />
          </button>
        </footer>
        <InboxContext
          thread={thread}
          threadRef={scopeThreadRef(thread.environmentId, thread.id)}
          model=""
          onOpenLink={() => open(true)}
        />
      </div>
    </div>
  );
}
