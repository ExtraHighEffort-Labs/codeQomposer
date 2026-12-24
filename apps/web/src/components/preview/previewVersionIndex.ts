import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  type PreviewVersion,
} from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import type { ThreadPreviewState } from "~/previewStateStore";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { previewPage, previewRoute } from "./previewSiteIdentity";

export function versionTabMatches(
  version: PreviewVersion,
  state: ThreadPreviewState,
  assetOrigin: string | null,
  allowLoading = false,
) {
  const { tabId } = version;
  const session = state.sessions[tabId];
  if (
    !session ||
    state.suppressedTabIds.has(tabId) ||
    session.threadId !== version.threadId ||
    session.profileId === INCOGNITO_BROWSER_PROFILE_ID ||
    (session.runtime ?? "desktop") !== version.runtime ||
    (session.profileId ?? DEFAULT_BROWSER_PROFILE_ID) !==
      (version.profileId ?? DEFAULT_BROWSER_PROFILE_ID)
  ) {
    return false;
  }
  const status = state.desktopByTabId[tabId]?.navStatus ?? session.navStatus;
  if (status._tag === "Idle" || (!allowLoading && status._tag !== "Success")) return false;
  try {
    const url = new URL(status.url);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      url.search
    )
      return false;
    if (version.port === null) {
      const file = previewPage(url.href);
      return (
        (isLoopbackHost(url.hostname) || url.origin === assetOrigin) &&
        file?.kind === "file" &&
        previewRoute(file, version.root) === version.route
      );
    }
    return (
      isLoopbackHost(url.hostname) &&
      Number(url.port || (url.protocol === "https:" ? 443 : 80)) === version.port &&
      url.pathname === version.route
    );
  } catch {
    return false;
  }
}

// A reused tab can only be live for its most recent capture, even if it has kept the same address.
export function indexPreviewVersions(
  versions: readonly PreviewVersion[],
  state: ThreadPreviewState,
  assetOrigin: string | null,
) {
  const byId = new Map<string, PreviewVersion>();
  const byRun = new Map<string, PreviewVersion>();
  const sites = new Map<string, PreviewVersion[]>();
  const liveTabs = new Map<string, PreviewVersion>();
  const previous = new Map<string, PreviewVersion>();
  const claimedTabs = new Set<string>();
  for (const version of versions) {
    byId.set(version.id, version);
    byRun.set(version.runId, version);
    const site = sites.get(version.siteKey);
    const newer = site?.at(-1);
    if (newer) previous.set(newer.id, version);
    if (site) site.push(version);
    else sites.set(version.siteKey, [version]);
    if (
      !site &&
      !claimedTabs.has(version.tabId) &&
      versionTabMatches(version, state, assetOrigin)
    ) {
      liveTabs.set(version.tabId, version);
    }
    claimedTabs.add(version.tabId);
  }
  return { byId, byRun, sites, liveTabs, previous };
}

export function previewVersionRows(
  rows: readonly MessagesTimelineRow[],
  byRun: ReadonlyMap<string, PreviewVersion> | undefined,
) {
  if (!byRun?.size) return null;
  const result = new Map<string, PreviewVersion>();
  const seen = new Set<string>();
  for (let i = rows.length - 1; i >= 0 && seen.size < byRun.size; i--) {
    const row = rows[i]!;
    const runId =
      row.kind === "message" || row.kind === "assistant-meta"
        ? (row.message.runId ?? row.projectedItem?.item.runId)
        : row.kind === "turn-fold"
          ? row.runId
          : row.kind === "event"
            ? row.projectedItem.item.runId
            : null;
    if (!runId || seen.has(runId)) continue;
    const version = byRun.get(runId);
    if (version) {
      result.set(row.id, version);
      seen.add(runId);
    }
  }
  return result;
}
