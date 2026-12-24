import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { MessageSquare } from "lucide-react";
import type { ReactNode } from "react";

import type { AttentionItem } from "../../state/attention";
import { useEnvironmentThread } from "../../state/threads";

import { useInboxAgent } from "./InboxList";
import { InboxApproval } from "./InboxApproval";
import { InboxQuestion } from "./InboxQuestion";
import { InboxRecovery } from "./InboxRecovery";

interface RequestProps {
  item: AttentionItem;
  machine: string;
  project: string;
  projectKey: string;
  reason: string;
  snoozed: boolean;
  openChat: () => void;
  onContext: () => void;
}

function RequestFallback({
  item,
  agent,
  reason,
  snoozed,
  openChat,
  onContext,
  project,
  machine,
  loading,
}: RequestProps & { agent: string; loading?: boolean }) {
  const gt = useGT();
  const privateInput = item.thread.source.pendingRuntimeRequest?.userOnly;
  return (
    <div className="cq-letter-content">
      <div className="cq-letter-source">
        <strong>{item.thread.title}</strong>
        <span>
          {item.kind !== "request" && <>{agent} · </>}
          {project} · {machine}
        </span>
      </div>
      <h3 className="cq-letter-heading" tabIndex={-1}>
        {reason}
      </h3>
      <p className="cq-letter-prompt" role="status">
        {loading
          ? gt`Loading…`
          : privateInput
            ? gt`Open the conversation to respond privately.`
            : gt`Open chat to see the latest request.`}
      </p>
      <footer className="cq-letter-actions">
        <button type="button" className="cq-letter-primary" onClick={openChat}>
          <MessageSquare size={16} aria-hidden />
          {item.kind === "question" && !snoozed ? gt`Answer in chat` : gt`Open chat`}
        </button>
        {!loading && !privateInput && item.thread.pendingSubagentRequest && (
          <button type="button" className="cq-letter-chat" onClick={onContext}>
            {gt`Read conversation`}
          </button>
        )}
      </footer>
    </div>
  );
}

function RequestPreview(props: RequestProps & { agent: string }) {
  const { item } = props;
  const {
    thread: { environmentId, id, source },
  } = item;
  const summary = source.pendingRuntimeRequest;
  const threadRef = scopeThreadRef(environmentId, id);
  const thread = useEnvironmentThread(environmentId, id);
  const projection = Option.getOrNull(thread.data);
  const live = thread.status === "live";
  if (projection?.thread.id === id && summary && !summary.userOnly) {
    if (item.kind === "question" && summary.kind === "user_input") {
      return (
        <InboxQuestion
          {...props}
          key={summary.id}
          threadRef={threadRef}
          projection={projection}
          requestId={summary.id}
          live={live}
        />
      );
    }
    const approval =
      item.kind === "approval" &&
      derivePendingThreadRequests(projection).approvals.find(
        (one) => one.requestId === summary.id && one.requestKind === summary.kind,
      );
    if (approval && approval.detail?.trim()) {
      return (
        <InboxApproval
          {...props}
          key={approval.requestId}
          threadRef={threadRef}
          approval={approval}
          live={live}
        />
      );
    }
  }
  return <RequestFallback {...props} loading={!projection && thread.status === "synchronizing"} />;
}

export function InboxDetail({ receipt, ...props }: RequestProps & { receipt?: ReactNode }) {
  const { item } = props;
  const { thread, kind } = item;
  const { agent } = useInboxAgent(item);
  if (kind === "limited" || kind === "failed")
    return <InboxRecovery {...props} agent={agent} receipt={receipt} />;
  if (kind === "request" || thread.source.pendingRuntimeRequest?.userOnly)
    return <RequestFallback {...props} agent={agent} />;
  return <RequestPreview {...props} agent={agent} />;
}
