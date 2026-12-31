import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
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
  FileDiffIcon,
  UserIcon,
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
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import type { TimelineEntry } from "~/session-logic";
import { useProject, useQuietThreadShellSelector, useThreadWorkspace } from "~/state/entities";
import { useFeatures } from "~/state/features";
import ChatMarkdown from "../ChatMarkdown";
import { DiffStatLabel } from "../chat/DiffStatLabel";
import { MESSAGE_HEADING_LEVEL, TimelineRowTimestamp } from "../chat/TimelineRowParts";
import { KnowledgeRepliesProvider } from "../knowledge/KnowledgeReplies";
import { openDesignVersion } from "../preview/openDesign";
import { RoleAvatar } from "../roles/RoleIdentity";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { followLatest } from "./followLatest";
import { StudioDesign, StudioSuggestion } from "./StudioActions";
import { linkedDesign, postDesigns, StudioDesignsContext, useStudioText } from "./studioLinks";
import { type OpenStudioThread, StudioReferences, type StudioSource } from "./StudioReferences";
import "./StudioTimeline.css";

export interface StudioTimelineProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly roles: readonly ProjectRole[];
  readonly posts: readonly StudioPost[];
  /** Selects a role by its id. */
  readonly onSelect: (id: string) => void;
  readonly onOpenThread: OpenStudioThread;
  /** Blocks sending and deciding. Reading and opening chats stay available. */
  readonly disabled: boolean;
}

/** The project's group chat: what was asked, who answered, and what waits for the person. */
export function StudioTimeline(props: StudioTimelineProps) {
  return <Timeline key={JSON.stringify([props.environmentId, props.projectId])} {...props} />;
}

function Timeline({ posts, ...shared }: StudioTimelineProps) {
  const gt = useGT();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const ownPost = posts.findLast((post) => post.author !== "agent" && !post.handoffId)?.id;
  const designs = postDesigns(posts);
  const answered = posts.findLast(({ status }) => status === "completed" || status === "failed");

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
        <div ref={content} className="px-3 py-3">
          {posts.length === 0 ? (
            <p className="py-6 text-center text-sm text-balance text-muted-foreground">
              {gt`No team messages yet. Mention a role, or just ask and the Lead answers.`}
            </p>
          ) : (
            <StudioDesignsContext value={designs}>
              <ol role="list" className="flex min-w-0 flex-col gap-5">
                {posts.map((post) => (
                  <PostRow key={post.id} post={post} current={isCurrent(post, posts)} {...shared} />
                ))}
              </ol>
            </StudioDesignsContext>
          )}
        </div>
      </div>
      {/* The list itself is not live, or a streamed reply would be read out piece by piece. */}
      <p role="status" className="sr-only">
        {answered &&
          (answered.status === "failed"
            ? gt`${{ role: answered.roleName }} could not finish`
            : gt`${{ role: answered.roleName }} answered`)}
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

type RowProps = Omit<StudioTimelineProps, "posts"> & {
  readonly post: StudioPost;
  readonly current: boolean;
};

const PostRow = memo(function PostRow({
  post,
  current,
  environmentId,
  projectId,
  roles,
  onSelect,
  onOpenThread,
  disabled,
}: RowProps) {
  const gt = useGT();
  const source: StudioSource = { environmentId, projectId, threadId: post.threadId, onOpenThread };
  const sender = post.sourceRoleId;
  const senderName = roles.find((role) => role.id === sender)?.name ?? sender;
  // An archived or deleted role has no desk to show.
  const selectOf = (roleId: string) =>
    roles.some((role) => role.id === roleId && !role.archived) ? onSelect : undefined;
  const target = (
    <RoleName roleId={post.roleId} name={post.roleName} onSelect={selectOf(post.roleId)} />
  );
  const byAgent = post.author === "agent";
  return (
    <li data-studio-post={post.status} className="flex min-w-0 flex-col gap-3">
      <article data-studio-message="">
        {byAgent && sender ? (
          <PostAvatar roles={roles} roleId={sender} name={senderName ?? sender} />
        ) : (
          <span
            aria-hidden
            className="grid size-6 place-items-center rounded-md bg-message text-message-foreground"
          >
            {byAgent ? <BotIcon className="size-3.5" /> : <UserIcon className="size-3.5" />}
          </span>
        )}
        <header className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm">
          <h3 className="flex min-w-0 flex-wrap items-center gap-x-1.5 font-medium">
            {byAgent && sender ? (
              <RoleName roleId={sender} name={senderName ?? sender} onSelect={selectOf(sender)} />
            ) : byAgent ? (
              gt({ context: "author of a message in the conversation" })`Agent`
            ) : (
              gt({ context: "author of the user's own message" })`You`
            )}
            <span aria-hidden className="text-muted-foreground rtl:-scale-x-100">
              →
            </span>
            <span className="sr-only">{gt({ context: "between sender and recipient" })`to`}</span>
            {target}
          </h3>
          {!byAgent && senderName && (
            <span className="text-xs text-muted-foreground wrap-anywhere">
              {gt`from @${{ role: senderName }}'s work`}
            </span>
          )}
          <PostTime createdAt={post.createdAt} />
        </header>
        <div data-studio-message-body="" className="flex flex-col gap-1.5">
          <PostMarkdown source={source} text={post.text} lineBreaks={!byAgent} />
          <StudioReferences source={source} noteIds={post.noteIds} />
        </div>
      </article>
      <ReplyRow
        post={post}
        current={current}
        source={source}
        roles={roles}
        disabled={disabled}
        name={target}
      />
    </li>
  );
});

function ReplyRow({
  post,
  current,
  source,
  roles,
  disabled,
  name,
}: {
  readonly post: StudioPost;
  readonly current: boolean;
  readonly source: StudioSource;
  readonly roles: readonly ProjectRole[];
  readonly disabled: boolean;
  readonly name: ReactNode;
}) {
  const gt = useGT();
  const asks = useQuietThreadShellSelector(
    scopeThreadRef(source.environmentId, post.threadId),
    (shell) => shell !== null && resolveThreadRequest(shell) !== null,
  );
  const needsYou = current && asks;
  const designs = post.designs ?? [];
  const suggestions = post.suggestions ?? [];
  const others = suggestions.filter(
    ({ designSnapshotId }) => !designs.some((design) => design.id === designSnapshotId),
  );
  return (
    <article data-studio-message="" data-studio-reply="">
      <PostAvatar roles={roles} roleId={post.roleId} name={post.roleName} />
      <header className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm">
        <h3 className="min-w-0 font-medium">{name}</h3>
        <PostStatus status={needsYou ? "needs-you" : post.status} />
        <div data-studio-open-chat="" className="ms-auto shrink-0">
          <Button
            size="xs"
            variant={needsYou ? "default" : "ghost-muted"}
            onClick={() => source.onOpenThread(post.threadId)}
          >
            {needsYou ? gt`Review in chat` : gt`Open chat`}
            <ArrowUpRightIcon aria-hidden />
          </Button>
        </div>
      </header>
      <div data-studio-message-body="" className="flex flex-col gap-2 empty:hidden">
        {needsYou && (
          <p className="text-xs text-muted-foreground">
            {gt`Something in this chat waits for your answer.`}
          </p>
        )}
        {post.reply && (
          <PostMarkdown
            source={source}
            text={post.reply}
            memoryPath={roles.find((role) => role.id === post.roleId)?.memoryPath}
            lineBreaks={shouldPreserveAssistantLineBreaks(post.reply)}
            streamingId={post.id}
            isReply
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
            suggestions={suggestions}
          />
        ))}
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
  isReply = false,
  isStreaming = false,
}: {
  /** Links names from the chat's own notes. A sender's "Spec v1" can be another chat's. */
  readonly isReply?: boolean;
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
  const notes = isReply && features.knowledge;
  const linked = useStudioText(memoryPath).linked(text, designs, {
    threadId: isReply ? threadId : undefined,
    notes,
    openDesigns: features.design,
  });
  const noteLinks = notes && linked.includes("[[");
  const pressedAt = useRef<number | null>(null);
  function press(event: MouseEvent) {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const design = linkedDesign(link?.getAttribute("href"), designs);
    if (!design) {
      pressedAt.current = panelRevision(environmentId, threadId);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    openDesignVersion(scopeThreadRef(environmentId, design.threadId), design.id);
    onOpenThread(design.threadId, "design");
  }
  // Files and pages open in their chat's side panel, which the room does not show, so go there too.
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
        onOpenThread(threadId);
      }),
    [environmentId, threadId, onOpenThread],
  );
  return (
    <div className="min-w-0 text-sm wrap-anywhere" onClickCapture={press}>
      {/* Always mounted, or a reply would restart its Markdown when its first link streams in. */}
      <KnowledgeRepliesProvider
        environmentId={environmentId}
        threadRef={noteLinks ? threadRef : null}
        entries={LINK_ENTRIES}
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
    <div className="min-w-0 rounded-lg border bg-card text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1">
        <button
          type="button"
          data-studio-toggle=""
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11"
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
        <Button size="xs" variant="ghost-muted" onClick={() => openDiff()}>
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
