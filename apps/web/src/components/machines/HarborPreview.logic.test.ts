import { describe, expect, it } from "vite-plus/test";
import {
  INCOGNITO_BROWSER_PROFILE_ID,
  PREVIEW_VERSION_FRAME_MAX_LENGTH,
  type PreviewSessionSnapshot,
  type PreviewVersion,
} from "@t3tools/contracts";
import type { ThreadPreviewState } from "~/previewStateStore";
import {
  clampStreamCap,
  DEFAULT_HARBOR_STREAM_CAP,
  isHarborTargetAligned,
  previewLabelFromUrl,
  previewLabelFromVersion,
  resolveHarborPreviewMode,
  resolvePreviewReadAccess,
  safePreviewImageDataUrl,
  sanitizePreviewLabel,
  selectHarborPreviewTarget,
} from "./HarborPreview.logic";

function emptyState(overrides: Partial<ThreadPreviewState> = {}): ThreadPreviewState {
  return {
    snapshot: null,
    sessions: {},
    suppressedTabIds: new Set<string>(),
    closingTabIds: new Set<string>(),
    activeTabId: null,
    desktopOverlay: null,
    desktopByTabId: {},
    recentlySeenUrls: [],
    listLoaded: true,
    serverEpoch: "epoch-1",
    serverRevision: 1,
    ...overrides,
  };
}

function makeSession(overrides: Partial<PreviewSessionSnapshot> = {}): PreviewSessionSnapshot {
  return {
    threadId: "thread-1",
    tabId: "tab-server-1",
    navStatus: { _tag: "Success", url: "http://localhost:5173/booking", title: "Booking" },
    canGoBack: false,
    canGoForward: false,
    runtime: "server",
    updatedAt: "2026-12-18T12:00:00.000Z",
    ...overrides,
  };
}

function makeVersion(overrides: Partial<PreviewVersion> = {}): PreviewVersion {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    threadId: "thread-1",
    runId: "run-1",
    tabId: "tab-server-1",
    runtime: "server",
    profileId: null,
    root: "",
    route: "/booking",
    port: 5173,
    siteKey: "site-1",
    version: 1,
    branch: "feat/app",
    checkpoint: "abc123",
    width: 1280,
    height: 800,
    scrollX: 0,
    scrollY: 120,
    createdAt: "2026-12-18T11:55:00.000Z",
    ...overrides,
  } as unknown as PreviewVersion;
}

describe("HarborPreview.logic", () => {
  it("validates machine, project, and thread target alignment", () => {
    const base = {
      machine: { id: "env-1" },
      project: { id: "proj-1", environmentId: "env-1" },
      thread: { id: "thread-1", environmentId: "env-1", projectId: "proj-1" },
      threadRef: { environmentId: "env-1", threadId: "thread-1" },
    };
    expect(isHarborTargetAligned(base as never)).toBe(true);
    expect(
      isHarborTargetAligned({
        ...base,
        threadRef: { environmentId: "env-2", threadId: "thread-1" },
      } as never),
    ).toBe(false);
    expect(
      isHarborTargetAligned({ ...base, thread: { ...base.thread, projectId: "proj-2" } } as never),
    ).toBe(false);
    expect(
      isHarborTargetAligned({
        ...base,
        project: { ...base.project, environmentId: "env-2" },
      } as never),
    ).toBe(false);
  });

  it("distinguishes denied scope from dropped connection with cached grant", () => {
    expect(
      resolvePreviewReadAccess({
        denied: true,
        grantedNow: true,
        previouslyGranted: true,
        connected: true,
      }),
    ).toEqual({ state: "denied", canReadLive: false, canReadCached: false });
    expect(
      resolvePreviewReadAccess({
        denied: false,
        grantedNow: true,
        previouslyGranted: true,
        connected: true,
      }),
    ).toEqual({ state: "ready", canReadLive: true, canReadCached: true });
    expect(
      resolvePreviewReadAccess({
        denied: false,
        grantedNow: false,
        previouslyGranted: true,
        connected: false,
      }),
    ).toEqual({ state: "cached", canReadLive: false, canReadCached: true });
    expect(
      resolvePreviewReadAccess({
        denied: false,
        grantedNow: false,
        previouslyGranted: false,
        connected: false,
      }),
    ).toEqual({ state: "offline", canReadLive: false, canReadCached: false });
    expect(
      resolvePreviewReadAccess({
        denied: false,
        grantedNow: false,
        previouslyGranted: false,
        connected: true,
      }),
    ).toEqual({ state: "checking", canReadLive: false, canReadCached: false });
  });

  it("accepts only bounded PNG/JPEG data URLs and rejects remote or active URLs", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const jpeg = "data:image/jpeg;base64,/9j/4AAQ";
    expect(safePreviewImageDataUrl(png)).toBe(png);
    expect(safePreviewImageDataUrl(jpeg)).toBe(jpeg);
    expect(safePreviewImageDataUrl("https://example.com/preview.png")).toBeNull();
    expect(safePreviewImageDataUrl("//example.com/preview.png")).toBeNull();
    expect(safePreviewImageDataUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(safePreviewImageDataUrl("data:image/png;base64,")).toBeNull();
    expect(
      safePreviewImageDataUrl(
        `data:image/png;base64,${"A".repeat(PREVIEW_VERSION_FRAME_MAX_LENGTH)}`,
      ),
    ).toBeNull();
  });

  it("sanitizes preview labels and strips credentials, queries, fragments, and signed tokens", () => {
    expect(previewLabelFromUrl("http://127.0.0.1:5173/booking?token=secret#hash")).toBe(
      "localhost:5173/booking",
    );
    expect(previewLabelFromUrl("https://user:pass@app.example.com:8443/rooms?key=1#top")).toBe(
      "app.example.com:8443/rooms",
    );
    expect(previewLabelFromUrl("javascript:alert(1)")).toBeNull();
    expect(previewLabelFromVersion({ port: 5173, root: "", route: "/booking" })).toBe(
      "localhost:5173/booking",
    );
    expect(previewLabelFromVersion({ port: null, root: "site", route: "/index.html" })).toBe(
      "site/index.html",
    );
    expect(sanitizePreviewLabel("http://localhost:5173/booking")).toBeNull();
    expect(sanitizePreviewLabel("/api/assets/tok.sig/index.html")).toBeNull();
    expect(sanitizePreviewLabel("localhost:5173/booking?a=1")).toBeNull();
    expect(sanitizePreviewLabel("localhost:5173/booking#sec")).toBeNull();
    expect(sanitizePreviewLabel("bad\nlabel")).toBeNull();
    expect(sanitizePreviewLabel("example.com:8080/app")).toBe("example.com:8080/app");
    expect(sanitizePreviewLabel("C:/secret/index.html")).toBeNull();
    expect(sanitizePreviewLabel("user:pass@host")).toBeNull();
  });

  it("selects exact requested server tab and blocks private, local, or mismatched tabs", () => {
    const serverTab = makeSession({ tabId: "tab-s" });
    const privateTab = makeSession({
      tabId: "tab-p",
      profileId: INCOGNITO_BROWSER_PROFILE_ID,
      navStatus: { _tag: "Success", url: "http://localhost:5173/secret", title: "Private" },
    });
    const desktopTab = makeSession({ tabId: "tab-d", runtime: "desktop" });
    const otherThreadTab = makeSession({ tabId: "tab-x", threadId: "thread-2" });
    const version = makeVersion({ tabId: "tab-s" });
    const state = emptyState({
      sessions: {
        "tab-s": serverTab,
        "tab-p": privateTab,
        "tab-d": desktopTab,
        "tab-x": otherThreadTab,
      },
      activeTabId: "tab-p",
    });

    expect(
      selectHarborPreviewTarget({
        threadId: "thread-1",
        requestedTabId: "tab-s",
        connected: true,
        state,
        versions: [version],
        assetOrigin: null,
      }),
    ).toMatchObject({ tabId: "tab-s", version, label: "localhost:5173/booking", reason: "none" });

    expect(
      selectHarborPreviewTarget({
        threadId: "thread-1",
        requestedTabId: "tab-p",
        connected: true,
        state,
        versions: [version],
        assetOrigin: null,
      }),
    ).toMatchObject({ tabId: null, version: null, label: null, reason: "private" });

    expect(
      selectHarborPreviewTarget({
        threadId: "thread-1",
        requestedTabId: "tab-d",
        connected: true,
        state,
        versions: [version],
        assetOrigin: null,
      }),
    ).toMatchObject({ tabId: null, version: null, reason: "local" });

    expect(
      selectHarborPreviewTarget({
        threadId: "thread-1",
        requestedTabId: "tab-x",
        connected: true,
        state,
        versions: [version],
        assetOrigin: null,
      }),
    ).toMatchObject({ tabId: null, version: null, label: null, reason: "mismatch" });

    // Auto-selection skips the active incognito tab and desktop tab in favor of the server tab.
    expect(
      selectHarborPreviewTarget({
        threadId: "thread-1",
        requestedTabId: null,
        connected: true,
        state,
        versions: [version],
        assetOrigin: null,
      }),
    ).toMatchObject({ tabId: "tab-s", version, label: "localhost:5173/booking" });
  });

  it("keeps cached server version on dropped connection and prefers matched version offline", () => {
    const version = makeVersion({ tabId: "tab-saved", route: "/rooms", port: 4173 });
    const offlineState = emptyState({ sessions: {}, listLoaded: false });

    expect(
      selectHarborPreviewTarget({
        threadId: "thread-1",
        requestedTabId: null,
        connected: false,
        state: offlineState,
        versions: [version],
        assetOrigin: null,
      }),
    ).toMatchObject({
      tabId: "tab-saved",
      session: null,
      version,
      label: "localhost:4173/rooms",
    });

    const unmatchedTab = makeSession({
      tabId: "tab-new",
      navStatus: { _tag: "Success", url: "http://localhost:5173/other", title: "Other" },
    });
    const matchedTab = makeSession({
      tabId: "tab-saved",
      navStatus: { _tag: "Success", url: "http://localhost:4173/rooms", title: "Rooms" },
    });
    expect(
      selectHarborPreviewTarget({
        threadId: "thread-1",
        requestedTabId: null,
        connected: false,
        state: emptyState({
          sessions: { "tab-new": unmatchedTab, "tab-saved": matchedTab },
          activeTabId: "tab-new",
        }),
        versions: [version],
        assetOrigin: null,
      }),
    ).toMatchObject({ tabId: "tab-saved", version, label: "localhost:4173/rooms" });

    // A requested missing server tab still resolves its own saved server version offline.
    expect(
      selectHarborPreviewTarget({
        threadId: "thread-1",
        requestedTabId: "tab-saved",
        connected: false,
        state: offlineState,
        versions: [version],
        assetOrigin: null,
      }),
    ).toMatchObject({ tabId: "tab-saved", session: null, version, reason: "missing" });
  });

  it("resolves rendering modes without streaming denied, private, local, or mismatched tabs", () => {
    const server = makeSession();
    const still = "data:image/png;base64,iVBORw0KGgo=";
    const base = {
      targetAligned: true,
      accessState: "ready" as const,
      connected: true,
      serverBrowserSupported: true,
      rendersNatively: false,
      listLoaded: true,
      requestedTabId: server.tabId,
      session: server,
      suppressed: false,
      threadId: "thread-1",
      isPdf: false,
      safeSrc: still,
      streamStatus: "live" as const,
    };

    expect(resolveHarborPreviewMode(base)).toMatchObject({
      mode: "live",
      canShowSavedStill: false,
      shouldOpenPassiveStream: true,
      canOpenExactTab: true,
    });
    expect(resolveHarborPreviewMode({ ...base, targetAligned: false })).toMatchObject({
      mode: "target-mismatch",
      canShowSavedStill: false,
      shouldOpenPassiveStream: false,
      canOpenInPreview: false,
    });
    expect(resolveHarborPreviewMode({ ...base, accessState: "denied" })).toMatchObject({
      mode: "permission-denied",
      canShowSavedStill: false,
      shouldOpenPassiveStream: false,
      canOpenInPreview: false,
    });
    expect(
      resolveHarborPreviewMode({
        ...base,
        session: makeSession({ profileId: INCOGNITO_BROWSER_PROFILE_ID }),
      }),
    ).toMatchObject({
      mode: "private",
      canShowSavedStill: false,
      shouldOpenPassiveStream: false,
      canOpenExactTab: true,
    });
    expect(
      resolveHarborPreviewMode({
        ...base,
        session: makeSession({ runtime: "desktop" }),
      }),
    ).toMatchObject({
      mode: "local",
      canShowSavedStill: true,
      shouldOpenPassiveStream: false,
      canOpenExactTab: true,
    });
    expect(
      resolveHarborPreviewMode({
        ...base,
        accessState: "cached",
        connected: false,
        streamStatus: "idle",
      }),
    ).toMatchObject({
      mode: "offline",
      canShowSavedStill: true,
      shouldOpenPassiveStream: false,
    });
    expect(resolveHarborPreviewMode({ ...base, rendersNatively: true })).toMatchObject({
      mode: "unsupported",
      canShowSavedStill: true,
      shouldOpenPassiveStream: false,
    });
    expect(resolveHarborPreviewMode({ ...base, streamStatus: "connecting" })).toMatchObject({
      mode: "connecting",
      canShowSavedStill: true,
      shouldOpenPassiveStream: true,
    });
  });

  it("clamps initial stream cap safely", () => {
    expect(clampStreamCap(0, 0, 2)).toEqual(DEFAULT_HARBOR_STREAM_CAP);
    expect(clampStreamCap(100, 100, 1)).toEqual({ width: 320, height: 200 });
    expect(clampStreamCap(2000, 1200, 2)).toEqual({ width: 2560, height: 1600 });
    expect(clampStreamCap(1206, 462, 1.5)).toEqual({ width: 1809, height: 693 });
  });
});
