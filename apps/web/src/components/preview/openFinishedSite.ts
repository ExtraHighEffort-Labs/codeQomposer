import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";
import type {
  BrowserPreviewPosition,
  PreviewSessionSnapshot,
  PreviewVersion,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { readThreadPreviewState, setActivePreviewTab } from "~/previewStateStore";
import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { resolveBrowserDefaults, type BrowserDefaults } from "~/browser/browserDefaults";
import { previewRuntimeFor } from "~/browser/previewRuntime";
import { resolveDiscoveredServerUrl } from "~/browser/browserTargetResolver";
import type { OpenPreviewMutation } from "~/browser/openFileInPreview";
import { recordVisitForThread } from "~/browserHistoryStore";
import { openPreviewSession } from "./openPreviewSession";
import { userControlsPreview } from "./previewControl";
import {
  fileRoute,
  findPreviewTab,
  previewPage,
  previewRoute,
  previewRouteAt,
  showInPreviewTab,
} from "./previewSiteIdentity";

type FinishedSiteTarget =
  | { kind: "file"; path: string; url: string }
  | { kind: "server"; url: string };

/** Shows finished work in the panel: a closed panel opens at `position`, an open one keeps its size. */
export function showFinishedPreview(
  ref: ScopedThreadRef,
  position: BrowserPreviewPosition,
  open: () => void,
) {
  const host = rightPanelHostRef(ref);
  const isOpen = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, host).isOpen;
  const wasOpen = isOpen();
  open();
  if (!wasOpen && isOpen()) {
    useRightPanelStore.getState().setMaximized(host, position === "expanded");
  }
}

/**
 * The route and port a version records for what `target` shows. Pass the URL the tab loaded,
 * so a reused tab records its own page. Null when that is not a page of the site at `root`.
 */
export function finishedVersionTarget(
  target: FinishedSiteTarget,
  root: string,
): { route: string; port: number | null } | null {
  const page = previewPage(target.url);
  if (target.kind === "server") {
    if (page?.kind !== "web" || !page.loopback) return null;
    const route = previewRoute(page, root);
    return route === null ? null : { route, port: page.port };
  }
  const route = page?.kind === "file" ? previewRoute(page, root) : fileRoute(target.path, root);
  return route === null ? null : { route, port: null };
}

interface FinishedSiteInput {
  ref: ScopedThreadRef;
  target: FinishedSiteTarget;
  position: BrowserPreviewPosition;
  openPreview: OpenPreviewMutation;
  reloadServerTab: (tab: PreviewSessionSnapshot) => Promise<boolean>;
  active: () => boolean;
  separate?: boolean;
  site?: {
    root: string;
    versions: readonly PreviewVersion[];
    revision?: { projectId: string; cwd: string; branch: string | null; runId: string };
  };
}

function resolveSite({ ref, target, site }: FinishedSiteInput, defaults: BrowserDefaults) {
  const runtime = previewRuntimeFor(ref.environmentId) ?? "desktop";
  const url =
    target.kind === "file" || runtime === "server"
      ? target.url
      : resolveDiscoveredServerUrl(ref.environmentId, target.url);
  const root = site?.root.replaceAll("\\", "/").replace(/^\/+|\/+$/gu, "") ?? "";
  const page = previewPage(url);
  const exactRoute = page?.kind === "web" && page.page !== "/";
  const previous =
    site?.versions.find(
      (version) =>
        version.threadId === ref.threadId &&
        (!exactRoute || version.route === page.pathname) &&
        version.root === root &&
        version.runtime === runtime &&
        (version.port === null) === (target.kind === "file"),
    ) ?? null;
  const profileId =
    defaults.profiles.find(
      (profile) =>
        profile.id === (previous?.profileId ?? defaults.profileId) && profile.kind !== "incognito",
    )?.id ?? defaults.profileId;
  const identity =
    page?.kind === "file"
      ? [new URL(url).origin, page.root, page.path]
      : page?.kind === "web" && target.kind === "server"
        ? [page.host, page.port]
        : [url];
  const key = JSON.stringify([
    ref.environmentId,
    ref.threadId,
    runtime,
    profileId,
    root,
    site?.revision,
    site?.revision && page?.kind === "web" ? page.page : null,
    target.kind,
    identity,
  ]);
  return { key, defaults, runtime, url, root, previous, profileId, exactRoute };
}

const opening = new Map<string, ReturnType<typeof showSite>>();

/** Join an automatic open before the server has published its tab to the session list. */
export async function openFinishedSite(input: FinishedSiteInput) {
  const defaults = await resolveBrowserDefaults().catch(() => null);
  if (!defaults || !input.active()) return null;
  const site = resolveSite(input, defaults);
  if (input.separate) return showSite(input, site);
  const { key } = site;
  const pending = opening.get(key);
  if (pending) return pending;
  const result = showSite(input, site);
  opening.set(key, result);
  try {
    return await result;
  } finally {
    opening.delete(key);
  }
}

async function showSite(input: FinishedSiteInput, site: ReturnType<typeof resolveSite>) {
  const { ref, target } = input;
  const { defaults, runtime, url, root, previous, profileId } = site;
  const pageOf = (address: string) =>
    (target.kind === "server" && previous && !site.exactRoute
      ? previewRouteAt(address, root, previous.route)
      : null) ?? address;
  const state = readThreadPreviewState(ref);
  if (!input.separate && userControlsPreview(ref)) return { controlled: true } as const;
  const existing = input.separate
    ? null
    : findPreviewTab({
        state,
        url,
        runtime,
        profileId,
        match: target.kind === "file" ? "revision" : site.exactRoute ? "page" : "site",
        reportControlled: true,
        previous,
      });
  if (existing && !("tab" in existing)) return existing;
  if (existing) {
    const { tabId } = existing.tab;
    if (userControlsPreview(ref, tabId)) return { controlled: true } as const;
    setActivePreviewTab(ref, tabId);
    showFinishedPreview(ref, input.position, () =>
      useRightPanelStore.getState().openBrowser(ref, tabId),
    );
    if (!input.active()) return null;
    if (userControlsPreview(ref, tabId)) return { controlled: true } as const;
    let requestedReload = false;
    const shown = await showInPreviewTab({
      threadRef: ref,
      state,
      tab: existing.tab,
      url: existing.url,
      reloadServerTab: (tab) => {
        requestedReload = true;
        return input.reloadServerTab(tab);
      },
    });
    if (shown) return tabId;
    // Only a streamed page that needs a different URL requires a replacement tab.
    if (
      requestedReload ||
      existing.tab.runtime !== "server" ||
      state.desktopByTabId[tabId] ||
      !input.active()
    )
      return null;
  }
  const opened = await openPreviewSession({
    threadRef: ref,
    url: existing?.url ?? pageOf(url),
    openPreview: input.openPreview,
    defaults,
    profileId,
  });
  if (opened._tag === "Failure") return null;
  if (target.kind === "server" && opened.value.profileId !== INCOGNITO_BROWSER_PROFILE_ID)
    recordVisitForThread(ref, pageOf(target.url));
  if (input.active() && (input.separate || !userControlsPreview(ref))) {
    showFinishedPreview(ref, input.position, () =>
      useRightPanelStore.getState().openBrowser(ref, opened.value.tabId),
    );
  }
  return opened.value.tabId;
}
