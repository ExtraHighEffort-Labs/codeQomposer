import type {
  DesignSnapshot,
  PreviewVersion,
  RoleTeam,
  StudioPost,
  ThreadId,
  ThreadPullRequestLink,
} from "@t3tools/contracts";

import {
  threadPullRequestKeyOf,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "../threadPullRequests.ts";
import type { EnvironmentThreadShell } from "./models.ts";

const RECENT_LIMIT = 24;

/**
 * The chats whose work the Team chat header lists. All of the team's own are read at once, archived
 * ones included, with the project's most recently used. `earlier` holds the rest, which a long-lived
 * project can have hundreds of, until someone asks for them. Sorted by ID, so a chat that is merely
 * used again reads nothing anew.
 */
export function browsedChats(
  shells: readonly Pick<EnvironmentThreadShell, "id" | "updatedAt">[],
  team: Pick<RoleTeam, "roles" | "bindings"> | null,
  posts: readonly Pick<StudioPost, "threadId">[],
): { readonly first: readonly ThreadId[]; readonly earlier: readonly ThreadId[] } {
  const own = new Set<ThreadId>([
    ...(team?.roles ?? []).flatMap(({ primaryThreadId }) => primaryThreadId ?? []),
    ...(team?.bindings ?? []).map(({ threadId }) => threadId),
    ...posts.map(({ threadId }) => threadId),
  ]);
  const others = shells
    .filter(({ id }) => !own.has(id))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .map(({ id }) => id);
  return {
    first: [...own, ...others.slice(0, RECENT_LIMIT)].sort(),
    earlier: others.slice(RECENT_LIMIT).sort(),
  };
}

export interface BrowsedDesign {
  readonly threadId: ThreadId;
  readonly id: string;
  readonly number: number;
  readonly name: string | null;
  readonly at: string;
}

/** Every saved design once, newest first. A copy handed to another chat stays with its original. */
export function browsedDesigns(
  chats: readonly { readonly threadId: ThreadId; readonly snapshots: readonly DesignSnapshot[] }[],
  posts: readonly StudioPost[],
): readonly BrowsedDesign[] {
  const read = new Set(chats.map(({ threadId }) => threadId));
  const found = new Map<string, BrowsedDesign>();
  // A chat that was read lists all it has, so a post can only name a design deleted since.
  for (const { threadId, createdAt, designs = [] } of posts) {
    if (read.has(threadId)) continue;
    for (const { id, number, title } of designs) {
      const name = title && title !== `D${number}` ? title : null;
      found.set(`${threadId}:${id}`, { threadId, id, number, name, at: createdAt });
    }
  }
  for (const { threadId, snapshots } of chats) {
    for (const { id, number, name, createdAt, source } of snapshots) {
      if (source && read.has(source.threadId)) continue;
      found.set(`${threadId}:${id}`, { threadId, id, number, name: name ?? null, at: createdAt });
    }
  }
  return [...found.values()].sort(
    (a, b) => Date.parse(b.at) - Date.parse(a.at) || b.number - a.number,
  );
}

/** Each site's newest version in a chat. Its older ones are in the panel's own history. */
export function newestPages(versions: readonly PreviewVersion[]): readonly PreviewVersion[] {
  const sites = new Set<string>();
  return versions.filter(({ siteKey, source }) => {
    if (source || sites.has(siteKey)) return false;
    sites.add(siteKey);
    return true;
  });
}

export interface BrowsedPullRequest {
  readonly key: string;
  readonly threadId: ThreadId;
  readonly link: ThreadPullRequestLink;
}

/** Every pull request linked in the project, finished ones too, in the chat that linked it first. */
export function browsedPullRequests(
  shells: readonly Pick<EnvironmentThreadShell, "id" | "pullRequests" | "linkedPullRequest">[],
): readonly BrowsedPullRequest[] {
  const found = new Map<string, BrowsedPullRequest>();
  for (const shell of shells) {
    for (const link of visibleThreadPullRequests(threadPullRequestsOf(shell))) {
      const key = threadPullRequestKeyOf(link);
      const other = found.get(key);
      if (other && Date.parse(other.link.linkedAt) <= Date.parse(link.linkedAt)) continue;
      found.set(key, { key, threadId: shell.id, link });
    }
  }
  return [...found.values()].sort(
    (a, b) => Date.parse(b.link.linkedAt) - Date.parse(a.link.linkedAt),
  );
}
