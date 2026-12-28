import { EnvironmentId, ProjectId, type RoleHandoff, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { BLANK_ROLE, roleActivity, roleThreadIndex } from "./roleCards.ts";
import {
  EMPTY_HANDOFF_DRAFT,
  handoffProposal,
  unreadHandoffs,
  visibleHandoffs,
} from "./roleHandoffs.ts";

const projectId = ProjectId.make("project");
const lead = ThreadId.make("lead-thread");
const reviewer = ThreadId.make("reviewer-thread");

it("routes the roster to unread tasks and ignores stale bindings after moves and archives", () => {
  const environmentId = EnvironmentId.make("local");
  const other = ProjectId.make("other");
  const role = {
    ...BLANK_ROLE,
    id: "reviewer",
    projectId,
    revision: 1,
    rolePath: "cq-internal/roles/reviewer.md",
    archived: false,
    primaryThreadId: reviewer,
    unread: 1,
  };
  const task = ThreadId.make("earlier");
  const bindings = [
    { roleId: role.id, threadId: task, unread: 1 },
    { roleId: role.id, threadId: reviewer, unread: 0 },
  ];
  const latest = {
    environmentId,
    projectId,
    id: reviewer,
    updatedAt: "2026-12-28",
    archivedAt: null,
    deletedAt: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
  };
  const earlier = { ...latest, id: task, updatedAt: "2026-12-26" };
  expect(roleActivity(role, bindings, [latest, earlier]).threadId).toBe(task);
  const both = bindings.map((binding) => ({ ...binding, unread: 1 }));
  expect(roleActivity(role, both, [latest, earlier], reviewer).threadId).toBe(task);
  expect(roleActivity(role, both, [latest, earlier], task).threadId).toBe(reviewer);
  expect(roleActivity(role, bindings, [latest]).threadId).toBeNull();
  const read = bindings.map((binding) => ({ ...binding, unread: 0 }));
  const settled = { ...role, unread: 0 };
  expect(roleActivity(settled, read, [earlier])).toMatchObject({
    threadId: null,
    resumeOnHost: true,
  });
  expect(roleActivity({ ...settled, primaryThreadId: null }, read, [earlier]).threadId).toBe(task);
  const archived = { ...latest, archivedAt: "2026-12-29" };
  expect(roleActivity(role, read, [archived, earlier]).threadId).toBe(task);
  expect(roleActivity(role, read, [archived]).threadId).toBeNull();
  const moved = { ...latest, projectId: other };
  expect(roleActivity(role, read, [moved]).threadId).toBeNull();
  const lookup = roleThreadIndex([
    { environmentId, team: { projectId, roles: [role], bindings, handoffs: [] } },
  ]);
  expect(lookup(latest)).toBe(role);
  expect(lookup(moved)).toBeUndefined();
});

function handoff(id: string, patch: Partial<RoleHandoff> = {}): RoleHandoff {
  return {
    projectId,
    threadId: lead,
    id,
    sourceRoleId: "lead-dev",
    targetRoleId: "reviewer",
    origin: "agent",
    status: "pending",
    summary: "Ready for review",
    targetThreadId: null,
    createdAt: "2026-12-28T10:00:00.000Z",
    read: false,
    ...patch,
  };
}

it("asks only the source chat to approve, and shows only the target chat what arrived", () => {
  const handoffs = [
    handoff("pending"),
    handoff("sent", { status: "sent", targetThreadId: reviewer }),
    handoff("read", { status: "sent", targetThreadId: reviewer, read: true }),
    handoff("dismissed", { status: "dismissed" }),
  ];
  const ids = (thread: ThreadId, kept: string[] = []) =>
    visibleHandoffs(
      handoffs,
      thread,
      new Map(handoffs.filter((h) => kept.includes(h.id)).map((h) => [h.id, h])),
    ).map(({ id }) => id);

  expect(ids(lead)).toEqual(["pending"]);
  expect(ids(lead, ["sent", "dismissed"])).toEqual(["pending", "sent"]);
  expect(ids(reviewer)).toEqual(["sent"]);
  expect(unreadHandoffs(handoffs, lead)).toEqual([]);
  expect(unreadHandoffs(handoffs, reviewer).map(({ id }) => id)).toEqual(["sent"]);
  const seen = handoff("seen", { status: "sent", targetThreadId: reviewer, read: true });
  const older = handoff("older", {
    status: "sent",
    targetThreadId: reviewer,
    createdAt: "2026-12-27T10:00:00.000Z",
  });
  expect(visibleHandoffs([older], reviewer, new Map([[seen.id, seen]]))).toEqual([seen, older]);
});

it("drafts only what the server accepts and leaves empty links out", () => {
  const source = { projectId, threadId: lead };
  const draft = { ...EMPTY_HANDOFF_DRAFT, targetRoleId: "reviewer", summary: "  Ready  " };

  expect(handoffProposal(draft, source)).toEqual({
    projectId,
    threadId: lead,
    targetRoleId: "reviewer",
    summary: "Ready",
  });
  expect(handoffProposal({ ...draft, commitSha: " 8f41c2a ", receiptId: " T-1 " }, source)).toEqual(
    expect.objectContaining({ commitSha: "8f41c2a", receiptId: "T-1" }),
  );
  expect(handoffProposal({ ...draft, commitSha: "main" }, source)).toBeNull();
  expect(handoffProposal({ ...draft, summary: " " }, source)).toBeNull();
  expect(handoffProposal({ ...draft, targetRoleId: null }, source)).toBeNull();
});
