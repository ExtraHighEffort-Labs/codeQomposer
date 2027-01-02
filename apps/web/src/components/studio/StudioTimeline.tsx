import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { studioPostLine } from "@t3tools/client-runtime/state/studio-draft";
import {
  postDesigns,
  postSpecs,
  postWork,
  type PostWork,
  reviewerOf,
  studioEntries,
  type StudioPullRequest,
} from "@t3tools/client-runtime/state/studio-timeline";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import {
  type EnvironmentId,
  MessageId,
  type ProjectId,
  type ProjectRole,
  type StudioPost,
  type ThreadId,
} from "@t3tools/contracts";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { part, plural, useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpRightIcon,
  BotIcon,
  ChevronDownIcon,
  CornerUpLeftIcon,
  FileDiffIcon,
} from "lucide-react";
import {
  memo,
  type MouseEvent,
  type ReactNode,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useDiffPanelStore } from "~/diffPanelStore";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import {
  rightPanelHostRef,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "~/rightPanelStore";
import type { TimelineEntry } from "~/session-logic";
import { useProject, useQuietThreadShellSelector, useThreadWorkspace } from "~/state/entities";
import { useFeatures } from "~/state/features";
import ChatMarkdown from "../ChatMarkdown";
import { DiffStatLabel } from "../chat/DiffStatLabel";
import { markdownPlainText } from "../chat/timelineMinimapItems";
import { MESSAGE_HEADING_LEVEL, TimelineRowTimestamp } from "../chat/TimelineRowParts";
import { RoomCompletionActions } from "../completion/CompletionActions";
import { KnowledgeRepliesProvider } from "../knowledge/KnowledgeReplies";
import { openDesignVersion } from "../preview/openDesign";
import { RoleAvatar } from "../roles/RoleIdentity";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { followLatest } from "./followLatest";
import { StudioDesign, StudioSuggestion } from "./StudioActions";
import { type BesideKind, isBeside } from "./studioCards.logic";
import { StudioPreviewCard, StudioPullRequestCard } from "./StudioCards";
import { StudioHandoffCard } from "./StudioHandoffCard";
import { StudioPostFiles } from "./StudioPostFiles";
import {
  linkedDesign,
  linkedSpec,
  StudioDesignsContext,
  StudioSpecsContext,
  useStudioText,
} from "./studioLinks";
import {
  type OpenStudioThread,
  type StudioCompose,
  StudioReferences,
  type StudioSource,
} from "./StudioReferences";
import { StudioStop } from "./StudioStop";
import "./StudioTimeline.css";

export interface StudioTimelineProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly roles: readonly ProjectRole[];
  readonly posts: readonly StudioPost[];
  readonly pullRequests?: readonly StudioPullRequest[];
  readonly onCompose?: StudioCompose | undefined;
  /** Selects a role by its id. */
  readonly onSelect: (id: string) => void;
  readonly onOpenThread: OpenStudioThread;
  /** Blocks sending and deciding. Reading and opening chats stay available. */
  readonly disabled: boolean;
  /** What teammates wait for, after the messages. */
  readonly requests?: ReactNode;
}

/** The project's group chat: what was asked, who answered, and what waits for the person. */
export function StudioTimeline(props: StudioTimelineProps) {
  return <Timeline key={JSON.stringify([props.environmentId, props.projectId])} {...props} />;
}

const NO_PULL_REQUESTS: readonly StudioPullRequest[] = [];
/** The space left above a message that a later reply scrolled to. */
const PROMPT_MARGIN = 12;

function Timeline({
  posts,
  pullRequests = NO_PULL_REQUESTS,
  requests,
  ...shared
}: StudioTimelineProps) {
  const gt = useGT();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const ownPost = posts.findLast((post) => post.author !== "agent" && !post.handoffId)?.id;
  const designs = postDesigns(posts);
  const specs = postSpecs(posts);
  const work = postWork(posts);
  const entries = studioEntries(posts, pullRequests);
  const answered = entries.findLast(
    (entry) =>
      entry.kind !== "pull-request" &&
      !(entry.kind === "post" && entry.answeredLater) &&
      (entry.post.status === "completed" || entry.post.status === "failed"),
  );
  const answer = answered && "post" in answered ? answered.post : undefined;

  function showPrompt(id: string) {
    const node = scroller.current;
    const prompt = Array.from(
      node?.querySelectorAll<HTMLElement>("[data-studio-prompt]") ?? [],
    ).find((row) => row.dataset.studioPrompt === id);
    if (!node || !prompt) return;
    prompt.focus({ preventScroll: true });
    const offset = prompt.getBoundingClientRect().top - node.getBoundingClientRect().top;
    node.scrollTo({ top: node.scrollTop + offset - PROMPT_MARGIN, behavior: "instant" });
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the DOM scroll position and content size, which change without a render
  useLayoutEffect(() => {
    if (!scroller.current || !content.current) return;
    return followLatest(scroller.current, content.current, setAway);
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the DOM scroll position to a message the person just sent, once its row exists
  useLayoutEffect(() => {
    if (ownPost === undefined) return;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "instant" });
  }, [ownPost]);

  return (
    <section data-studio-timeline="" aria-label={gt`Team chat`}>
      <div
        ref={scroller}
        tabIndex={0}
        role="group"
        aria-label={gt`Messages`}
        className="relative h-full overflow-y-auto overscroll-contain scrollbar-gutter-stable focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <div ref={content} className="flex flex-col gap-5 px-3 py-3">
          {entries.length === 0 ? (
            !requests && (
              <p className="py-6 text-center text-sm text-balance text-muted-foreground">
                {gt`No team messages yet. Mention a role, or just ask and the Lead answers.`}
              </p>
            )
          ) : (
            <StudioDesignsContext value={designs}>
              <StudioSpecsContext value={specs}>
                <ol role="list" className="flex min-w-0 flex-col gap-5">
                  {entries.map((entry) =>
                    entry.kind === "post" ? (
                      <PostRow
                        key={entry.post.id}
                        post={entry.post}
                        work={work.get(entry.post.id)}
                        current={isCurrent(entry.post, posts)}
                        answeredLater={entry.answeredLater}
                        {...shared}
                      />
                    ) : entry.kind === "reply" ? (
                      <LateReplyRow
                        key={`${entry.post.id}:reply`}
                        post={entry.post}
                        work={work.get(entry.post.id)}
                        current={isCurrent(entry.post, posts)}
                        onShowPrompt={showPrompt}
                        {...shared}
                      />
                    ) : (
                      <PullRequestRow
                        key={entry.pullRequest.key}
                        pullRequest={entry.pullRequest}
                        {...shared}
                      />
                    ),
                  )}
                </ol>
              </StudioSpecsContext>
            </StudioDesignsContext>
          )}
          {requests}
        </div>
      </div>
      {/* The list itself is not live, or a streamed reply would be read out piece by piece. */}
      <p role="status" className="sr-only">
        {answer &&
          (answer.status === "failed"
            ? gt`${{ role: answer.roleName }} could not finish`
            : gt`${{ role: answer.roleName }} answered`)}
      </p>
      {away && (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
          <Button
            className="pointer-events-auto"
            size="xs"
            variant="glass"
            onClick={() => {
              const node = scroller.current;
              node?.scrollTo({ top: node.scrollHeight, behavior: "instant" });
              node?.focus({ preventScroll: true });
            }}
          >
            <ArrowDownIcon aria-hidden />
            {gt`Jump to latest`}
          </Button>
        </div>
      )}
    </section>
  );
}

/** Whether a request open in the post's chat is about this post: the one at work, else the last. */
function isCurrent(post: StudioPost, posts: readonly StudioPost[]) {
  const same = posts.filter(({ threadId }) => threadId === post.threadId);
  return (same.findLast(({ status }) => status === "working") ?? same.at(-1)) === post;
}

type SharedProps = Omit<StudioTimelineProps, "posts" | "pullRequests" | "requests">;

function PullRequestRow({
  pullRequest,
  environmentId,
  projectId,
  roles,
  onOpenThread,
  onCompose,
  disabled,
}: SharedProps & { readonly pullRequest: StudioPullRequest }) {
  return (
    <li className="min-w-0">
      <StudioPullRequestCard
        source={{
          environmentId,
          projectId,
          threadId: pullRequest.threadId,
          onOpenThread,
          compose: onCompose,
        }}
        pullRequest={pullRequest}
        reviewer={reviewerOf(roles)}
        disabled={disabled}
      />
    </li>
  );
}

type RowProps = SharedProps & {
  readonly post: StudioPost;
  readonly work: PostWork | undefined;
  readonly current: boolean;
};

// An archived or deleted role has no desk to show.
const canSelect = (roles: readonly ProjectRole[], roleId: string) =>
  roles.some((role) => role.id === roleId && !role.archived);

const PostRow = memo(function PostRow({
  post,
  work,
  current,
  answeredLater,
  environmentId,
  projectId,
  roles,
  onSelect,
  onOpenThread,
  onCompose,
  disabled,
}: RowProps & { readonly answeredLater: boolean }) {
  const gt = useGT();
  const source: StudioSource = {
    environmentId,
    projectId,
    threadId: post.threadId,
    onOpenThread,
    compose: onCompose,
  };
  const sender = post.sourceRoleId;
  const senderName = roles.find((role) => role.id === sender)?.name ?? sender;
  const selectOf = (roleId: string) => (canSelect(roles, roleId) ? onSelect : undefined);
  const target = (
    <RoleName roleId={post.roleId} name={post.roleName} onSelect={selectOf(post.roleId)} />
  );
  const byAgent = post.author === "agent";
  const time = <PostTime createdAt={post.createdAt} />;
  const arrow = (
    <>
      <span aria-hidden className="text-muted-foreground rtl:-scale-x-100">
        →
      </span>
      <span className="sr-only">{gt({ context: "between sender and recipient" })`to`}</span>
    </>
  );
  const { sourceThreadId } = post;
  const text =
    byAgent && sourceThreadId !== undefined ? (
      <PostMarkdown
        source={{ ...source, threadId: sourceThreadId }}
        text={post.text}
        memoryPath={roles.find((role) => role.id === sender)?.memoryPath}
        lineBreaks={false}
        namesOwnChat
      />
    ) : (
      <PostMarkdown source={source} text={post.text} lineBreaks={!byAgent} />
    );
  const senderTitle = sender && (
    <RoleName roleId={sender} name={senderName ?? sender} onSelect={selectOf(sender)} />
  );
  const senderAvatar = sender && (
    <PostAvatar roles={roles} roleId={sender} name={senderName ?? sender} />
  );
  return (
    <li
      data-studio-post={post.status}
      data-studio-prompt={post.id}
      // Its reply further down moves focus here.
      tabIndex={answeredLater ? -1 : undefined}
      className="flex min-w-0 flex-col gap-3 rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      {!byAgent ? (
        <article data-studio-message="human">
          <header className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 text-sm">
            <h3 className="flex min-w-0 flex-wrap items-center justify-end gap-x-1.5 font-medium">
              {gt({ context: "author of the user's own message" })`You`}
              {arrow}
              <span className="flex min-w-0 text-muted-foreground">{target}</span>
            </h3>
            {senderName && (
              <span className="text-xs text-muted-foreground wrap-anywhere">
                {gt`from @${{ role: senderName }}'s work`}
              </span>
            )}
            {time}
          </header>
          <div
            data-studio-message-body=""
            data-studio-bubble=""
            className="flex flex-col gap-1.5 text-message-foreground"
          >
            {post.attachments && (
              <StudioPostFiles environmentId={environmentId} attachments={post.attachments} />
            )}
            {post.text && text}
            <StudioReferences source={source} noteIds={post.noteIds} />
          </div>
        </article>
      ) : post.handoffId && sender ? (
        <StudioHandoffCard
          post={post}
          source={source}
          avatar={senderAvatar}
          sender={senderTitle}
          target={target}
          time={time}
        >
          {text}
        </StudioHandoffCard>
      ) : (
        <article data-studio-message="">
          {senderAvatar ?? (
            <span
              aria-hidden
              className="grid size-6 place-items-center rounded-md bg-message text-message-foreground"
            >
              <BotIcon className="size-3.5" />
            </span>
          )}
          <header className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm">
            <h3 className="flex min-w-0 flex-wrap items-center gap-x-1.5 font-medium">
              {senderTitle ?? gt({ context: "author of a message in the conversation" })`Agent`}
              {arrow}
              {target}
            </h3>
            {time}
          </header>
          <div data-studio-message-body="" className="flex flex-col gap-1.5">
            {text}
            <StudioReferences source={source} noteIds={post.noteIds} />
          </div>
        </article>
      )}
      {!answeredLater && (
        <ReplyRow
          post={post}
          work={work}
          current={current}
          source={source}
          roles={roles}
          disabled={disabled}
          name={target}
        />
      )}
    </li>
  );
});

/** A reply that came after other messages, where it came, with a way back to what it answers. */
const LateReplyRow = memo(function LateReplyRow({
  post,
  work,
  current,
  environmentId,
  projectId,
  roles,
  onSelect,
  onOpenThread,
  onCompose,
  disabled,
  onShowPrompt,
}: RowProps & { readonly onShowPrompt: (id: string) => void }) {
  return (
    <li data-studio-post={post.status} className="min-w-0">
      <ReplyRow
        post={post}
        work={work}
        current={current}
        source={{
          environmentId,
          projectId,
          threadId: post.threadId,
          onOpenThread,
          compose: onCompose,
        }}
        roles={roles}
        disabled={disabled}
        name={
          <RoleName
            roleId={post.roleId}
            name={post.roleName}
            onSelect={canSelect(roles, post.roleId) ? onSelect : undefined}
          />
        }
        time={post.replyAt && <PostTime createdAt={post.replyAt} />}
        prompt={<PromptLink post={post} roles={roles} onShow={onShowPrompt} />}
      />
    </li>
  );
});

function PromptLink({
  post,
  roles,
  onShow,
}: {
  readonly post: StudioPost;
  readonly roles: readonly ProjectRole[];
  readonly onShow: (id: string) => void;
}) {
  const gt = useGT();
  const designs = use(StudioDesignsContext);
  const sender = roles.find((role) => role.id === post.sourceRoleId);
  const { plain } = useStudioText(sender?.memoryPath);
  const senderName = sender?.name ?? post.sourceRoleId;
  return (
    <button
      type="button"
      onClick={() => onShow(post.id)}
      className="flex w-fit min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-start text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11"
    >
      <CornerUpLeftIcon aria-hidden className="size-3.5 shrink-0 rtl:-scale-x-100" />
      <span className="max-w-1/2 shrink-0 truncate font-medium">
        {post.author !== "agent"
          ? gt`In reply to you`
          : senderName === undefined
            ? gt`In reply to an agent`
            : gt`In reply to @${{ role: senderName }}`}
      </span>{" "}
      <span dir="auto" className="min-w-0 truncate">
        {markdownPlainText(plain(studioPostLine(post), designs).slice(0, 300))}
      </span>
    </button>
  );
}

function ReplyRow({
  post,
  work,
  current,
  source,
  roles,
  disabled,
  name,
  time,
  prompt,
}: {
  readonly post: StudioPost;
  readonly work: PostWork | undefined;
  readonly current: boolean;
  readonly source: StudioSource;
  readonly roles: readonly ProjectRole[];
  readonly disabled: boolean;
  readonly name: ReactNode;
  readonly time?: ReactNode;
  /** What this answers, when that is further up. */
  readonly prompt?: ReactNode;
}) {
  const gt = useGT();
  const asks = useQuietThreadShellSelector(
    scopeThreadRef(source.environmentId, post.threadId),
    (shell) => shell && resolveThreadRequest(shell),
  );
  const needsYou = current && asks !== null;
  // Active teammates' permissions and questions are answered at the end of this chat.
  const answeredHere =
    (asks === "approval" || asks === "input") &&
    roles.some((role) => role.id === post.roleId && !role.archived);
  const designs = post.designs ?? [];
  const author = roles.find((role) => role.id === post.roleId);
  const { compose } = source;
  const designer = author?.workspaceMode === "design" && !author.archived ? author : undefined;
  const suggestions = post.suggestions ?? [];
  const others = suggestions.filter(
    ({ designSnapshotId }) => !designs.some((design) => design.id === designSnapshotId),
  );
  return (
    <article data-studio-message="" data-studio-reply="">
      <PostAvatar roles={roles} roleId={post.roleId} name={post.roleName} />
      <header className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm">
        <h3 className="min-w-0 font-medium">{name}</h3>
        {time}
        <PostStatus status={needsYou ? "needs-you" : post.status} />
        {(post.status === "working" || post.runId !== undefined) && (
          <StudioStop
            environmentId={source.environmentId}
            threadId={post.threadId}
            name={post.roleName}
            finishedRunId={post.status === "working" ? undefined : post.runId}
          />
        )}
        <div data-studio-open-chat="" className="ms-auto shrink-0">
          <Button
            size="xs"
            variant={needsYou && !answeredHere ? "default" : "ghost-muted"}
            onClick={() => source.onOpenThread(post.threadId)}
          >
            {needsYou && !answeredHere ? gt`Review in chat` : gt`Open chat`}
            <ArrowUpRightIcon aria-hidden />
          </Button>
        </div>
      </header>
      <div data-studio-message-body="" className="flex flex-col gap-2 empty:hidden">
        {prompt}
        {needsYou && (
          <p className="text-xs text-muted-foreground">
            {answeredHere
              ? gt`Waiting for your answer below.`
              : gt`Something in this chat waits for your answer.`}
          </p>
        )}
        {post.reply && (
          <PostMarkdown
            source={source}
            text={post.reply}
            memoryPath={roles.find((role) => role.id === post.roleId)?.memoryPath}
            lineBreaks={shouldPreserveAssistantLineBreaks(post.reply)}
            streamingId={post.id}
            namesOwnChat
            isStreaming={post.status === "working"}
          />
        )}
        {(post.error || post.status === "failed") && (
          <p dir="auto" className="text-xs text-destructive-foreground wrap-anywhere">
            {post.error ?? gt`This reply stopped before it finished. Open the chat to see why.`}
          </p>
        )}
        <PostFiles post={post} source={source} />
        <StudioReferences source={source} specVersion={post.specVersion} />
        {designs.map((design) => (
          <StudioDesign
            key={design.id}
            source={source}
            roles={roles}
            disabled={disabled}
            design={design}
            reviser={designer}
            suggestions={suggestions}
          />
        ))}
        {work && post.status === "completed" && author?.workspaceMode !== "design" && (
          <StudioPreviewCard source={source} post={post} work={work}>
            {(version) => (
              <RoomCompletionActions
                threadRef={scopeThreadRef(source.environmentId, post.threadId)}
                projectId={source.projectId}
                since={post.createdAt}
                files={post.files}
                design={work.design ?? null}
                version={version}
                disabled={disabled}
                onRequestChanges={
                  compose ? (text) => compose({ ...(author && { role: author }), text }) : null
                }
                onReview={() => source.onOpenThread(post.threadId, "diff")}
                onOpenThread={(threadId) => source.onOpenThread(threadId)}
                onOpenPullRequest={() => source.onOpenThread(post.threadId, "pull-request")}
              />
            )}
          </StudioPreviewCard>
        )}
        {others.map((handoff) => (
          <StudioSuggestion
            key={handoff.id}
            source={source}
            roles={roles}
            disabled={disabled}
            handoff={handoff}
          />
        ))}
      </div>
    </article>
  );
}

function RoleName({
  roleId,
  name,
  onSelect,
}: {
  readonly roleId: string;
  readonly name: string;
  readonly onSelect: ((id: string) => void) | undefined;
}) {
  if (!onSelect) {
    return (
      <span className="min-w-0 max-w-full truncate font-medium">
        <bdi>@{name}</bdi>
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onSelect(roleId)}
      className="min-w-0 max-w-full cursor-pointer truncate rounded-sm font-medium hover:underline pointer-coarse:py-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <bdi>@{name}</bdi>
    </button>
  );
}

function PostAvatar({
  roles,
  roleId,
  name,
}: {
  readonly roles: readonly ProjectRole[];
  readonly roleId: string;
  readonly name: string;
}) {
  // A role deleted since keeps its initials.
  const role = roles.find((candidate) => candidate.id === roleId) ?? {
    slug: roleId,
    shortLabel: Array.from(name).slice(0, 2).join("").toUpperCase(),
  };
  return <RoleAvatar role={role} />;
}

function PostTime({ createdAt }: { readonly createdAt: string }) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <TimelineRowTimestamp alwaysVisible createdAt={createdAt} timestampFormat={timestampFormat} />
  );
}

function PostStatus({ status }: { readonly status: StudioPost["status"] | "needs-you" }) {
  const gt = useGT();
  switch (status) {
    case "pending":
      return (
        <Badge variant="chip" size="sm">
          {gt({ context: "status of a message to an agent" })`Waiting to start`}
        </Badge>
      );
    case "working":
      return (
        <Badge variant="run" size="sm">
          {gt({ context: "status of an agent role" })`Working`}
        </Badge>
      );
    case "needs-you":
      return (
        <Badge variant="you" size="sm">
          {gt({ context: "status of an agent role that waits for the person" })`Needs you`}
        </Badge>
      );
    case "failed":
      return (
        <Badge variant="bad" size="sm">
          {gt({ context: "status of an agent role" })`Failed`}
        </Badge>
      );
    case "cancelled":
      return (
        <Badge variant="chip" size="sm">
          {gt({ context: "status of an agent's reply that was stopped" })`Stopped`}
        </Badge>
      );
    case "completed":
      return null;
  }
}

const besideSurface = (kind: BesideKind) => (kind === "snapshot" ? "preview" : kind);

const panelRevision = (environmentId: EnvironmentId, threadId: ThreadId) =>
  useRightPanelStore
    .getState()
    .getUserActionRevision(rightPanelHostRef(scopeThreadRef(environmentId, threadId)));

// Asks the provider for link targets and no receipts, so replies of one chat share a subscription.
const LINK_ENTRIES: readonly TimelineEntry[] = [
  {
    id: "studio-links",
    kind: "message",
    createdAt: "",
    message: {
      id: MessageId.make("studio-links"),
      role: "assistant",
      text: "[[",
      runId: null,
      streaming: false,
      createdAt: "",
      updatedAt: "",
    },
  },
];

function PostMarkdown({
  source: { environmentId, projectId, threadId, onOpenThread },
  text,
  memoryPath,
  lineBreaks,
  streamingId,
  namesOwnChat = false,
  isStreaming = false,
}: {
  /** `source` is the chat that wrote the text, so its "Spec v1" and note names link there. */
  readonly namesOwnChat?: boolean;
  readonly memoryPath?: string | undefined;
  readonly source: StudioSource;
  readonly text: string;
  readonly lineBreaks: boolean;
  readonly streamingId?: string;
  readonly isStreaming?: boolean;
}) {
  const threadRef = scopeThreadRef(environmentId, threadId);
  const worktree = useThreadWorkspace(threadRef)?.worktreePath;
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const features = useFeatures(environmentId);
  const designs = use(StudioDesignsContext);
  const specs = use(StudioSpecsContext);
  const notes = namesOwnChat && features.knowledge;
  const linked = useStudioText(memoryPath).linked(text, designs, {
    threadId: namesOwnChat ? threadId : undefined,
    notes,
    openDesigns: features.design,
    specs: namesOwnChat && features.swarm ? specs : undefined,
  });
  const noteLinks = notes && linked.includes("[[");
  const pressedAt = useRef<number | null>(null);
  function press(event: MouseEvent) {
    const pressed =
      event.target instanceof Element ? event.target.closest("a[href], button") : null;
    const href = pressed?.getAttribute("href");
    const spec = linkedSpec(href, specs);
    if (spec) {
      event.preventDefault();
      event.stopPropagation();
      onOpenThread(spec, "swarm");
      return;
    }
    const design = linkedDesign(href, designs);
    if (!design) {
      // Plain text opens nothing, and a card's button may open the same panel next.
      pressedAt.current = pressed ? panelRevision(environmentId, threadId) : null;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    openDesignVersion(scopeThreadRef(environmentId, design.threadId), design.id);
    onOpenThread(design.threadId, "design");
  }
  // The Room shows pages, designs and pull requests itself. Files need their chat's side panel.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the panel store, which a pressed link can change after an async lookup
  useEffect(
    () =>
      useRightPanelStore.subscribe(() => {
        if (
          pressedAt.current === null ||
          panelRevision(environmentId, threadId) === pressedAt.current
        ) {
          return;
        }
        pressedAt.current = null;
        const { kind } =
          selectActiveRightPanelSurface(
            useRightPanelStore.getState().byThreadKey,
            scopeThreadRef(environmentId, threadId),
          ) ?? {};
        onOpenThread(threadId, isBeside(kind) ? besideSurface(kind) : undefined);
      }),
    [environmentId, threadId, onOpenThread],
  );
  return (
    <div data-studio-prose="" className="min-w-0 text-sm wrap-anywhere" onClickCapture={press}>
      {/* Always mounted, or a reply would restart its Markdown when its first link streams in. */}
      <KnowledgeRepliesProvider
        environmentId={environmentId}
        threadRef={noteLinks ? threadRef : null}
        entries={LINK_ENTRIES}
        unresolvedAsLabel
      >
        <ChatMarkdown
          text={linked}
          cwd={worktree ?? project?.workspaceRoot}
          threadRef={threadRef}
          lineBreaks={lineBreaks}
          noteLinks={noteLinks}
          parseRawHtml={false}
          isStreaming={isStreaming}
          streamingId={streamingId}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
        />
      </KnowledgeRepliesProvider>
    </div>
  );
}

function PostFiles({
  post: { files = [], runId, threadId },
  source: { environmentId, onOpenThread },
}: {
  readonly post: StudioPost;
  readonly source: StudioSource;
}) {
  const gt = useGT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const phone = useMediaQuery("max-sm");
  if (files.length === 0) return null;
  const additions = files.reduce((sum, file) => sum + file.added, 0);
  const deletions = files.reduce((sum, file) => sum + file.removed, 0);
  function openDiff(path?: string) {
    if (runId) {
      useDiffPanelStore.getState().selectTurn(scopeThreadRef(environmentId, threadId), runId, path);
    }
    onOpenThread(threadId, "diff");
  }
  return (
    // Touch areas reach past the card, so what follows it sits lower on a touch screen.
    <div className="min-w-0 rounded-lg border bg-card text-xs pointer-coarse:not-last:mb-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1 max-sm:pe-1">
        <button
          type="button"
          data-studio-toggle=""
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="relative flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-7 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:top-1/2 pointer-coarse:after:h-full pointer-coarse:after:min-h-11 pointer-coarse:after:-translate-y-1/2"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 motion-chevron", !open && "-rotate-90")}
          />
          <span className="min-w-0">
            {gt`${plural(
              { count: files.length },
              {
                one: part`${{ count: files.length }} file changed`,
                other: part`${{ count: files.length }} files changed`,
              },
            )}`}
          </span>
          <DiffStatLabel layout="inline" additions={additions} deletions={deletions} />
        </button>
        <Button size={phone ? "compact" : "xs"} variant="ghost-muted" onClick={() => openDiff()}>
          <FileDiffIcon aria-hidden />
          {gt`View changes`}
        </Button>
      </div>
      <ul id={id} role="list" hidden={!open} className="max-h-60 overflow-y-auto border-t py-1">
        {files.map((file) => (
          <li key={file.path}>
            <button
              type="button"
              onClick={() => openDiff(file.path)}
              className="flex w-full min-w-0 cursor-pointer items-center gap-2 px-2 py-1 text-start hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11"
            >
              <code dir="ltr" className="min-w-0 flex-1 wrap-anywhere">
                {file.path}
              </code>
              <DiffStatLabel layout="inline" additions={file.added} deletions={file.removed} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
