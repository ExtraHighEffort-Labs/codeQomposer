import {
  ThreadId,
  type DiscoveredLocalServer,
  type PreviewSessionSnapshot,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import type { ThreadPreviewState } from "~/previewStateStore";
import { canCompareDesign, designServerUrl, localPreviewUrl } from "./DesignPreviewAction.logic";

const threadId = ThreadId.make("design");
const url = "http://localhost:5173/settings";
const tab: PreviewSessionSnapshot = {
  threadId,
  tabId: "page",
  runtime: "server",
  navStatus: { _tag: "Success", url, title: "Settings" },
  canGoForward: false,
  canGoBack: false,
  updatedAt: "2026-12-26T10:00:00Z",
};

function preview(session?: PreviewSessionSnapshot): ThreadPreviewState {
  return {
    activeTabId: session?.tabId ?? null,
    sessions: session ? { [session.tabId]: session } : {},
    suppressedTabIds: new Set(),
    closingTabIds: new Set(),
    snapshot: session ?? null,
    desktopByTabId: {},
    desktopOverlay: null,
    recentlySeenUrls: ["http://localhost:4000/unrelated"],
    listLoaded: true,
    serverEpoch: "epoch",
    serverRevision: 1,
  };
}

it("offers comparison only with a saved app version or a page Preview can save", () => {
  expect(canCompareDesign(threadId, false, preview())).toBe(false);
  expect(canCompareDesign(threadId, true, preview())).toBe(true);
  expect(canCompareDesign(threadId, false, preview(tab))).toBe(true);
  for (const session of [
    { ...tab, reveal: false },
    { ...tab, threadId: "other" },
    { ...tab, navStatus: { _tag: "Idle" } as const },
    { ...tab, navStatus: { _tag: "Loading", url, title: "" } as const },
    { ...tab, navStatus: { _tag: "Success", url: "https://example.org", title: "" } as const },
  ]) {
    expect(canCompareDesign(threadId, false, preview(session))).toBe(false);
  }
  expect(
    canCompareDesign(threadId, false, { ...preview(tab), closingTabIds: new Set(["page"]) }),
  ).toBe(false);
});

it("uses only an unambiguous local server owned by this thread and preserves the route", () => {
  const server: DiscoveredLocalServer = {
    host: "localhost",
    port: 5173,
    url,
    processName: "node",
    pid: 1,
    terminal: null,
    agent: { threadId },
  };
  expect(designServerUrl([server], threadId)).toBe(url);
  expect(designServerUrl([server], "other")).toBeNull();
  expect(
    designServerUrl([server, { ...server, port: 3000, url: "http://localhost:3000" }], threadId),
  ).toBeNull();
  expect(localPreviewUrl("localhost:5173/settings")).toBe(url);
  for (const input of [
    "https://localhost.example.org/",
    "http://localhost@external.test/",
    "http://user:password@localhost/",
    "javascript:alert(1)",
    "file:///index.html",
  ]) {
    expect(localPreviewUrl(input)).toBeNull();
  }
});
