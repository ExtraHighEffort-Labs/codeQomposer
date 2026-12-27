import type {
  PullRequestDetailView,
  PullRequestRef,
  PullRequestReviewThread,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { canStartThreadPullRequestWatch } from "@t3tools/client-runtime/thread-pull-request-compatibility";
import {
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "@t3tools/client-runtime/thread-pull-requests";
import { useMessages, T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useServerConfigs, useThreadShell } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";
import { useRightPanelStore } from "~/rightPanelStore";
import { RelativeTime } from "../RelativeTime";
import { useWorkspaceToolDrafts } from "../chat/WorkspaceToolDrafts";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { PortalContainerContext } from "../ui/portal-container";
import { Textarea } from "../ui/textarea";
import { PullRequestCheckStatusIcon, pullRequestCheckStatusLabel } from "./pullRequestPresentation";
import { buildPullRequestTimeline, trimCommentBody } from "./pullRequestDetail.logic";
import { PullRequestMarkdown } from "./PullRequestMarkdown";
import { pullRequestReviewKey } from "./pullRequestReviewStore";
import { ReviewFixButton } from "./ReviewFixButton";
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
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const drafts = useWorkspaceToolDrafts();
  const reviewKey = pullRequestReviewKey(reference, environmentId);
  const replyKey = (id: string) => JSON.stringify([reviewKey, threadId, detail.url, id]);
  const [showAll, setShowAll] = useState(false);
  const openReviews = detail.reviewThreads.filter(
    (item) => !item.isResolved || drafts.replies.has(replyKey(item.id)),
  );
  const reviews = showAll
    ? openReviews
    : openReviews.filter((item, index) => index < 5 || drafts.replies.has(replyKey(item.id)));
  const canReply =
    canWrite &&
    activityReady &&
    detail.projectId === reference.projectId &&
    detail.number === reference.number &&
    detail.repository.toLowerCase() === reference.repository.toLowerCase() &&
    (!reference.host || !target || target.host.toLowerCase() === reference.host.toLowerCase()) &&
    detail.capabilities.review.reply &&
    detail.viewerPermissions.comment;
  const timeline = activityReady
    ? buildPullRequestTimeline(detail, resolve).slice(0, 4).reverse()
    : [];
  return (
    <section
      ref={setPanel}
      className="relative"
      data-cq-workspace-review=""
      aria-label={gt`Review overview`}
    >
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
            <article key={item.id}>
              <div data-cq-review-row="" className="flex-wrap">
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
                {active && activityReady ? (
                  <div className="ml-auto">
                    <ReviewFixButton comment={item.comments[0]} thread={item} />
                  </div>
                ) : null}
                {canReply && active && panel ? (
                  <PortalContainerContext value={panel}>
                    <ReviewReply
                      key={replyKey(item.id)}
                      draftKey={replyKey(item.id)}
                      drafts={drafts}
                      environmentId={environmentId}
                      reference={reference}
                      item={item}
                      onRefresh={onRefresh}
                    />
                  </PortalContainerContext>
                ) : null}
              </div>
              {item.comments.map((comment, index) => (
                <div key={comment.id} data-cq-review-comment="">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <strong>{comment.author?.login}</strong>
                    <RelativeTime timestamp={comment.createdAt} />
                    {active && activityReady && index > 0 ? (
                      <div className="ml-auto">
                        <ReviewFixButton comment={comment} thread={item} />
                      </div>
                    ) : null}
                  </div>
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
            </article>
          ))}
          {!showAll && openReviews.length > 5 ? (
            <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>
              <T>Show all review threads</T>
            </Button>
          ) : null}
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

function ReviewReply({
  draftKey,
  drafts,
  environmentId,
  reference,
  item,
  onRefresh,
}: {
  draftKey: string;
  drafts: ReturnType<typeof useWorkspaceToolDrafts>;
  environmentId: ScopedThreadRef["environmentId"];
  reference: PullRequestRef;
  item: PullRequestReviewThread;
  onRefresh: () => void;
}) {
  const gt = useGT();
  const reply = useAtomCommand(pullRequestEnvironment.replyToThread, { reportFailure: true });
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const entry = drafts.replies.get(draftKey);
  const body = entry?.body ?? "";
  const pending = entry?.pending ?? false;

  const post = async () => {
    if (!open || pending || sending.current || !body.trim()) return;
    sending.current = true;
    setFailed(false);
    drafts.writeReply(draftKey, { body, pending: true });
    const result = await reply({
      environmentId,
      input: { ...reference, threadId: item.id, body: trimCommentBody(body) },
    }).catch(() => null);
    sending.current = false;
    if (result?._tag === "Success") {
      drafts.writeReply(draftKey, null);
      setOpen(false);
      if (trigger.current?.isConnected) onRefresh();
    } else {
      drafts.writeReply(draftKey, { body, pending: false });
      setFailed(true);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        ref={trigger}
        data-cq-review-reply=""
        render={<Button size="xs" variant="outline" />}
      >
        {pending ? gt`Posting…` : open ? gt`Draft open` : entry ? gt`Resume reply` : gt`Reply`}
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        width="md"
        padding="none"
        initialFocus={textarea}
        finalFocus={() => trigger.current ?? false}
        collisionAvoidance={{ align: "shift", fallbackAxisSide: "none" }}
      >
        <div data-cq-review-draft="">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <PopoverTitle>
                {gt`Reply to ${{ repository: reference.repository }} #${{ number: reference.number }}`}
              </PopoverTitle>
              <div className="mt-1 truncate text-muted-foreground" dir="ltr">
                {[item.comments[0]?.author?.login, item.path, item.line]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
            <PopoverClose
              aria-label={gt`Close reply`}
              render={<Button size="icon-xs" variant="ghost" />}
            >
              <XIcon aria-hidden />
            </PopoverClose>
          </div>
          <Textarea
            size="sm"
            rows={3}
            ref={textarea}
            aria-label={gt`Review reply`}
            value={body}
            readOnly={pending}
            onChange={(event) => {
              const text = event.target.value;
              setFailed(false);
              drafts.writeReply(draftKey, text ? { body: text, pending: false } : null);
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto" role="status">
              {pending
                ? gt`Posting…`
                : failed
                  ? gt`Draft kept. Check the thread before retrying.`
                  : gt`Unsent`}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                drafts.writeReply(draftKey, null);
                setFailed(false);
                setOpen(false);
              }}
            >
              <T>Cancel</T>
            </Button>
            <Button
              size="sm"
              type="button"
              disabled={pending || !body.trim()}
              onClick={() => void post()}
            >
              <T>Post reply</T>
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
