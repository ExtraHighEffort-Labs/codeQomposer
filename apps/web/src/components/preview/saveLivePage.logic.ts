import {
  INCOGNITO_BROWSER_PROFILE_ID,
  type PreviewRuntime,
  type PreviewVersionSaveInput,
} from "@t3tools/contracts";

import type { ThreadPreviewState } from "~/previewStateStore";
import { pageLoad } from "./FinishedPreview.logic";
import { finishedVersionTarget } from "./openFinishedSite";
import { previewPage } from "./previewSiteIdentity";

interface LivePage extends Pick<
  PreviewVersionSaveInput,
  "tabId" | "profileId" | "root" | "route" | "port"
> {
  readonly runtime: PreviewRuntime;
  readonly url: string;
}

/** The app page Preview has loaded and could save: the one in the tab `only`, or else its active tab first. */
export function livePage(state: ThreadPreviewState, only: string | null): LivePage | null {
  const tabs =
    only !== null
      ? [only]
      : Object.keys(state.sessions).toSorted(
          (left, right) => Number(right === state.activeTabId) - Number(left === state.activeTabId),
        );
  for (const tabId of tabs) {
    if (state.sessions[tabId]?.reveal === false) continue;
    const load = pageLoad(state, tabId, null);
    if (load.status !== "loaded" || load.profileId === INCOGNITO_BROWSER_PROFILE_ID) continue;
    const { url, runtime, profileId } = load;
    const page = previewPage(url);
    if (page === null || (page.kind === "file" && !page.root)) continue;
    const root = page.kind === "file" ? page.folder : "";
    const place = finishedVersionTarget(
      page.kind === "file" ? { kind: "file", path: page.path, url } : { kind: "server", url },
      root,
    );
    if (place) return { tabId, runtime, profileId, url, root, ...place };
  }
  return null;
}
