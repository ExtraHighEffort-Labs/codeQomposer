import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { use, useState, type ReactNode } from "react";
import { useThreadPreviewState } from "~/previewStateStore";
import { type RightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { UnifiedPanelContext } from "../UnifiedPanelContext";
import { Button } from "../ui/button";
import { PreviewVersionBadge, PreviewVersionViewer } from "./PreviewVersionViewer";
import { DockedVersionHistory, PreviewVersionsContext } from "./PreviewVersions";
import { usePreviewVersionProgress } from "./previewVersionState";
import { designName } from "./designName";
import { versionTabMatches } from "./previewVersionIndex";
import { FeedbackPicture, usePreviewFeedback } from "./FeedbackWorkspace";
import { savedFeedbackSource } from "./VersionFeedback";

export function LiveVersionBadge({ tabId }: { tabId: string | null }) {
  const scope = use(PreviewVersionsContext);
  const live = tabId && scope?.liveTabs.get(tabId);
  if (!live || !scope) return null;
  const expanded = scope.history?.siteKey === live.siteKey;
  return (
    <PreviewVersionBadge
      version={live}
      expanded={expanded}
      onClick={() => scope.showHistory(expanded ? null : live)}
    />
  );
}

export function PreviewVersionSurface({
  threadRef,
  visible,
  surface,
  children,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  visible: boolean;
  surface: Extract<RightPanelSurface, { kind: "snapshot" | "preview" }>;
  children?: (covered: boolean) => ReactNode;
  onClose: () => void;
}) {
  const gt = useGT();
  const scope = use(PreviewVersionsContext);
  const unified = use(UnifiedPanelContext);
  const preview = useThreadPreviewState(threadRef);
  const progress = usePreviewVersionProgress(threadRef);
  const [unfrozen, setUnfrozen] = useState<string | null>(null);
  const selection = "snapshot" in surface ? surface.snapshot : undefined;
  const tabId = surface.kind === "preview" ? surface.resourceId : null;
  const previous = progress?.previous;
  const preserve =
    tabId &&
    previous &&
    progress.runId !== unfrozen &&
    (progress.tabId ?? previous.tabId) === tabId &&
    !scope?.byRun.has(progress.runId) &&
    versionTabMatches({ ...previous, tabId }, preview, scope?.assetOrigin ?? null, true) &&
    !preview.sessions[tabId]?.automationOwner &&
    (preview.desktopByTabId[tabId]?.controller ?? "none") === "none";
  const feedback = usePreviewFeedback();
  const pinning =
    visible && feedback?.beside && feedback.state.draft && feedback.state.mode !== "resume";
  const covered = Boolean(pinning || selection || preserve);
  const version = selection ? scope?.byId.get(selection.versionId) : preserve ? previous : null;
  const versions = version && scope?.sites.get(version.siteKey);
  const latest = versions?.[0];
  const live = latest && scope?.liveTabs.get(latest.tabId)?.id === latest.id ? latest : null;
  const mode = selection ? "view" : (progress?.status ?? "view");
  const close = () => {
    if (selection && tabId) useRightPanelStore.getState().openBrowser(threadRef, tabId);
    else if (!selection && progress) setUnfrozen(progress.runId);
    else onClose();
  };
  const missing = !version || !scope;
  const { design, compareDesign } = scope ?? {};
  const historyOpen = visible && !pinning && scope?.history?.surfaceId === surface.id;
  return (
    <div data-version-surface="">
      <div data-version-layout="">
        {historyOpen && scope && (
          <div data-version-shelf="">
            <DockedVersionHistory scope={scope} />
          </div>
        )}
        <div data-version-page="">
          {children && (
            <div data-version-live="" inert={covered}>
              {children(covered || Boolean(scope?.comparing))}
            </div>
          )}
          {pinning ? (
            <div data-version-cover="" data-keybinding-capture="">
              <FeedbackPicture />
            </div>
          ) : covered ? (
            <div
              data-version-cover=""
              onKeyDown={(event) => {
                if (
                  event.key === "Escape" &&
                  !event.defaultPrevented &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                }
              }}
            >
              {missing ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                  <p role="status">
                    {scope?.loading
                      ? gt`Loading preview…`
                      : (scope?.error ?? gt`This saved preview is unavailable.`)}
                  </p>
                  {scope && !scope.loading ? (
                    <Button variant="outline" onClick={scope.refresh}>
                      {gt`Try again`}
                    </Button>
                  ) : null}
                  <Button variant="ghost" onClick={close}>
                    {gt`Close`}
                  </Button>
                </div>
              ) : (
                <PreviewVersionViewer
                  key={version.id}
                  threadRef={threadRef}
                  version={version}
                  mode={mode}
                  historyOpen={historyOpen}
                  onHistory={() => scope.showHistory(historyOpen ? null : version)}
                  onPin={
                    feedback?.submit && feedback.state.ready
                      ? (src) => {
                          if (feedback.state.draft) feedback.resume();
                          else feedback.start(savedFeedbackSource(threadRef, version, src));
                        }
                      : undefined
                  }
                  resume={!!feedback?.state.draft}
                  onCompare={
                    versions && versions.length > 1
                      ? () => scope.showVersion(version, "compare")
                      : undefined
                  }
                  designCompare={
                    design && compareDesign && mode === "view"
                      ? {
                          name: designName(gt, design),
                          open: () => compareDesign(design.snapshotId, version),
                        }
                      : undefined
                  }
                  hasLive={Boolean(live && tabId)}
                  // Without a page behind it, closing it closes the tab, which the shared bar offers.
                  onClose={unified && selection && !tabId ? undefined : close}
                  onOpenSeparately={
                    surface.kind === "snapshot" && surface.id !== "snapshot:history"
                      ? undefined
                      : () => scope.showVersion(version, "separate")
                  }
                />
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
