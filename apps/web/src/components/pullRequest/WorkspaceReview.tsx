import type { PullRequestDetailView, PullRequestRef, ScopedThreadRef } from "@t3tools/contracts";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { canStartThreadPullRequestWatch } from "@t3tools/client-runtime/thread-pull-request-compatibility";
import {
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "@t3tools/client-runtime/thread-pull-requests";
import { useMessages, T, useGT } from "gt-react";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useServerConfigs, useThreadShell } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";
import { useRightPanelStore } from "~/rightPanelStore";
import { RelativeTime } from "../RelativeTime";
import { useWorkspaceToolDrafts } from "../chat/WorkspaceToolDrafts";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { PullRequestCheckStatusIcon, pullRequestCheckStatusLabel } from "./pullRequestPresentation";
import { buildPullRequestTimeline } from "./pullRequestDetail.logic";
import { PullRequestMarkdown } from "./PullRequestMarkdown";
import "./workspaceReview.css";

export function WorkspaceReview({
  threadRef,
  detail,
  reference,
  active,
  canWrite,
  checksStale,
  checksSummary,
  activityReady,
  onRefresh,
  onSelect,
}: {
  threadRef: ScopedThreadRef;
  detail: PullRequestDetailView;
  reference: PullRequestRef;
  active: boolean;
  canWrite: boolean;
  checksStale: boolean;
  checksSummary: string | null;
  activityReady: boolean;
  onRefresh: () => void;
  onSelect: (tab: "checks" | "timeline" | "code") => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { environmentId, threadId } = threadRef;
  const thread = useThreadShell(threadRef);
  const supportsWatch =
    useServerConfigs().get(environmentId)?.environment.capabilities.threadPullRequestWatch === true;
  const target = sourceControlClients.parseChangeRequestUrl(detail.url)?.link;
  const linked =
    target &&
    visibleThreadPullRequests(thread?.pullRequests ?? []).find(
      (link) => threadPullRequestKeyOf(link) === threadPullRequestKeyOf(target),
    );
  const watching = linked?.watch !== undefined;
  const watch = useAtomCommand(threadEnvironment.watchPullRequest, { reportFailure: true });
  const [updating, setUpdating] = useState(false);
  const reply = useAtomCommand(pullRequestEnvironment.replyToThread, { reportFailure: true });
  const [draft, setDraft] = useState<{
    id: string;
    host: HTMLElement | null;
    trigger: HTMLElement;
  } | null>(null);
  const { replies, writeReply } = useWorkspaceToolDrafts();
  const replyKey = (id: string) =>
    JSON.stringify([
      environmentId,
      reference.projectId,
      reference.expectedAccountId,
      detail.url,
      id,
    ]);
  const entry = draft && replies.get(replyKey(draft.id));
  const body = entry?.body ?? "";
  const pending = entry?.pending ?? false;
  const sending = useRef(false);
  const [showAll, setShowAll] = useState(false);
  const openReviews = detail.reviewThreads.filter(
    (item) => !item.isResolved || item.id === draft?.id || replies.has(replyKey(item.id)),
  );
  const reviews = showAll
    ? openReviews
    : openReviews.filter(
        (item, index) => index < 5 || item.id === draft?.id || replies.has(replyKey(item.id)),
      );
  const selected = openReviews.find((item) => item.id === draft?.id);
  const canReply =
    canWrite &&
    activityReady &&
    detail.capabilities.review.reply &&
    detail.viewerPermissions.comment;
  const timeline = activityReady
    ? buildPullRequestTimeline(detail, resolve).slice(0, 4).reverse()
    : [];
  const dismiss = () => {
    if (draft) writeReply(replyKey(draft.id), null);
    setDraft(null);
    if (draft?.trigger.checkVisibility({ visibilityProperty: true })) draft.trigger.focus();
  };
  const post = async () => {
    if (!active || !canReply || !selected || pending || sending.current || !body.trim()) return;
    sending.current = true;
    writeReply(replyKey(selected.id), { body, pending: true });
    const result = await reply({
      environmentId,
      input: { ...reference, threadId: selected.id, body: body.trim() },
    }).finally(() => {
      sending.current = false;
      writeReply(replyKey(selected.id), { body, pending: false });
    });
    if (result._tag === "Success") {
      dismiss();
      onRefresh();
    }
  };
  const host = active && draft?.host?.isConnected ? draft.host : null;
  const editor =
    draft && active ? (
      <div data-cq-review-draft="">
        <strong>
          {gt`Reply to ${{ repository: reference.repository }} #${{ number: reference.number }}`}
        </strong>
        <div>
          {selected
            ? [selected.comments[0]?.author?.login, selected.path, selected.line]
                .filter(Boolean)
                .join(" · ")
            : gt`Review thread unavailable`}
        </div>
        <Textarea
          size="sm"
          rows={3}
          ref={focusReply}
          aria-label={gt`Review reply`}
          value={body}
          readOnly={pending}
          onChange={(event) => {
            const text = event.target.value;
            writeReply(replyKey(draft.id), text ? { body: text, pending: false } : null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing && !pending) {
              event.preventDefault();
              event.stopPropagation();
              dismiss();
            }
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto">
            <T>Unsent</T>
          </span>
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={dismiss}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            type="button"
            disabled={!selected || !canReply || pending || !body.trim()}
            onClick={() => void post()}
          >
            <T>Post reply</T>
          </Button>
        </div>
      </div>
    ) : null;
  return (
    <section data-cq-workspace-review="" aria-label={gt`Review overview`}>
      <div data-cq-review-links="">
        <Button
          variant="outline"
          size="sm"
          onClick={() => useRightPanelStore.getState().close(threadRef)}
        >
          <T>Back to conversation</T>
        </Button>
        <span className="min-w-0 flex-1 truncate">{thread?.title}</span>
        {linked &&
        supportsWatch &&
        detail.state === "open" &&
        (watching || (thread && canStartThreadPullRequestWatch(thread))) ? (
          <Button
            variant="outline"
            size="sm"
            disabled={updating}
            onClick={async () => {
              setUpdating(true);
              await watch({
                environmentId,
                input: {
                  threadId,
                  host: linked.host,
                  repository: linked.repository,
                  number: linked.number,
                  watching: !watching,
                },
              }).finally(() => setUpdating(false));
            }}
          >
            {watching ? gt`Stop watching` : gt`Wake agent on changes`}
          </Button>
        ) : null}
      </div>
      <div data-cq-review-grid="">
        <aside>
          <div data-cq-review-row="">
            <Button size="xs" variant="ghost" onClick={() => onSelect("checks")}>
              <T>Checks</T>
            </Button>
            <span>{checksSummary}</span>
          </div>
          {!checksStale &&
            detail.checks.slice(0, 5).map((check, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- Hosts can repeat check names and URLs in this stateless list.
              <div data-cq-review-row="" key={`${index}:${check.name}:${check.url ?? ""}`}>
                <PullRequestCheckStatusIcon status={check.status} />
                <code className="min-w-0 flex-1 truncate">{check.name}</code>
                <span>{pullRequestCheckStatusLabel(check, resolve)}</span>
              </div>
            ))}
          <Button size="xs" variant="ghost" onClick={() => onSelect("timeline")}>
            <T>Timeline</T>
          </Button>
          {timeline.map((event) => (
            <div key={event.id} data-cq-review-row="">
              <RelativeTime timestamp={event.at} />
              <span className="min-w-0 flex-1 truncate">
                {event.actor?.login} {event.title}
              </span>
            </div>
          ))}
        </aside>
        <div className="min-w-0">
          <div data-cq-review-row="">
            <strong>
              <T>Review</T>
            </strong>
            {detail.capabilities.diff ? (
              <Button size="xs" variant="outline" onClick={() => onSelect("code")}>
                <T>Open full review</T>
              </Button>
            ) : null}
          </div>
          {activityReady && reviews.length === 0 && !detail.reviewThreadsTruncated ? (
            <p>
              <T>No open review threads</T>
            </p>
          ) : null}
          {reviews.map((item) => (
            <article key={item.id} data-selected={draft?.id === item.id}>
              <div data-cq-review-row="">
                <code>
                  {item.path}
                  {item.line !== null ? " : " + item.line : null}
                </code>
                {item.isOutdated ? (
                  <span>
                    <T>Outdated</T>
                  </span>
                ) : null}
                {item.isResolved ? (
                  <span>
                    <T>Resolved</T>
                  </span>
                ) : null}
                {canReply && active && (draft === null || draft.id === item.id) ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={replies.get(replyKey(item.id))?.pending}
                    onClick={(event) => {
                      if (draft) {
                        (host ?? event.currentTarget.closest("article"))
                          ?.querySelector("textarea")
                          ?.focus();
                        return;
                      }
                      const trigger = event.currentTarget;
                      setDraft({
                        id: item.id,
                        trigger,
                        host:
                          trigger
                            .closest("[data-mh-workspace]")
                            ?.querySelector<HTMLElement>("[data-workspace-reply-host]") ?? null,
                      });
                    }}
                  >
                    {draft
                      ? gt`Draft open`
                      : replies.has(replyKey(item.id))
                        ? gt`Resume reply`
                        : gt`Reply`}
                  </Button>
                ) : null}
              </div>
              {item.comments.map((comment) => (
                <div key={comment.id} data-cq-review-comment="">
                  <strong>{comment.author?.login}</strong>{" "}
                  <RelativeTime timestamp={comment.createdAt} />
                  <PullRequestMarkdown
                    text={comment.body}
                    cwd={detail.workspaceRoot}
                    environmentId={environmentId}
                    threadRef={threadRef}
                  />
                </div>
              ))}
              {item.nextCommentsCursor ? (
                <Button size="xs" variant="ghost" onClick={() => onSelect("timeline")}>
                  <T>See more in timeline</T>
                </Button>
              ) : null}
              {draft?.id === item.id ? (
                host ? (
                  <span>
                    <T>Draft in chat · not posted</T>
                  </span>
                ) : (
                  editor
                )
              ) : null}
            </article>
          ))}
          {!showAll && openReviews.length > 5 ? (
            <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>
              <T>Show all review threads</T>
            </Button>
          ) : null}{" "}
          {host ? createPortal(editor, host) : !selected ? editor : null}
          {detail.reviewThreadsTruncated ? (
            <p>
              <T>Some review threads are missing from this summary.</T>
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
function focusReply(node: HTMLTextAreaElement | null) {
  node?.focus();
}
