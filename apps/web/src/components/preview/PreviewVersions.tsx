import { useRouter } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import type {
  ThreadStructure,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { PreviewVersion, ScopedThreadRef, RunId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import {
  createContext,
  lazy,
  Suspense,
  use,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import { selectMainConversation } from "~/lib/assistantCitationNavigation";
import { setActivePreviewTab, useThreadPreviewState } from "~/previewStateStore";
import { selectThreadPreviewMiniPlayer, usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import {
  selectActiveRightPanelSurface,
  selectSelectedRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { useQuietThreadProjection, useQuietThreadShell } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { usePreparedConnection } from "~/state/session";
import { toastManager } from "../ui/toast";
import type { CompareFeedback } from "./compareTypes";
import {
  FeedbackProvider,
  FeedbackOverlay,
  feedbackCoversChat,
  usePreviewFeedback,
} from "./FeedbackWorkspace";
import { VersionFeedback, FeedbackTurns, useFeedbackTurn } from "./VersionFeedback";
import type { FeedbackSubmit } from "./feedbackSession";
import { PreviewVersionCard, PreviewVersionStatus } from "./PreviewVersionCard";
import { PreviewVersionHistory, PreviewVersionsButton } from "./PreviewVersionHistory";
import { historyPrompt } from "./PreviewVersionHistory.logic";
import { DesignCompareSetup } from "./DesignCompareSetup";
import { versionsWithDesign } from "./designReference.logic";
import { backToDesign } from "./openDesign";
import { indexPreviewVersions } from "./previewVersionIndex";
import { versionPage } from "./PreviewVersionViewer.logic";
import { useDesignFeedbackMode } from "./useDesignFeedbackMode";
import { useDesignReference } from "./useDesignReference";
import { usePreviewVersionProgress } from "./previewVersionState";
import { usePreviewVersions } from "./usePreviewVersions";
import "./PreviewVersions.css";
import {
  type ComparedPage,
  PreviewVersionsContext,
  type TimelineJump,
  type Versions,
} from "./PreviewVersionsContext";
export { PreviewVersionsContext } from "./PreviewVersionsContext";

const PreviewCompare = lazy(() => import("./PreviewCompare"));

export const HistoryPlayerContext = createContext<{
  host: HTMLDivElement;
  closeHistory: () => void;
} | null>(null);
export const PreviewTimelineContext = createContext<Pick<
  Versions,
  "byRun" | "threadRef" | "jump" | "setJump"
> | null>(null);

export function PreviewVersionsProvider({
  threadRef,
  panelSheet,
  canOperate,
  projectName,
  threadTitle,
  agentLabel,
  onFeedback,
  onSubmitFeedback,
  children,
}: {
  threadRef: ScopedThreadRef | null;
  panelSheet: boolean;
  canOperate: boolean;
  projectName: string;
  threadTitle: string;
  agentLabel: string | null;
  onFeedback: ((feedback: CompareFeedback, sendNow: boolean) => Promise<boolean>) | null;
  onSubmitFeedback: FeedbackSubmit | null;
  children: ReactNode;
}) {
  const key = threadRef && scopedThreadKey(threadRef);
  const { versions, loading, error, refresh } = usePreviewVersions(threadRef);
  const preview = useThreadPreviewState(versions.length && canOperate ? threadRef : null);
  const active = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, threadRef),
  );
  const surface = useRightPanelStore((state) =>
    selectSelectedRightPanelSurface(state.byThreadKey, threadRef),
  );
  const connection = usePreparedConnection(threadRef?.environmentId ?? null);
  const origin =
    connection._tag === "Some" ? (URL.parse(connection.value.httpBaseUrl)?.origin ?? null) : null;
  const index = indexPreviewVersions(versions, preview, origin);
  const [designCompare, setDesignCompare] = useState<{
    readonly snapshotId: string;
    readonly page: ComparedPage | null;
  } | null>(null);
  const design = useDesignReference(threadRef, designCompare?.snapshotId ?? null);
  const switchToCode = useDesignFeedbackMode(threadRef);
  const [owner, setOwner] = useState(key);
  const [history, setHistory] = useState<{ siteKey: string; docked: boolean } | null>(null);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [compareFrom, setCompareFrom] = useState<string | null>(null);
  const [jump, setTimelineJump] = useState<TimelineJump | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const designOpener = useRef<HTMLElement | null>(null);
  if (key !== owner) {
    setOwner(key);
    setHistory(null);
    setCompareId(null);
    setCompareFrom(null);
    setDesignCompare(null);
    setTimelineJump(null);
  }
  if (!threadRef) return <PreviewVersionsContext value={null}>{children}</PreviewVersionsContext>;

  const setJump = (target: TimelineJump | null) => {
    if (target) useRightPanelStore.getState().selectMainChat(threadRef);
    setTimelineJump(target);
  };

  const selection = surface && "snapshot" in surface ? surface.snapshot : undefined;
  const selected =
    (selection
      ? index.byId.get(selection.versionId)
      : surface?.kind === "preview" && surface.resourceId
        ? index.liveTabs.get(surface.resourceId)
        : null) ?? null;

  const docked = history?.docked && active && selected?.siteKey === history.siteKey;
  if (history?.docked && !docked) setHistory(null);

  const showHistory = (version: PreviewVersion | null) => {
    if (version) {
      if (!history && document.activeElement instanceof HTMLElement)
        returnFocus.current = document.activeElement;
      const panels = useRightPanelStore.getState();
      const mini = selectThreadPreviewMiniPlayer(
        usePreviewMiniPlayerStore.getState().byThreadKey,
        threadRef,
      );
      const matches = selected?.siteKey === version.siteKey && (active !== null || !mini);
      if (matches) {
        if (!active) panels.show(threadRef);
      } else {
        if (panelSheet) panels.close(threadRef);
        panels.setMaximized(threadRef, false);
      }
      refresh();
      setHistory({ siteKey: version.siteKey, docked: matches });
    } else {
      setHistory(null);
      const target = returnFocus.current;
      returnFocus.current = null;
      if (target)
        requestAnimationFrame(() => target.isConnected && target.focus({ preventScroll: true }));
    }
  };

  const showVersion: Versions["showVersion"] = (version, action) => {
    if (action === "compare") {
      setCompareFrom(null);
      setCompareId(version.id);
      refresh();
      return;
    }
    const panels = useRightPanelStore.getState();
    const latest = index.sites.get(version.siteKey)?.[0];
    const tab = latest && index.liveTabs.get(latest.tabId)?.id === latest.id ? latest.tabId : null;
    const snapshot = {
      versionId: version.id,
      version: version.version,
    };
    if (action === "separate" || !tab) {
      panels.openSnapshot(threadRef, snapshot, action === "separate");
    } else {
      setActivePreviewTab(threadRef, tab);
      panels.openBrowser(
        threadRef,
        tab,
        action === "live" || latest?.id === version.id ? undefined : snapshot,
      );
    }
    if (history?.siteKey === version.siteKey && !history.docked) {
      setHistory({ ...history, docked: true });
    }
    if (!docked) panels.setMaximized(threadRef, false);
  };

  const requested = compareId ? index.byId.get(compareId) : undefined;
  const page = designCompare?.page ?? versions[0];
  // A page that isn't saved yet has nothing to compare, whatever else is.
  const shown = designCompare ? (page?.id === undefined ? undefined : page) : requested;
  const saved = shown && (index.sites.get(shown.siteKey) ?? []);
  // A version saved a moment ago can be missing from the list for now.
  const app = shown && saved?.every(({ id }) => id !== shown.id) ? [shown, ...saved] : saved;
  const site = app && versionsWithDesign(app, design.pictures);
  const newest = app?.[0];
  const compare = designCompare ? design.pictures && newest : requested;
  const live = newest && index.liveTabs.get(newest.tabId)?.id === newest.id ? newest : null;
  const comparing = Boolean(compare && site && site.length > 1);
  const closeDesignCompare = () => {
    setDesignCompare(null);
    const target = designOpener.current;
    designOpener.current = null;
    requestAnimationFrame(() => target?.isConnected && target.focus({ preventScroll: true }));
  };
  const backToChat = () => {
    setCompareId(null);
    setDesignCompare(null);
    if (history) showHistory(null);
    const panels = useRightPanelStore.getState();
    panels.setMaximized(threadRef, false);
    if (panelSheet) panels.close(threadRef);
  };
  // Once a design is built, notes on the running app change the project, which a Design turn can't.
  const switchForNotes = () => (design.reference === null ? null : switchToCode());
  const submitFeedback: FeedbackSubmit | null =
    onSubmitFeedback &&
    (async (feedback, send) => {
      const refusal = feedback.annotation.design ? null : await switchForNotes();
      if (refusal !== null) throw new Error(refusal);
      return onSubmitFeedback(feedback, send);
    });
  return (
    <PreviewVersionsContext
      value={{
        ...index,
        threadRef,
        assetOrigin: origin,
        selected: active || !history ? selected : null,
        history: history && {
          siteKey: history.siteKey,
          surfaceId: docked && active ? active.id : null,
          backToChat,
        },
        comparing,
        jump,
        setJump,
        showHistory,
        showVersion,
        comparePair: (before, after) => {
          if (before.siteKey !== after.siteKey || before.id === after.id) return;
          setCompareFrom(before.id);
          setCompareId(after.id);
          refresh();
        },
        design: design.reference,
        compareDesign: (snapshotId, from) => {
          designOpener.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
          setCompareId(null);
          setDesignCompare({ snapshotId, page: from ?? null });
          refresh();
        },
        loading,
        error,
        refresh,
      }}
    >
      <FeedbackProvider
        threadRef={threadRef}
        panelSheet={panelSheet}
        openSurface={
          active?.kind === "preview" || active?.kind === "snapshot"
            ? "preview"
            : active?.kind === "design"
              ? "design"
              : null
        }
        agentLabel={agentLabel}
        onSubmit={submitFeedback}
        onOpen={() => {
          if (history) setHistory(null);
          if (compareId) setCompareId(null);
          if (designCompare) setDesignCompare(null);
        }}
      >
        <PreviewTimelineContext
          value={versions.length || jump ? { byRun: index.byRun, threadRef, jump, setJump } : null}
        >
          {children}
        </PreviewTimelineContext>
        {comparing && compare && site ? (
          <Suspense fallback={null}>
            <PreviewCompare
              key={designCompare?.snapshotId ?? compare.id}
              threadRef={threadRef}
              versions={site}
              requested={compare}
              beforeId={designCompare ? (design.pictures?.id ?? null) : compareFrom}
              liveId={live?.id ?? null}
              projectName={projectName}
              threadTitle={threadTitle}
              agentLabel={agentLabel}
              returnsToLive={live !== null && !designCompare}
              onBackToDesign={() => {
                setCompareId(null);
                setDesignCompare(null);
                if (history) showHistory(null);
                backToDesign(threadRef);
              }}
              onBackToChat={backToChat}
              onClose={() => {
                if (designCompare) {
                  closeDesignCompare();
                  return;
                }
                setCompareId(null);
                if (live) {
                  if (history) showHistory(null);
                  showVersion(live, "live");
                }
              }}
              onJump={(entry) => {
                backToChat();
                // A design has no card of its own here, so its turn is found by its run.
                setJump(
                  entry.source
                    ? { id: entry.id, runId: entry.runId, assistantMessageId: null }
                    : entry,
                );
              }}
              onFeedback={
                onFeedback &&
                (async (feedback, sendNow, againstDesign) => {
                  const refusal = await (againstDesign ? switchToCode() : switchForNotes());
                  if (refusal !== null) {
                    toastManager.add({ type: "error", title: refusal });
                    return false;
                  }
                  if (!(await onFeedback(feedback, sendNow))) return false;
                  setCompareId(null);
                  setDesignCompare(null);
                  if (history) showHistory(null);
                  return true;
                })
              }
            />
          </Suspense>
        ) : designCompare ? (
          <DesignCompareSetup
            threadRef={threadRef}
            design={design.wanted}
            needs={
              design.loading || loading
                ? "loading"
                : design.wanted !== null && design.pictures !== null
                  ? "app"
                  : "design"
            }
            tabId={designCompare.page?.tabId ?? null}
            other={
              versions[0]
                ? {
                    path: versionPage(versions[0]).path,
                    compare: () => setDesignCompare({ ...designCompare, page: null }),
                  }
                : null
            }
            error={design.error ?? (loading ? null : error)}
            onRetry={() => {
              design.refresh();
              refresh();
            }}
            onSaved={(version) =>
              setDesignCompare((current) => current && { ...current, page: version })
            }
            onClose={closeDesignCompare}
          />
        ) : null}
      </FeedbackProvider>
    </PreviewVersionsContext>
  );
}

export function VersionHistoryButton() {
  const scope = use(PreviewVersionsContext);
  const first = scope?.selected ?? scope?.byId.values().next().value;
  if (!scope || !first) return null;
  const expanded = scope.history?.siteKey === first.siteKey;
  return (
    <PreviewVersionsButton
      count={scope.sites.get(first.siteKey)?.length ?? 0}
      expanded={expanded}
      onClick={() => scope.showHistory(expanded ? null : first)}
    />
  );
}

export function VersionConversation({
  children,
  projection,
  machine,
  inlineSide,
  ...column
}: ComponentPropsWithoutRef<"div"> & {
  projection: ThreadStructure | null;
  machine: string | null;
  inlineSide?: { parentRef: ScopedThreadRef; id: string; content: ReactNode } | null;
}) {
  const scope = use(PreviewVersionsContext);
  const gt = useGT();
  const feedback = usePreviewFeedback();
  const router = useRouter();
  const mainSelected = useRightPanelStore(
    (state) =>
      selectThreadRightPanelState(state.byThreadKey, inlineSide?.parentRef).mainChatSelected,
  );
  const sideThreadId = useRightPanelStore((state) => {
    const surface = selectThreadRightPanelState(
      state.byThreadKey,
      inlineSide?.parentRef,
    ).surfaces.find((entry) => entry.id === inlineSide?.id);
    return surface?.kind === "thread" ? surface.threadId : null;
  });
  const sideThread = useQuietThreadShell(
    inlineSide && sideThreadId
      ? scopeThreadRef(inlineSide.parentRef.environmentId, sideThreadId)
      : null,
  );
  const sideKind = sideThreadKindOf(sideThread);
  const sideActive = !!inlineSide && !mainSelected;
  const [historyHost, setHistoryHost] = useState<HTMLDivElement | null>(null);
  const versions =
    scope?.history && !scope.history.surfaceId && scope.sites.get(scope.history.siteKey);
  const latest = versions ? versions[0] : null;
  return (
    <div {...column}>
      {inlineSide && !latest && !feedbackCoversChat(feedback) && (
        <div role="group" aria-label={gt`Switch conversations`} data-side-switch="">
          <button
            type="button"
            aria-pressed={!sideActive}
            onClick={() => void selectMainConversation(router, inlineSide.parentRef)}
          >
            {gt`Main chat`}
          </button>
          <button
            type="button"
            aria-pressed={sideActive}
            onClick={() =>
              useRightPanelStore.getState().activateSurface(inlineSide.parentRef, inlineSide.id)
            }
          >
            {sideKind === null || sideKind === "side-chat" ? gt`Side question` : gt`Subagent`}
          </button>
        </div>
      )}
      {inlineSide && (
        <div
          data-inline-side=""
          hidden={!sideActive || !!latest || feedbackCoversChat(feedback)}
          className="min-h-0 flex-1"
        >
          {inlineSide.content}
        </div>
      )}
      <div
        data-conversation-content=""
        className={sideActive ? "hidden" : "contents"}
        inert={sideActive || Boolean(latest) || feedbackCoversChat(feedback)}
      >
        <HistoryPlayerContext
          value={
            historyHost && scope && latest
              ? { host: historyHost, closeHistory: () => scope.showHistory(null) }
              : null
          }
        >
          <FeedbackTurns projection={projection}>{children}</FeedbackTurns>
        </HistoryPlayerContext>
      </div>
      <FeedbackOverlay />
      {scope && versions && latest ? (
        <div data-version-history-host="" ref={setHistoryHost}>
          <SiteHistory
            scope={scope}
            versions={versions}
            projection={projection}
            machine={machine}
          />
        </div>
      ) : null}
    </div>
  );
}

export function DockedVersionHistory({ scope }: { scope: Versions }) {
  const projection = useQuietThreadProjection(scope.threadRef);
  const machine = useEnvironment(scope.threadRef.environmentId);
  const versions = scope.history && scope.sites.get(scope.history.siteKey);
  return versions ? (
    <SiteHistory
      scope={scope}
      versions={versions}
      projection={projection?.projection ?? null}
      machine={machine?.label ?? null}
    />
  ) : null;
}

function SiteHistory({
  scope,
  versions,
  projection,
  machine,
}: {
  scope: Versions;
  versions: readonly PreviewVersion[];
  projection: ThreadStructure | null;
  machine: string | null;
}) {
  const gt = useGT();
  const latest = versions[0];
  const history = scope.history;
  if (!latest || !history) return null;
  const live = scope.liveTabs.get(latest.tabId)?.id === latest.id ? latest : null;
  const selected = scope.selected?.siteKey === latest.siteKey ? scope.selected : null;
  const requests = new Map<RunId, Extract<ThreadStructureTurnItem, { type: "user_message" }>>();
  for (const { item } of projection?.visibleTurnItems ?? []) {
    if (
      item.type === "user_message" &&
      item.threadId === latest.threadId &&
      item.runId &&
      !requests.has(item.runId)
    ) {
      requests.set(item.runId, item);
    }
  }
  return (
    <PreviewVersionHistory
      key={latest.siteKey}
      threadRef={scope.threadRef}
      versions={versions}
      selectedId={selected?.id ?? null}
      liveId={live?.id ?? null}
      machineLabel={machine ?? gt`Unknown machine`}
      promptFor={(version) => {
        const user = requests.get(version.runId);
        return user?.text.trim()
          ? {
              text: historyPrompt(user.text, (id) => {
                const record = user.context?.records.find((entry) => entry.contextId === id);
                return record && !("payload" in record) && record.kind === "preview-annotation"
                  ? record.comment
                  : undefined;
              }),
              at: user.startedAt ? DateTime.formatIso(user.startedAt) : null,
            }
          : null;
      }}
      onClose={() => scope.showHistory(null)}
      onBackToChat={history.backToChat}
      onJump={(version) => {
        history.backToChat();
        scope.setJump(version);
      }}
      onView={(version) => scope.showVersion(version)}
      onCompare={() => scope.showVersion(selected ?? latest, "compare")}
      onOpenSeparately={(version) => scope.showVersion(version, "separate")}
      onBackToLive={() => live && scope.showVersion(live, "live")}
    />
  );
}

export function TurnPreviewVersion({ version }: { version: PreviewVersion }) {
  const scope = use(PreviewVersionsContext);
  const entries = useFeedbackTurn(version.runId);
  if (!scope) return null;
  const before = (id: string | null) => {
    const previous = id ? scope.byId.get(id) : null;
    return previous?.siteKey === version.siteKey && previous.id !== version.id ? previous : null;
  };
  return (
    <>
      {entries?.map((entry) => (
        <VersionFeedback
          key={entry.receipt.id}
          entry={entry}
          threadRef={scope.threadRef}
          version={version}
          before={before(entry.receipt.versionId)}
          show={scope.showVersion}
          compare={scope.comparePair}
        />
      ))}
      <PreviewVersionCard
        threadRef={scope.threadRef}
        version={version}
        previous={scope.previous.get(version.id) ?? null}
        live={scope.liveTabs.get(version.tabId)?.id === version.id}
        latest={scope.sites.get(version.siteKey)?.[0]?.id === version.id}
        onView={() => scope.showVersion(version)}
        onCompare={
          entries?.some(({ receipt }) => before(receipt.versionId))
            ? null
            : () => scope.showVersion(version, "compare")
        }
        onHistory={() => scope.showHistory(version)}
        onOpenSeparately={() => scope.showVersion(version, "separate")}
      />
    </>
  );
}

export function VersionProgress() {
  const scope = use(PreviewVersionsContext);
  const progress = usePreviewVersionProgress(scope?.threadRef ?? null);
  return scope && progress ? (
    <PreviewVersionStatus threadRef={scope.threadRef} progress={progress} />
  ) : null;
}
