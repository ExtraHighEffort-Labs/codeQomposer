import {
  FILL_PREVIEW_VIEWPORT,
  INCOGNITO_BROWSER_PROFILE_ID,
  PREVIEW_VIEWPORT_MAX_AREA,
  PREVIEW_VIEWPORT_MAX_DIMENSION,
  PREVIEW_VIEWPORT_MIN_DIMENSION,
  type PreviewVersion,
  type PreviewViewportPresetId,
  type PreviewViewportSetting,
  type RunId,
} from "@t3tools/contracts";
import { resolvePreviewViewport } from "@t3tools/shared/previewViewport";
import type { ThreadPreviewState } from "~/previewStateStore";
import { previewPage, previewRouteAt } from "../preview/previewSiteIdentity";

type Box = Pick<DOMRect, "left" | "top" | "width" | "height">;

export function pairedPoint(point: Pick<WheelEvent, "clientX" | "clientY">, from: Box, to: Box) {
  if (from.width <= 0 || from.height <= 0 || to.width <= 0 || to.height <= 0) return null;
  return {
    clientX: to.left + ((point.clientX - from.left) * to.width) / from.width,
    clientY: to.top + ((point.clientY - from.top) * to.height) / from.height,
  };
}

export function liveTabStatus(state: ThreadPreviewState, tabId: string) {
  return state.desktopByTabId[tabId]?.navStatus ?? state.sessions[tabId]?.navStatus ?? null;
}

/**
 * The tab a compared result can be used in. It belongs to the result by identity, so following a
 * link, a reload or a failed load keeps it. A tab that has since saved a newer version has moved on.
 */
export function comparisonLiveTab({
  version,
  versions,
  runId,
  state,
  openedTabId,
}: {
  version: PreviewVersion | null;
  versions: readonly PreviewVersion[];
  runId: RunId | undefined;
  state: ThreadPreviewState;
  openedTabId: string | null;
}): string | null {
  if (!version || version.runId !== runId) return null;
  const belongs = (tabId: string) => {
    const session = state.sessions[tabId];
    const newest = versions.find((candidate) => candidate.tabId === tabId);
    return (
      session?.threadId === version.threadId &&
      session.runtime === "server" &&
      session.profileId !== INCOGNITO_BROWSER_PROFILE_ID &&
      !state.suppressedTabIds.has(tabId) &&
      liveTabStatus(state, tabId)?._tag !== "Idle" &&
      (!newest || newest.id === version.id)
    );
  };
  if (openedTabId && belongs(openedTabId)) return openedTabId;
  return belongs(version.tabId) ? version.tabId : null;
}

/** Where the result's page starts on the site `url` shows, or null once it shows another site. */
export function comparisonStart(
  url: string,
  version: Pick<PreviewVersion, "port" | "root" | "route">,
): string | null {
  const page = previewPage(url);
  if (
    !page ||
    (version.port === null ? page.kind !== "file" : page.kind !== "web" || !page.loopback)
  )
    return null;
  return previewRouteAt(url, version.root, version.route);
}

/** The version's own size, the pane's size, or one device's. */
export type LivePageSize = "saved" | "fit" | PreviewViewportPresetId;

export function livePageViewport(
  size: LivePageSize,
  saved: Pick<PreviewVersion, "width" | "height">,
  zoomFactor: number,
): PreviewViewportSetting {
  if (size === "fit") return FILL_PREVIEW_VIEWPORT;
  if (size !== "saved") return resolvePreviewViewport({ mode: "preset", preset: size });
  // A version records the page's own pixels, which the tab's zoom has already divided.
  const scaled = (length: number) =>
    Math.min(
      PREVIEW_VIEWPORT_MAX_DIMENSION,
      Math.max(PREVIEW_VIEWPORT_MIN_DIMENSION, Math.round(length * zoomFactor)),
    );
  const width = scaled(saved.width);
  const height = Math.min(scaled(saved.height), Math.floor(PREVIEW_VIEWPORT_MAX_AREA / width));
  return { _tag: "freeform", width, height };
}

export function sameViewport(left: PreviewViewportSetting, right: PreviewViewportSetting) {
  if (left._tag === "fill" || right._tag === "fill") return left._tag === right._tag;
  return left.width === right.width && left.height === right.height;
}
