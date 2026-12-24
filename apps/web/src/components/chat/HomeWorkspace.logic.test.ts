import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { asLaunchingThread } from "@t3tools/client-runtime/state/thread-inbox";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { inboxItemKey } from "../sidebar/InboxReminders.logic";
import { pendingDecisions } from "../sidebar/SidebarAttentionBlock";
import { selectHomeWorkspace } from "./HomeWorkspace.logic";

it("resumes the last visited conversation across machines without promoting a background update", () => {
  const recent = makeThreadFixture({
    visibleItemCount: 1,
    updatedAt: "2026-01-01T00:01:00Z",
    lastVisitedAt: "2026-01-01T00:05:00Z",
  });
  const background = {
    ...recent,
    environmentId: EnvironmentId.make("remote"),
    updatedAt: "2026-01-01T00:09:00Z",
    lastVisitedAt: null,
    latestUserMessageAt: "2026-01-01T00:02:00Z",
  };
  const projects = [recent, background].map(({ environmentId, projectId }) => ({
    environmentId,
    id: projectId,
  }));
  const remoteKey = scopedThreadKey(scopeThreadRef(background.environmentId, background.id));
  const visits = { [remoteKey]: "2026-01-01T00:10:00Z" };
  const delegated = new Set<string>();
  const resume = (threads: EnvironmentThreadShell[]) =>
    selectHomeWorkspace(threads, visits, projects, delegated).recent;
  const empty = { ...background, visibleItemCount: 0, latestUserMessageAt: null };
  const side = { ...background, lineage: { ...background.lineage, sideChat: true as const } };
  const hidden = [
    empty,
    side,
    { ...background, deletedAt: background.updatedAt },
    { ...background, archivedAt: background.updatedAt },
  ];
  expect(resume(hidden)).toBeNull();
  const modern = [background, recent];
  const selected = selectHomeWorkspace(modern, visits, projects, delegated);
  expect(selected.recent).toBe(recent);
  expect(selectHomeWorkspace(modern, {}, projects, delegated)).toBe(selected);
  const unvisited = { ...background, latestUserMessageAt: null };
  expect(resume([unvisited, recent])).toBe(recent);
  expect(resume([unvisited])).toBe(unvisited);
  const { lastVisitedAt: _serverVisit, ...legacy } = background;
  const threads = [recent, legacy];
  expect(resume(threads)).toBe(legacy);
  expect(selectHomeWorkspace(threads, visits, [projects[0]!], delegated).recent).toBe(recent);
  expect(resume(threads)).toBe(legacy);
  const underParent = new Set([threadKey(scopeThreadRef(legacy.environmentId, legacy.id))]);
  expect(selectHomeWorkspace(threads, visits, projects, underParent).recent).toBe(recent);
  expect(resume(threads)).toBe(legacy);
  expect(selectHomeWorkspace(threads, {}, projects, delegated).recent).toBe(recent);
});

it("shares Home activity until a visit or thread change alters the dashboard", () => {
  const failed = makeThreadFixture({
    latestRun: {
      runId: RunId.make("failed"),
      status: "failed",
      requestedAt: null,
      startedAt: null,
      completedAt: "2026-01-01T00:01:00Z",
      assistantMessageId: null,
    },
  });
  const starting = asLaunchingThread(makeThreadFixture({ id: ThreadId.make("starting") }));
  const threads = [failed, starting];
  const visits = {};
  const scope = [[], new Set<string>()] as const;
  const activity = selectHomeWorkspace(threads, visits, ...scope);
  expect(activity.requests.map((item) => item.kind)).toEqual(["failed"]);
  expect(activity.working).toEqual([starting]);
  expect(selectHomeWorkspace(threads, visits, ...scope)).toBe(activity);

  const key = scopedThreadKey(scopeThreadRef(failed.environmentId, failed.id));
  const visited = { [key]: "2026-01-01T00:02:00Z" };
  expect(selectHomeWorkspace(threads, visited, ...scope).requests).toEqual([]);

  const changed = selectHomeWorkspace(
    [
      { ...failed, lastVisitedAt: null },
      { ...starting, hasPendingApprovals: true },
    ],
    visited,
    ...scope,
  );
  expect(changed.requests.map((item) => item.kind)).toEqual(["approval", "failed"]);
  expect(changed.working).toEqual([]);

  const guest = { ...starting, pendingGuestMessageCount: 2 };
  const request = selectHomeWorkspace([guest], {}, ...scope).requests[0]!;
  const snoozed = inboxItemKey(changed.requests[0]!);
  expect(
    pendingDecisions([...changed.requests, request, request], (key) =>
      key === snoozed ? "2026-01-01T00:04:00Z" : null,
    ),
  ).toEqual({ count: 2, items: [request] });
});

it("counts two worker approvals once each even when the conversation relays both", () => {
  const parent = makeThreadFixture({ pendingSubagentRequest: "approval" });
  const worker = (id: string, request = "same-id") =>
    presentThreadShell(parent.environmentId, {
      ...parent.source,
      id: ThreadId.make(id),
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      },
      status: "waiting",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make(request),
        kind: "command",
        createdAt: parent.source.createdAt,
      },
    });
  const first = worker("first");
  const second = worker("second");
  const { requests } = selectHomeWorkspace([parent, first, second], {}, [], new Set());
  expect(pendingDecisions(requests, () => null).count).toBe(2);
  const snoozed = inboxItemKey({ key: "first", thread: first, kind: "approval" });
  const until = (key: string) => (key === snoozed ? "2026-01-01T00:04:00Z" : null);
  expect(pendingDecisions(requests, until).count).toBe(1);
  const replaced = selectHomeWorkspace([parent, worker("first", "new"), second], {}, [], new Set());
  expect(pendingDecisions(replaced.requests, until).count).toBe(2);
});

it("counts an idle thread as working only while background work holds completion", () => {
  const idle = makeThreadFixture({
    latestRun: {
      runId: RunId.make("done"),
      status: "completed",
      requestedAt: null,
      startedAt: null,
      completedAt: "2026-01-01T00:01:00Z",
      assistantMessageId: null,
    },
  });
  const command = { taskId: "build", kind: "command" as const };
  const detached = { ...idle, pendingBackgroundTasks: [command] };
  const waiting = { ...idle, pendingBackgroundTasks: [{ ...command, awaited: true as const }] };
  expect(selectHomeWorkspace([detached], {}, [], new Set()).working).toEqual([]);
  expect(selectHomeWorkspace([waiting], {}, [], new Set()).working).toEqual([waiting]);
});
