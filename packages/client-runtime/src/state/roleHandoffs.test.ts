import { EnvironmentId, ProjectId, type RoleHandoff, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  BLANK_ROLE,
  currentRoleChat,
  earlierRoleChats,
  isArchivedRoleChat,
  needsAttention,
  roleActivity,
  roleThreadIndex,
} from "./roleCards.ts";
import {
  EMPTY_HANDOFF_DRAFT,
  handoffProposal,
  handoffRecipient,
  inactiveHandoffRole,
  unreadHandoffs,
  visibleHandoffs,
} from "./roleHandoffs.ts";

const projectId = ProjectId.make("project");
const lead = ThreadId.make("lead-thread");
const reviewer = ThreadId.make("reviewer-thread");

it("keeps a role on its one chat and surfaces earlier chats that still need someone", () => {
  const environmentId = EnvironmentId.make("local");
  const role = {
    ...BLANK_ROLE,
    id: "reviewer",
    projectId,
    revision: 1,
    rolePath: "cq-internal/roles/reviewer.md",
    memoryPath: "cq-internal/roles/reviewer.memory.md",
    archived: false,
    primaryThreadId: reviewer,
    unread: 0,
  };
  const current = {
    environmentId,
    projectId,
    id: reviewer,
    title: "Review",
    updatedAt: "2026-12-28",
    archivedAt: null,
    deletedAt: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
  };
  const chat = (id: string, patch: Partial<typeof current> = {}) => ({
    ...current,
    id: ThreadId.make(id),
    title: id,
    ...patch,
  });
  const quiet = chat("quiet", { updatedAt: "2026-12-27" });
  const asking = chat("asking", { updatedAt: "2026-12-20", hasPendingApprovals: true });
  const handed = chat("handed", { updatedAt: "2026-12-19" });
  const stored = ThreadId.make("stored");
  const drafted = ThreadId.make("drafted");
  const bindings = [
    { roleId: role.id, threadId: reviewer, unread: 0 },
    { roleId: role.id, threadId: quiet.id, unread: 0 },
    { roleId: role.id, threadId: asking.id, unread: 0 },
    { roleId: role.id, threadId: handed.id, unread: 1 },
    { roleId: role.id, threadId: stored, unread: 2, title: "Stored", archived: true },
    { roleId: role.id, threadId: drafted, title: "Drafted", archived: true, pendingHandoffs: 1 },
    { roleId: "lead-dev", threadId: lead, unread: 3 },
  ];
  const shells = [current, quiet, asking, handed];

  expect(roleActivity(role, bindings, shells)).toEqual({
    status: "idle",
    threadId: reviewer,
    resumeOnHost: false,
  });
  const earlier = earlierRoleChats(role, bindings, shells);
  expect(earlier.map(({ title }) => title)).toEqual([
    "asking",
    "handed",
    "Drafted",
    "quiet",
    "Stored",
  ]);
  expect(earlier.filter(needsAttention)).toMatchObject([
    { title: "asking", pendingHandoffs: 0 },
    { title: "handed", unread: 1 },
    { title: "Drafted", pendingHandoffs: 1 },
  ]);
  expect(earlier.at(-1)).toMatchObject({ archived: true, unread: 0 });
  expect(isArchivedRoleChat(bindings, stored)).toBe(true);
  expect(isArchivedRoleChat(bindings, reviewer)).toBe(false);

  // The recorded chat of a past handoff never matters, only where the role is now.
  const team = { projectId, roles: [role], bindings, handoffs: [] };
  expect(currentRoleChat(team, role.id, shells)).toBe(reviewer);
  expect(currentRoleChat(team, "lead-dev", shells)).toBeNull();
  const reset = { ...team, roles: [{ ...role, primaryThreadId: null }] };
  expect(currentRoleChat(reset, role.id, shells)).toBeNull();
  const archivedNow = bindings.map((binding) => ({ ...binding, archived: true }));
  expect(currentRoleChat({ ...team, bindings: archivedNow }, role.id, [])).toBeNull();

  const { memoryPath: _, ...older } = role;
  // An older host can leave the open chat unnamed. It is the role's chat, not an earlier one.
  const unnamed = { ...older, primaryThreadId: null };
  expect(earlierRoleChats(unnamed, bindings, shells, quiet.id).map(({ title }) => title)).toEqual([
    "asking",
    "handed",
    "Drafted",
    "Review",
    "Stored",
  ]);
  expect(earlierRoleChats({ ...role, primaryThreadId: null }, bindings, shells, quiet.id)).toEqual(
    expect.arrayContaining([expect.objectContaining({ title: "quiet" })]),
  );
  expect(roleActivity(role, bindings, []).threadId).toBe(reviewer);
  expect(roleActivity(older, bindings, [])).toMatchObject({ threadId: null, resumeOnHost: true });
  const gone = { ...current, archivedAt: "2026-12-29" };
  expect(roleActivity(role, bindings, [gone]).threadId).toBeNull();
  const moved = { ...current, projectId: ProjectId.make("other") };
  expect(roleActivity(role, bindings, [moved]).threadId).toBeNull();
  const lookup = roleThreadIndex([
    { environmentId, team: { projectId, roles: [role], bindings, handoffs: [] } },
  ]);
  expect(lookup(quiet)).toBe(role);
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

it("picks a recipient only for a draft that never had one", () => {
  const card = (id: string, archived = false) => ({ id, name: id, archived });
  const [source, chosen, other] = [card("lead"), card("reviewer"), card("writer")];
  const pick = (targetRoleId: string | null, roles: ReturnType<typeof card>[], arriving?: string) =>
    handoffRecipient({ ...EMPTY_HANDOFF_DRAFT, targetRoleId }, roles, source.id, arriving);

  expect(pick(null, [source, other])).toMatchObject({ target: other, missing: false });
  expect(pick(null, [source, chosen, other]).target).toBeUndefined();
  expect(pick("reviewer", [source, chosen, other])).toMatchObject({ target: chosen });
  for (const roles of [
    [source, card("reviewer", true), other],
    [source, other],
  ]) {
    const { target, missing } = pick("reviewer", roles);
    expect({ target, missing }).toEqual({ target: undefined, missing: true });
  }
  // A role made from the form can be saved before the team lists it.
  expect(pick("reviewer", [source, other], "reviewer")).toMatchObject({
    target: undefined,
    missing: false,
  });
});

it("holds a draft while its sender or its recipient is archived", () => {
  const card = (id: string, archived = false) => ({ id, archived });
  const draft = handoff("pending");
  expect(inactiveHandoffRole(draft, [card("lead-dev"), card("reviewer")])).toBeNull();
  expect(inactiveHandoffRole(draft, [card("lead-dev", true), card("reviewer")])).toBe("lead-dev");
  expect(inactiveHandoffRole(draft, [card("lead-dev"), card("reviewer", true)])).toBe("reviewer");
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
