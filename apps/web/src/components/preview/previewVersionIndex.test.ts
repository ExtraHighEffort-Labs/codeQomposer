import {
  INCOGNITO_BROWSER_PROFILE_ID,
  MessageId,
  RunId,
  ThreadId,
  type PreviewSessionSnapshot,
  type PreviewVersion,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import type { ThreadPreviewState } from "~/previewStateStore";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { indexPreviewVersions, previewVersionRows, versionTabMatches } from "./previewVersionIndex";

const original: PreviewVersion = {
  id: "first",
  threadId: ThreadId.make("inn"),
  tabId: "page",
  runtime: "server",
  siteKey: "inn-main",
  root: "",
  route: "/",
  port: 5173,
  runId: RunId.make("a"),
  profileId: null,
  version: 1,
  scrollX: 0,
  scrollY: 0,
  width: 1280,
  height: 820,
  branch: "main",
  checkpoint: null,
  createdAt: "2026-12-17T12:04:15.618Z",
};
const revision = { ...original, id: "second", version: 2, runId: RunId.make("b") };

function page(fields: Partial<PreviewSessionSnapshot> = {}): ThreadPreviewState {
  const snapshot: PreviewSessionSnapshot = {
    tabId: "page",
    threadId: original.threadId,
    runtime: "server",
    navStatus: { _tag: "Success", url: "http://localhost:5173/", title: "Inn" },
    canGoForward: false,
    canGoBack: false,
    updatedAt: original.createdAt,
    ...fields,
  };
  return {
    activeTabId: "page",
    sessions: { page: snapshot },
    suppressedTabIds: new Set(),
    closingTabIds: new Set(),
    snapshot,
    desktopByTabId: {},
    desktopOverlay: null,
    recentlySeenUrls: [],
    listLoaded: true,
    serverEpoch: "epoch",
    serverRevision: 1,
  };
}

it("compares the last working captures across gaps, port changes and interleaved pages", () => {
  const about = {
    ...original,
    id: "about",
    runId: RunId.make("c"),
    siteKey: "about",
    route: "/about",
  };
  const old = { ...original, port: 5174 };
  const index = indexPreviewVersions([revision, about, old], page(), null);
  expect(index.previous.get(revision.id)).toBe(old);
  expect(index.liveTabs.get("page")).toBe(revision);
  expect(index.sites.get("inn-main")).toEqual([revision, old]);
  expect(
    indexPreviewVersions([{ ...revision, version: 3 }, about, old], page(), null).previous.get(
      revision.id,
    ),
  ).toBe(old);
  expect(indexPreviewVersions([about, revision, old], page(), null).liveTabs.size).toBe(0);
});

it("never marks a different route, profile, thread, runtime or failed navigation live", () => {
  for (const mismatch of [
    { runtime: "desktop" },
    { profileId: INCOGNITO_BROWSER_PROFILE_ID },
    { profileId: "second" },
    { threadId: "clay" },
    {
      navStatus: {
        _tag: "LoadFailed",
        code: 404,
        url: "http://localhost:5173/",
        description: "Missing",
        title: "",
      },
    },
    ...[
      "http://localhost:5174/",
      "http://localhost:5173/book",
      "http://example.com:5173/",
      "http://localhost:5173/?key=private",
    ].map((url) => ({ navStatus: { _tag: "Success" as const, url, title: "" } })),
  ] satisfies Partial<PreviewSessionSnapshot>[]) {
    expect(versionTabMatches(original, page(mismatch), null)).toBe(false);
  }
  expect(
    versionTabMatches(original, { ...page(), suppressedTabIds: new Set(["page"]) }, null),
  ).toBe(false);
});

it("matches a workspace file on its own origin without saving its access URL", () => {
  const file = { ...original, port: null, root: "north", route: "/inn.html" };
  const token = btoa(
    JSON.stringify({
      kind: "workspace-file",
      workspaceRoot: "/project",
      baseRelativePath: "north",
      expiresAt: 4_102_444_800_000,
    }),
  ).replace(/=+$/, "");
  const snapshot = page({
    navStatus: {
      _tag: "Success",
      url: `https://host.example/api/assets/${token}.sig/inn.html`,
      title: "",
    },
  });
  expect(versionTabMatches(file, snapshot, "https://host.example")).toBe(true);
  expect(versionTabMatches(file, snapshot, "https://other.example")).toBe(false);
  expect(
    versionTabMatches({ ...file, route: "/book.html" }, snapshot, "https://host.example"),
  ).toBe(false);
  expect(versionTabMatches({ ...file, root: "south" }, snapshot, "https://host.example")).toBe(
    false,
  );
});

it("attaches one card to the last visible row of its own turn, including split replies", () => {
  const message = (id: string, runId: RunId, role: "user" | "assistant"): MessagesTimelineRow => ({
    kind: "message",
    id,
    createdAt: original.createdAt,
    message: {
      id: MessageId.make(id),
      text: id,
      role,
      runId,
      createdAt: original.createdAt,
      updatedAt: original.createdAt,
      streaming: false,
    },
    showAssistantMeta: role === "assistant",
    showAssistantCopyButton: false,
    assistantCopyStreaming: false,
  });
  const rows = [
    message("prompt", original.runId, "user"),
    message("part", original.runId, "assistant"),
    message("final", original.runId, "assistant"),
    message("edit", revision.runId, "user"),
  ];
  const index = indexPreviewVersions([revision, original], page(), null);
  expect(previewVersionRows(rows, index.byRun)).toEqual(
    new Map([
      ["final", original],
      ["edit", revision],
    ]),
  );
});
