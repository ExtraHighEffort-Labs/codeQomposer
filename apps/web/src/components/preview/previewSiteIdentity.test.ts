import type { PreviewSessionSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import * as Base64Url from "effect/encoding/Base64Url";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { DesktopPreviewOverlay } from "~/previewStateStore";

import {
  findPreviewTab,
  previewRouteAt,
  sameBaselinePage,
  showInPreviewTab,
  unsavedLocalPage,
} from "./previewSiteIdentity";

const bridge = vi.hoisted(() => ({ refresh: vi.fn(), navigate: vi.fn() }));
vi.mock("./previewBridge", () => ({ previewBridge: bridge }));

const LATER = 4_102_444_800_000;
const threadRef = {
  environmentId: "local" as ScopedThreadRef["environmentId"],
  threadId: "thread-1" as ScopedThreadRef["threadId"],
};

// Mirrors the server's signed URLs: base64url JSON claims, then a signature that differs per open.
const fileUrl = (
  folder: string,
  page: string,
  signature = "old",
  { root = "/repo", expiresAt = LATER } = {},
) =>
  `http://127.0.0.1:3773/api/assets/${Base64Url.encode(
    JSON.stringify({
      version: 1,
      kind: "workspace-file",
      workspaceRoot: root,
      baseRelativePath: folder,
      entryFileName: "index.html",
      expiresAt,
    }),
  )}.${signature}/${page}`;

const tab = (
  tabId: string,
  url: string | null,
  extra: Partial<PreviewSessionSnapshot> = {},
): PreviewSessionSnapshot => ({
  threadId: threadRef.threadId,
  tabId,
  navStatus: url === null ? { _tag: "Idle" } : { _tag: "Success", url, title: "" },
  canGoBack: false,
  canGoForward: false,
  runtime: "desktop",
  profileId: "default",
  updatedAt: "2026-12-17T12:00:00.000Z",
  ...extra,
});

const stateOf = (
  tabs: readonly PreviewSessionSnapshot[],
  extra: {
    desktopByTabId?: Record<string, DesktopPreviewOverlay>;
    suppressed?: readonly string[];
    activeTabId?: string;
  } = {},
) => ({
  sessions: Object.fromEntries(tabs.map((entry) => [entry.tabId, entry])),
  desktopByTabId: extra.desktopByTabId ?? {},
  suppressedTabIds: new Set(extra.suppressed),
  activeTabId: extra.activeTabId ?? null,
  serverEpoch: "epoch-1",
});

const controlledBy = (controller: DesktopPreviewOverlay["controller"]) =>
  ({
    controller,
    navStatus: { _tag: "Success", url: "http://localhost:5173/", title: "" },
  }) as DesktopPreviewOverlay;

const find = (
  tabs: readonly PreviewSessionSnapshot[],
  url: string,
  match: "page" | "site" | "revision",
  extra: NonNullable<Parameters<typeof stateOf>[1]> & {
    previous?: Parameters<typeof findPreviewTab>[0]["previous"];
  } = {},
) => {
  const found = findPreviewTab({
    state: stateOf(tabs, extra),
    url,
    runtime: "desktop",
    profileId: "default",
    match,
    previous: extra.previous ?? null,
  });
  return found && "tab" in found ? { tabId: found.tab.tabId, url: found.url } : found;
};

beforeEach(() => {
  bridge.refresh.mockReset().mockResolvedValue(undefined);
  bridge.navigate.mockReset().mockResolvedValue(undefined);
});

describe("findPreviewTab", () => {
  it("finds a workspace file behind a fresh signature and keeps a site tab's page", () => {
    const tabs = [tab("site", fileUrl("site", "about.html#team"))];
    expect(find(tabs, fileUrl("site", "about.html", "new"), "page")).toEqual({
      tabId: "site",
      url: fileUrl("site", "about.html", "new"),
    });
    expect(find(tabs, fileUrl("site", "index.html", "new"), "page")).toBeNull();
    expect(find(tabs, fileUrl("site", "index.html", "new"), "site")).toEqual({
      tabId: "site",
      url: fileUrl("site", "about.html#team", "new"),
    });
    const previous = { tabId: "site", port: null, root: "site", route: "/index.html" };
    const revision = fileUrl("site", "voxel.html", "new");
    expect(find(tabs, revision, "revision", { previous })).toBeNull();
    const original = tab("site", fileUrl("site", "index.html"));
    expect(find([original], revision, "revision", { previous })).toEqual({
      tabId: "site",
      url: revision,
    });
    const overlay = { ...controlledBy("human"), navStatus: original.navStatus };
    expect(
      find([original], revision, "revision", {
        previous,
        desktopByTabId: { site: overlay },
      }),
    ).toBeNull();
    expect(
      find([tab("site", fileUrl("site", "index.html?draft=1"))], revision, "revision", {
        previous,
      }),
    ).toBeNull();
  });

  it.each([
    ["another checkout", fileUrl("site", "index.html", "old", { root: "/repo-worktree" })],
    ["another folder", fileUrl("other", "index.html")],
    ["a local server", "http://localhost:3773/site/index.html"],
  ])("keeps %s separate from a workspace site", (_name, url) => {
    expect(find([tab("site", url)], fileUrl("site", "index.html", "new"), "site")).toBeNull();
  });

  it("treats loopback aliases on one port as one site and keeps the tab's own address", () => {
    const tabs = [tab("site", "http://127.0.0.1:5173/cat")];
    expect(find(tabs, "http://localhost:5173/cat", "page")).toEqual({
      tabId: "site",
      url: "http://127.0.0.1:5173/cat",
    });
    expect(find(tabs, "http://localhost:5173/", "site")).toEqual({
      tabId: "site",
      url: "http://127.0.0.1:5173/cat",
    });
    expect(find(tabs, "http://localhost:5174/", "site")).toBeNull();
  });

  it.each(["http://localhost:5173/", "http://localhost:5173/cat#/settings"])(
    "leaves a tab on another page when a link asks for %s",
    (url) => {
      expect(find([tab("site", "http://localhost:5173/cat#/home")], url, "page")).toBeNull();
    },
  );

  it.each([
    ["another runtime", tab("site", "http://localhost:5173/", { runtime: "server" }), {}],
    ["another profile", tab("site", "http://localhost:5173/", { profileId: "work" }), {}],
    ["an agent's tab", tab("site", "http://localhost:5173/", { automationOwner: "agent" }), {}],
    ["a hidden tab", tab("site", "http://localhost:5173/", { reveal: false }), {}],
    ["a blank tab", tab("site", null), {}],
    ["a closing tab", tab("site", "http://localhost:5173/"), { suppressed: ["site"] }],
    [
      "a tab the user is using",
      tab("site", "http://localhost:5173/"),
      { desktopByTabId: { site: controlledBy("human") } },
    ],
    [
      "a tab the agent is driving",
      tab("site", "http://localhost:5173/"),
      { desktopByTabId: { site: controlledBy("agent") } },
    ],
  ])("never takes %s", (_name, entry, extra) => {
    expect(find([entry], "http://localhost:5173/", "site", extra)).toBeNull();
  });

  it("prefers the site's last tab, then the active tab", () => {
    const tabs = [tab("a", "http://localhost:5173/"), tab("b", "http://localhost:5173/x")];
    expect(find(tabs, "http://localhost:5173/", "site", { activeTabId: "a" })).toMatchObject({
      tabId: "a",
    });
    expect(
      find(tabs, "http://localhost:5173/", "site", {
        activeTabId: "a",
        previous: { tabId: "b", port: 5173 },
      }),
    ).toMatchObject({ tabId: "b" });
  });

  it("follows a site to its new port only when its tab is clear", () => {
    const tabs = [tab("a", "http://localhost:5173/"), tab("b", "http://localhost:5173/cat")];
    expect(
      find(tabs, "http://127.0.0.1:5174/", "site", { previous: { tabId: "b", port: 5173 } }),
    ).toEqual({ tabId: "b", url: "http://localhost:5174/cat" });
    const previous = { tabId: "closed", port: 5173 };
    expect(find(tabs, "http://127.0.0.1:5174/", "site", { previous })).toEqual({ ambiguous: true });
    expect(find(tabs.slice(1), "http://127.0.0.1:5174/", "site", { previous })).toEqual({
      tabId: "b",
      url: "http://localhost:5174/cat",
    });
    expect(find(tabs.slice(1), "http://127.0.0.1:5174/", "page", { previous })).toBeNull();
  });
});

describe("sameBaselinePage", () => {
  it("names a local page for a teammate without the secrets its address can hold", () => {
    expect(unsavedLocalPage("http://localhost:5173/shop?token=secret#key")).toEqual({
      version: null,
      root: "",
      route: "/shop",
      port: 5173,
    });
    expect(unsavedLocalPage("https://example.com/shop")).toBeNull();
    expect(unsavedLocalPage(fileUrl("", "index.html"))).toBeNull();
  });

  it("keeps a manual frame across file signature renewal without crossing pages", () => {
    const saved = fileUrl("site", "voxel.html");
    const renewed = fileUrl("site", "voxel.html", "new");
    expect(sameBaselinePage(saved, renewed)).toBe(true);
    for (const other of [
      fileUrl("site", "index.html"),
      fileUrl("site", "voxel.html", "new", { root: "/other" }),
      renewed.replace("127.0.0.1", "example.com"),
      renewed + "?draft=1",
      renewed + "#view",
    ])
      expect(sameBaselinePage(saved, other)).toBe(false);
  });
});

describe("previewRouteAt", () => {
  it.each([
    ["http://127.0.0.1:5174/?v=2", "", "/cat", "http://127.0.0.1:5174/cat"],
    [
      fileUrl("site", "index.html", "new"),
      "site",
      "/blog/first%20post.html",
      fileUrl("site", "blog/first%20post.html", "new"),
    ],
    [fileUrl("site/pages", "index.html", "new"), "site", "/about.html", null],
  ])("serves %s at the route a version recorded", (url, root, route, expected) => {
    expect(previewRouteAt(url, root, route)).toBe(expected);
  });
});

describe("showInPreviewTab", () => {
  const show = async (entry: PreviewSessionSnapshot, url: string, desktop = false) => {
    const reloadServerTab = vi.fn(async () => true);
    const state = stateOf(
      [entry],
      desktop ? { desktopByTabId: { [entry.tabId]: controlledBy("none") } } : {},
    );
    const shown = await showInPreviewTab({ threadRef, state, tab: entry, url, reloadServerTab });
    return { shown, reloaded: reloadServerTab.mock.calls.length > 0 };
  };

  it.each([
    ["its own page", "http://localhost:5173/cat", "http://localhost:5173/cat", true],
    [
      "a different revision page",
      fileUrl("site", "index.html"),
      fileUrl("site", "voxel.html", "new"),
      false,
    ],
    ["a server on a new port", "http://localhost:5173/cat", "http://localhost:5174/cat", false],
    [
      "a fresh signature while the old one still works",
      fileUrl("site", "index.html"),
      fileUrl("site", "index.html", "new"),
      true,
    ],
    [
      "a fresh signature after the old one expired",
      fileUrl("site", "index.html", "old", { expiresAt: 0 }),
      fileUrl("site", "index.html", "new"),
      false,
    ],
  ])("reloads a streamed tab for %s only when it can", async (_name, shownUrl, url, expected) => {
    expect(await show(tab("site", shownUrl, { runtime: "server" }), url)).toEqual({
      shown: expected,
      reloaded: expected,
    });
  });

  it("refreshes or navigates a desktop tab, and reports a tab the desktop no longer has", async () => {
    const entry = tab("site", "http://localhost:5173/");
    expect(await show(entry, "http://localhost:5173/")).toEqual({ shown: true, reloaded: false });
    expect(bridge.refresh).toHaveBeenCalledOnce();
    expect(await show(entry, "http://localhost:5174/", true)).toEqual({
      shown: true,
      reloaded: false,
    });
    expect(bridge.navigate).toHaveBeenCalledWith(expect.any(String), "http://localhost:5174/");
    bridge.navigate.mockRejectedValueOnce(new Error("No such tab"));
    expect((await show(entry, "http://localhost:5175/")).shown).toBe(false);
  });
});
