import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type {
  DeviceServiceState,
  DeviceSession,
  DeviceSummary,
  EnvironmentId,
  PreviewSessionSnapshot,
  ScopedThreadRef,
  ServerConfig,
  ThreadId,
} from "@t3tools/contracts";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";
import { AsyncResult, type Atom, type AtomRegistry } from "effect/reactivity";

import { getClientSettings } from "../../hooks/useSettings";
import {
  browserMiniPlayerSource,
  type PreviewMiniPlayerSource,
  previewMiniPlayerSourceKey,
  previewMiniPlayerSourceThreadRef,
  usePreviewMiniPlayerStore,
} from "../../previewMiniPlayerStore";
import {
  previewNavStatus,
  previewStateAtom,
  previewThreadRefsAtom,
  setActivePreviewTab,
  type ThreadPreviewState,
} from "../../previewStateStore";
import {
  rightPanelHostRef,
  type RightPanelSurface,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "../../rightPanelStore";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { deviceEnvironment } from "../../state/device";
import { readEnvironmentSupportsServerBrowser } from "../../state/entities";
import { environmentSummaries } from "../../state/presentation";
import { userControlsPreview } from "./previewControl";
import { environmentServerConfigsAtom } from "../../state/server";

/**
 * Shows browsers an agent or another client revealed for a thread: floating
 * over chat unless the open panel already has the tab, or focusing an existing
 * panel tab when the reveal is forced.
 */
export function revealServerTabs(
  threadRef: ScopedThreadRef,
  sessions: ReadonlyArray<PreviewSessionSnapshot>,
  options: { readonly autoShowFloatingPreview: boolean },
): void {
  if (!readEnvironmentSupportsServerBrowser(threadRef.environmentId)) return;
  const hostRef = rightPanelHostRef(threadRef);
  if (userControlsPreview(threadRef) || (hostRef !== threadRef && userControlsPreview(hostRef)))
    return;
  for (const session of sessions) {
    if (session.threadId !== threadRef.threadId || session.reveal === false) continue;
    const force = session.revealRequest?.force === true;
    if (!options.autoShowFloatingPreview && !force) continue;
    if (hostRef !== threadRef) {
      // The host's panel cannot hold another thread's browser, so the tab floats over its chat.
      usePreviewMiniPlayerStore
        .getState()
        .open(hostRef, browserMiniPlayerSource(session.tabId, threadRef.threadId));
      continue;
    }
    const panel = useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];
    const surface = panel?.surfaces.find(
      (surface) => surface.kind === "preview" && surface.resourceId === session.tabId,
    );
    if (surface && force) {
      useRightPanelStore.getState().revealSurface(threadRef, surface.id);
      setActivePreviewTab(threadRef, session.tabId);
      dockFloatingPreviewInPanel(threadRef);
    } else if (!surface || !panel?.isOpen) {
      usePreviewMiniPlayerStore.getState().open(threadRef, browserMiniPlayerSource(session.tabId));
    }
  }
}

const isHiddenFromPanel = (session: PreviewSessionSnapshot, closingTabIds: ReadonlySet<string>) =>
  (session.runtime === "server" && session.reveal === false) || closingTabIds.has(session.tabId);

/** The tab the browser shortcut opens: never one an agent keeps in the background or one closing. */
export function panelBrowserTabId(
  state: ThreadPreviewState,
  panelTabId: string | null,
): string | null {
  const shown = (session: PreviewSessionSnapshot | undefined) =>
    session && !isHiddenFromPanel(session, state.closingTabIds) ? session : undefined;
  return (
    shown(state.activeTabId ? state.sessions[state.activeTabId] : undefined)?.tabId ??
    shown(panelTabId ? state.sessions[panelTabId] : undefined)?.tabId ??
    Object.values(state.sessions).findLast((session) => shown(session))?.tabId ??
    null
  );
}

/**
 * Keeps a thread's browser panel tabs and floating browser in step with its
 * preview sessions. Server-hosted sessions are only complete once the first
 * list has loaded; before that, a missing session is not a closed one.
 */
export function followPreviewSessions(
  threadRef: ScopedThreadRef,
  state: ThreadPreviewState,
  previous?: ThreadPreviewState,
): void {
  if (readEnvironmentSupportsServerBrowser(threadRef.environmentId) && !state.listLoaded) return;
  const sessions = Object.values(state.sessions);
  // A closed popup returns to the tab that opened it, while that tab is still open.
  const openerTabIds = new Map<string, string>();
  for (const closed of Object.values(previous?.sessions ?? {})) {
    if (closed.openerTabId && !state.sessions[closed.tabId] && state.sessions[closed.openerTabId])
      openerTabIds.set(closed.tabId, closed.openerTabId);
  }
  const panelSurface = selectActiveRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  );
  const panelTabId = panelSurface?.kind === "preview" ? panelSurface.resourceId : null;
  useRightPanelStore.getState().reconcileBrowserSurfaces(
    threadRef,
    sessions.map((session) => session.tabId),
    new Set(
      sessions
        .filter((session) => isHiddenFromPanel(session, state.closingTabIds))
        .map((session) => session.tabId),
    ),
    openerTabIds,
    new Set(
      sessions
        .filter((session) => session.profileId === INCOGNITO_BROWSER_PROFILE_ID)
        .map((session) => session.tabId),
    ),
  );
  if (panelTabId && !state.sessions[panelTabId]) {
    // The preview store picks its own fallback tab, which can differ from the panel's.
    const next = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      threadRef,
    );
    if (next?.kind === "preview" && next.resourceId)
      setActivePreviewTab(threadRef, next.resourceId);
  }
  const hostRef = rightPanelHostRef(threadRef);
  for (const floatRef of hostRef === threadRef ? [threadRef] : [threadRef, hostRef]) {
    const miniPlayer = usePreviewMiniPlayerStore.getState();
    const source = miniPlayer.byThreadKey[scopedThreadKey(floatRef)]?.source;
    if (source?.kind !== "browser") continue;
    if (previewMiniPlayerSourceThreadRef(floatRef, source).threadId !== threadRef.threadId)
      continue;
    if (state.sessions[source.tabId]) continue;
    const openerTabId = openerTabIds.get(source.tabId);
    if (openerTabId)
      miniPlayer.open(floatRef, browserMiniPlayerSource(openerTabId, source.threadId));
    else miniPlayer.close(floatRef);
  }
  dockFloatingPreviewInPanel(threadRef);
}

/**
 * Server tabs that are new, or carry a new reveal request, since `previous`.
 * Nothing is fresh until the first list has loaded: that list is the baseline,
 * so a reload never reopens previews the user dismissed. A tab this client was
 * closing comes back without a reveal if the close fails.
 */
function freshlyRevealedServerTabs(
  previous: ThreadPreviewState,
  next: ThreadPreviewState,
): ReadonlyArray<PreviewSessionSnapshot> {
  if (!previous.listLoaded || previous.sessions === next.sessions) return [];
  return Object.values(next.sessions).filter((session) => {
    if (session.runtime !== "server" || session.reveal !== true) return false;
    if (previous.suppressedTabIds.has(session.tabId)) return false;
    const before = previous.sessions[session.tabId];
    const requested = session.revealRequest;
    return requested ? before?.revealRequest?.id !== requested.id : before === undefined;
  });
}

function followThread(threadKey: string, threadRef: ScopedThreadRef): () => void {
  const atom = previewStateAtom(threadKey);
  let previous = appAtomRegistry.get(atom);
  return appAtomRegistry.subscribe(atom, (next) => {
    const before = previous;
    previous = next;
    // Reveals run first so a revealed tab floats before it gains a panel tab.
    const revealed = freshlyRevealedServerTabs(before, next);
    if (revealed.length > 0) {
      revealServerTabs(threadRef, revealed, {
        autoShowFloatingPreview: getClientSettings().browserAutoShowFloatingPreview,
      });
    }
    if (
      before.sessions !== next.sessions ||
      before.listLoaded !== next.listLoaded ||
      before.closingTabIds !== next.closingTabIds
    ) {
      followPreviewSessions(threadRef, next, before);
    }
  });
}

// `openedAt` tells a session apart from one that ended and reopened on the same device while
// this client was disconnected.
const sessionKey = (session: DeviceSession) =>
  JSON.stringify([session.threadId, session.hostId, session.deviceId, session.openedAt]);

/**
 * Per environment: the device sessions seen in the last snapshot. The first
 * snapshot is a baseline, so persisted tabs restore themselves and existing
 * sessions never resurrect tabs the user closed. Baselines outlive a
 * disconnect, so a device an agent opened during the gap still shows.
 */
const deviceSessionBaselines = new Map<
  EnvironmentId,
  { readonly seen: Set<string>; readonly awaitingSnapshot: Set<string> }
>();

// The subscription can beat the open response. A boot can also replace a catalog id
// with a new device id, so wait for the exact session before deciding who opened it.
const panelOpens = new Set<{
  readonly threadRef: ScopedThreadRef;
  readonly device: DeviceSummary;
  readonly result: Promise<string | null>;
}>();

export function beginDevicePanelOpen(threadRef: ScopedThreadRef, device: DeviceSummary) {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const pending = { threadRef, device, result: promise };
  panelOpens.add(pending);
  return (session: DeviceSession | null) => {
    panelOpens.delete(pending);
    const key = session && sessionKey(session);
    const baseline = deviceSessionBaselines.get(threadRef.environmentId);
    if (baseline && key && !baseline.seen.has(key)) baseline.awaitingSnapshot.add(key);
    resolve(key);
  };
}

function hasLiveSession(
  state: DeviceServiceState,
  threadId: ThreadId,
  target: { readonly hostId: string; readonly deviceId: string },
): boolean {
  return state.sessions.some(
    (session) =>
      session.threadId === threadId &&
      session.hostId === target.hostId &&
      session.deviceId === target.deviceId,
  );
}

/**
 * A device the agent opens floats over its thread's chat, or becomes a panel tab
 * when floating previews are off; sheet layouts get neither. A session without a
 * device summary yet stays out of the baseline so a later snapshot opens it.
 * Floating devices whose session ended close here.
 */
export function applyDeviceSnapshot(
  environmentId: EnvironmentId,
  state: DeviceServiceState,
  options: { readonly sheetLayout: boolean; readonly autoShowFloatingPreview: boolean },
): void {
  const deviceFor = (session: DeviceServiceState["sessions"][number]) =>
    state.devices.find((entry) => entry.hostId === session.hostId && entry.id === session.deviceId);

  const previous = deviceSessionBaselines.get(environmentId);
  // Record the baseline before closing ended floats: closing the last floating device
  // synchronously stops watching and deletes this baseline via `usePreviewMiniPlayerStore`.
  const awaitingSnapshot = previous?.awaitingSnapshot ?? new Set<string>();
  const seen = new Set<string>();
  deviceSessionBaselines.set(environmentId, { seen, awaitingSnapshot });

  const miniPlayer = usePreviewMiniPlayerStore.getState();
  for (const [threadKey, entry] of Object.entries(miniPlayer.byThreadKey)) {
    if (entry.source.kind !== "device") continue;
    const ref = parseScopedThreadKey(threadKey);
    if (ref?.environmentId === environmentId && !hasLiveSession(state, ref.threadId, entry.source))
      miniPlayer.close(ref);
  }

  for (const session of state.sessions) {
    const key = sessionKey(session);
    if (awaitingSnapshot.delete(key) || previous?.seen.has(key)) {
      seen.add(key);
      continue;
    }
    const device = deviceFor(session);
    if (!device) continue;
    seen.add(key);
    if (!previous || options.sheetLayout) continue;
    const threadRef = scopeThreadRef(environmentId, session.threadId);
    const target = {
      hostId: session.hostId,
      deviceId: session.deviceId,
      platform: device.platform,
      name: device.name,
    };
    const pending = [...panelOpens].filter(
      (entry) =>
        entry.threadRef.environmentId === environmentId &&
        entry.threadRef.threadId === session.threadId &&
        entry.device.hostId === session.hostId &&
        entry.device.platform === session.platform &&
        (!entry.device.booted || entry.device.id === session.deviceId),
    );
    const reveal = () => {
      if (options.autoShowFloatingPreview) {
        usePreviewMiniPlayerStore.getState().open(threadRef, { kind: "device", ...target });
        return;
      }
      const panels = useRightPanelStore.getState();
      const existing = panels.byThreadKey[scopedThreadKey(threadRef)]?.surfaces.some(
        (surface) =>
          surface.kind === "device" &&
          surface.target?.hostId === session.hostId &&
          surface.target.deviceId === session.deviceId,
      );
      if (!existing) panels.openDevice(threadRef, target, true);
    };
    if (pending.length === 0) {
      reveal();
    } else {
      const revision = useRightPanelStore.getState().getUserActionRevision(threadRef);
      void Promise.all(pending.map((entry) => entry.result)).then((keys) => {
        if (keys.includes(key) || !deviceSessionBaselines.get(environmentId)?.seen.has(key)) return;
        if (useRightPanelStore.getState().getUserActionRevision(threadRef) === revision) reveal();
      });
    }
  }
}

/**
 * Floats a device panel tab over chat. A tab whose device session already
 * ended has nothing to stream, so it only closes the panel. Before the first
 * device snapshot the tab floats, and that snapshot closes it if needed.
 */
function floatDeviceSurface(
  threadRef: ScopedThreadRef,
  source: Extract<PreviewMiniPlayerSource, { kind: "device" }>,
  state: DeviceServiceState | null,
): void {
  if (state !== null && !hasLiveSession(state, threadRef.threadId, source)) return;
  usePreviewMiniPlayerStore.getState().open(threadRef, source);
}

/** Floats a browser panel tab over chat, unless it never navigated or is closing. */
function floatBrowserSurface(
  threadRef: ScopedThreadRef,
  tabId: string,
  state: ThreadPreviewState,
): void {
  const session = state.sessions[tabId];
  if (!session || state.suppressedTabIds.has(tabId)) return;
  if (previewNavStatus(session, state.desktopByTabId[tabId] ?? null)._tag === "Idle") return;
  usePreviewMiniPlayerStore.getState().open(threadRef, browserMiniPlayerSource(tabId));
}

/** The floating source a panel tab would become: its browser or device, if it has one. */
export function panelSurfaceMiniPlayerSource(
  surface: RightPanelSurface | null,
): PreviewMiniPlayerSource | null {
  if (surface?.kind === "preview" && surface.resourceId) {
    return browserMiniPlayerSource(surface.resourceId);
  }
  if (surface?.kind === "device" && surface.target) return { kind: "device", ...surface.target };
  return null;
}

/** Ends the float of a browser or device once the open panel shows it again. */
export function dockFloatingPreviewInPanel(threadRef: ScopedThreadRef): void {
  const miniPlayer = usePreviewMiniPlayerStore.getState();
  const floating = miniPlayer.byThreadKey[scopedThreadKey(threadRef)]?.source;
  if (!floating) return;
  const docked = panelSurfaceMiniPlayerSource(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef),
  );
  if (docked && previewMiniPlayerSourceKey(docked) === previewMiniPlayerSourceKey(floating)) {
    miniPlayer.close(threadRef);
  }
}

/** Floats a panel's browser or device as the panel closes, when Auto-show floating preview is on. */
export function floatPanelSurfaceOnClose(
  threadRef: ScopedThreadRef,
  source: PreviewMiniPlayerSource,
  options: {
    readonly autoShowFloatingPreview: boolean;
    readonly previewState: ThreadPreviewState;
    readonly deviceState: DeviceServiceState | null;
  },
): void {
  if (!options.autoShowFloatingPreview) return;
  if (source.kind === "browser") {
    floatBrowserSurface(threadRef, source.tabId, options.previewState);
  } else {
    floatDeviceSurface(threadRef, source, options.deviceState);
  }
}

export function resetDeviceSessionBaselinesForTests(): void {
  deviceSessionBaselines.clear();
  panelOpens.clear();
}

export function shouldWatchEnvironmentDevices(
  config: ServerConfig | undefined,
  hasFloatingDevice: boolean,
): boolean {
  return (
    hasFloatingDevice ||
    (config?.settings.enableDeviceSupport === true &&
      config.settings.enableAgentDeviceAccess === true)
  );
}

function watchEnvironmentDevices(environmentId: EnvironmentId): () => void {
  return appAtomRegistry.subscribe(
    deviceEnvironment.state({ environmentId, input: {} }),
    (result) => {
      const state = AsyncResult.getOrElse(result, () => null);
      if (state === null) return;
      applyDeviceSnapshot(environmentId, state, {
        sheetLayout:
          window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY).matches ||
          document.querySelector("[data-use-tool-sheet]") !== null,
        autoShowFloatingPreview: getClientSettings().browserAutoShowFloatingPreview,
      });
    },
    { immediate: true },
  );
}

export function startEnvironmentDeviceWatches(deps: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>;
  readonly watchEnvironment: (environmentId: EnvironmentId) => () => void;
}): () => void {
  const watchedEnvironments = new Map<EnvironmentId, () => void>();
  let syncing = false;
  let needsResync = false;
  let disposed = false;

  const syncWatchedEnvironments = () => {
    if (disposed) return;
    if (syncing) {
      needsResync = true;
      return;
    }
    syncing = true;
    try {
      do {
        if (disposed) return;
        needsResync = false;
        const connectedIds = deps.registry.get(deps.connectedEnvironmentIdsAtom);
        const serverConfigs = deps.registry.get(deps.serverConfigsAtom);
        const floatingEnvironments = new Set<EnvironmentId>();
        for (const [threadKey, entry] of Object.entries(
          usePreviewMiniPlayerStore.getState().byThreadKey,
        )) {
          if (entry.source.kind !== "device") continue;
          const ref = parseScopedThreadKey(threadKey);
          if (ref !== null) floatingEnvironments.add(ref.environmentId);
        }
        const desired = new Set<EnvironmentId>();
        for (const environmentId of connectedIds) {
          if (
            shouldWatchEnvironmentDevices(
              serverConfigs.get(environmentId),
              floatingEnvironments.has(environmentId),
            )
          ) {
            desired.add(environmentId);
          }
        }
        for (const [environmentId, stop] of watchedEnvironments) {
          if (desired.has(environmentId)) continue;
          watchedEnvironments.delete(environmentId);
          stop();
          if (disposed) return;
          if (needsResync) break;
        }
        if (needsResync) continue;
        // Keep baselines across transient disconnects while watching stays demanded,
        // but clear them whenever demand ends so a later restart does not diff stale sessions.
        for (const environmentId of deviceSessionBaselines.keys()) {
          if (
            !shouldWatchEnvironmentDevices(
              serverConfigs.get(environmentId),
              floatingEnvironments.has(environmentId),
            )
          ) {
            deviceSessionBaselines.delete(environmentId);
          }
        }
        for (const environmentId of desired) {
          if (watchedEnvironments.has(environmentId)) continue;
          const stop = deps.watchEnvironment(environmentId);
          if (disposed) {
            stop();
            return;
          }
          watchedEnvironments.set(environmentId, stop);
          if (needsResync) break;
        }
      } while (needsResync);
    } finally {
      syncing = false;
      needsResync = false;
    }
  };
  const stopEnvironments = deps.registry.subscribe(
    deps.connectedEnvironmentIdsAtom,
    syncWatchedEnvironments,
  );
  const stopConfigs = deps.registry.subscribe(deps.serverConfigsAtom, syncWatchedEnvironments);
  const stopMiniPlayers = usePreviewMiniPlayerStore.subscribe(syncWatchedEnvironments);
  syncWatchedEnvironments();
  return () => {
    disposed = true;
    stopEnvironments();
    stopConfigs();
    stopMiniPlayers();
    for (const stop of watchedEnvironments.values()) stop();
    watchedEnvironments.clear();
  };
}

/**
 * Follows every thread's browser previews and connected environments whose
 * agent device access is enabled (or that currently float a device): an agent
 * in a background thread can open either.
 */
export function startAgentOpenedPreviews(): () => void {
  const followed = new Map<string, () => void>();
  const followNewThreads = (refs: ReadonlyMap<string, ScopedThreadRef>) => {
    for (const [threadKey, stop] of followed) {
      if (refs.has(threadKey)) continue;
      stop();
      followed.delete(threadKey);
    }
    for (const [threadKey, threadRef] of refs) {
      if (!followed.has(threadKey)) followed.set(threadKey, followThread(threadKey, threadRef));
    }
  };
  const stopIndex = appAtomRegistry.subscribe(previewThreadRefsAtom, followNewThreads, {
    immediate: true,
  });
  const stopDeviceWatches = startEnvironmentDeviceWatches({
    registry: appAtomRegistry,
    connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
    serverConfigsAtom: environmentServerConfigsAtom,
    watchEnvironment: watchEnvironmentDevices,
  });
  return () => {
    stopIndex();
    stopDeviceWatches();
    for (const stop of followed.values()) stop();
  };
}
