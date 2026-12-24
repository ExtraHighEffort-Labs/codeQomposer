import {
  INCOGNITO_BROWSER_PROFILE_ID,
  RunId,
  ThreadId,
  type PreviewSessionSnapshot,
  type PreviewVersion,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import type { ThreadPreviewState } from "~/previewStateStore";
import {
  comparisonLiveTab,
  comparisonStart,
  livePageViewport,
  pairedPoint,
} from "./ModelLivePreview.logic";

const version: PreviewVersion = {
  id: "v1",
  threadId: ThreadId.make("menu"),
  tabId: "page",
  runtime: "server",
  siteKey: "menu-main",
  root: "",
  route: "/",
  port: 5173,
  runId: RunId.make("run"),
  profileId: null,
  version: 1,
  scrollX: 0,
  scrollY: 0,
  width: 1280,
  height: 800,
  branch: "main",
  checkpoint: null,
  createdAt: "2026-12-17T12:04:15.618Z",
};

function tab(fields: Partial<PreviewSessionSnapshot> = {}): PreviewSessionSnapshot {
  return {
    tabId: "page",
    threadId: version.threadId,
    runtime: "server",
    navStatus: { _tag: "Success", url: "http://localhost:5173/", title: "Menu" },
    canGoForward: false,
    canGoBack: false,
    updatedAt: version.createdAt,
    ...fields,
  };
}

function state(...tabs: PreviewSessionSnapshot[]): ThreadPreviewState {
  return {
    activeTabId: null,
    sessions: Object.fromEntries(tabs.map((entry) => [entry.tabId, entry])),
    suppressedTabIds: new Set(),
    closingTabIds: new Set(),
    snapshot: null,
    desktopByTabId: {},
    desktopOverlay: null,
    recentlySeenUrls: [],
    listLoaded: true,
    serverEpoch: "epoch",
    serverRevision: 1,
  };
}

const shown = (url: string) => ({ _tag: "Success" as const, url, title: "" });
const live = (input: Partial<Parameters<typeof comparisonLiveTab>[0]>) =>
  comparisonLiveTab({
    version,
    versions: [version],
    runId: version.runId,
    state: state(tab()),
    openedTabId: null,
    ...input,
  });

it.each<[string, Partial<PreviewSessionSnapshot>]>([
  ["its start address", {}],
  ["a followed link", { navStatus: shown("http://localhost:5173/book") }],
  ["a jump inside the page", { navStatus: shown("http://localhost:5173/#order") }],
  ["a search", { navStatus: shown("http://localhost:5173/?q=soup") }],
  ["another site", { navStatus: shown("https://example.com/") }],
  [
    "a page still loading",
    { navStatus: { _tag: "Loading", url: "http://localhost:5173/book", title: "" } },
  ],
  [
    "a page that failed",
    {
      navStatus: {
        _tag: "LoadFailed",
        url: "http://localhost:5173/",
        title: "",
        code: -102,
        description: "ERR_CONNECTION_REFUSED",
      },
    },
  ],
])("keeps a result's page live on %s", (_where, fields) => {
  expect(live({ state: state(tab(fields)) })).toBe("page");
});

it.each<[string, Partial<Parameters<typeof comparisonLiveTab>[0]>]>([
  ["no saved version", { version: null }],
  ["another run's version", { runId: RunId.make("later") }],
  ["a closed tab", { state: state() }],
  [
    "a tab this window is closing",
    { state: { ...state(tab()), suppressedTabIds: new Set(["page"]) } },
  ],
  ["an empty tab", { state: state(tab({ navStatus: { _tag: "Idle" } })) }],
  ["another conversation's tab", { state: state(tab({ threadId: "other" })) }],
  ["a desktop tab", { state: state(tab({ runtime: "desktop" })) }],
  ["an incognito tab", { state: state(tab({ profileId: INCOGNITO_BROWSER_PROFILE_ID })) }],
  [
    "a tab that has since saved a newer version",
    { versions: [{ ...version, id: "v2", version: 2, runId: RunId.make("later") }, version] },
  ],
])("has no live page for %s", (_why, input) => {
  expect(live(input)).toBeNull();
});

it("prefers the page Compare opened, until that tab closes", () => {
  const opened = tab({ tabId: "opened" });
  expect(live({ openedTabId: "opened", state: state(tab(), opened) })).toBe("opened");
  expect(live({ openedTabId: "opened", state: state(opened) })).toBe("opened");
  expect(live({ openedTabId: "opened" })).toBe("page");
});

it("goes back to where the result starts on the port its site uses now, and never guesses on another site", () => {
  const menu = { ...version, route: "/menu" };
  expect(comparisonStart("http://127.0.0.1:5180/book?q=1#top", menu)).toBe(
    "http://127.0.0.1:5180/menu",
  );
  expect(comparisonStart("https://example.com/", menu)).toBeNull();
  expect(comparisonStart("http://localhost:5173/", { ...menu, port: null })).toBeNull();
});

it("lays a live page out at the saved picture's size whatever the tab's zoom", () => {
  expect(livePageViewport("saved", version, 1)).toMatchObject({ width: 1280, height: 800 });
  expect(livePageViewport("saved", version, 0.5)).toMatchObject({ width: 640, height: 400 });
  expect(livePageViewport("saved", version, 5)).toMatchObject({ width: 3840, height: 2160 });
});

it("keeps the wheel over the corresponding nested scroller after a split reflows", () => {
  const left = { left: 120, top: 70, width: 460, height: 620 };
  const below = { left: 38, top: 510, width: 420, height: 260 };
  const point = { clientX: 465, clientY: 225 };
  expect(pairedPoint(point, left, below)).toEqual({ clientX: 353, clientY: 575 });
  expect(pairedPoint(point, left, { ...below, width: 0 })).toBeNull();
  expect(pairedPoint(point, { ...left, height: 0 }, below)).toBeNull();
});
