import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { visibleThreadPullRequests } from "@t3tools/client-runtime/thread-pull-requests";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronRight, Monitor } from "lucide-react";
import { useState, type MouseEvent } from "react";

import { useOpenPrLink } from "../../lib/openPullRequestLink";
import type { AttentionItem } from "../../state/attention";
import { useProject } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { useThreadForPlan } from "../../state/threads";
import { ThreadPullRequestsMiniList } from "../ThreadStatusIndicators";
import { ThreadDetailsIssueRows } from "../chat/ThreadDetailsIssueRows";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { inboxBrief } from "./InboxContext.logic";

interface ContextProps {
  item?: AttentionItem;
  thread: AttentionItem["thread"];
  threadRef: ScopedThreadRef;
  model: string;
  onOpenLink: () => void;
}

/** The pull requests and issues linked to a thread, or nothing when it has none. */
export function InboxLinkedWork({
  thread,
  threadRef,
  onOpenLink,
}: Pick<ContextProps, "thread" | "threadRef"> & { onOpenLink?: () => void }) {
  const gt = useGT();
  const openLink = useOpenPrLink(threadRef);
  const links = visibleThreadPullRequests(thread.pullRequests);
  const fallback =
    thread.branchPullRequest ??
    (thread.pullRequests.length === 0 ? thread.linkedPullRequest : null);
  const issues = thread.issues ?? [];
  function openPullRequest(event: MouseEvent<HTMLAnchorElement>, url: string) {
    if (openLink(event, url)) onOpenLink?.();
  }
  if (links.length === 0 && !fallback && issues.length === 0) return null;
  return (
    <section>
      <strong>{gt`Linked work`}</strong>
      {links.length > 0 ? (
        <ThreadPullRequestsMiniList
          environmentId={thread.environmentId}
          projectId={thread.projectId}
          pullRequests={links}
          onOpenPullRequest={openPullRequest}
        />
      ) : fallback ? (
        <a
          href={fallback.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => openPullRequest(event, fallback.url)}
        >
          <PullRequestGlyph.pullRequest aria-hidden size={15} />
          {fallback.repository}#{fallback.number}
        </a>
      ) : null}
      {issues.length > 0 && (
        <ThreadDetailsIssueRows
          links={issues}
          threadRef={threadRef}
          {...(onOpenLink && { onOpen: onOpenLink })}
        />
      )}
    </section>
  );
}

function Brief({ item, thread, threadRef, model, onOpenLink }: ContextProps) {
  const gt = useGT();
  const { environmentId, projectId } = thread;
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const host = useEnvironmentIdentities().find((one) => one.environmentId === environmentId);
  const request =
    item?.kind === "approval" || item?.kind === "question"
      ? thread.source.pendingRuntimeRequest
      : null;
  const relatedRun =
    item?.kind === "failed" || item?.kind === "limited" ? thread.latestRun?.runId : null;
  const canRead = (request && !request.userOnly) || relatedRun;
  const brief = useThreadForPlan(canRead ? threadRef : null, (projection) => {
    if (!projection || projection.thread.id !== thread.id) return null;
    const nodeId =
      request && projection.runtimeRequests.find((one) => one.id === request.id)?.nodeId;
    const runId = request ? projection.nodes.find((one) => one.id === nodeId)?.runId : relatedRun;
    const anchor = projection.runs.find((run) => run.id === runId)?.userMessageId;
    return inboxBrief(projection.messages, anchor);
  });
  return (
    <div className="cq-letter-brief">
      {brief && (
        <>
          <strong>{gt`You`}</strong>
          <p dir="auto">{brief}</p>
        </>
      )}
      <small>
        <Monitor size={14} aria-hidden />
        {[host?.label ?? environmentId, project?.title, model].filter(Boolean).join(" · ")}
      </small>
      <InboxLinkedWork thread={thread} threadRef={threadRef} onOpenLink={onOpenLink} />
    </div>
  );
}

export function InboxContext(props: ContextProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      className="cq-letter-context"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        <ChevronRight size={15} aria-hidden />
        {gt`Conversation context`}
      </summary>
      {expanded && <Brief {...props} />}
    </details>
  );
}
