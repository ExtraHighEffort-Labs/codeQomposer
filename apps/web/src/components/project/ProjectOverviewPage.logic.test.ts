import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { derivePhysicalProjectKey } from "@t3tools/client-runtime/state/project-grouping";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  INCOGNITO_BROWSER_PROFILE_ID,
  type PreviewSessionSnapshot,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import type { ThreadPreviewState } from "../../previewStateStore";
import {
  activeProjectSite,
  projectCheckouts,
  projectHostName,
  projectToolTarget,
} from "./ProjectOverviewPage.logic";

function member(name: string, root = "/work/store"): SidebarProjectGroupMember {
  const project = { environmentId: EnvironmentId.make(name), workspaceRoot: root };
  return {
    ...project,
    id: ProjectId.make("store"),
    title: "Store",
    physicalProjectKey: derivePhysicalProjectKey(project),
    environmentLabel: "Studio",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

it("keeps matching ids and paths on different hosts separate even with a replaced project and a newer worktree chat", () => {
  const local = member("laptop");
  const remote = member("desktop");
  const previous = { ...remote, id: ProjectId.make("old") };
  const projects = [local, remote, previous];
  const threads = [remote, local, previous].map((project, index) =>
    makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      id: ThreadId.make(index === 2 ? "older" : "chat"),
      worktreePath: index === 0 ? "/work/feature" : null,
    }),
  );
  const group = projectCheckouts([local, remote], projects, threads, undefined);
  expect(group.selected).toBeUndefined();
  const [first, second, tree] = group.choices;
  expect(first?.threads).toEqual([threads[1]]);
  expect(second?.threads).toEqual([threads[2]]);
  expect(tree?.threads).toEqual([threads[0]]);
  const groups = [{ projectKey: "store", memberProjects: [local, remote] }];
  const target = projectToolTarget(groups, previous);
  expect(target).toEqual({ projectKey: "store", checkout: second!.key });
  expect(
    projectCheckouts([remote, local], projects, threads, target?.checkout).selected?.member,
  ).toBe(remote);
  expect(projectToolTarget(groups, member("desktop", "/work/other"))).toBeUndefined();
  expect(projectCheckouts([local], [local], threads, target?.checkout).selected).toBeUndefined();
  const chosen = projectCheckouts([remote, local], projects, threads.toReversed(), tree!.key);
  expect(chosen.selected?.threads).toEqual([threads[0]]);
  expect(projectCheckouts([local], [local], threads, tree!.key).selected).toBeUndefined();
  expect(
    projectCheckouts(
      [{ ...remote, archivedAt: "2026-12-01T00:00:00Z" }, local],
      projects,
      threads,
      undefined,
    ).selected?.member,
  ).toBe(local);
  const hosts = [local, remote].map(({ environmentId }) => ({ environmentId, label: "Studio" }));
  expect(projectHostName(remote, hosts)).not.toBe(projectHostName(local, hosts));
});

it("keeps a Windows worktree selected across spelling changes and distinguishes its siblings", () => {
  const local = member("desktop", "C:\\Work\\Store");
  const threads = ["C:\\Work\\Store-wt", "c:/work/store-WT/", "C:\\Work\\Store-wt2"].map(
    (worktreePath, index) =>
      makeThreadFixture({
        environmentId: local.environmentId,
        projectId: local.id,
        id: ThreadId.make("chat-" + index),
        worktreePath,
      }),
  );
  const prior = JSON.stringify([local.physicalProjectKey, threads[0]!.worktreePath]);
  const group = projectCheckouts([local], [local], threads, prior);
  expect(group.choices).toHaveLength(3);
  expect(group.selected?.threads).toEqual(threads.slice(0, 2));
  const remaining = projectCheckouts([local], [local], threads.slice(1), group.selected!.key);
  expect(remaining.selected?.threads).toEqual([threads[1]]);
});

it("opens the exact active tab of an older checkout chat without publishing a private, hidden or closing site", () => {
  const local = member("laptop");
  const remote = member("desktop");
  const threads = ["private", "hidden", "closing", "visible"].map((id) =>
    makeThreadFixture({ id: ThreadId.make(id), environmentId: local.environmentId }),
  );
  const sessions: Record<string, ThreadPreviewState> = {};
  for (const thread of threads) {
    const tab: PreviewSessionSnapshot = {
      threadId: thread.id,
      tabId: "tab_a",
      canGoBack: false,
      canGoForward: false,
      navStatus: {
        _tag: "Success",
        url: "http://user:password@localhost:8080/private?token=secret#fragment",
        title: "",
      },
      updatedAt: "2026-01-01T00:00:00Z",
      ...(thread.id === "private" ? { profileId: INCOGNITO_BROWSER_PROFILE_ID } : {}),
      reveal: thread.id !== "hidden",
    };
    sessions[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))] = {
      snapshot: tab,
      activeTabId: tab.tabId,
      sessions: { [tab.tabId]: tab },
      suppressedTabIds: new Set(thread.id === "closing" ? [tab.tabId] : []),
      closingTabIds: new Set(),
      desktopByTabId: {},
      desktopOverlay: null,
      recentlySeenUrls: [],
      listLoaded: true,
      serverEpoch: null,
      serverRevision: 1,
    };
  }
  expect(activeProjectSite(threads, sessions)).toMatchObject({
    host: "localhost:8080",
    ref: { environmentId: local.environmentId, threadId: "visible" },
    tab: { tabId: "tab_a" },
  });
  expect(activeProjectSite(threads.slice(0, 3), sessions)).toBeNull();
  expect(
    activeProjectSite([{ ...threads[3]!, environmentId: remote.environmentId }], sessions),
  ).toBeNull();
});
