import type { DesktopPreviewColorScheme } from "@t3tools/contracts";
import { create } from "zustand";

import { useBrowserPointerStore } from "./browserPointerStore";
import { disposeBrowserSurface } from "./browserSurfaceStore";
import { reclaimDesktopTab } from "./desktopTabLifetime";
import {
  assessManualPreviewSleep,
  evaluatePreviewGuestHostRetention,
  type PreviewGuestGuardReason,
  type PreviewGuestHostSignals,
  type PreviewGuestReclaimReason,
  type PreviewGuestRetentionReason,
  type ReclaimedPreviewGuestSnapshot,
} from "./previewGuestLifecycle";
import {
  evaluatePreviewGuestProbe,
  type PreviewGuestProbeHazard,
  type PreviewGuestProbeResult,
} from "./previewGuestProbe";

export type PreviewGuestLifecyclePhase = "live" | "reclaiming" | "reclaimed" | "waking";

export interface PreviewGuestScrollTarget {
  readonly expectedUrl: string;
  readonly x: number;
  readonly y: number;
}

export interface PreviewGuestLifecycleRecord {
  readonly phase: PreviewGuestLifecyclePhase;
  readonly mountGeneration: number;
  readonly generation: number;
  readonly idleSince: number | null;
  readonly lastActiveAt: number;
  readonly reclaimed: ReclaimedPreviewGuestSnapshot | null;
  readonly pendingWakeUrl: string | null;
  readonly pendingRestoreScroll: PreviewGuestScrollTarget | null;
  readonly retentionReason: PreviewGuestRetentionReason | null;
  readonly lastProbeHazard: PreviewGuestProbeHazard | null;
  readonly lastProbedAt: number | null;
}

export interface LivePreviewGuestHandle {
  readonly probe: () => Promise<PreviewGuestProbeResult | null>;
  readonly isDevToolsOpened: () => boolean;
  readonly isLoading: () => boolean;
  readonly getUrl: () => string | null;
  readonly getTitle: () => string;
  readonly getDefaults: () => {
    readonly zoomFactor: number;
    readonly colorScheme: DesktopPreviewColorScheme;
    readonly audioMuted: boolean;
    readonly profileId: string | undefined;
  };
}

interface PreviewGuestLifecycleStoreState {
  readonly byTabId: Readonly<Record<string, PreviewGuestLifecycleRecord>>;
  readonly guardsByTabId: Readonly<
    Record<string, Readonly<Partial<Record<PreviewGuestGuardReason, number>>>>
  >;
}

const liveGuests = new Map<string, LivePreviewGuestHandle>();
const emptyGuardSet: ReadonlySet<PreviewGuestGuardReason> = new Set();

const createInitialRecord = (now: number, active: boolean): PreviewGuestLifecycleRecord => ({
  phase: "live",
  mountGeneration: 0,
  generation: 0,
  idleSince: active ? null : now,
  lastActiveAt: now,
  reclaimed: null,
  pendingWakeUrl: null,
  pendingRestoreScroll: null,
  retentionReason: null,
  lastProbeHazard: null,
  lastProbedAt: null,
});

export const usePreviewGuestLifecycleStore = create<PreviewGuestLifecycleStoreState>()(() => ({
  byTabId: {},
  guardsByTabId: {},
}));

export function registerLivePreviewGuest(
  runtimeTabId: string,
  handle: LivePreviewGuestHandle,
): () => void {
  liveGuests.set(runtimeTabId, handle);
  return () => {
    if (liveGuests.get(runtimeTabId) === handle) liveGuests.delete(runtimeTabId);
  };
}

export function getLivePreviewGuest(runtimeTabId: string): LivePreviewGuestHandle | null {
  return liveGuests.get(runtimeTabId) ?? null;
}

export function activePreviewGuestGuards(
  guardsByTabId: PreviewGuestLifecycleStoreState["guardsByTabId"],
  runtimeTabId: string,
): ReadonlySet<PreviewGuestGuardReason> {
  const counts = guardsByTabId[runtimeTabId];
  if (!counts) return emptyGuardSet;
  const active = new Set<PreviewGuestGuardReason>();
  for (const [reason, count] of Object.entries(counts) as Array<
    [PreviewGuestGuardReason, number | undefined]
  >) {
    if ((count ?? 0) > 0) active.add(reason);
  }
  return active;
}

export function acquirePreviewGuestGuard(
  runtimeTabId: string,
  reason: PreviewGuestGuardReason,
): () => void {
  let released = false;
  usePreviewGuestLifecycleStore.setState((state) => {
    const existing = state.guardsByTabId[runtimeTabId] ?? {};
    const record = state.byTabId[runtimeTabId];
    return {
      guardsByTabId: {
        ...state.guardsByTabId,
        [runtimeTabId]: {
          ...existing,
          [reason]: (existing[reason] ?? 0) + 1,
        },
      },
      ...(record
        ? {
            byTabId: {
              ...state.byTabId,
              [runtimeTabId]: {
                ...record,
                generation: record.generation + 1,
              },
            },
          }
        : {}),
    };
  });
  return () => {
    if (released) return;
    released = true;
    usePreviewGuestLifecycleStore.setState((state) => {
      const existing = state.guardsByTabId[runtimeTabId];
      const count = existing?.[reason] ?? 0;
      if (!existing || count <= 0) return state;
      const nextTabGuards = { ...existing };
      if (count <= 1) delete nextTabGuards[reason];
      else nextTabGuards[reason] = count - 1;
      const nextGuardsByTabId = { ...state.guardsByTabId };
      if (Object.keys(nextTabGuards).length === 0) delete nextGuardsByTabId[runtimeTabId];
      else nextGuardsByTabId[runtimeTabId] = nextTabGuards;
      return { guardsByTabId: nextGuardsByTabId };
    });
  };
}

export function markPreviewGuestActivity(
  runtimeTabId: string,
  active: boolean,
  now = Date.now(),
): void {
  usePreviewGuestLifecycleStore.setState((state) => {
    const current = state.byTabId[runtimeTabId];
    if (!current) {
      return {
        byTabId: {
          ...state.byTabId,
          [runtimeTabId]: createInitialRecord(now, active),
        },
      };
    }
    if (active) {
      if (current.idleSince === null && current.lastProbeHazard === null) return state;
      return {
        byTabId: {
          ...state.byTabId,
          [runtimeTabId]: {
            ...current,
            generation: current.generation + 1,
            idleSince: null,
            lastActiveAt: now,
            retentionReason: "visible",
            lastProbeHazard: null,
            lastProbedAt: null,
          },
        },
      };
    }
    if (current.idleSince !== null) return state;
    return {
      byTabId: {
        ...state.byTabId,
        [runtimeTabId]: {
          ...current,
          idleSince: now,
          lastActiveAt: now,
          retentionReason: current.retentionReason === "visible" ? null : current.retentionReason,
        },
      },
    };
  });
}

export function wakePreviewGuest(
  runtimeTabId: string,
  options?: { readonly targetUrl?: string; readonly now?: number },
): void {
  const now = options?.now ?? Date.now();
  const targetUrl = options?.targetUrl;
  usePreviewGuestLifecycleStore.setState((state) => {
    const current = state.byTabId[runtimeTabId];
    if (!current || (current.phase === "live" && targetUrl === undefined)) return state;
    const saved = current.reclaimed;
    const keepScroll =
      saved !== null &&
      (targetUrl === undefined || targetUrl === saved.url) &&
      (saved.scrollX !== 0 || saved.scrollY !== 0);
    const shouldRemount = current.phase === "reclaiming";
    return {
      byTabId: {
        ...state.byTabId,
        [runtimeTabId]: {
          ...current,
          phase: "waking",
          generation: current.generation + 1,
          mountGeneration: shouldRemount ? current.mountGeneration + 1 : current.mountGeneration,
          idleSince: null,
          lastActiveAt: now,
          pendingWakeUrl: targetUrl ?? saved?.url ?? current.pendingWakeUrl,
          pendingRestoreScroll: keepScroll
            ? { expectedUrl: saved.url, x: saved.scrollX, y: saved.scrollY }
            : null,
          retentionReason: null,
          lastProbeHazard: null,
          lastProbedAt: null,
        },
      },
    };
  });
}

export function completePreviewGuestWake(runtimeTabId: string, now = Date.now()): void {
  usePreviewGuestLifecycleStore.setState((state) => {
    const current = state.byTabId[runtimeTabId];
    if (!current || current.phase !== "waking") return state;
    return {
      byTabId: {
        ...state.byTabId,
        [runtimeTabId]: {
          ...current,
          phase: "live",
          reclaimed: null,
          pendingWakeUrl: null,
          lastActiveAt: now,
        },
      },
    };
  });
}

export function consumePendingRestoreScroll(runtimeTabId: string): PreviewGuestScrollTarget | null {
  const current = usePreviewGuestLifecycleStore.getState().byTabId[runtimeTabId];
  const scroll = current?.pendingRestoreScroll ?? null;
  if (!scroll) return null;
  usePreviewGuestLifecycleStore.setState((state) => {
    const latest = state.byTabId[runtimeTabId];
    if (!latest || latest.pendingRestoreScroll !== scroll) return state;
    return {
      byTabId: {
        ...state.byTabId,
        [runtimeTabId]: { ...latest, pendingRestoreScroll: null },
      },
    };
  });
  return scroll;
}

export function clearPreviewGuestLifecycle(runtimeTabId: string): void {
  liveGuests.delete(runtimeTabId);
  usePreviewGuestLifecycleStore.setState((state) => {
    const hasRecord = runtimeTabId in state.byTabId;
    const hasGuards = runtimeTabId in state.guardsByTabId;
    if (!hasRecord && !hasGuards) return state;
    const byTabId = { ...state.byTabId };
    const guardsByTabId = { ...state.guardsByTabId };
    delete byTabId[runtimeTabId];
    delete guardsByTabId[runtimeTabId];
    return { byTabId, guardsByTabId };
  });
  disposeBrowserSurface(runtimeTabId);
  useBrowserPointerStore.getState().clear(runtimeTabId);
}

export function prunePreviewGuestLifecycles(activeRuntimeTabIds: ReadonlySet<string>): void {
  const state = usePreviewGuestLifecycleStore.getState();
  const removedIds: string[] = [];
  for (const tabId of Object.keys(state.byTabId)) {
    if (!activeRuntimeTabIds.has(tabId)) removedIds.push(tabId);
  }
  for (const tabId of Object.keys(state.guardsByTabId)) {
    if (!activeRuntimeTabIds.has(tabId) && !removedIds.includes(tabId)) removedIds.push(tabId);
  }
  for (const tabId of liveGuests.keys()) {
    if (!activeRuntimeTabIds.has(tabId)) liveGuests.delete(tabId);
  }
  if (removedIds.length === 0) return;
  usePreviewGuestLifecycleStore.setState((current) => {
    const byTabId = { ...current.byTabId };
    const guardsByTabId = { ...current.guardsByTabId };
    for (const tabId of removedIds) {
      delete byTabId[tabId];
      delete guardsByTabId[tabId];
    }
    return { byTabId, guardsByTabId };
  });
  for (const tabId of removedIds) {
    disposeBrowserSurface(tabId);
    useBrowserPointerStore.getState().clear(tabId);
  }
}

export function resetPreviewGuestLifecycleForTests(): void {
  liveGuests.clear();
  usePreviewGuestLifecycleStore.setState({ byTabId: {}, guardsByTabId: {} });
}

async function commitReclaim(
  runtimeTabId: string,
  expectedGeneration: number,
  snapshot: ReclaimedPreviewGuestSnapshot,
  reclaimTab: (tabId: string) => Promise<void> = reclaimDesktopTab,
): Promise<boolean> {
  const before = usePreviewGuestLifecycleStore.getState().byTabId[runtimeTabId];
  if (!before || before.phase !== "live" || before.generation !== expectedGeneration) {
    return false;
  }
  usePreviewGuestLifecycleStore.setState((state) => {
    const current = state.byTabId[runtimeTabId];
    if (!current || current.phase !== "live" || current.generation !== expectedGeneration) {
      return state;
    }
    return {
      byTabId: {
        ...state.byTabId,
        [runtimeTabId]: {
          ...current,
          phase: "reclaiming",
          reclaimed: snapshot,
        },
      },
    };
  });

  // Detach DesktopBrowserHost / close Electron main tab before React unmounts the <webview>.
  await reclaimTab(runtimeTabId).catch(() => undefined);

  let committed = false;
  usePreviewGuestLifecycleStore.setState((state) => {
    const latest = state.byTabId[runtimeTabId];
    if (!latest || latest.phase !== "reclaiming" || latest.generation !== expectedGeneration) {
      return state;
    }
    committed = true;
    return {
      byTabId: {
        ...state.byTabId,
        [runtimeTabId]: {
          ...latest,
          phase: "reclaimed",
          reclaimed: snapshot,
          pendingWakeUrl: null,
          pendingRestoreScroll: null,
          retentionReason: null,
        },
      },
    };
  });
  if (committed) {
    disposeBrowserSurface(runtimeTabId);
    useBrowserPointerStore.getState().clear(runtimeTabId);
  }
  return committed;
}

export interface TryReclaimResult {
  readonly status: "reclaimed" | "retained" | "skipped";
  readonly reason: PreviewGuestRetentionReason | null;
}

/**
 * Probes an idle hosted guest and reclaims it only when host guards and the read-only guest DOM
 * probe both confirm the page can be reconstructed cleanly without losing live or private state.
 */
export async function tryAutoReclaimPreviewGuest(input: {
  readonly runtimeTabId: string;
  readonly reason: Exclude<PreviewGuestReclaimReason, "manual">;
  readonly readSignals: () => PreviewGuestHostSignals | null;
  readonly now?: () => number;
  readonly reclaimTab?: (tabId: string) => Promise<void>;
}): Promise<TryReclaimResult> {
  const readNow = input.now ?? Date.now;
  const { runtimeTabId } = input;
  const record = usePreviewGuestLifecycleStore.getState().byTabId[runtimeTabId];
  const handle = liveGuests.get(runtimeTabId);
  if (!record || record.phase !== "live" || !handle) {
    return { status: "skipped", reason: null };
  }
  const initialSignals = input.readSignals();
  if (!initialSignals) return { status: "skipped", reason: null };
  const hostReason = evaluatePreviewGuestHostRetention(initialSignals, readNow());
  if (hostReason !== null) {
    usePreviewGuestLifecycleStore.setState((state) => {
      const current = state.byTabId[runtimeTabId];
      if (!current || current.retentionReason === hostReason) return state;
      return {
        byTabId: {
          ...state.byTabId,
          [runtimeTabId]: { ...current, retentionReason: hostReason },
        },
      };
    });
    return { status: "retained", reason: hostReason };
  }

  const startGeneration = record.generation;
  const probe = await handle.probe();
  const probedAt = readNow();
  const latestRecord = usePreviewGuestLifecycleStore.getState().byTabId[runtimeTabId];
  if (
    !latestRecord ||
    latestRecord.phase !== "live" ||
    latestRecord.generation !== startGeneration
  ) {
    return { status: "skipped", reason: null };
  }
  const latestSignals = input.readSignals();
  if (!latestSignals) return { status: "skipped", reason: null };
  const postHostReason = evaluatePreviewGuestHostRetention(latestSignals, probedAt);
  if (postHostReason !== null) {
    return { status: "retained", reason: postHostReason };
  }

  const verdict = evaluatePreviewGuestProbe(probe);
  if (!verdict.restorable) {
    usePreviewGuestLifecycleStore.setState((state) => {
      const current = state.byTabId[runtimeTabId];
      if (!current || current.generation !== startGeneration) return state;
      return {
        byTabId: {
          ...state.byTabId,
          [runtimeTabId]: {
            ...current,
            retentionReason: verdict.reason,
            lastProbeHazard: verdict.reason,
            lastProbedAt: probedAt,
          },
        },
      };
    });
    return { status: "retained", reason: verdict.reason };
  }

  const defaults = handle.getDefaults();
  const committed = await commitReclaim(
    runtimeTabId,
    startGeneration,
    {
      url: verdict.url,
      title: verdict.title,
      scrollX: verdict.scrollX,
      scrollY: verdict.scrollY,
      zoomFactor: defaults.zoomFactor,
      colorScheme: defaults.colorScheme,
      audioMuted: defaults.audioMuted,
      profileId: defaults.profileId,
      reclaimedAt: probedAt,
      reason: input.reason,
    },
    input.reclaimTab,
  );
  return committed ? { status: "reclaimed", reason: null } : { status: "skipped", reason: null };
}

export type ManualSleepPreviewGuestResult =
  | { readonly status: "reclaimed" }
  | { readonly status: "blocked"; readonly reason: PreviewGuestRetentionReason }
  | { readonly status: "needs-confirm"; readonly reason: PreviewGuestRetentionReason }
  | { readonly status: "skipped" };

/**
 * Deliberate user action to unload a tab to free memory. Probes first so non-reconstructible
 * pages require explicit confirmation unless `confirmed` is true.
 */
export async function sleepPreviewGuestManually(input: {
  readonly runtimeTabId: string;
  readonly signals: PreviewGuestHostSignals;
  readonly confirmed?: boolean;
  readonly now?: () => number;
  readonly reclaimTab?: (tabId: string) => Promise<void>;
}): Promise<ManualSleepPreviewGuestResult> {
  const readNow = input.now ?? Date.now;
  const { runtimeTabId } = input;
  const record = usePreviewGuestLifecycleStore.getState().byTabId[runtimeTabId];
  const handle = liveGuests.get(runtimeTabId);
  if (!record || record.phase !== "live" || !handle) {
    return { status: "skipped" };
  }
  const initialAssessment = assessManualPreviewSleep(input.signals, null, readNow());
  if (!initialAssessment.allowed) {
    return { status: "blocked", reason: initialAssessment.blockReason! };
  }

  const startGeneration = record.generation;
  const probe = await handle.probe();
  const verdict = evaluatePreviewGuestProbe(probe);
  const assessment = assessManualPreviewSleep(
    input.signals,
    verdict.restorable ? null : verdict.reason,
    readNow(),
  );
  if (!assessment.allowed) {
    return { status: "blocked", reason: assessment.blockReason! };
  }
  if (assessment.confirmReason !== null && !input.confirmed) {
    return { status: "needs-confirm", reason: assessment.confirmReason };
  }

  const fallbackUrl =
    (verdict.restorable ? verdict.url : null) ??
    handle.getUrl() ??
    (input.signals.navStatus._tag === "Success" ? input.signals.navStatus.url : null);
  if (!fallbackUrl) return { status: "blocked", reason: "non-restorable-url" };
  const defaults = handle.getDefaults();
  const committed = await commitReclaim(
    runtimeTabId,
    startGeneration,
    {
      url: fallbackUrl,
      title: verdict.restorable ? verdict.title : handle.getTitle(),
      scrollX: verdict.restorable ? verdict.scrollX : 0,
      scrollY: verdict.restorable ? verdict.scrollY : 0,
      zoomFactor: defaults.zoomFactor,
      colorScheme: defaults.colorScheme,
      audioMuted: defaults.audioMuted,
      profileId: defaults.profileId,
      reclaimedAt: readNow(),
      reason: "manual",
    },
    input.reclaimTab,
  );
  return committed ? { status: "reclaimed" } : { status: "skipped" };
}
