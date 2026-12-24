import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  INCOGNITO_BROWSER_PROFILE_ID,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import type { ThreadPreviewState } from "../../previewStateStore";

function localSite(ref: ScopedThreadRef, state: ThreadPreviewState | undefined) {
  const tabId = state?.activeTabId;
  if (!state || !tabId || state.suppressedTabIds.has(tabId)) return null;
  const tab = state.sessions[tabId];
  if (
    !tab ||
    tab.threadId !== ref.threadId ||
    tab.profileId === INCOGNITO_BROWSER_PROFILE_ID ||
    tab.reveal === false
  )
    return null;
  const nav = state.desktopByTabId[tabId]?.navStatus ?? tab.navStatus;
  if (nav._tag !== "Success") return null;
  const url = URL.parse(nav.url);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    !isLoopbackHost(url.hostname) ||
    url.pathname.startsWith("/api/assets/")
  )
    return null;
  return { ref, tabId, host: url.host };
}

export function draftPreviewSite(
  project: ScopedProjectRef,
  draft: ScopedThreadRef,
  worktreePath: string | null,
  threads: readonly EnvironmentThreadShell[],
  sessions: Readonly<Record<string, ThreadPreviewState>>,
) {
  if (draft.environmentId !== project.environmentId) return null;
  const own = localSite(draft, sessions[scopedThreadKey(draft)]);
  if (own) return own;
  let latest = null;
  let updatedAt = "";
  for (const thread of threads) {
    if (
      thread.environmentId !== project.environmentId ||
      thread.projectId !== project.projectId ||
      thread.deletedAt ||
      thread.archivedAt ||
      thread.worktreePath !== worktreePath ||
      thread.updatedAt <= updatedAt
    )
      continue;
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const site = localSite(ref, sessions[scopedThreadKey(ref)]);
    if (site) {
      latest = site;
      updatedAt = thread.updatedAt;
    }
  }
  return latest;
}
