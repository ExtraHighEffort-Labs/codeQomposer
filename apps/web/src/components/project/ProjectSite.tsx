import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { DEFAULT_BROWSER_PROFILE_ID, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowRightIcon, GlobeIcon, PanelsTopLeftIcon } from "lucide-react";
import { useState } from "react";
import { setActivePreviewTab, useActivePreviewSessions } from "../../previewStateStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { previewPage, previewRoute } from "../preview/previewSiteIdentity";
import { usePreviewSession } from "../preview/usePreviewSession";
import { usePreviewVersions, usePreviewVersionImage } from "../preview/usePreviewVersions";
import { activeProjectSite } from "./ProjectOverviewPage.logic";

type Site = NonNullable<ReturnType<typeof activeProjectSite>>;

function SavedPage({ site }: { site: Site }) {
  const gt = useGT();
  const { versions } = usePreviewVersions(site.ref);
  const page = previewPage(site.nav.url);
  const version =
    page &&
    versions.find(
      (saved) =>
        saved.tabId === site.tab.tabId &&
        saved.runtime === (site.tab.runtime ?? "desktop") &&
        (saved.profileId ?? DEFAULT_BROWSER_PROFILE_ID) ===
          (site.tab.profileId ?? DEFAULT_BROWSER_PROFILE_ID) &&
        (page.kind === "web" ? page.loopback && saved.port === page.port : saved.port === null) &&
        previewRoute(page, saved.root) === saved.route,
    );
  const { src } = usePreviewVersionImage(site.ref, version?.id ?? null);
  const [broken, setBroken] = useState<string | null>(null);
  if (!src || !version || broken === src) return null;
  return (
    <figure>
      <img src={src} alt="" decoding="async" onError={() => setBroken(src)} />
      <figcaption>{gt`Saved version ${{ number: version.version }}`}</figcaption>
    </figure>
  );
}

export function ProjectSite({
  threads,
  latestRef,
  onOpen,
  onNew,
}: {
  threads: readonly EnvironmentThreadShell[];
  latestRef: ScopedThreadRef;
  onOpen: (ref: ScopedThreadRef) => unknown;
  onNew: () => void;
}) {
  const gt = useGT();
  const sessions = useActivePreviewSessions();
  const site = activeProjectSite(threads, sessions);
  usePreviewSession(site?.ref ?? latestRef);
  const existing = sessions[scopedThreadKey(latestRef)];
  const showConversation = !site && !!existing?.activeTabId;
  const open = () => {
    if (showConversation) {
      void onOpen(latestRef);
      return;
    }
    if (!site) return onNew();
    setActivePreviewTab(site.ref, site.tab.tabId);
    useRightPanelStore.getState().openBrowser(site.ref, site.tab.tabId);
    void onOpen(site.ref);
  };
  return (
    <section data-project-site="">
      <header>
        <h2>{gt`Preview`}</h2>
        {site && (
          <span data-site-state={site.nav._tag}>
            {site.nav._tag === "Success"
              ? gt`Open`
              : site.nav._tag === "Loading"
                ? gt`Loading`
                : gt`Load failed`}
          </span>
        )}
      </header>
      {site ? (
        <div data-site-window="">
          <button type="button" onClick={open}>
            <GlobeIcon aria-hidden />
            <span>{site.host}</span>
          </button>
          {site.nav._tag === "Success" && <SavedPage site={site} />}
          <p dir="auto">{site.thread.title}</p>
        </div>
      ) : (
        <p>{gt`No active preview`}</p>
      )}
      <button type="button" data-project-preview="" onClick={open}>
        <PanelsTopLeftIcon aria-hidden />
        {site ? gt`Open in workspace` : showConversation ? gt`Open conversation` : gt`Open preview`}
        <ArrowRightIcon aria-hidden />
      </button>
    </section>
  );
}
