import {
  DEFAULT_CLIENT_SETTINGS,
  type PreviewSessionSnapshot,
  type PreviewVersion,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Base64Url from "effect/encoding/Base64Url";
import { AsyncResult } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as browserDefaults from "~/browser/browserDefaults";
import {
  type AdjustPreviewMutation,
  BrowserSettingsReadError,
  openFileInPreview,
  openUrlInPreview,
} from "~/browser/openFileInPreview";
import * as previewRuntime from "~/browser/previewRuntime";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  hostRightPanel,
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import {
  applyPreviewDesktopState,
  applyPreviewServerSnapshot,
  type DesktopPreviewOverlay,
  readThreadPreviewState,
  resetPreviewStateForTests,
} from "~/previewStateStore";

import { addBrowserSurface } from "./addBrowserSurface";
import { openPreviewSession } from "./openPreviewSession";
import { guardControlledStream } from "./previewControl";
import { finishedVersionTarget, openFinishedSite, showFinishedPreview } from "./openFinishedSite";

const bridge = vi.hoisted(() => ({ refresh: vi.fn(), navigate: vi.fn() }));
vi.mock("./previewBridge", () => ({ previewBridge: bridge }));

const threadRef = {
  environmentId: "local" as ScopedThreadRef["environmentId"],
  threadId: "thread-1" as ScopedThreadRef["threadId"],
};

const snapshot: PreviewSessionSnapshot = {
  threadId: threadRef.threadId,
  tabId: "tab-1",
  navStatus: {
    _tag: "Loading",
    url: "https://t3.chat/",
    title: "",
  },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-06-11T23:00:00.000Z",
};

const siteTab = (
  tabId: string,
  url: string,
  extra: Partial<PreviewSessionSnapshot> = {},
): PreviewSessionSnapshot => ({
  ...snapshot,
  tabId,
  runtime: "desktop",
  profileId: "default",
  navStatus: { _tag: "Success", url, title: "" },
  ...extra,
});

const savedVersion = (extra: Partial<PreviewVersion>): PreviewVersion => ({
  id: "0f6f4c52-4d3c-4c69-9a0e-6f1a2b3c4d5e",
  siteKey: "site",
  version: 1,
  threadId: threadRef.threadId,
  runId: "run-1" as RunId,
  tabId: "site",
  runtime: "desktop",
  profileId: "default",
  root: "",
  route: "/",
  port: 5173,
  branch: null,
  checkpoint: null,
  width: 1280,
  height: 800,
  scrollX: 0,
  scrollY: 0,
  createdAt: "2026-12-17T12:00:00.000Z",
  ...extra,
});

const finishedSite = (
  target: Parameters<typeof openFinishedSite>[0]["target"],
  versions: readonly PreviewVersion[],
  separate = false,
) => {
  const openPreview = vi.fn(async () => AsyncResult.success({ ...snapshot, tabId: "new" }));
  const reloadServerTab = vi.fn(async () => true);
  const opened = openFinishedSite({
    ref: threadRef,
    target,
    separate,
    position: "beside",
    openPreview,
    reloadServerTab,
    active: () => true,
    site: { root: "", versions },
  });
  return { opened, openPreview, reloadServerTab };
};

beforeEach(() => {
  resetPreviewStateForTests();
  useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  bridge.refresh.mockReset().mockResolvedValue(undefined);
  bridge.navigate.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("openPreviewSession", () => {
  it("shares an overlapping site open across loopback aliases and leaves explicit tabs independent", async () => {
    const target = { kind: "server" as const, url: "http://localhost:5173/" };
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<PreviewSessionSnapshot>();
    const first = openFinishedSite({
      ref: threadRef,
      target,
      position: "beside",
      active: () => true,
      openPreview: async () => {
        started.resolve();
        return AsyncResult.success(await pending.promise);
      },
      reloadServerTab: async () => true,
    });
    await started.promise;
    const next = finishedSite({ kind: "server", url: "http://127.0.0.1:5173/cat" }, []);
    const other = finishedSite({ kind: "server", url: "http://localhost:5174/" }, []);
    const separate = finishedSite(target, [], true);
    expect(await other.opened).toBe("new");
    expect(await separate.opened).toBe("new");
    expect(other.openPreview).toHaveBeenCalledOnce();
    expect(separate.openPreview).toHaveBeenCalledOnce();
    pending.resolve(siteTab("first", target.url));
    expect(await Promise.all([first, next.opened])).toEqual(["first", "first"]);
    expect(next.openPreview).not.toHaveBeenCalled();
    const later = finishedSite(target, []);
    expect(await later.opened).toBe("first");
    expect(bridge.refresh).toHaveBeenCalledOnce();
  });
  it("leaves a revealed agent tab alone without opening another copy of its site", async () => {
    vi.spyOn(previewRuntime, "previewRuntimeFor").mockReturnValue("server");
    const url = "http://localhost:5173/";
    applyPreviewServerSnapshot(
      threadRef,
      siteTab("agent", url, {
        runtime: "server",
        automationOwner: "agent",
        reveal: true,
      }),
    );
    applyPreviewServerSnapshot(threadRef, siteTab("other", "http://localhost:5174/"));
    const attempt = finishedSite({ kind: "server", url }, []);
    expect(await attempt.opened).toEqual({ controlled: true });
    expect(attempt.openPreview).not.toHaveBeenCalled();
    expect(attempt.reloadServerTab).not.toHaveBeenCalled();
    expect(readThreadPreviewState(threadRef).activeTabId).toBe("other");
    applyPreviewDesktopState(threadRef, "other", {
      navStatus: siteTab("other", "http://localhost:5174/").navStatus,
      controller: "human",
    } as DesktopPreviewOverlay);
    const unrelated = finishedSite({ kind: "server", url: "http://localhost:5175/" }, []);
    expect(await unrelated.opened).toEqual({ controlled: true });
    expect(unrelated.openPreview).not.toHaveBeenCalled();
    expect(readThreadPreviewState(threadRef).activeTabId).toBe("other");
  });
  it("keeps revision opens on their own run, route and checkout", async () => {
    const pending = Promise.withResolvers<PreviewSessionSnapshot>();
    const started = Promise.withResolvers<void>();
    const openPreview = vi.fn(async () => {
      started.resolve();
      return AsyncResult.success(await pending.promise);
    });
    const open = (runId: string, path: string, cwd: string) =>
      openFinishedSite({
        ref: threadRef,
        target: { kind: "server", url: "http://localhost:5173/" + path },
        position: "beside",
        active: () => true,
        openPreview,
        reloadServerTab: async () => true,
        site: {
          root: "",
          versions: [],
          revision: { runId, cwd, projectId: "project", branch: null },
        },
      });
    const original = open("a", "rooms", "/repo");
    await started.promise;
    const others = [
      open("a", "rooms", "/repo"),
      open("b", "rooms", "/repo"),
      open("a", "book", "/repo"),
      open("a", "rooms", "/other"),
    ];
    // Let each open resolve settings before the first session becomes visible.
    await finishedSite({ kind: "server", url: "http://localhost:6333/" }, []).opened;
    pending.resolve(siteTab("first", "http://localhost:5173/rooms"));
    await Promise.all([original, ...others]);
    expect(openPreview).toHaveBeenCalledTimes(4);
  });
  it("returns to the existing site tab and reloads it without replacing an unrelated tab or route", async () => {
    vi.spyOn(previewRuntime, "previewRuntimeFor").mockReturnValue("server");
    const url = "http://127.0.0.1:5173/";
    const site = {
      ...snapshot,
      runtime: "server" as const,
      navStatus: { _tag: "Loading" as const, url: url + "cat", title: "Cat" },
    };
    applyPreviewServerSnapshot(threadRef, site);
    applyPreviewServerSnapshot(threadRef, { ...snapshot, tabId: "other" });
    const openPreview = vi.fn(async () => AsyncResult.success(snapshot));
    const reloadServerTab = vi.fn(async () => true);
    const input = {
      ref: threadRef,
      target: { kind: "server" as const, url },
      position: "beside" as const,
      openPreview,
      reloadServerTab,
    };
    expect(await openFinishedSite({ ...input, active: () => false })).toBeNull();
    expect(reloadServerTab).not.toHaveBeenCalled();
    expect(readThreadPreviewState(threadRef).activeTabId).toBe("other");
    {
      using handoff = new DisposableStack();
      const runtimeId = previewRuntimeTabId(
        threadRef,
        readThreadPreviewState(threadRef).serverEpoch,
        site.tabId,
      );
      handoff.defer(
        useRightPanelStore.subscribe(() => handoff.defer(guardControlledStream(runtimeId))),
      );
      expect(await openFinishedSite({ ...input, active: () => true })).toEqual({
        controlled: true,
      });
      expect(reloadServerTab).not.toHaveBeenCalled();
      expect(openPreview).not.toHaveBeenCalled();
    }
    expect(await openFinishedSite({ ...input, active: () => true })).toBe(site.tabId);
    expect(openPreview).not.toHaveBeenCalled();
    expect(reloadServerTab).toHaveBeenCalledExactlyOnceWith(site);
    expect(readThreadPreviewState(threadRef).activeTabId).toBe(site.tabId);
    expect(Object.keys(readThreadPreviewState(threadRef).sessions)).toHaveLength(2);
    reloadServerTab.mockResolvedValue(false);
    expect(await openFinishedSite({ ...input, active: () => true })).toBeNull();
    expect(openPreview).not.toHaveBeenCalled();
  });
  it("uses the explicitly requested live route when sibling pages share a server", async () => {
    const target = { kind: "server" as const, url: "http://localhost:5173/book" };
    applyPreviewServerSnapshot(threadRef, siteTab("book", target.url));
    applyPreviewServerSnapshot(threadRef, siteTab("rooms", "http://localhost:5173/rooms"));
    const attempt = finishedSite(target, [savedVersion({ tabId: "rooms", route: "/rooms" })]);
    expect(await attempt.opened).toBe("book");
    expect(attempt.openPreview).not.toHaveBeenCalled();
  });
  it("follows the last version's tab to its server's new port and keeps the tab's page", async () => {
    applyPreviewServerSnapshot(threadRef, siteTab("site", "http://localhost:5173/cat"));
    applyPreviewServerSnapshot(threadRef, siteTab("other", "http://localhost:5173/"));
    const { opened, openPreview } = finishedSite(
      { kind: "server", url: "http://127.0.0.1:5174/" },
      [savedVersion({ tabId: "site", port: 5173 })],
    );
    expect(await opened).toBe("site");
    expect(openPreview).not.toHaveBeenCalled();
    expect(bridge.navigate).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      "http://localhost:5174/cat",
    );
    expect(readThreadPreviewState(threadRef).activeTabId).toBe("site");
    const unclear = finishedSite({ kind: "server", url: "http://localhost:5175/" }, [
      savedVersion({ tabId: "closed", port: 5173 }),
    ]);
    expect(await unclear.opened).toEqual({ ambiguous: true });
    expect(unclear.openPreview).not.toHaveBeenCalled();
    expect(bridge.navigate).toHaveBeenCalledTimes(1);
  });
  it("opens a new tab in the last version's profile and on its page", async () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
    });
    applyPreviewServerSnapshot(threadRef, siteTab("default", "http://127.0.0.1:5174/"));
    const { opened, openPreview } = finishedSite(
      { kind: "server", url: "http://127.0.0.1:5174/" },
      [savedVersion({ tabId: "closed", profileId: "work", route: "/cat" })],
    );
    expect(await opened).toBe("new");
    expect(openPreview).toHaveBeenCalledExactlyOnceWith({
      environmentId: threadRef.environmentId,
      input: expect.objectContaining({ url: "http://127.0.0.1:5174/cat", profileId: "work" }),
    });
    expect(bridge.refresh).not.toHaveBeenCalled();
  });
  it("opens the tab's page in a new tab when a streamed tab can't follow its server", async () => {
    vi.spyOn(previewRuntime, "previewRuntimeFor").mockReturnValue("server");
    applyPreviewServerSnapshot(
      threadRef,
      siteTab("site", "http://localhost:5173/cat", { runtime: "server" }),
    );
    const { opened, openPreview, reloadServerTab } = finishedSite(
      { kind: "server", url: "http://127.0.0.1:5174/" },
      [savedVersion({ tabId: "site", port: 5173, runtime: "server" })],
    );
    expect(await opened).toBe("new");
    expect(reloadServerTab).not.toHaveBeenCalled();
    expect(openPreview).toHaveBeenCalledExactlyOnceWith({
      environmentId: threadRef.environmentId,
      input: expect.objectContaining({ url: "http://localhost:5174/cat", runtime: "server" }),
    });
  });
  it("opens a finished site's closed panel at the chosen position and never resizes an open one", () => {
    const expanded = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef)
        .maximized === true;
    const openTab = () => useRightPanelStore.getState().openBrowser(threadRef, "site");

    showFinishedPreview(threadRef, "expanded", openTab);
    expect(expanded()).toBe(true);
    showFinishedPreview(threadRef, "beside", openTab);
    expect(expanded()).toBe(true);

    useRightPanelStore.getState().close(threadRef);
    showFinishedPreview(threadRef, "beside", () => undefined);
    expect(expanded()).toBe(true);
    // A panel last left expanded still opens beside the chat, so the composer stays in view.
    showFinishedPreview(threadRef, "beside", openTab);
    expect(expanded()).toBe(false);
    showFinishedPreview(threadRef, "expanded", openTab);
    expect(expanded()).toBe(false);
  });
  it("duplicates a browser beside its source using its URL, profile, viewport and runtime", async () => {
    const source: PreviewSessionSnapshot = {
      ...snapshot,
      profileId: "work",
      viewport: { _tag: "freeform", width: 800, height: 600 },
      runtime: "server",
    };
    const panels = useRightPanelStore.getState();
    panels.openBrowser(threadRef, source.tabId);
    panels.openBrowser(threadRef, "other-tab");
    const openPreview = vi.fn(async () =>
      AsyncResult.success({ ...source, tabId: "duplicate-tab" }),
    );

    await addBrowserSurface({ threadRef, openPreview, duplicateFrom: source });

    expect(openPreview).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        url: "https://t3.chat/",
        profileId: "work",
        viewport: source.viewport,
        runtime: "server",
        zoomFactor: 1,
        colorScheme: "system",
      },
    });
    const state = useRightPanelStore.getState();
    expect(Object.values(state.byThreadKey)[0]?.surfaces.map((surface) => surface.id)).toEqual([
      `browser:${source.tabId}`,
      "browser:duplicate-tab",
      "browser:other-tab",
    ]);
    expect(selectActiveRightPanelSurface(state.byThreadKey, threadRef)?.id).toBe(
      "browser:duplicate-tab",
    );

    const failed = await addBrowserSurface({
      threadRef,
      duplicateFrom: source,
      openPreview: async () => AsyncResult.failure(Cause.fail(new Error("offline"))),
    });
    expect(failed._tag).toBe("Failure");
    expect(useRightPanelStore.getState().byThreadKey).toBe(state.byThreadKey);

    vi.spyOn(previewRuntime, "previewRuntimeFor").mockReturnValue("server");
    const clientRendered = { ...source, runtime: undefined };
    await addBrowserSurface({ threadRef, openPreview, duplicateFrom: clientRendered });
    expect(openPreview).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.not.objectContaining({ runtime: expect.anything() }),
    });
  });

  it.each(["session", "link"] as const)(
    "does not open a %s with unread settings and uses the saved profile on retry",
    async (entryPoint) => {
      const failure = new Error("Settings read failed");
      vi.spyOn(browserDefaults, "resolveBrowserDefaults").mockRejectedValueOnce(failure);
      const viewport = { _tag: "freeform", width: 1280, height: 720 } as const;
      __setClientSettingsForTests({
        ...DEFAULT_CLIENT_SETTINGS,
        browserDefaultViewport: viewport,
        browserDefaultProfileId: "work",
        browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
      });
      const openPreview = vi.fn(async () => AsyncResult.success(snapshot));
      const input = { openPreview, threadRef, url: "https://t3.chat/" };
      const open = entryPoint === "session" ? openPreviewSession : openUrlInPreview;

      const result = await open(input);

      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(Cause.squash(result.cause)).toBeInstanceOf(BrowserSettingsReadError);
        expect(Cause.squash(result.cause)).toMatchObject({ cause: failure });
      }
      expect(openPreview).not.toHaveBeenCalled();
      expect(readThreadPreviewState(threadRef).snapshot).toBeNull();
      expect(readThreadPreviewState(threadRef).recentlySeenUrls).toEqual([]);

      await expect(open(input)).resolves.toMatchObject({ _tag: "Success" });
      expect(openPreview).toHaveBeenCalledExactlyOnceWith({
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          url: input.url,
          viewport,
          profileId: "work",
        },
      });
    },
  );
});

describe("finishedVersionTarget", () => {
  const signed = (folder: string, page: string) =>
    `http://127.0.0.1:3773/api/assets/${Base64Url.encode(
      JSON.stringify({
        kind: "workspace-file",
        workspaceRoot: "/repo",
        baseRelativePath: folder,
        expiresAt: 0,
      }),
    )}.signature/${page}`;
  it("joins overlapping captures of one file across fresh signatures", async () => {
    const target = { kind: "file" as const, path: "cat.html", url: signed(".", "cat.html") };
    const first = finishedSite(target, []);
    const next = finishedSite({ ...target, url: target.url.replace(".signature", ".renewed") }, []);
    expect(await Promise.all([first.opened, next.opened])).toEqual(["new", "new"]);
    expect(first.openPreview).toHaveBeenCalledOnce();
    expect(next.openPreview).not.toHaveBeenCalled();
    const current = siteTab("user", target.url);
    applyPreviewServerSnapshot(threadRef, current);
    applyPreviewDesktopState(threadRef, current.tabId, {
      navStatus: current.navStatus,
      controller: "human",
    } as DesktopPreviewOverlay);
    const controlled = finishedSite(
      { ...target, url: target.url.replace(".signature", ".renewed") },
      [],
    );
    expect(await controlled.opened).toEqual({ controlled: true });
    expect(controlled.openPreview).not.toHaveBeenCalled();
    expect(bridge.navigate).not.toHaveBeenCalled();
    expect(bridge.refresh).not.toHaveBeenCalled();
  });
  it("navigates the prior version's tab to the edited file and opens that file if closed", async () => {
    const target = { kind: "file" as const, path: "voxel.html", url: signed(".", "voxel.html") };
    const versions = [savedVersion({ port: null, route: "/index.html" })];
    const fresh = finishedSite(target, versions);
    expect(await fresh.opened).toBe("new");
    expect(fresh.openPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ url: target.url }),
      }),
    );
    applyPreviewServerSnapshot(threadRef, siteTab("site", signed(".", "index.html")));
    const reused = finishedSite(target, versions);
    expect(await reused.opened).toBe("site");
    expect(bridge.navigate).toHaveBeenCalledWith(expect.any(String), target.url);
  });
  it.each([
    [{ kind: "server", url: "http://127.0.0.1:5173/cat?token=1#top" }, "", "/cat", 5173],
    [{ kind: "server", url: "http://localhost/" }, "site", "/", 80],
    [{ kind: "server", url: "https://example.com/" }, "", null, null],
    [
      { kind: "file", path: "site/index.html", url: signed("site", "about%20us.html") },
      "site",
      "/about%20us.html",
      null,
    ],
    [
      { kind: "file", path: "site/index.html", url: signed("site\\blog", "a.html") },
      "site",
      "/blog/a.html",
      null,
    ],
    [
      { kind: "file", path: "other/index.html", url: signed("other", "index.html") },
      "site",
      null,
      null,
    ],
    [
      { kind: "file", path: "site\\index.html", url: "http://127.0.0.1:3773/x" },
      "site",
      "/index.html",
      null,
    ],
    [
      { kind: "file", path: "/repo/site/index.html", url: "http://127.0.0.1:3773/x" },
      "site",
      null,
      null,
    ],
    [
      { kind: "file", path: "site/../index.html", url: "http://127.0.0.1:3773/x" },
      "site",
      null,
      null,
    ],
  ] as const)("records %j in site %j as route %j on port %j", (target, root, route, port) => {
    expect(finishedVersionTarget(target, root)).toEqual(route === null ? null : { route, port });
  });
});

describe("openUrlInPreview from a link", () => {
  it.each([
    ["desktop", { refreshed: 1, adjusted: 0 }],
    ["server", { refreshed: 0, adjusted: 1 }],
  ] as const)(
    "returns a repeated link to its %s tab and opens a separate tab only when asked",
    async (runtime, reloads) => {
      vi.spyOn(previewRuntime, "previewRuntimeFor").mockReturnValue(
        runtime === "server" ? "server" : undefined,
      );
      applyPreviewServerSnapshot(threadRef, siteTab("site", "http://127.0.0.1:5173/", { runtime }));
      applyPreviewServerSnapshot(threadRef, { ...snapshot, tabId: "other" });
      const openPreview = vi.fn(async () => AsyncResult.success({ ...snapshot, tabId: "new" }));
      const adjustPreview = vi.fn<AdjustPreviewMutation>(async () => AsyncResult.success(snapshot));
      const link = { threadRef, url: "http://localhost:5173/", openPreview, adjustPreview };

      await expect(openUrlInPreview({ ...link, reuse: true })).resolves.toMatchObject({
        _tag: "Success",
      });
      expect(openPreview).not.toHaveBeenCalled();
      expect(readThreadPreviewState(threadRef).activeTabId).toBe("site");
      expect({
        refreshed: bridge.refresh.mock.calls.length,
        adjusted: adjustPreview.mock.calls.length,
      }).toEqual(reloads);
      expect(adjustPreview.mock.calls[0]?.[0]?.input ?? null).toEqual(
        runtime === "server"
          ? { threadId: threadRef.threadId, tabId: "site", hardReload: true }
          : null,
      );

      await openUrlInPreview(link);
      expect(openPreview).toHaveBeenCalledOnce();
    },
  );

  it.each(["link"] as const)(
    "opens a side chat's %s in the parent's browser panel after the pane unmounts",
    async (entryPoint) => {
      const sideChatRef = { ...threadRef, threadId: "side-chat" as ScopedThreadRef["threadId"] };
      const unhost = hostRightPanel(sideChatRef, threadRef);
      const openPreview = vi.fn(async () => AsyncResult.success(snapshot));
      vi.spyOn(previewRuntime, "isPreviewAvailableFor").mockReturnValue(true);
      vi.spyOn(browserDefaults, "resolveBrowserDefaults").mockImplementation(async () => {
        unhost();
        return browserDefaults.getBrowserDefaults();
      });

      if (entryPoint === "link") {
        await openUrlInPreview({ openPreview, threadRef: sideChatRef, url: "https://t3.chat/" });
      } else {
        await openFileInPreview({
          threadRef: sideChatRef,
          filePath: "/repo/index.html",
          workspaceRoot: "/repo",
          httpBaseUrl: "http://localhost:3000",
          createAssetUrl: async () => {
            unhost();
            return AsyncResult.success({ relativeUrl: "/assets/index.html", expiresAt: 0 });
          },
          openPreview,
        });
      }

      expect(openPreview).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({ threadId: threadRef.threadId }),
        }),
      );
      expect(readThreadPreviewState(threadRef).activeTabId).toBe(snapshot.tabId);
      expect(readThreadPreviewState(sideChatRef).sessions).toEqual({});
      expect(
        selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef)?.kind,
      ).toBe("preview");
    },
  );

  // regression: #16961 a background link open switched the active preview tab
  it("keeps the current tab active for a background open", async () => {
    applyPreviewServerSnapshot(threadRef, { ...snapshot, tabId: "tab-current" });

    await openUrlInPreview({
      openPreview: async () => AsyncResult.success(snapshot),
      threadRef,
      url: "https://t3.chat/",
      background: true,
    });

    const state = readThreadPreviewState(threadRef);
    expect(state.activeTabId).toBe("tab-current");
    expect(Object.keys(state.sessions).toSorted()).toEqual(["tab-1", "tab-current"]);
  });
});
