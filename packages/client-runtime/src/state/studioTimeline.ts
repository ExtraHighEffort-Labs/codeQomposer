import {
  isNamedReviewer,
  type PreviewVersion,
  type ProjectRole,
  type StudioPost,
  type ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { canReviewSwarm } from "@t3tools/shared/swarmReviewer";

import {
  threadPullRequestKeyOf,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "../threadPullRequests.ts";
import { leavesWorkCurrent } from "./completionReview.ts";
import type { EnvironmentThreadShell } from "./models.ts";

export interface PostWork {
  /** When the next message to the same chat came. A page saved after that is not this post's. */
  readonly end?: string;
  /** The design being built. Follow-up work names it only in the message that started it. */
  readonly design?: NonNullable<StudioPost["designs"]>[number];
  /** The posts after it in the same chat. */
  readonly later: readonly StudioPost[];
  /** The last run of each post in the chat, whose pages belong to that post alone. */
  readonly runs: ReadonlySet<string>;
}

export function postWork(posts: readonly StudioPost[]): ReadonlyMap<string, PostWork> {
  const work = new Map<string, PostWork>();
  const chats = new Map<ThreadId, StudioPost[]>();
  for (const post of posts) {
    const chat = chats.get(post.threadId);
    if (chat) chat.push(post);
    else chats.set(post.threadId, [post]);
  }
  for (const chat of chats.values()) {
    const runs = new Set(chat.flatMap(({ runId }) => runId ?? []));
    let design: PostWork["design"];
    for (const [index, post] of chat.entries()) {
      design = post.designs?.at(-1) ?? design;
      const later = chat.slice(index + 1);
      work.set(post.id, {
        later,
        runs,
        ...(later[0] && { end: later[0].createdAt }),
        ...(design && { design }),
      });
    }
  }
  return work;
}

/** The page a post's work left behind: its last run's, else the newest one saved while it was open. */
export function postVersion(
  versions: readonly PreviewVersion[],
  post: Pick<StudioPost, "runId" | "createdAt">,
  { end, runs }: Pick<PostWork, "end" | "runs">,
): PreviewVersion | null {
  const pages = versions.filter(({ source }) => source === undefined);
  const from = Date.parse(post.createdAt);
  const to = end === undefined ? Number.POSITIVE_INFINITY : Date.parse(end);
  return (
    pages.find(({ runId }) => runId === post.runId) ??
    pages.find(({ runId, createdAt }) => {
      const at = Date.parse(createdAt);
      return !runs.has(runId) && at >= from && at < to;
    }) ??
    null
  );
}

/**
 * Whether the branch still holds a post's work as it left it. A later message that still waits in
 * the queue counts as unfinished here, unlike a queued run in `finishedWork`.
 */
export function isCurrentWork(versions: readonly PreviewVersion[], work: PostWork): boolean {
  return work.later.every((post, index) => {
    const end = work.later[index + 1]?.createdAt;
    const page = postVersion(versions, post, { runs: work.runs, ...(end && { end }) });
    return leavesWorkCurrent(post.status, post.files ?? [], page);
  });
}

export interface StudioPullRequest {
  readonly key: string;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly link: ThreadPullRequestLink;
}

const PULL_REQUEST_LIMIT = 20;

/**
 * The project's linked pull requests, once each and oldest first. One that was finished before
 * the first message shown says nothing about this conversation.
 */
export function studioPullRequests(
  shells: readonly Pick<
    EnvironmentThreadShell,
    "id" | "title" | "pullRequests" | "linkedPullRequest"
  >[],
  since: string | undefined,
): readonly StudioPullRequest[] {
  const found = new Map<string, StudioPullRequest>();
  for (const shell of shells) {
    for (const link of visibleThreadPullRequests(threadPullRequestsOf(shell))) {
      const open = link.snapshot === null || link.snapshot.state === "open";
      const recent = since !== undefined && Date.parse(link.linkedAt) >= Date.parse(since);
      if (!open && !recent) continue;
      const key = threadPullRequestKeyOf(link);
      const other = found.get(key);
      if (other && Date.parse(other.link.linkedAt) <= Date.parse(link.linkedAt)) continue;
      found.set(key, { key, threadId: shell.id, threadTitle: shell.title, link });
    }
  }
  return [...found.values()]
    .sort((a, b) => Date.parse(a.link.linkedAt) - Date.parse(b.link.linkedAt))
    .slice(-PULL_REQUEST_LIMIT);
}

export type StudioEntry =
  /** `answeredLater` when the reply has an entry of its own further down. */
  | { readonly kind: "post"; readonly post: StudioPost; readonly answeredLater: boolean }
  | { readonly kind: "reply"; readonly post: StudioPost }
  | { readonly kind: "pull-request"; readonly pullRequest: StudioPullRequest };

/**
 * Everything in the order it happened. A reply stays with its message unless something else was said
 * before it came. Pull requests follow the messages before them, and never part a message from its
 * reply.
 */
export function studioEntries(
  posts: readonly StudioPost[],
  pullRequests: readonly StudioPullRequest[],
): readonly StudioEntry[] {
  const said = posts
    .flatMap((post) => {
      const asked = { post, at: Date.parse(post.createdAt), isReply: false };
      const at = Date.parse(post.replyAt ?? post.createdAt);
      return at > asked.at ? [asked, { post, at, isReply: true }] : [asked];
    })
    .sort((a, b) => a.at - b.at);
  const late = new Set(
    said.flatMap(({ post, isReply }, index) =>
      isReply && said[index - 1]?.post !== post ? post.id : [],
    ),
  );
  const entries: StudioEntry[] = [];
  let next = 0;
  for (const { post, at, isReply } of said) {
    const answeredLater = late.has(post.id);
    if (isReply && !answeredLater) continue;
    for (; next < pullRequests.length; next++) {
      const pullRequest = pullRequests[next]!;
      if (Date.parse(pullRequest.link.linkedAt) >= at) break;
      entries.push({ kind: "pull-request", pullRequest });
    }
    entries.push(isReply ? { kind: "reply", post } : { kind: "post", post, answeredLater });
  }
  for (const pullRequest of pullRequests.slice(next)) {
    entries.push({ kind: "pull-request", pullRequest });
  }
  return entries;
}

export interface PostDesign {
  readonly id: string;
  readonly number: number;
  readonly threadId: ThreadId;
}
export type PostDesigns = ReadonlyMap<string, PostDesign>;

export function postDesigns(posts: readonly StudioPost[]): PostDesigns {
  return new Map(
    posts.flatMap(({ threadId, designs = [] }) =>
      designs.map(({ id, number }) => [id.toLowerCase(), { id, number, threadId }] as const),
    ),
  );
}

/** The chat that wrote each spec number, without numbers that several chats have used. */
export function postSpecs(posts: readonly StudioPost[]): ReadonlyMap<string, ThreadId> {
  const specs = new Map<string, ThreadId>();
  const shared = new Set<string>();
  for (const { specVersion, threadId } of posts) {
    if (specVersion === undefined) continue;
    const version = String(specVersion);
    const other = specs.get(version);
    if (other !== undefined && other !== threadId) shared.add(version);
    specs.set(version, threadId);
  }
  for (const version of shared) specs.delete(version);
  return specs;
}

/** Who reviews: the role called a reviewer, whatever its access, else the first read-only one. */
export function reviewerOf(roles: readonly ProjectRole[]): ProjectRole | undefined {
  const able = roles.filter(canReviewSwarm);
  return able.find(isNamedReviewer) ?? able[0];
}
