import type { OPTIONAL_NAVIGATION_ENTRIES } from "../navigationEntries.ts";
import { threadPullRequestKeyOf, visibleThreadPullRequests } from "../threadPullRequests.ts";
import type { EnvironmentThreadShell } from "./models.ts";

/** Where the window is, as the router's location gives it: `hash` without its `#`. */
export interface WorkspaceLocation {
  readonly pathname: string;
  readonly hash?: string;
  /** The Conversations page's `view` search parameter. */
  readonly view?: unknown;
}

export type WorkspaceTab = "home" | "chats" | "needs-you";
export type WorkspaceLink = "needs-you" | "source-control" | "workflows";

const withoutTrailingSlash = (pathname: string) => pathname.replace(/(?<=.)\/+$/, "");

/**
 * The phone tab the location belongs to. Null hides the tab bar: a chat, a role's chat, the Studio
 * and every other page have the whole screen and lead on through the Projects drawer.
 */
export function resolveWorkspaceTab({
  pathname,
  hash,
  view,
}: WorkspaceLocation): WorkspaceTab | null {
  const path = withoutTrailingSlash(pathname);
  if (path === "/" || (path.startsWith("/draft/") && hash === "home")) return "home";
  if (path !== "/runs") return null;
  return view === "needs-you" ? "needs-you" : "chats";
}

/** The sidebar link for the page on screen. */
export function resolveWorkspaceLink({ pathname, view }: WorkspaceLocation): WorkspaceLink | null {
  const path = withoutTrailingSlash(pathname);
  if (path === "/runs") return view === "needs-you" ? "needs-you" : null;
  if (path === "/pull-requests" || path === "/issues") return "source-control";
  return path === "/workflows" ? "workflows" : null;
}

// These pages draw a full-width header or cover of their own, with no room at its start.
const PAGES_WITHOUT_TITLEBAR_INSET = new Set(["/automations", "/machines", "/tools"]);

/** Whether the collapsed sidebar's button needs a strip of its own above the page. */
export function needsSidebarStrip(pathname: string): boolean {
  return PAGES_WITHOUT_TITLEBAR_INSET.has(withoutTrailingSlash(pathname));
}

/**
 * The one link that stands for pull requests and issues: what it is named after and which list it
 * opens. Null when the person hid both.
 */
export function resolveSourceControlLink(input: {
  readonly hidden: ReadonlyArray<(typeof OPTIONAL_NAVIGATION_ENTRIES)[number]>;
  readonly pullRequestsSupported: boolean;
  readonly issuesSupported: boolean;
}): {
  readonly shows: "both" | "pullRequests" | "issues";
  readonly opens: "pullRequests" | "issues";
} | null {
  const pullRequests = !input.hidden.includes("pullRequests");
  const issues = !input.hidden.includes("issues");
  if (!pullRequests && !issues) return null;
  return {
    shows: pullRequests && issues ? "both" : pullRequests ? "pullRequests" : "issues",
    opens:
      pullRequests && (input.pullRequestsSupported || !input.issuesSupported || !issues)
        ? "pullRequests"
        : "issues",
  };
}

/** Open pull requests linked to chats that are not archived, each counted once. */
export function countOpenPullRequests(
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "archivedAt" | "pullRequests">>,
): number {
  const open = new Set<string>();
  for (const { archivedAt, pullRequests } of threads) {
    if (archivedAt !== null) continue;
    for (const link of visibleThreadPullRequests(pullRequests)) {
      if (link.snapshot?.state === "open") open.add(threadPullRequestKeyOf(link));
    }
  }
  return open.size;
}

/** A count that fits its badge. */
export function formatWorkspaceCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}
