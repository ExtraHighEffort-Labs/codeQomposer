import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  INCOGNITO_BROWSER_PROFILE_ID,
  ProjectId,
  ThreadId,
  type PreviewSessionSnapshot,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import type { ThreadPreviewState } from "../../previewStateStore";
import { makeThreadFixture } from "../../test-fixtures";
import { draftPreviewSite } from "./DraftHeroSite.logic";

it("keeps Preview in its own checkout and returns only the host of a successful, visible local tab", () => {
  const project = {
    environmentId: EnvironmentId.make("desktop"),
    projectId: ProjectId.make("project"),
  };
  const draft = scopeThreadRef(project.environmentId, ThreadId.make("draft"));
  const thread = makeThreadFixture({ ...project, id: ThreadId.make("work") });
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const tab: PreviewSessionSnapshot = {
    threadId: ref.threadId,
    tabId: "site",
    canGoBack: false,
    canGoForward: false,
    navStatus: {
      _tag: "Success",
      url: "http://user:password@localhost:3000/page?secret=key",
      title: "",
    },
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const state: ThreadPreviewState = {
    activeTabId: tab.tabId,
    sessions: { site: tab },
    suppressedTabIds: new Set(),
    closingTabIds: new Set(),
    snapshot: tab,
    desktopByTabId: {},
    desktopOverlay: null,
    recentlySeenUrls: [],
    listLoaded: true,
    serverEpoch: null,
    serverRevision: 1,
  };
  const sessions = { [scopedThreadKey(ref)]: state };
  const site = (overrides: Partial<PreviewSessionSnapshot>) =>
    draftPreviewSite(project, draft, null, [thread], {
      [scopedThreadKey(ref)]: { ...state, sessions: { site: { ...tab, ...overrides } } },
    });
  expect(site({})).toEqual({ ref, tabId: "site", host: "localhost:3000" });
  expect(site({ profileId: INCOGNITO_BROWSER_PROFILE_ID })).toBeNull();
  expect(site({ reveal: false })).toBeNull();
  expect(site({ navStatus: { _tag: "Idle" } })).toBeNull();
  expect(
    site({ navStatus: { _tag: "Success", url: "https://example.org/", title: "" } }),
  ).toBeNull();
  expect(draftPreviewSite(project, draft, "/worktree", [thread], sessions)).toBeNull();
  expect(
    draftPreviewSite(
      project,
      draft,
      null,
      [{ ...thread, projectId: ProjectId.make("other") }],
      sessions,
    ),
  ).toBeNull();
  expect(
    draftPreviewSite(
      project,
      scopeThreadRef(EnvironmentId.make("remote"), draft.threadId),
      null,
      [thread],
      sessions,
    ),
  ).toBeNull();
  expect(
    draftPreviewSite(project, draft, null, [thread], {
      [scopedThreadKey(ref)]: { ...state, suppressedTabIds: new Set(["site"]) },
    }),
  ).toBeNull();
});
