import type { PreviewVersion } from "@t3tools/contracts";

import type { PreviewVersionProgress } from "./previewVersionState";

/**
 * "holding" stays on screen while the next version builds, "kept" is the last one that worked
 * after a failed edit. Both outrank `live`, because Preview may be showing a restored image.
 */
export type VersionCardState = "live" | "holding" | "kept" | "saved";

export function versionCardState(
  version: PreviewVersion,
  live: boolean,
  progress: PreviewVersionProgress | null,
): VersionCardState {
  if (progress?.previous?.id === version.id) {
    return progress.status === "building" ? "holding" : "kept";
  }
  return live ? "live" : "saved";
}

export function nextVersionNumber(previous: PreviewVersion | null): number {
  return (previous?.version ?? 0) + 1;
}

const HOME_ROUTES = new Set(["/", "/index.html"]);

/** What a capture line adds after its time: the tab it reused and a page other than home. */
export function captureFacts(version: PreviewVersion, previous: PreviewVersion | null) {
  return {
    sameTab: previous !== null && previous.tabId === version.tabId,
    page: HOME_ROUTES.has(version.route) ? null : version.route,
  };
}
