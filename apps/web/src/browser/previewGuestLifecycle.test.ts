import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  assessManualPreviewSleep,
  DEFAULT_PREVIEW_GUEST_BUDGET,
  evaluatePreviewGuestHostRetention,
  nextPreviewGuestSweepDelayMs,
  PREVIEW_GUEST_AGENT_POINTER_GRACE_MS,
  selectPreviewGuestReclaimCandidates,
  type PreviewGuestCandidateInput,
  type PreviewGuestGuardReason,
  type PreviewGuestHostSignals,
} from "./previewGuestLifecycle";

const BASE_NOW = 1_000_000;

const cleanSignals = (
  overrides: Partial<PreviewGuestHostSignals> = {},
): PreviewGuestHostSignals => ({
  runtimeTabId: "tab-1",
  permitted: true,
  visible: false,
  viewing: false,
  pictureInPicture: false,
  recording: false,
  backgroundActivity: false,
  activeGuards: new Set<PreviewGuestGuardReason>(),
  automationOwner: undefined,
  controller: "none",
  lastAgentPointerAt: null,
  serverDriven: false,
  threadAgentRunning: false,
  profileId: "default",
  audible: false,
  devToolsOpen: false,
  loading: false,
  navStatus: { _tag: "Success", url: "http://127.0.0.1:4173/page", title: "Local" },
  downloading: false,
  ...overrides,
});

const candidate = (
  runtimeTabId: string,
  overrides: Partial<PreviewGuestCandidateInput> = {},
): PreviewGuestCandidateInput => ({
  runtimeTabId,
  phase: "live",
  idleSince: BASE_NOW - 20_000,
  lastActiveAt: BASE_NOW - 20_000,
  activeOnScreen: false,
  hostRetention: null,
  lastProbeHazard: null,
  lastProbedAt: null,
  ...overrides,
});

describe("previewGuestLifecycle", () => {
  it("protects active, agent, recording, capture, download, private, audible and invalid tabs", () => {
    expect(evaluatePreviewGuestHostRetention(cleanSignals(), BASE_NOW)).toBeNull();

    const cases: ReadonlyArray<readonly [Partial<PreviewGuestHostSignals>, string]> = [
      [{ permitted: false }, "permission-denied"],
      [{ visible: true }, "visible"],
      [{ viewing: true }, "viewing"],
      [{ activeGuards: new Set(["viewing"]) }, "viewing"],
      [{ pictureInPicture: true }, "picture-in-picture"],
      [{ recording: true }, "recording"],
      [{ backgroundActivity: true }, "capture"],
      [{ activeGuards: new Set(["capture"]) }, "capture"],
      [{ activeGuards: new Set(["pick"]) }, "pick"],
      [{ downloading: true }, "download"],
      [{ activeGuards: new Set(["download"]) }, "download"],
      [{ automationOwner: "agent-session-1" }, "agent-active"],
      [{ controller: "agent" }, "agent-active"],
      [{ lastAgentPointerAt: BASE_NOW - PREVIEW_GUEST_AGENT_POINTER_GRACE_MS + 1 }, "agent-active"],
      [{ serverDriven: true, threadAgentRunning: true }, "agent-active"],
      [{ profileId: INCOGNITO_BROWSER_PROFILE_ID }, "private-profile"],
      [{ devToolsOpen: true }, "devtools-open"],
      [{ hasHistory: true }, "navigation-history"],
      [{ audible: true }, "audible"],
      [{ loading: true }, "loading"],
      [{ navStatus: { _tag: "Loading", url: "http://127.0.0.1:4173", title: "" } }, "loading"],
      [{ navStatus: { _tag: "Idle" } }, "non-restorable-url"],
      [
        {
          navStatus: {
            _tag: "LoadFailed",
            url: "http://127.0.0.1:4173",
            title: "",
            code: -105,
            description: "ERR_NAME_NOT_RESOLVED",
          },
        },
        "non-restorable-url",
      ],
      [{ navStatus: { _tag: "Success", url: "about:blank", title: "" } }, "non-restorable-url"],
    ];
    for (const [override, expected] of cases) {
      expect(evaluatePreviewGuestHostRetention(cleanSignals(override), BASE_NOW)).toBe(expected);
    }

    // Expired agent pointer and completed server-driven thread turns allow safe probing again.
    expect(
      evaluatePreviewGuestHostRetention(
        cleanSignals({
          lastAgentPointerAt: BASE_NOW - PREVIEW_GUEST_AGENT_POINTER_GRACE_MS,
          serverDriven: true,
          threadAgentRunning: false,
        }),
        BASE_NOW,
      ),
    ).toBeNull();
  });

  it("blocks active operations from manual sleep and requires confirmation for lossy state", () => {
    expect(assessManualPreviewSleep(cleanSignals(), null, BASE_NOW)).toEqual({
      allowed: true,
      blockReason: null,
      confirmReason: null,
    });
    expect(assessManualPreviewSleep(cleanSignals({ visible: true }), null, BASE_NOW)).toEqual({
      allowed: true,
      blockReason: null,
      confirmReason: null,
    });
    expect(assessManualPreviewSleep(cleanSignals({ recording: true }), null, BASE_NOW)).toEqual({
      allowed: false,
      blockReason: "recording",
      confirmReason: null,
    });
    expect(
      assessManualPreviewSleep(cleanSignals({ automationOwner: "agent-1" }), null, BASE_NOW),
    ).toEqual({
      allowed: false,
      blockReason: "agent-active",
      confirmReason: null,
    });
    expect(assessManualPreviewSleep(cleanSignals({ downloading: true }), null, BASE_NOW)).toEqual({
      allowed: false,
      blockReason: "download",
      confirmReason: null,
    });
    expect(
      assessManualPreviewSleep(
        cleanSignals({ profileId: INCOGNITO_BROWSER_PROFILE_ID }),
        null,
        BASE_NOW,
      ),
    ).toEqual({
      allowed: true,
      blockReason: null,
      confirmReason: "private-profile",
    });
    expect(assessManualPreviewSleep(cleanSignals(), "dirty-form", BASE_NOW)).toEqual({
      allowed: true,
      blockReason: null,
      confirmReason: "dirty-form",
    });
    expect(assessManualPreviewSleep(cleanSignals(), "session-storage", BASE_NOW)).toEqual({
      allowed: true,
      blockReason: null,
      confirmReason: "session-storage",
    });
  });

  it("reclaims idle tabs LRU past the warm resident budget without thrashing or touching protected tabs", () => {
    const entries: PreviewGuestCandidateInput[] = [
      candidate("tab-oldest", { idleSince: BASE_NOW - 60_000, lastActiveAt: BASE_NOW - 60_000 }),
      candidate("tab-dirty", {
        idleSince: BASE_NOW - 50_000,
        lastActiveAt: BASE_NOW - 50_000,
        lastProbeHazard: "dirty-form",
        lastProbedAt: BASE_NOW - 5_000,
      }),
      candidate("tab-agent", {
        idleSince: BASE_NOW - 45_000,
        lastActiveAt: BASE_NOW - 45_000,
        hostRetention: "agent-active",
      }),
      candidate("tab-mid", { idleSince: BASE_NOW - 30_000, lastActiveAt: BASE_NOW - 30_000 }),
      candidate("tab-recent", { idleSince: BASE_NOW - 5_000, lastActiveAt: BASE_NOW - 5_000 }),
      candidate("tab-visible", { idleSince: null, activeOnScreen: true, hostRetention: "visible" }),
    ];

    // 5 live idle tabs exceed the budget of 2, so the two clean tabs past grace reclaim LRU.
    expect(selectPreviewGuestReclaimCandidates(entries, BASE_NOW)).toEqual([
      { runtimeTabId: "tab-oldest", reason: "budget" },
      { runtimeTabId: "tab-mid", reason: "budget" },
    ]);

    // Rapid switches stay warm while within the budget grace period.
    const rapidEntries: PreviewGuestCandidateInput[] = [
      candidate("a", { idleSince: BASE_NOW - 10_000 }),
      candidate("b", { idleSince: BASE_NOW - 8_000 }),
      candidate("c", { idleSince: BASE_NOW - 4_000 }),
    ];
    expect(selectPreviewGuestReclaimCandidates(rapidEntries, BASE_NOW)).toEqual([]);
    expect(nextPreviewGuestSweepDelayMs(rapidEntries, BASE_NOW)).toBe(
      DEFAULT_PREVIEW_GUEST_BUDGET.budgetGraceMs - 10_000,
    );
  });

  it("reclaims remaining warm idle tabs once idle timeout elapses and schedules exact deadlines", () => {
    const warm = [candidate("warm-1", { idleSince: BASE_NOW - 30_000 })];
    expect(selectPreviewGuestReclaimCandidates(warm, BASE_NOW)).toEqual([]);
    expect(nextPreviewGuestSweepDelayMs(warm, BASE_NOW)).toBe(
      DEFAULT_PREVIEW_GUEST_BUDGET.idleReclaimMs - 30_000,
    );

    const expired = [
      candidate("warm-1", { idleSince: BASE_NOW - DEFAULT_PREVIEW_GUEST_BUDGET.idleReclaimMs }),
    ];
    expect(selectPreviewGuestReclaimCandidates(expired, BASE_NOW)).toEqual([
      { runtimeTabId: "warm-1", reason: "idle" },
    ]);

    // Dirty tabs wait for the hazard recheck interval instead of spinning immediately.
    const dirtyExpired = [
      candidate("dirty-1", {
        idleSince: BASE_NOW - DEFAULT_PREVIEW_GUEST_BUDGET.idleReclaimMs,
        lastProbeHazard: "dirty-form",
        lastProbedAt: BASE_NOW - 10_000,
      }),
    ];
    expect(selectPreviewGuestReclaimCandidates(dirtyExpired, BASE_NOW)).toEqual([]);
    expect(nextPreviewGuestSweepDelayMs(dirtyExpired, BASE_NOW)).toBe(
      DEFAULT_PREVIEW_GUEST_BUDGET.hazardRecheckMs - 10_000,
    );
  });
});
