import { FILL_PREVIEW_VIEWPORT, type PreviewViewportSetting } from "@t3tools/contracts";
import { create } from "zustand";
import {
  commitBrowserViewportChange,
  type BrowserViewportTarget,
} from "~/browser/browserViewportActions";
import { readThreadPreviewState } from "~/previewStateStore";
import { sameViewport } from "./ModelLivePreview.logic";

/** Tabs Compare opened, by the saved version they show again. The version itself never changes. */
export const useOpenedLiveTabs = create<ReadonlyMap<string, string>>(() => new Map());

export function rememberLiveTab(versionId: string, tabId: string) {
  useOpenedLiveTabs.setState((tabs) => new Map(tabs).set(versionId, tabId), true);
}

interface ResizedTab {
  readonly target: BrowserViewportTarget;
  readonly own: PreviewViewportSetting;
  returning: boolean;
}

// A compared tab can also be the chat's Preview tab, so its own size comes back when Compare closes.
const resized = new Map<string, ResizedTab>();

export function resizeLiveTab(target: BrowserViewportTarget, setting: PreviewViewportSetting) {
  const session = readThreadPreviewState(target.threadRef).sessions[target.tabId];
  if (!session) return;
  const current = session.viewport ?? FILL_PREVIEW_VIEWPORT;
  if (sameViewport(current, setting)) return;
  const held = resized.get(target.runtimeTabId);
  if (held) held.returning = false;
  else resized.set(target.runtimeTabId, { target, own: current, returning: false });
  void commitBrowserViewportChange(target, setting).catch(() => undefined);
}

export function returnLiveTabSizes() {
  for (const [id, held] of resized) {
    const { threadRef, tabId } = held.target;
    if (!readThreadPreviewState(threadRef).sessions[tabId]) {
      resized.delete(id);
      continue;
    }
    held.returning = true;
    void commitBrowserViewportChange(held.target, held.own)
      .catch(() => undefined)
      .then(() => {
        if (held.returning) resized.delete(id);
      });
  }
}
