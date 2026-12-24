import {
  INCOGNITO_BROWSER_PROFILE_ID,
  RunId,
  ThreadId,
  type PreviewSessionSnapshot,
  type PreviewVersion,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { DesktopPreviewOverlay, ThreadPreviewState } from "~/previewStateStore";

import {
  CaptureStopped,
  captureBlocker,
  createCaptureQueue,
  missingVariants,
  variantKey,
  variantRegion,
} from "./useCompareCapture.logic";

const runId = RunId.make("run-2");
const version: PreviewVersion = {
  id: "00000000-0000-4000-8000-000000000002",
  threadId: ThreadId.make("thread-1"),
  runId,
  tabId: "tab-1",
  runtime: "server",
  profileId: null,
  root: "",
  route: "/rooms",
  port: 5173,
  siteKey: "site-1",
  version: 2,
  branch: null,
  checkpoint: null,
  width: 1280,
  height: 800,
  scrollX: 0,
  scrollY: 0,
  createdAt: "2026-12-17T10:02:00.000Z",
};

const session: PreviewSessionSnapshot = {
  threadId: version.threadId,
  tabId: version.tabId,
  navStatus: { _tag: "Success", url: "http://127.0.0.1:5173/rooms", title: "Inn" },
  canGoBack: false,
  canGoForward: false,
  runtime: "server",
  updatedAt: "2026-12-17T10:02:01.000Z",
};

const previewState = (
  tab: PreviewSessionSnapshot,
  options: { desktop?: Partial<DesktopPreviewOverlay>; suppressed?: boolean } = {},
): ThreadPreviewState => ({
  snapshot: tab,
  sessions: { [tab.tabId]: tab },
  suppressedTabIds: new Set(options.suppressed ? [tab.tabId] : []),
  closingTabIds: new Set(),
  activeTabId: tab.tabId,
  desktopOverlay: null,
  desktopByTabId: options.desktop
    ? {
        [tab.tabId]: {
          hasWebContents: true,
          navStatus: tab.navStatus,
          canGoBack: false,
          canGoForward: false,
          loading: false,
          zoomFactor: 1,
          pictureInPicture: false,
          colorScheme: "light",
          viewerSize: null,
          audioMuted: false,
          audible: false,
          controller: "none",
          favicon: null,
          ...options.desktop,
        },
      }
    : {},
  recentlySeenUrls: [],
  listLoaded: true,
  serverEpoch: "epoch-1",
  serverRevision: 1,
});

const sizes = (targets: ReadonlyArray<{ device: string; region: string }>) =>
  targets.map(({ device, region }) => `${device}/${region}`);

describe("compare captures", () => {
  it("plans the missing sizes tops first, with an exact original standing in for its top", () => {
    expect(sizes(missingVariants(version))).toEqual([
      "tablet/top",
      "phone/top",
      "desktop/footer",
      "tablet/footer",
      "phone/footer",
    ]);
    // Scrolled or of another size, the original is not a top frame of any preset.
    expect(missingVariants({ ...version, scrollY: 640 })).toHaveLength(6);
    expect(missingVariants({ ...version, width: 1100, scrollY: null })).toHaveLength(6);
    const captured = {
      ...version,
      captures: [
        { device: "phone" as const, region: "top" as const },
        { device: "desktop" as const, region: "footer" as const },
      ].map((target) => ({
        ...target,
        id: version.id,
        width: 1,
        height: 1,
        scrollX: 0,
        scrollY: 0,
      })),
    };
    expect(sizes(missingVariants(captured))).toEqual([
      "tablet/top",
      "tablet/footer",
      "phone/footer",
    ]);
    expect(variantRegion("current")).toBe("top");
    const key = (v: PreviewVersion, host = "local") =>
      variantKey(host, v, { device: "phone", region: "top" });
    expect(key(version)).not.toBe(key(version, "remote"));
    expect(key(version)).not.toBe(key({ ...version, runId: RunId.make("other") }));
    expect(key(version)).not.toBe(key({ ...version, siteKey: "other" }));
  });

  it("captures only the newest reply's page while its own tab shows it and nobody drives it", () => {
    const check: Parameters<typeof captureBlocker>[0] = {
      version,
      latestRunId: runId,
      state: previewState(session),
      assetOrigin: null,
      allowed: true,
      desktopHost: false,
      visible: true,
    };
    const desktopVersion = { ...version, runtime: "desktop" as const };
    const { runtime: _server, ...desktopTab } = session;
    const cases: ReadonlyArray<[string, Partial<typeof check>, string | null]> = [
      ["ready", {}, null],
      ["no Preview access", { allowed: false }, "denied"],
      [
        "private profile",
        { version: { ...version, profileId: INCOGNITO_BROWSER_PROFILE_ID } },
        "private",
      ],
      ["a later reply", { latestRunId: RunId.make("run-3") }, "superseded"],
      ["thread not loaded", { latestRunId: null }, "superseded"],
      [
        "tab on another page",
        {
          state: previewState({
            ...session,
            navStatus: { _tag: "Success", url: "http://127.0.0.1:5173/menu", title: "Menu" },
          }),
        },
        "moved",
      ],
      [
        "tab reloading",
        {
          state: previewState({
            ...session,
            navStatus: { _tag: "Loading", url: "http://127.0.0.1:5173/rooms", title: "Inn" },
          }),
        },
        "moved",
      ],
      ["tab closed here", { state: previewState(session, { suppressed: true }) }, "moved"],
      [
        "sleeping desktop",
        {
          version: desktopVersion,
          desktopHost: true,
          state: previewState(desktopTab, { desktop: { hasWebContents: false } }),
        },
        "elsewhere",
      ],
      [
        "desktop reloading",
        {
          version: desktopVersion,
          desktopHost: true,
          state: previewState(desktopTab, { desktop: { loading: true } }),
        },
        "busy",
      ],
      [
        "agent driving",
        { state: previewState({ ...session, automationOwner: "agent-1" }) },
        "busy",
      ],
      [
        "desktop tab driven",
        {
          version: desktopVersion,
          desktopHost: true,
          state: previewState(desktopTab, { desktop: { controller: "human" } }),
        },
        "busy",
      ],
      [
        "desktop tab on another client",
        { version: desktopVersion, state: previewState(desktopTab) },
        "elsewhere",
      ],
      [
        "desktop tab here",
        {
          version: desktopVersion,
          desktopHost: true,
          state: previewState(desktopTab, { desktop: {} }),
        },
        null,
      ],
      ["window hidden", { visible: false }, "inactive"],
    ];
    for (const [name, change, blocker] of cases)
      expect([name, captureBlocker({ ...check, ...change })]).toEqual([name, blocker]);
  });

  it("runs one capture at a time, joins a repeated size and drops a stopped one at once", async () => {
    const queue = createCaptureQueue();
    const events: string[] = [];
    const live = new AbortController();
    const gate = Promise.withResolvers<void>();
    const first = queue.enqueue("desktop/top", live.signal, async () => {
      events.push("start desktop/top");
      await gate.promise;
      events.push("end desktop/top");
      return version;
    });
    const again = queue.enqueue("desktop/top", live.signal, async () => {
      events.push("again desktop/top");
      return version;
    });
    expect(again).toBe(first);
    const stopped = new AbortController();
    const dropped = queue.enqueue("phone/top", stopped.signal, async () => {
      events.push("start phone/top");
      return version;
    });
    const refused = queue.enqueue("phone/footer", live.signal, () => {
      events.push("start phone/footer");
      throw new Error("The page is blank, so no version was captured.");
    });
    stopped.abort();
    // Stopped while the desktop capture still runs.
    await expect(dropped).rejects.toBeInstanceOf(CaptureStopped);
    expect(events).toEqual(["start desktop/top"]);

    gate.resolve();
    await expect(refused).rejects.toThrow("The page is blank");
    expect(events).toEqual(["start desktop/top", "end desktop/top", "start phone/footer"]);
    // A stopped size can be queued again, and a refused capture holds nothing up.
    await expect(
      queue.enqueue("phone/top", live.signal, async () => {
        events.push("retry phone/top");
        return version;
      }),
    ).resolves.toBe(version);
    expect(events.at(-1)).toBe("retry phone/top");
  });
});
