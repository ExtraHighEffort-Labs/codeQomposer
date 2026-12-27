import { PREVIEW_URL_MAX_LENGTH, type DiscoveredLocalServer } from "@t3tools/contracts";
import { isLoopbackHost, normalizePreviewUrl } from "@t3tools/shared/preview";

import type { ThreadPreviewState } from "~/previewStateStore";
import { matchingServer } from "../preview/FinishedPreview.logic";
import { livePage } from "../preview/saveLivePage.logic";

export function canCompareDesign(
  threadId: string,
  hasAppVersion: boolean,
  state: ThreadPreviewState,
): boolean {
  if (hasAppVersion) return true;
  const page = livePage(state, null);
  return (
    page !== null &&
    state.sessions[page.tabId]?.threadId === threadId &&
    !state.closingTabIds.has(page.tabId)
  );
}

export function localPreviewUrl(input: string): string | null {
  try {
    const url = new URL(normalizePreviewUrl(input));
    if (
      !isLoopbackHost(url.hostname) ||
      url.username ||
      url.password ||
      url.port === "0" ||
      url.href.length > PREVIEW_URL_MAX_LENGTH
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

export function designServerUrl(servers: readonly DiscoveredLocalServer[], threadId: string) {
  const server = matchingServer(servers, threadId, null);
  return server ? localPreviewUrl(server.url) : null;
}
