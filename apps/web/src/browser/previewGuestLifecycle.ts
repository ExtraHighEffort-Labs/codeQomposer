import {
  INCOGNITO_BROWSER_PROFILE_ID,
  type DesktopPreviewColorScheme,
  type PreviewSessionSnapshot,
} from "@t3tools/contracts";

import { isRestorablePreviewUrl, type PreviewGuestProbeHazard } from "./previewGuestProbe";

/** Maximum warm idle guests kept resident before LRU reclamation frees older clean tabs. */
const PREVIEW_GUEST_MAX_IDLE_RESIDENT = 2;
/** Idle duration after which a safely restorable background guest is reclaimed even under budget. */
const PREVIEW_GUEST_IDLE_RECLAIM_MS = 2 * 60_000;
/** Minimum idle duration before budget eviction runs, preventing thrash on rapid tab switches. */
const PREVIEW_GUEST_BUDGET_GRACE_MS = 15_000;
/** Backoff before re-probing a hidden guest previously found to have unsaved or live state. */
const PREVIEW_GUEST_HAZARD_RECHECK_MS = 30_000;
/** Grace window after an agent pointer event during which the guest stays protected. */
export const PREVIEW_GUEST_AGENT_POINTER_GRACE_MS = 30_000;

export type PreviewGuestGuardReason = "viewing" | "pick" | "capture" | "download";

export type PreviewGuestHostRetentionReason =
  | "permission-denied"
  | "visible"
  | "viewing"
  | "picture-in-picture"
  | "recording"
  | "capture"
  | "pick"
  | "download"
  | "agent-active"
  | "private-profile"
  | "devtools-open"
  | "navigation-history"
  | "audible"
  | "loading"
  | "non-restorable-url";

export type PreviewGuestRetentionReason = PreviewGuestHostRetentionReason | PreviewGuestProbeHazard;

export type PreviewGuestReclaimReason = "idle" | "budget" | "manual";

export interface ReclaimedPreviewGuestSnapshot {
  readonly url: string;
  readonly title: string;
  readonly scrollX: number;
  readonly scrollY: number;
  readonly zoomFactor: number;
  readonly colorScheme: DesktopPreviewColorScheme;
  readonly audioMuted: boolean;
  readonly profileId: string | undefined;
  readonly reclaimedAt: number;
  readonly reason: PreviewGuestReclaimReason;
}

export interface PreviewGuestHostSignals {
  readonly runtimeTabId: string;
  readonly permitted: boolean;
  readonly visible: boolean;
  readonly viewing: boolean;
  readonly pictureInPicture: boolean;
  readonly recording: boolean;
  readonly backgroundActivity: boolean;
  readonly activeGuards: ReadonlySet<PreviewGuestGuardReason>;
  readonly automationOwner: string | undefined;
  readonly controller: "human" | "agent" | "none";
  readonly lastAgentPointerAt: number | null;
  readonly serverDriven: boolean;
  readonly threadAgentRunning: boolean;
  readonly profileId: string | undefined;
  readonly audible: boolean;
  readonly devToolsOpen: boolean;
  readonly loading: boolean;
  readonly navStatus: PreviewSessionSnapshot["navStatus"];
  readonly downloading?: boolean;
  readonly hasHistory?: boolean;
}

export interface PreviewGuestBudgetConfig {
  readonly maxIdleResident: number;
  readonly idleReclaimMs: number;
  readonly budgetGraceMs: number;
  readonly hazardRecheckMs: number;
}

export const DEFAULT_PREVIEW_GUEST_BUDGET: PreviewGuestBudgetConfig = {
  maxIdleResident: PREVIEW_GUEST_MAX_IDLE_RESIDENT,
  idleReclaimMs: PREVIEW_GUEST_IDLE_RECLAIM_MS,
  budgetGraceMs: PREVIEW_GUEST_BUDGET_GRACE_MS,
  hazardRecheckMs: PREVIEW_GUEST_HAZARD_RECHECK_MS,
};

export interface PreviewGuestCandidateInput {
  readonly runtimeTabId: string;
  readonly phase: "live" | "reclaiming" | "reclaimed" | "waking";
  readonly idleSince: number | null;
  readonly lastActiveAt: number;
  readonly activeOnScreen: boolean;
  readonly hostRetention: PreviewGuestHostRetentionReason | null;
  readonly lastProbeHazard: PreviewGuestProbeHazard | null;
  readonly lastProbedAt: number | null;
}

export interface PreviewGuestReclaimDecision {
  readonly runtimeTabId: string;
  readonly reason: "idle" | "budget";
}

export function evaluatePreviewGuestHostRetention(
  signals: PreviewGuestHostSignals,
  now: number,
): PreviewGuestHostRetentionReason | null {
  if (!signals.permitted) return "permission-denied";
  if (signals.visible) return "visible";
  if (signals.viewing || signals.activeGuards.has("viewing")) return "viewing";
  if (signals.pictureInPicture) return "picture-in-picture";
  if (signals.recording) return "recording";
  if (signals.backgroundActivity || signals.activeGuards.has("capture")) return "capture";
  if (signals.activeGuards.has("pick")) return "pick";
  if (signals.downloading || signals.activeGuards.has("download")) return "download";
  if (
    signals.automationOwner !== undefined ||
    signals.controller === "agent" ||
    (signals.lastAgentPointerAt !== null &&
      now - signals.lastAgentPointerAt < PREVIEW_GUEST_AGENT_POINTER_GRACE_MS) ||
    (signals.serverDriven && signals.threadAgentRunning)
  ) {
    return "agent-active";
  }
  if (signals.profileId === INCOGNITO_BROWSER_PROFILE_ID) return "private-profile";
  if (signals.devToolsOpen) return "devtools-open";
  // Recreating the guest would discard the user's back and forward entries.
  if (signals.hasHistory) return "navigation-history";
  if (signals.audible) return "audible";
  if (signals.loading || signals.navStatus._tag === "Loading") return "loading";
  if (signals.navStatus._tag !== "Success" || !isRestorablePreviewUrl(signals.navStatus.url)) {
    return "non-restorable-url";
  }
  return null;
}

export interface ManualPreviewSleepAssessment {
  readonly allowed: boolean;
  readonly blockReason: PreviewGuestHostRetentionReason | null;
  readonly confirmReason: PreviewGuestRetentionReason | null;
}

/**
 * Manual sleep lets the user deliberately reclaim a tab that cannot be auto-reclaimed, while still
 * blocking active operations (agent control, recording, captures, downloads, PiP, DevTools).
 */
export function assessManualPreviewSleep(
  signals: PreviewGuestHostSignals,
  probeHazard: PreviewGuestProbeHazard | null,
  now: number,
): ManualPreviewSleepAssessment {
  if (!signals.permitted) {
    return { allowed: false, blockReason: "permission-denied", confirmReason: null };
  }
  if (signals.pictureInPicture) {
    return { allowed: false, blockReason: "picture-in-picture", confirmReason: null };
  }
  if (signals.recording) {
    return { allowed: false, blockReason: "recording", confirmReason: null };
  }
  if (signals.backgroundActivity || signals.activeGuards.has("capture")) {
    return { allowed: false, blockReason: "capture", confirmReason: null };
  }
  if (signals.activeGuards.has("pick")) {
    return { allowed: false, blockReason: "pick", confirmReason: null };
  }
  if (signals.downloading || signals.activeGuards.has("download")) {
    return { allowed: false, blockReason: "download", confirmReason: null };
  }
  if (
    signals.automationOwner !== undefined ||
    signals.controller === "agent" ||
    (signals.lastAgentPointerAt !== null &&
      now - signals.lastAgentPointerAt < PREVIEW_GUEST_AGENT_POINTER_GRACE_MS) ||
    (signals.serverDriven && signals.threadAgentRunning)
  ) {
    return { allowed: false, blockReason: "agent-active", confirmReason: null };
  }
  if (signals.devToolsOpen) {
    return { allowed: false, blockReason: "devtools-open", confirmReason: null };
  }
  if (signals.loading || signals.navStatus._tag === "Loading") {
    return { allowed: false, blockReason: "loading", confirmReason: null };
  }
  if (signals.navStatus._tag !== "Success" || !isRestorablePreviewUrl(signals.navStatus.url)) {
    return { allowed: false, blockReason: "non-restorable-url", confirmReason: null };
  }
  if (signals.profileId === INCOGNITO_BROWSER_PROFILE_ID) {
    return { allowed: true, blockReason: null, confirmReason: "private-profile" };
  }
  if (signals.audible) {
    return { allowed: true, blockReason: null, confirmReason: "audible" };
  }
  if (probeHazard !== null) {
    return { allowed: true, blockReason: null, confirmReason: probeHazard };
  }
  return { allowed: true, blockReason: null, confirmReason: null };
}

function compareLru(left: PreviewGuestCandidateInput, right: PreviewGuestCandidateInput): number {
  const leftIdle = left.idleSince ?? left.lastActiveAt;
  const rightIdle = right.idleSince ?? right.lastActiveAt;
  if (leftIdle !== rightIdle) return leftIdle - rightIdle;
  if (left.lastActiveAt !== right.lastActiveAt) return left.lastActiveAt - right.lastActiveAt;
  return left.runtimeTabId < right.runtimeTabId
    ? -1
    : left.runtimeTabId > right.runtimeTabId
      ? 1
      : 0;
}

export function selectPreviewGuestReclaimCandidates(
  entries: ReadonlyArray<PreviewGuestCandidateInput>,
  now: number,
  config: PreviewGuestBudgetConfig = DEFAULT_PREVIEW_GUEST_BUDGET,
): ReadonlyArray<PreviewGuestReclaimDecision> {
  let liveIdleCount = 0;
  const eligible: PreviewGuestCandidateInput[] = [];
  for (const entry of entries) {
    if (entry.phase !== "live" || entry.activeOnScreen || entry.idleSince === null) continue;
    liveIdleCount += 1;
    if (entry.hostRetention !== null) continue;
    if (
      entry.lastProbeHazard !== null &&
      entry.lastProbedAt !== null &&
      now - entry.lastProbedAt < config.hazardRecheckMs
    ) {
      continue;
    }
    eligible.push(entry);
  }
  eligible.sort(compareLru);
  const decisions: PreviewGuestReclaimDecision[] = [];
  for (const entry of eligible) {
    const idleFor = now - entry.idleSince!;
    if (idleFor >= config.idleReclaimMs) {
      decisions.push({ runtimeTabId: entry.runtimeTabId, reason: "idle" });
      liveIdleCount -= 1;
      continue;
    }
    if (liveIdleCount > config.maxIdleResident && idleFor >= config.budgetGraceMs) {
      decisions.push({ runtimeTabId: entry.runtimeTabId, reason: "budget" });
      liveIdleCount -= 1;
    }
  }
  return decisions;
}

export function nextPreviewGuestSweepDelayMs(
  entries: ReadonlyArray<PreviewGuestCandidateInput>,
  now: number,
  config: PreviewGuestBudgetConfig = DEFAULT_PREVIEW_GUEST_BUDGET,
): number | null {
  let liveIdleCount = 0;
  for (const entry of entries) {
    if (entry.phase === "live" && !entry.activeOnScreen && entry.idleSince !== null) {
      liveIdleCount += 1;
    }
  }
  const overBudget = liveIdleCount > config.maxIdleResident;
  let earliestDeadline: number | null = null;
  const consider = (at: number) => {
    if (earliestDeadline === null || at < earliestDeadline) earliestDeadline = at;
  };
  for (const entry of entries) {
    if (entry.phase !== "live" || entry.activeOnScreen || entry.idleSince === null) continue;
    if (entry.hostRetention !== null) continue;
    const readyAt =
      entry.lastProbeHazard !== null && entry.lastProbedAt !== null
        ? entry.lastProbedAt + config.hazardRecheckMs
        : now;
    const idleTarget = Math.max(readyAt, entry.idleSince + config.idleReclaimMs);
    consider(idleTarget);
    if (overBudget) {
      const budgetTarget = Math.max(readyAt, entry.idleSince + config.budgetGraceMs);
      consider(budgetTarget);
    }
  }
  return earliestDeadline === null ? null : Math.max(0, earliestDeadline - now);
}
