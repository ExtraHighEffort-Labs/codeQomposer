import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { projectActivity, projectThreadTree, sidebarAttention } from "./projectActivity.logic";

function running(name: string, environment = "desktop"): EnvironmentThreadShell {
  const shell = makeThreadFixture({
    id: ThreadId.make(name),
    environmentId: EnvironmentId.make(environment),
    projectId: ProjectId.make("shop"),
  });
  return {
    ...shell,
    runtime: {
      status: "running",
      activeRunId: null,
      providerInstanceId: shell.providerInstanceId,
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-12-16T13:00:00.000Z",
    },
  };
}

it("counts separate requests once each while keeping one selectable thread on its own machine", () => {
  const request = { ...running("same"), hasPendingApprovals: true, hasPendingUserInput: true };
  const other = running("same", "laptop");
  const threads = [
    request,
    other,
    { ...running("old"), archivedAt: "2026-10-11T14:00:00Z" },
    { ...running("idle"), runtime: null },
  ];
  const items = sidebarAttention(threads);
  expect(sidebarAttention(threads, { "laptop:same": other.updatedAt })).toBe(items);
  // Its row says Offline, so it is not counted as at work.
  const away = { ...other, connectionPhase: "offline" as const };
  expect(projectActivity([away], [], null).working).toEqual([]);
  const all = projectActivity(threads, items, null);
  expect(all.attention).toEqual([request]);
  expect(all.count).toBe(2);
  expect(all.byThread.get("desktop:same")?.map((item) => item.kind)).toEqual([
    "approval",
    "question",
  ]);
  expect(all.working).toEqual([other]);
  const scoped = projectActivity(threads, items, new Set(["laptop:shop"]));
  expect(scoped.count).toBe(0);
  expect(scoped.working).toEqual([other]);
});

it("uses local visits only for legacy failures and keeps requests on the visited thread", () => {
  const failure = {
    ...running("same"),
    hasPendingApprovals: true,
    latestRun: {
      status: "failed" as const,
      runId: RunId.make("failed"),
      completedAt: "2026-12-16T14:00:00Z",
      startedAt: null,
      requestedAt: null,
      assistantMessageId: null,
    },
  };
  const threads = [
    failure,
    { ...failure, environmentId: EnvironmentId.make("laptop"), lastVisitedAt: null },
  ];
  const visited = "2026-12-16T15:00:00Z";
  const items = sidebarAttention(threads, { "desktop:same": visited, "laptop:same": visited });
  expect(items.map((item) => item.key)).toEqual([
    "desktop:same:approval",
    "laptop:same:approval",
    "laptop:same:failed",
  ]);
  expect(sidebarAttention(threads, {})).toHaveLength(4);
});

it("keeps running children with their active parent and promotes them when it stops", () => {
  const parent = running("collection");
  const unrelated = running("contact");
  const child = {
    ...running("links"),
    delegatedFrom: {
      threadId: parent.id,
      environmentId: parent.environmentId,
      title: parent.title,
    },
  };
  const invisible = {
    ...running("internal"),
    lineage: {
      parentThreadId: parent.id,
      rootThreadId: parent.id,
      relationshipToParent: "subagent" as const,
    },
  };
  const threads = [child, unrelated, invisible, parent];
  const all = projectActivity(threads, [], null);
  expect(all.working).toEqual([unrelated, parent, child]);
  expect([...all.nested]).toEqual(["desktop:links"]);
  const remaining = projectActivity([child, unrelated, invisible], [], null);
  expect(remaining.working).toEqual([child, unrelated]);
  expect(remaining.nested.size).toBe(0);
});

it("keeps pinned children in place and reveals the open child of a folded family", () => {
  const parent = running("gallery");
  const fork = (name: string) => ({
    ...running(name),
    lineage: {
      parentThreadId: parent.id,
      rootThreadId: parent.id,
      relationshipToParent: "fork" as const,
    },
  });
  const child = fork("photos");
  const sibling = fork("links");
  const pin = fork("pinned");
  const other = { ...fork("remote"), environmentId: EnvironmentId.make("laptop") };
  const tree = projectThreadTree(
    [pin, child, sibling, other, parent],
    new Set(["desktop:gallery"]),
    "desktop:photos",
    new Set(["desktop:pinned"]),
  );
  expect(tree.rows).toEqual([pin, other, parent, child]);
  expect(tree.hidden).toEqual([sibling]);
  expect([...tree.nested]).toEqual(["desktop:photos"]);
  expect([...tree.parents]).toEqual(["desktop:gallery"]);
});
