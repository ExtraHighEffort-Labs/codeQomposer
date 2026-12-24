import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, SourceControlProviderKind, ThreadId } from "@t3tools/contracts";
import { planProjectRemoval } from "@t3tools/client-runtime/state/projects";

import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import type { Project } from "../../types";
import {
  planRemovalReview,
  removalChoices,
  removalReviewKey,
  scopeProjectSettingsGroup,
} from "./ProjectSettingsPanel.logic";

const localEnvironmentId = EnvironmentId.make("local");
const remoteEnvironmentId = EnvironmentId.make("remote");
const customIcon = { kind: "lucide", name: "cloud", color: "red" } as const;

function makeProject(environmentId: EnvironmentId, overrides: Partial<Project> = {}): Project {
  return {
    environmentId,
    id: ProjectId.make(`${environmentId}-project`),
    title: "repo",
    workspaceRoot: `/${environmentId}/repo`,
    repositoryIdentity: {
      canonicalKey: "github.com/owner/repo",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/owner/repo.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "owner",
      name: "repo",
      displayName: "owner/repo",
    },
    defaultModelSelection: null,
    faviconPath: null,
    projectIcon: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function projectGroup(projects: Project[]) {
  return buildSidebarProjectSnapshots({
    projects,
    settings: { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} },
    primaryEnvironmentId: localEnvironmentId,
    resolveEnvironmentLabel: (id) => id,
  })[0]!;
}

describe("scopeProjectSettingsGroup", () => {
  it.each([[remoteEnvironmentId, "local-project"]])(
    "uses the complete selected checkout identity for %s/%s",
    (environmentId, id) => {
      const local = makeProject(localEnvironmentId, { projectIcon: customIcon });
      const selected = makeProject(environmentId, {
        id: ProjectId.make(id),
        title: "Selected checkout",
        workspaceRoot: "/selected/repo",
        faviconPath: "selected.svg",
        projectIcon: null,
      });
      const group = projectGroup([local, selected]);
      const members = group.memberProjects.filter(
        (member) => member.environmentId === selected.environmentId && member.id === selected.id,
      );
      const scoped = scopeProjectSettingsGroup(group, members);

      expect(scoped).toMatchObject(selected);
      expect(scoped.memberProjects).toBe(members);
      expect(scoped.memberProjects).toMatchObject([selected]);
      expect(group).toMatchObject(local);
    },
  );

  it.each([1, 2])("names a scope of %i renamed checkouts after its own members", (count) => {
    const local = makeProject(localEnvironmentId, { title: "My App", hasCustomTitle: true });
    const remotes = Array.from({ length: count }, (_, index) =>
      makeProject(remoteEnvironmentId, {
        id: ProjectId.make(`remote-project-${index}`),
        workspaceRoot: `/remote/repo-${index}`,
        title: "Remote App",
        hasCustomTitle: true,
      }),
    );
    const group = projectGroup([local, ...remotes]);
    const members = group.memberProjects.filter(
      (member) => member.environmentId === remoteEnvironmentId,
    );

    expect(group.displayName).toBe("owner/repo");
    expect(scopeProjectSettingsGroup(group, members).displayName).toBe("Remote App");
    expect(scopeProjectSettingsGroup(group, group.memberProjects).displayName).toBe("owner/repo");
  });
});

describe("project removal confirmation", () => {
  const local = {
    id: ProjectId.make("shared-id"),
    environmentId: EnvironmentId.make("local"),
    title: "Repo",
    workspaceRoot: "/work/repo",
    environmentLabel: "Local",
  };
  const remote = {
    ...local,
    environmentId: EnvironmentId.make("remote"),
    environmentLabel: "Remote",
  };

  const parentId = ThreadId.make("parent");
  const listed = { rootThreadId: parentId, parentThreadId: null, relationshipToParent: null };
  const child = { rootThreadId: parentId, parentThreadId: parentId };

  it("limits a checkout's thread count to its listed threads in that environment and project", () => {
    const plan = planProjectRemoval({
      members: [local],
      groupMemberCount: 2,
      hasOtherMembers: false,
      displayName: "Repo",
      threads: [
        { id: parentId, environmentId: local.environmentId, projectId: local.id, lineage: listed },
        {
          id: ThreadId.make("subagent"),
          environmentId: local.environmentId,
          projectId: local.id,
          lineage: { ...child, relationshipToParent: "subagent" },
        },
        {
          id: ThreadId.make("side-chat"),
          environmentId: local.environmentId,
          projectId: local.id,
          lineage: { ...child, relationshipToParent: "fork", sideChat: true },
        },
        {
          id: ThreadId.make("remote"),
          environmentId: remote.environmentId,
          projectId: remote.id,
          lineage: listed,
        },
      ],
      snapshotSequence: (environmentId) => (environmentId === local.environmentId ? 7 : undefined),
    });
    expect(plan.projectThreads).toHaveLength(3);
    expect(plan.confirmedThreads(local)).toEqual({
      expectedThreadIds: [parentId, ThreadId.make("subagent"), ThreadId.make("side-chat")],
      snapshotSequence: 7,
    });
    expect(plan.confirmationMessage).toBe(
      'Remove checkout "Repo" and delete its 1 conversation?\nPath: /work/repo\nEnvironment: Local\nThose conversations and any archived ones are deleted from codeQomposer. Provider sessions are kept.\nOther entries in this grouped project are unaffected.\nThis action cannot be undone.',
    );
  });

  // regression: #21409 project-wide removal must count every checkout's threads and keep files
});

describe("removal review", () => {
  const desktopA = makeProject(localEnvironmentId, {
    id: ProjectId.make("a"),
    workspaceRoot: "/a",
  });
  const desktopB = makeProject(localEnvironmentId, {
    id: ProjectId.make("b"),
    workspaceRoot: "/b",
  });
  const laptop = makeProject(remoteEnvironmentId);
  const members = projectGroup([desktopA, laptop, desktopB]).memberProjects;
  const onDesktop = members.filter((member) => member.environmentId === localEnvironmentId);
  const listed = {
    rootThreadId: ThreadId.make("t"),
    parentThreadId: null,
    relationshipToParent: null,
  };
  const thread = (project: Project, lineage: object = listed) => ({
    environmentId: project.environmentId,
    projectId: project.id,
    lineage: lineage as typeof listed,
  });

  it("offers each machine once, with every checkout it registers", () => {
    expect(
      removalChoices(members).map((choice) => [
        choice.environmentId,
        choice.members.map((member) => member.workspaceRoot),
      ]),
    ).toEqual([
      [localEnvironmentId, ["/a", "/b"]],
      [remoteEnvironmentId, ["/remote/repo"]],
    ]);
  });

  it("keeps the other machine's registration and counts only the removed conversations", () => {
    const review = planRemovalReview({
      target: onDesktop,
      allMembers: members,
      threads: [
        thread(desktopA),
        thread(desktopB),
        thread(desktopB, {
          ...listed,
          parentThreadId: listed.rootThreadId,
          relationshipToParent: "subagent",
        }),
        thread(laptop),
      ],
      unloadedThreadCount: 2,
    });
    expect(review.kept.map((member) => member.environmentId)).toEqual([remoteEnvironmentId]);
    expect(review.conversations).toBe(4);
    expect(review.leavesProject).toBe(false);
  });

  it("says the project leaves codeQomposer when the last registration goes", () => {
    const review = planRemovalReview({
      target: members,
      allMembers: members,
      threads: [],
      unloadedThreadCount: 0,
    });
    expect(review).toMatchObject({ kept: [], conversations: 0, leavesProject: true });
  });

  it("goes stale when the reviewed checkouts change, not when they are listed in another order", () => {
    const reviewed = removalReviewKey(onDesktop);
    expect(removalReviewKey([...onDesktop].reverse())).toBe(reviewed);
    expect(removalReviewKey(onDesktop.slice(0, 1))).not.toBe(reviewed);
    expect(removalReviewKey([])).not.toBe(reviewed);
  });
});
