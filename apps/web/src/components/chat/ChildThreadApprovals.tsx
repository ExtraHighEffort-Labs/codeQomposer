import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowUpRight, ChevronRight, Workflow } from "lucide-react";
import { useContext, useRef, useState } from "react";

import { useChildThreadInputs } from "../../state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { childThreadApprovalsAtom, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { RequestCollapsed, RequestHeader, useRequestHandled } from "./RequestFrame";
import { ApprovalRequest } from "./TimelinePendingApprovalRow";
import { AgentRunsContext } from "./AgentRuns";

interface Navigation {
  parentTitle?: string | undefined;
  onOpenThread: (threadId: ThreadId, environmentId: EnvironmentId) => void;
}

type Child = Pick<ChildThreadApproval, "thread" | "title">;

function ChildTrail({ child, parentTitle, onOpenThread }: Navigation & { child: Child }) {
  const gt = useGT();
  return (
    <div className="cq-rq-child">
      <Workflow size={16} aria-hidden />
      {parentTitle && (
        <>
          <span>{parentTitle}</span>
          <ChevronRight size={13} aria-hidden />
        </>
      )}
      <strong>{child.title}</strong>
      <button
        type="button"
        onClick={() => onOpenThread(child.thread.threadId, child.thread.environmentId)}
      >
        {gt`Open child`} <ArrowUpRight size={14} aria-hidden />
      </button>
    </div>
  );
}

function ChildApproval({ entry, ...navigation }: Navigation & { entry: ChildThreadApproval }) {
  const { thread, approval } = entry;
  const canRespond = useEnvironmentScope(
    thread.environmentId,
    AuthOrchestrationOperateScope,
    "current",
  );
  const respond = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const gt = useGT();
  const record = useRequestHandled();
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  return (
    <ApprovalRequest
      threadRef={thread}
      environmentId={thread.environmentId}
      approval={approval}
      child={{
        title: entry.title,
        trail: <ChildTrail child={entry} {...navigation} />,
        error,
        sent: status === "sent",
      }}
      canOperateThread={canRespond && status !== "sent"}
      respondingRequestIds={status === "sending" ? [approval.requestId] : []}
      onRespondToApproval={async (requestId, decision) => {
        if (
          !canRespond ||
          busy.current ||
          requestId !== approval.requestId ||
          approval.responseCapability !== "live"
        )
          return;
        if (!readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope, "current")) {
          setError(gt`This connection cannot change threads.`);
          return;
        }
        busy.current = true;
        setStatus("sending");
        setError(null);
        const result = await respond({
          environmentId: thread.environmentId,
          input: { threadId: thread.threadId, requestId, decision },
        }).catch(() => undefined);
        if (result?._tag === "Success") {
          setStatus("sent");
          record({ thread, requestId, kind: "child" });
          return result;
        }
        busy.current = false;
        setStatus("idle");
        if (result && isAtomCommandInterrupted(result)) return result;
        const failure = result && squashAtomCommandFailure(result);
        setError(
          failure instanceof Error ? failure.message : gt`Failed to submit approval decision.`,
        );
        return result;
      }}
    />
  );
}

function ChildQuestion({ child, ...navigation }: Navigation & { child: Child }) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(false);
  const title = gt`${{ title: child.title }} has a question.`;
  const family = useContext(AgentRunsContext);
  const run = family?.runs.find(
    ({ ref, needs }) =>
      needs === "answer" && ref && scopedThreadKey(ref) === scopedThreadKey(child.thread),
  );
  if (family && !family.selected && run) {
    return (
      <button type="button" data-run-answer="" onClick={() => family.onFollow(run)}>
        <strong>{child.title}</strong>
        <span>{run.detail ?? title}</span>
        {gt`Answer in child`}
        <ArrowUpRight size={14} aria-hidden />
      </button>
    );
  }
  if (collapsed)
    return <RequestCollapsed kind="child" title={title} onExpand={() => setCollapsed(false)} />;
  return (
    <section className="cq-rq-card" aria-label={title}>
      <RequestHeader kind="child" onCollapse={() => setCollapsed(true)} />
      <div className="cq-rq-page">
        <ChildTrail child={child} {...navigation} />
        <h2 className="cq-rq-title">{title}</h2>
        <p className="cq-rq-copy">{gt`The answer goes to ${{ title: child.title }}.`}</p>
        <footer className="cq-rq-actions">
          <button
            type="button"
            className="cq-rq-primary"
            onClick={() =>
              navigation.onOpenThread(child.thread.threadId, child.thread.environmentId)
            }
          >
            {gt`Answer in child`}
            <ArrowUpRight size={16} aria-hidden />
          </button>
        </footer>
      </div>
    </section>
  );
}

export function ChildThreadApprovals({
  threadRef,
  ...navigation
}: Navigation & { threadRef: ScopedThreadRef | null }) {
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  const questions = useChildThreadInputs(threadRef).filter((child) => child.hasPendingUserInput);
  if (!approvals.length && !questions.length) return null;
  return (
    <div className="cq-rq-children">
      {approvals.map((entry) => (
        <ChildApproval
          key={JSON.stringify([scopedThreadKey(entry.thread), entry.approval.requestId])}
          entry={entry}
          {...navigation}
        />
      ))}
      {questions.map((shell) => {
        const thread = scopeThreadRef(shell.environmentId, shell.id);
        return (
          <ChildQuestion
            key={scopedThreadKey(thread)}
            child={{ thread, title: shell.title }}
            {...navigation}
          />
        );
      })}
    </div>
  );
}
