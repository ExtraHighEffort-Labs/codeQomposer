import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import {
  AuthPreviewOperateScope,
  type DesktopPreviewBridge,
  type DesktopPreviewOpenLinkEvent,
  type EnvironmentId,
  FILL_PREVIEW_VIEWPORT,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { type ComponentProps, useEffect, useEffectEvent, useRef, useState } from "react";

import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { isElectron } from "~/env";
import { useClientSettingsHydrated } from "~/hooks/useSettings";
import { useDesktopHostedPreviewSessions } from "~/components/preview/usePreviewSession";
import {
  readActivePreviewSessions,
  type DesktopPreviewOverlay,
  type ThreadPreviewState,
  useActivePreviewSessions,
} from "~/previewStateStore";
import { appAtomRegistry, subscribeAtomChanges } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { readPreviewTunnelUrl } from "~/state/previewTunnel";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";

import { readPreviewAnnotationTheme } from "./annotationTheme";
import { useBrowserDefaults } from "./browserDefaults";
import { useBrowserPointerStore } from "./browserPointerStore";
import {
  findActiveBrowserRecordingRuntimeTabId,
  readActiveBrowserRecordingTabIds,
} from "./browserRecording";
import { pruneBrowserSurfaces, useBrowserSurfaceStore } from "./browserSurfaceStore";
import { HostedBrowserWebview } from "./HostedBrowserWebview";
import { openUrlInPreview } from "./openFileInPreview";
import {
  evaluatePreviewGuestHostRetention,
  nextPreviewGuestSweepDelayMs,
  selectPreviewGuestReclaimCandidates,
  type PreviewGuestCandidateInput,
  type PreviewGuestHostSignals,
} from "./previewGuestLifecycle";
import {
  activePreviewGuestGuards,
  getLivePreviewGuest,
  prunePreviewGuestLifecycles,
  tryAutoReclaimPreviewGuest,
  usePreviewGuestLifecycleStore,
  wakePreviewGuest,
} from "./previewGuestLifecycleStore";
import { rendersServerTabNatively } from "./previewRuntime";
import { previewRuntimeTabId } from "./previewRuntimeTabId";

interface HostedBrowserSessionEntry {
  readonly threadRef: ScopedThreadRef;
  readonly snapshot: ThreadPreviewState["sessions"][string];
  readonly overlay: DesktopPreviewOverlay | null;
  readonly runtimeTabId: string;
  readonly pictureInPicture: boolean;
  readonly zoomFactor: number;
  readonly colorScheme: DesktopPreviewOverlay["colorScheme"];
  readonly audioMuted: boolean;
}

/** Every session this window renders as a hosted webview, in a fixed (non-display) order. */
function hostedBrowserSessions(
  previewByThreadKey: Record<string, ThreadPreviewState>,
  primaryEnvironmentId: EnvironmentId | null,
): ReadonlyArray<HostedBrowserSessionEntry> {
  const activeSessions = Object.entries(previewByThreadKey).flatMap(([threadKey, previewState]) => {
    const threadRef = parseScopedThreadKey(threadKey);
    return threadRef
      ? Object.values(previewState.sessions)
          .filter(
            (snapshot) =>
              snapshot.runtime !== "server" ||
              rendersServerTabNatively(threadRef.environmentId, primaryEnvironmentId, snapshot),
          )
          .map((snapshot) => {
            const overlay = previewState.desktopByTabId[snapshot.tabId] ?? null;
            return {
              threadRef,
              snapshot,
              overlay,
              runtimeTabId: previewRuntimeTabId(
                threadRef,
                previewState.serverEpoch,
                snapshot.tabId,
              ),
              pictureInPicture: overlay?.pictureInPicture ?? false,
              zoomFactor: overlay?.zoomFactor ?? snapshot.zoomFactor ?? 1,
              colorScheme: overlay?.colorScheme ?? snapshot.colorScheme ?? "system",
              audioMuted: overlay?.audioMuted ?? false,
            };
          })
      : [];
  });
  // Electron destroys a moved webview's guest, so the render order must not follow the server's
  // updatedAt order. Any fixed order works; this one is not a display order.
  return activeSessions.toSorted((left, right) =>
    left.runtimeTabId < right.runtimeTabId ? -1 : left.runtimeTabId > right.runtimeTabId ? 1 : 0,
  );
}

function readThreadAgentRunning(threadRef: ScopedThreadRef): boolean {
  try {
    const shell = appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(threadRef));
    return threadRuntimeIsActive(shell?.runtime);
  } catch {
    return false;
  }
}

function readHostedGuestSignals(session: HostedBrowserSessionEntry): PreviewGuestHostSignals {
  const { threadRef, snapshot, overlay, runtimeTabId, pictureInPicture } = session;
  const surfaceState = useBrowserSurfaceStore.getState();
  const presentation = surfaceState.byTabId[runtimeTabId];
  const visible = Boolean(presentation?.visible && presentation.rect !== null);
  const backgroundActivity = (surfaceState.activityByTabId[runtimeTabId] ?? 0) > 0;
  const lifecycleState = usePreviewGuestLifecycleStore.getState();
  const activeGuards = activePreviewGuestGuards(lifecycleState.guardsByTabId, runtimeTabId);
  const pointer = useBrowserPointerStore.getState().byTabId[runtimeTabId];
  const parsedPointerAt = pointer ? Date.parse(pointer.createdAt) : Number.NaN;
  const liveHandle = getLivePreviewGuest(runtimeTabId);
  const recordings = readActiveBrowserRecordingTabIds();
  const recording =
    recordings.has(runtimeTabId) ||
    findActiveBrowserRecordingRuntimeTabId(threadRef, snapshot.tabId) !== null;
  const serverDriven = snapshot.runtime === "server";
  const desktopNavStatus =
    !serverDriven && overlay?.navStatus._tag !== "Idle" ? overlay?.navStatus : undefined;
  return {
    runtimeTabId,
    permitted: readEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope),
    visible,
    viewing: activeGuards.has("viewing"),
    pictureInPicture,
    recording,
    backgroundActivity,
    activeGuards,
    automationOwner: snapshot.automationOwner,
    controller: overlay?.controller ?? "none",
    lastAgentPointerAt: Number.isFinite(parsedPointerAt) ? parsedPointerAt : null,
    serverDriven,
    threadAgentRunning: serverDriven ? readThreadAgentRunning(threadRef) : false,
    profileId: liveHandle?.getDefaults().profileId ?? snapshot.profileId,
    audible: overlay?.audible ?? false,
    devToolsOpen: liveHandle?.isDevToolsOpened() ?? false,
    loading: (overlay?.loading ?? false) || (liveHandle?.isLoading() ?? false),
    navStatus: desktopNavStatus ?? snapshot.navStatus,
    hasHistory:
      (overlay?.canGoBack ?? snapshot.canGoBack) ||
      (overlay?.canGoForward ?? snapshot.canGoForward),
  };
}

function collectHostedSweepCandidates(
  sessions: ReadonlyArray<HostedBrowserSessionEntry>,
  now: number,
): ReadonlyArray<PreviewGuestCandidateInput> {
  const lifecycleState = usePreviewGuestLifecycleStore.getState();
  const candidates: PreviewGuestCandidateInput[] = [];
  for (const session of sessions) {
    const record = lifecycleState.byTabId[session.runtimeTabId];
    if (!record) continue;
    const signals = readHostedGuestSignals(session);
    candidates.push({
      runtimeTabId: session.runtimeTabId,
      phase: record.phase,
      idleSince: record.idleSince,
      lastActiveAt: record.lastActiveAt,
      activeOnScreen: signals.visible || signals.viewing || signals.pictureInPicture,
      hostRetention: evaluatePreviewGuestHostRetention(signals, now),
      lastProbeHazard: record.lastProbeHazard,
      lastProbedAt: record.lastProbedAt,
    });
  }
  return candidates;
}

function startHostedIdleReclaimScheduler(
  readSessions: () => ReadonlyArray<HostedBrowserSessionEntry>,
): { readonly reschedule: () => void; readonly stop: () => void } {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sweeping = false;
  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const schedule = () => {
    if (disposed || sweeping) return;
    clearTimer();
    const now = Date.now();
    const delay = nextPreviewGuestSweepDelayMs(
      collectHostedSweepCandidates(readSessions(), now),
      now,
    );
    if (delay === null) return;
    timer = setTimeout(() => {
      timer = null;
      void runSweep();
    }, delay);
  };
  const runSweep = async () => {
    if (disposed || sweeping) return;
    sweeping = true;
    clearTimer();
    const now = Date.now();
    const sessions = readSessions();
    const decisions = selectPreviewGuestReclaimCandidates(
      collectHostedSweepCandidates(sessions, now),
      now,
    );
    const byId = new Map(sessions.map((session) => [session.runtimeTabId, session]));
    for (const decision of decisions) {
      if (disposed) break;
      const target = byId.get(decision.runtimeTabId);
      if (!target) continue;
      await tryAutoReclaimPreviewGuest({
        runtimeTabId: decision.runtimeTabId,
        reason: decision.reason,
        readSignals: () => {
          const latest = readSessions().find(
            (candidate) => candidate.runtimeTabId === decision.runtimeTabId,
          );
          return latest ? readHostedGuestSignals(latest) : null;
        },
      });
    }
    sweeping = false;
    schedule();
  };

  const unsubscribes = [
    usePreviewGuestLifecycleStore.subscribe(schedule),
    useBrowserSurfaceStore.subscribe(schedule),
  ];
  const seenThreads = new Set<string>();
  for (const session of readSessions()) {
    const key = scopedThreadKey(session.threadRef);
    if (seenThreads.has(key)) continue;
    seenThreads.add(key);
    try {
      unsubscribes.push(
        subscribeAtomChanges(
          environmentThreadShells.quietThreadShellAtom(session.threadRef),
          schedule,
        ),
      );
    } catch {}
  }
  schedule();
  return {
    reschedule: schedule,
    stop: () => {
      disposed = true;
      clearTimer();
      for (const unsubscribe of unsubscribes) unsubscribe();
    },
  };
}

function startAnnotationThemeSync(preview: DesktopPreviewBridge): () => void {
  let lastSerializedTheme = "";
  const syncTheme = () => {
    const theme = readPreviewAnnotationTheme();
    const serializedTheme = JSON.stringify(theme);
    if (serializedTheme === lastSerializedTheme) return;
    lastSerializedTheme = serializedTheme;
    void preview.setAnnotationTheme(theme).catch(() => {
      lastSerializedTheme = "";
    });
  };
  // App services start before the first paint, when the theme styles may not be applied yet.
  const frameId = window.requestAnimationFrame(syncTheme);
  const observer = new MutationObserver(syncTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style"],
  });
  const headObserver = new MutationObserver(syncTheme);
  headObserver.observe(document.head, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  return () => {
    window.cancelAnimationFrame(frameId);
    observer.disconnect();
    headObserver.disconnect();
  };
}

function openLinkInPreview({ tabId, url, background }: DesktopPreviewOpenLinkEvent): void {
  const source = hostedBrowserSessions(
    readActivePreviewSessions(),
    appAtomRegistry.get(primaryEnvironmentIdAtom),
  ).find((session) => session.runtimeTabId === tabId);
  if (!source) return;
  void openUrlInPreview({
    threadRef: source.threadRef,
    url,
    openPreview: (input) => runAtomCommand(appAtomRegistry, previewEnvironment.open, input),
    profileId: source.snapshot.profileId,
    background,
  });
}

/** App-lifetime listeners for the desktop preview bridge: annotation theme, agent pointer, links. */
export function startElectronBrowserHost(): () => void {
  const preview = window.desktopBridge?.preview;
  if (!preview) return () => {};
  const disposers = [
    startAnnotationThemeSync(preview),
    preview.onPointerEvent((event) => {
      useBrowserPointerStore.getState().apply(event);
    }),
    preview.onOpenLink(openLinkInPreview),
    preview.onTunnelAccessRequest(({ requestId, environmentId }) => {
      void readPreviewTunnelUrl(environmentId).then((url) =>
        preview.resolveTunnelAccess(requestId, url),
      );
    }),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

export function ElectronBrowserHost() {
  const previewByThreadKey = useActivePreviewSessions();
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  useDesktopHostedPreviewSessions(primaryEnvironmentId);
  const sessions = hostedBrowserSessions(previewByThreadKey, primaryEnvironmentId);
  const readCurrentSessions = useEffectEvent(() => sessions);
  const schedulerRef = useRef<ReturnType<typeof startHostedIdleReclaimScheduler> | null>(null);
  const activeSessionSignature = sessions.map((session) => session.runtimeTabId).join("\u0000");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes closed tabs and reschedules idle reclamation when hosted session metadata changes
  useEffect(() => {
    const activeIds = new Set(sessions.map((session) => session.runtimeTabId));
    prunePreviewGuestLifecycles(activeIds);
    pruneBrowserSurfaces(activeIds);
    useBrowserPointerStore.getState().prune(activeIds);
    schedulerRef.current?.reschedule();
  }, [sessions]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules bounded idle guest reclamation for hosted Electron webviews
  useEffect(() => {
    if (!isElectron || activeSessionSignature.length === 0) return;
    const scheduler = startHostedIdleReclaimScheduler(readCurrentSessions);
    schedulerRef.current = scheduler;
    return () => {
      if (schedulerRef.current === scheduler) schedulerRef.current = null;
      scheduler.stop();
    };
  }, [activeSessionSignature]);

  if (!isElectron) return null;
  return (
    <div className="contents" data-electron-browser-host>
      {sessions.map(
        ({
          threadRef,
          snapshot,
          runtimeTabId,
          pictureInPicture,
          zoomFactor,
          colorScheme,
          audioMuted,
        }) => {
          const url = snapshot.navStatus._tag === "Idle" ? null : snapshot.navStatus.url;
          return (
            <AuthorizedBrowserWebview
              key={runtimeTabId}
              threadRef={threadRef}
              tabId={snapshot.tabId}
              runtimeTabId={runtimeTabId}
              initialUrl={url}
              viewport={snapshot.viewport ?? FILL_PREVIEW_VIEWPORT}
              pictureInPicture={pictureInPicture}
              profileId={snapshot.profileId}
              zoomFactor={zoomFactor}
              colorScheme={colorScheme}
              audioMuted={audioMuted}
              automationOwner={snapshot.automationOwner}
              revealRequestId={snapshot.revealRequest?.id ?? null}
              navStatusTag={snapshot.navStatus._tag}
              serverDriven={snapshot.runtime === "server"}
              {...(snapshot.runtime === "server"
                ? {
                    serverRendering: {
                      colorScheme: snapshot.colorScheme ?? "system",
                      zoomFactor: snapshot.zoomFactor ?? 1,
                    },
                  }
                : {})}
            />
          );
        },
      )}
    </div>
  );
}

function AuthorizedBrowserWebview(
  props: ComponentProps<typeof HostedBrowserWebview> & {
    readonly automationOwner: string | undefined;
    readonly revealRequestId: string | null;
    readonly navStatusTag: ThreadPreviewState["sessions"][string]["navStatus"]["_tag"];
  },
) {
  const { automationOwner, revealRequestId, navStatusTag, ...webviewProps } = props;
  const canOperatePreview = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthPreviewOperateScope,
  );
  const profileId = useTabProfileId(props.profileId);
  const lifecycle = usePreviewGuestLifecycleStore(
    (state) => state.byTabId[props.runtimeTabId] ?? null,
  );
  const surfaceVisible = useBrowserSurfaceStore((state) => {
    const current = state.byTabId[props.runtimeTabId];
    return Boolean(current?.visible && current.rect !== null);
  });
  const backgroundActivity = useBrowserSurfaceStore(
    (state) => (state.activityByTabId[props.runtimeTabId] ?? 0) > 0,
  );
  const lastRevealIdRef = useRef<string | null>(revealRequestId);

  const isReclaimed = lifecycle?.phase === "reclaimed";
  const manualSleep = lifecycle?.reclaimed?.reason === "manual";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- automatically wakes a reclaimed guest when opened, navigated, revealed, captured or claimed by an agent
  useEffect(() => {
    const hadNewReveal = revealRequestId !== null && revealRequestId !== lastRevealIdRef.current;
    lastRevealIdRef.current = revealRequestId;
    if (!canOperatePreview || !isReclaimed) return;
    const shouldWake =
      automationOwner !== undefined ||
      navStatusTag === "Loading" ||
      hadNewReveal ||
      props.pictureInPicture ||
      backgroundActivity ||
      (surfaceVisible && !manualSleep);
    if (shouldWake) wakePreviewGuest(props.runtimeTabId);
  }, [
    automationOwner,
    backgroundActivity,
    canOperatePreview,
    isReclaimed,
    manualSleep,
    navStatusTag,
    props.pictureInPicture,
    props.runtimeTabId,
    revealRequestId,
    surfaceVisible,
  ]);

  if (!canOperatePreview || isReclaimed) return null;
  const restored = lifecycle?.reclaimed;
  return (
    <HostedBrowserWebview
      key={lifecycle?.mountGeneration ?? 0}
      {...webviewProps}
      initialUrl={lifecycle?.pendingWakeUrl ?? restored?.url ?? props.initialUrl}
      profileId={profileId}
      {...(restored
        ? {
            initialTabDefaults: {
              zoomFactor: restored.zoomFactor,
              colorScheme: restored.colorScheme,
              audioMuted: restored.audioMuted,
            },
          }
        : {})}
    />
  );
}

// Latch after hydration: Electron fixes the partition when the guest attaches.
function useTabProfileId(profileId: string | undefined): string | undefined {
  const hydrated = useClientSettingsHydrated();
  const defaultProfileId = useBrowserDefaults().profileId;
  const [fallback, setFallback] = useState<string | undefined>(undefined);
  if (profileId === undefined && hydrated && fallback === undefined) {
    setFallback(defaultProfileId);
  }
  return profileId ?? fallback;
}
