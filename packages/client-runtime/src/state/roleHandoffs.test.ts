import {
  type DecideRoleHandoffInput,
  EnvironmentId,
  type KnowledgeNote,
  ProjectId,
  type ProjectRole,
  type ProposeRoleHandoffInput,
  ProviderInstanceId,
  type RoleHandoff,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  BLANK_ROLE,
  currentRoleChat,
  deskPosts,
  earlierRoleChats,
  isArchivedRoleChat,
  needsAttention,
  roleActivity,
  roleAttention,
  roleDesk,
  roleThreadIndex,
} from "./roleCards.ts";
import {
  canBuildWithSwarm,
  designBuilders,
  discardHandoffMessage,
  editHandoffMessage,
  EMPTY_HANDOFF_DRAFT,
  handoffDecision,
  handoffProposal,
  handoffRecipient,
  inactiveHandoffRole,
  completeReference,
  type HeldRoleMessage,
  isOutdatedEdit,
  isRevisedHandoff,
  latestHandoff,
  openReference,
  referenceNotes,
  sendRoleMessage,
  unreadHandoffs,
  visibleHandoffs,
  changeReferences,
  linkReference,
  noteReferenceLabel,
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
    { roleId: role.id, threadId: reviewer, unread: 0, studio: true as const },
    { roleId: role.id, threadId: quiet.id, unread: 0 },
    { roleId: role.id, threadId: asking.id, unread: 0 },
    { roleId: role.id, threadId: handed.id, unread: 1 },
    { roleId: role.id, threadId: stored, unread: 2, title: "Stored", archived: true },
    { roleId: role.id, threadId: drafted, title: "Drafted", archived: true, pendingHandoffs: 1 },
    { roleId: "lead-dev", threadId: lead, unread: 3 },
  ];
  const shells = [current, quiet, asking, handed];
  const room = chat("room", { updatedAt: "2026-12-29", hasPendingApprovals: true });
  const roomBinding = {
    roleId: role.id,
    threadId: room.id,
    pendingHandoffs: 1,
    studio: true,
  } as const;

  expect(roleActivity(role, bindings, shells)).toEqual({
    status: "idle",
    threadId: reviewer,
    resumeOnHost: false,
    pendingHandoffs: 0,
  });
  const drafting = bindings.map((binding) => ({ ...binding, pendingHandoffs: 1 }));
  expect(roleActivity(role, drafting, shells).pendingHandoffs).toBe(1);
  expect(roleActivity(role, drafting, []).pendingHandoffs).toBe(1);
  const earlier = earlierRoleChats(role, bindings, shells);
  expect(earlier.map(({ title }) => title)).toEqual([
    "asking",
    "handed",
    "Drafted",
    "quiet",
    "Stored",
  ]);
  // The second chat a role once had for Studio Room is one of its earlier chats.
  expect(earlierRoleChats(role, [...bindings, roomBinding], [...shells, room])).toEqual([
    expect.objectContaining({ threadId: room.id, status: "needs-you", pendingHandoffs: 1 }),
    ...earlier,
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
  const withRoom = { ...team, bindings: [...bindings, roomBinding] };
  const lookup = roleThreadIndex([{ environmentId, team: withRoom }]);
  expect(lookup(room)).toBe(role);
  expect(lookup(chat("role-free"))).toBeUndefined();
  expect(lookup(quiet)).toBe(role);
  expect(lookup(moved)).toBeUndefined();
});

it("reports what needs someone in the chats a role shares with its team", () => {
  const role = { id: "reviewer", projectId, primaryThreadId: null };
  const shell = (id: string, patch: { archivedAt?: string; projectId?: ProjectId } = {}) => ({
    projectId,
    id: ThreadId.make(id),
    title: id,
    updatedAt: "2026-12-28",
    archivedAt: null,
    deletedAt: null,
    runtime: null,
    hasPendingApprovals: true,
    hasPendingUserInput: false,
    ...patch,
  });
  const room = (id: string, pendingHandoffs = 0) => ({
    roleId: role.id,
    threadId: ThreadId.make(id),
    studio: true as const,
    ...(pendingHandoffs ? { pendingHandoffs } : {}),
  });
  const asking = shell("asking");
  const drafted = room("drafted", 1);

  expect(roleAttention(role, [drafted, room("asking")], [asking])).toEqual({
    reason: "approval",
    threadId: asking.id,
  });
  // A room thread outside the loaded shells can still hold a draft.
  expect(roleAttention(role, [room("quiet"), drafted], [])).toEqual({
    reason: "handoff",
    threadId: drafted.threadId,
  });
  const quiet = [
    [{ roleId: role.id, threadId: asking.id }, asking],
    [{ ...room("asking"), roleId: "lead-dev" }, asking],
    [{ ...room("asking", 1), archived: true }, asking],
    [room("asking"), shell("asking", { archivedAt: "2026-12-29" })],
    [room("asking"), shell("asking", { projectId: ProjectId.make("other") })],
    [room("asking"), { ...asking, hasPendingApprovals: false }],
  ] as const;
  for (const [binding, thread] of quiet) {
    expect(roleAttention(role, [binding], [thread])).toBeNull();
  }
});

it("keeps a desk on its real work, then on what nobody has reviewed yet", () => {
  const role = { id: "designer", projectId, primaryThreadId: lead, unread: 0 };
  const finished = {
    projectId,
    id: lead,
    title: "Design",
    updatedAt: "2026-12-31T12:17:00.000Z",
    archivedAt: null,
    deletedAt: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    lastVisitedAt: "2026-12-31T12:00:00.000Z",
    latestRun: {
      runId: RunId.make("run"),
      status: "completed",
      requestedAt: null,
      startedAt: null,
      completedAt: "2026-12-31T12:17:00.000Z",
      assistantMessageId: null,
    },
  } as const;
  const bindings = [{ roleId: role.id, threadId: lead, studio: true as const }];
  type Desk = Parameters<typeof roleDesk>;
  const desk = (shell: Partial<Desk[2][number]>, posts: Desk[3] = [], unread = 0) =>
    roleDesk({ ...role, unread }, bindings, [{ ...finished, ...shell }], posts);
  const reviewed = { lastVisitedAt: finished.latestRun.completedAt };
  const failed = { latestRun: { ...finished.latestRun, status: "failed" as const } };

  expect(desk({})).toEqual({ status: "done", attention: null, unseen: [lead] });
  expect(desk(failed).status).toBe("failed");
  expect(desk(reviewed)).toEqual({ status: "idle", attention: null, unseen: [] });
  expect(desk({ ...failed, ...reviewed }).status).toBe("idle");

  // A queued handoff that was stopped never hides the turn it waited behind.
  const post = (
    status: Desk[3][number]["status"],
    createdAt: string,
    patch: Partial<Desk[3][number]> = {},
  ) => ({ roleId: role.id, threadId: lead, status, createdAt, ...patch });
  const working = post("working", "2026-12-31T12:10:00.000Z");
  const stopped = post("cancelled", "2026-12-31T12:13:00.000Z");
  expect(desk(reviewed, [working, stopped]).status).toBe("working");
  expect(deskPosts([working, stopped], [finished]).get(role.id)).toBe(working);
  expect(desk({ ...reviewed, runningSubagentCount: 1 }).status).toBe("working");

  // A handoff it still works on waits for the turn to end before it asks to be read.
  expect(desk(reviewed, [working], 1).status).toBe("working");
  expect(desk({}, [stopped], 1)).toEqual({
    status: "needs-you",
    attention: { reason: "unread", threadId: lead },
    unseen: [lead],
  });
  expect(desk({ hasPendingApprovals: true }, [working], 1)).toMatchObject({
    status: "needs-you",
    attention: { reason: "approval" },
  });

  // Stop and a failed turn both hold what is queued behind them, so nothing runs until the person
  // sends again. Removing that message must not hide the result it waited behind.
  const queued = post("pending", "2026-12-31T12:15:00.000Z");
  const removed = post("cancelled", "2026-12-31T12:15:00.000Z");
  // Sent before the last visit and ended after it.
  const failure = post("failed", "2026-12-31T11:50:00.000Z", {
    finishedAt: "2026-12-31T12:10:00.000Z",
  });
  const answer = post("completed", "2026-12-31T11:50:00.000Z", {
    reply: "Saved D5.",
    replyAt: "2026-12-31T12:10:00.000Z",
  });
  const latestRun = (status: "interrupted" | "cancelled" | "queued") => ({
    latestRun: { ...finished.latestRun, status },
  });
  const cancelled = latestRun("cancelled");
  expect({
    heldAfterStop: desk(latestRun("interrupted"), [queued]).status,
    heldAfterFailure: desk(failed, [failure, queued]).status,
    removedAfterFailure: desk(cancelled, [failure, removed]).status,
    removedAfterAnswer: desk(cancelled, [answer, removed]).status,
    removedAfterReview: desk({ ...cancelled, ...reviewed }, [failure, removed]).status,
  }).toEqual({
    heldAfterStop: "idle",
    heldAfterFailure: "failed",
    removedAfterFailure: "failed",
    removedAfterAnswer: "done",
    removedAfterReview: "idle",
  });
  expect(deskPosts([failure, queued], [finished]).get(role.id)).toBe(failure);

  // A queue that is moving still counts as work, and its message is the one to show.
  const moving = {
    ...finished,
    ...latestRun("queued"),
    runtime: {
      status: "queued" as const,
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: null,
      lastError: null,
      updatedAt: finished.updatedAt,
    },
  };
  expect(desk(moving, [answer, queued]).status).toBe("working");
  expect(deskPosts([answer, queued], [moving]).get(role.id)).toBe(queued);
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

it("asks only the source chat to approve, and leaves what arrived to the timeline", () => {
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
  expect(ids(reviewer)).toEqual([]);
  expect(unreadHandoffs(handoffs, lead)).toEqual([]);
  expect(unreadHandoffs(handoffs, reviewer).map(({ id }) => id)).toEqual(["sent"]);
  const older = handoff("older", { status: "sent", targetThreadId: reviewer });
  expect(visibleHandoffs([], lead, new Map([[older.id, older]]))).toEqual([older]);

  // The host lists a revised message first, but its card keeps its place.
  const revised = handoff("revised", { revision: 2, createdAt: "2026-12-28T09:00:00.000Z" });
  expect(visibleHandoffs([revised, handoff("newer")], lead, new Map()).map(({ id }) => id)).toEqual(
    ["newer", "revised"],
  );
});

it("answers only the revision a person was shown, and keeps their edit when the role revises it", () => {
  const first = handoff("h1", { revision: 1 });
  // Only its evidence changed, so the text alone can't tell the two apart.
  const revised = handoff("h1", { revision: 2, commitSha: "8f41c2a" });
  const sent = handoff("h1", { revision: 1, status: "sent", targetThreadId: reviewer });
  expect([first, revised, sent, handoff("old")].map(isRevisedHandoff)).toEqual([
    false,
    true,
    false,
    false,
  ]);

  // The room and the team update separately, in either order.
  expect(latestHandoff(first, revised, null)).toBe(revised);
  expect(latestHandoff(revised, first, undefined)).toBe(revised);
  expect(latestHandoff(revised, first, sent)).toBe(sent);
  expect(latestHandoff(sent, revised)).toBe(sent);

  const answer = { projectId, threadId: lead, handoffId: "h1", expectedRevision: 2 };
  expect(handoffDecision(revised, "dismiss", { summary: "Mine" })).toEqual({
    ...answer,
    decision: "dismiss",
  });
  expect(handoffDecision(revised, "approve", { targetRoleId: "reviewer" })).toEqual({
    ...answer,
    decision: "approve",
    expectedSummary: "Ready for review",
    expectedTargetRoleId: "reviewer",
  });
  // An older host never names a revision, so it is never asked to check one.
  expect(handoffDecision(handoff("old"), "approve")).not.toHaveProperty("expectedRevision");

  const started = editHandoffMessage({ targetRoleId: "writer" }, first);
  expect(started.summary).toBe(first.summary);
  const edit = { ...started, summary: "Mine" };
  expect(isOutdatedEdit(edit, first)).toBe(false);
  expect(isOutdatedEdit(edit, revised)).toBe(true);
  expect(isOutdatedEdit({ targetRoleId: "writer" }, revised)).toBe(false);
  const kept = editHandoffMessage(edit, revised);
  expect(kept).toMatchObject({ summary: "Mine", targetRoleId: "writer" });
  expect(isOutdatedEdit(kept, revised)).toBe(false);
  expect(isOutdatedEdit(kept, handoff("h1", { revision: 3 }))).toBe(true);
  expect(discardHandoffMessage(edit)).toEqual({ targetRoleId: "writer" });
  expect(isOutdatedEdit(editHandoffMessage(undefined, handoff("old")), handoff("old"))).toBe(false);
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

it("sends a design back to whoever asked for it, else the Lead Dev, and only to roles that can build", () => {
  const card = (id: string, patch: Partial<ProjectRole> = {}) => ({
    id,
    slug: id,
    name: id,
    archived: false,
    permissionMode: "auto" as ProjectRole["permissionMode"],
    workspaceMode: "code" as ProjectRole["workspaceMode"],
    ...patch,
  });
  const designer = card("ui-designer", { workspaceMode: "design" });
  const roles = [
    designer,
    card("reviewer", { permissionMode: "read-only" }),
    card("brand", { workspaceMode: "design" }),
    card("retired", { archived: true }),
    card("api"),
    card("swarm", { workspaceMode: "swarm" }),
    card("lead-dev"),
  ];
  const asked = (sourceRoleId: string, hour: string, patch: Partial<RoleHandoff> = {}) =>
    handoff(sourceRoleId + hour, {
      sourceRoleId,
      status: "sent",
      targetThreadId: reviewer,
      createdAt: `2026-12-28T${hour}:00:00.000Z`,
      ...patch,
    });
  const pick = (handoffs: RoleHandoff[], source: (typeof roles)[number] | null = designer) =>
    designBuilders(source, { roles, handoffs }, reviewer).map(({ id }) => id);

  expect(pick([])).toEqual(["lead-dev", "api", "swarm"]);
  // A newer sender that can't write does not hide the one that can, nor does an unsent draft.
  expect(
    pick([
      asked("api", "08"),
      asked("swarm", "09"),
      asked("reviewer", "10"),
      asked("api", "11", { status: "pending", targetThreadId: null }),
    ]),
  ).toEqual(["swarm", "api", "lead-dev"]);
  expect(pick([], null)).toEqual([]);
  expect(pick([], roles.at(-1))).toEqual([]);

  // A reviewer that can write builds only when chosen, or when nobody else can.
  const writer = card("reviewer");
  const withWriter = (...team: typeof roles) =>
    designBuilders(
      designer,
      { roles: [designer, writer, ...team], handoffs: [asked("reviewer", "10")] },
      reviewer,
    ).map(({ id }) => id);
  expect(withWriter(card("api"), card("lead-dev"))).toEqual(["lead-dev", "api", "reviewer"]);
  expect(withWriter(card("api"))).toEqual(["api", "reviewer"]);
  expect(withWriter()).toEqual(["reviewer"]);

  // Only a Swarm role that can write is offered one, and never on a host that would ignore it.
  const swarms = (designSwarm?: true, swarm = true) =>
    [...roles, card("locked", { workspaceMode: "swarm", permissionMode: "read-only" })]
      .filter((role) => canBuildWithSwarm(role, designSwarm ? { designSwarm } : {}, { swarm }))
      .map(({ id }) => id);
  expect(swarms(true)).toEqual(["swarm"]);
  expect(swarms()).toEqual([]);
  expect(swarms(true, false)).toEqual([]);
});

/** A host that can lose its answers after saving. */
function messageHost() {
  const saved: RoleHandoff[] = [];
  const decisions: DecideRoleHandoffInput[] = [];
  let held: readonly HeldRoleMessage[] = [];
  let lost = false;
  let refused = false;
  const send = (
    input: ProposeRoleHandoffInput,
    listed: readonly RoleHandoff[] = saved,
    draftId?: string,
  ) =>
    sendRoleMessage({
      input,
      draftId,
      held,
      handoffs: listed,
      hold: (messages) => (held = messages),
      propose: async (proposal) => {
        const created = handoff(`h${saved.length + 1}`, {
          ...proposal,
          origin: "human",
          revision: 1,
        });
        saved.push(created);
        return created;
      },
      decide: async (decision) => {
        decisions.push(decision);
        const index = saved.findIndex(({ id }) => id === decision.handoffId);
        const current = saved[index]!;
        if (refused && decision.decision === "approve") return null;
        if (current.status === "pending") {
          saved[index] = {
            ...current,
            status: decision.decision === "approve" ? "sent" : "dismissed",
          };
        }
        return lost ? null : saved[index]!;
      },
    });
  return {
    saved,
    decisions,
    send,
    lose: (value: boolean) => (lost = value),
    refuse: (value: boolean) => (refused = value),
  };
}

it("never sends a teammate message twice after a lost answer", async () => {
  const input = { projectId, threadId: lead, targetRoleId: "reviewer", summary: "Ready" };
  const status = (host: ReturnType<typeof messageHost>) =>
    host.saved.map(({ summary, status }) => [summary, status]);

  // The answer was lost, and the team update has not arrived either.
  const host = messageHost();
  host.lose(true);
  expect(await host.send(input)).toBeNull();
  host.lose(false);
  expect(await host.send({ ...input }, [handoff("h1", { ...input })])).toMatchObject({
    id: "h1",
    status: "sent",
  });
  expect(status(host)).toEqual([["Ready", "sent"]]);
  expect(host.decisions[0]).toMatchObject({
    decision: "approve",
    expectedSummary: "Ready",
    expectedTargetRoleId: "reviewer",
  });

  // Saying the same thing again later is a new message.
  await host.send(input);
  expect(status(host)).toEqual([
    ["Ready", "sent"],
    ["Ready", "sent"],
  ]);
});

it("replaces an unsent message only with a new version of the same draft", async () => {
  const input = { projectId, threadId: lead, targetRoleId: "reviewer", summary: "Ready" };
  const host = messageHost();
  const state = () =>
    host.saved.map(({ summary, targetRoleId, status }) => [summary, targetRoleId, status]);
  host.refuse(true);
  expect(await host.send(input, undefined, "form")).toBeNull();
  host.refuse(false);

  // A design sent from the same chat leaves the message waiting, and it can still be resumed.
  await host.send({ ...input, summary: "Implement D2" });
  expect(state()).toEqual([
    ["Ready", "reviewer", "pending"],
    ["Implement D2", "reviewer", "sent"],
  ]);
  await host.send({ ...input, summary: "Ready now" }, undefined, "form");
  expect(state()).toEqual([
    ["Ready", "reviewer", "dismissed"],
    ["Implement D2", "reviewer", "sent"],
    ["Ready now", "reviewer", "sent"],
  ]);
  expect(
    host.decisions.map(({ decision, expectedRevision }) => [decision, expectedRevision]),
  ).toEqual([
    ["approve", 1],
    ["approve", 1],
    ["dismiss", 1],
    ["approve", 1],
  ]);
});

it.each(["pending", "sent"] as const)(
  "sends to the chosen teammate after the card changed the %s message",
  async (status) => {
    const input = { projectId, threadId: lead, targetRoleId: "reviewer", summary: "Ready" };
    const host = messageHost();
    host.refuse(true);
    await host.send(input, undefined, "form");
    host.refuse(false);
    host.saved[0] = { ...host.saved[0]!, targetRoleId: "ui-designer", summary: "Edited", status };

    expect(await host.send(input, undefined, "form")).toMatchObject({
      id: "h2",
      targetRoleId: "reviewer",
      summary: "Ready",
      status: "sent",
    });
    expect(host.saved[0]?.status).toBe(status === "pending" ? "dismissed" : "sent");
  },
);

it("tells apart specs with the same short name and keeps the message in step with its notes", () => {
  const spec = (chat: string) => ({
    id: `cq-internal/swarm/${chat}/spec-v1.md`,
    title: `Spec v1 · Shop · ${chat}`,
  });
  const [inbox, billing] = [spec("Inbox"), spec("Billing")];
  const linked = linkReference("Build [[Spec v1]] and [[bil", { start: 22, end: 27 }, billing, [
    inbox,
  ]);
  const text = "Build [[Spec v1 · Inbox]] and [[Spec v1 · Billing]] ";
  expect(linked).toEqual({ text, caret: text.length });
  expect(changeReferences(text, [inbox, billing], [billing])).toBe("Build and [[Spec v1]] ");
  expect(changeReferences("See [[Spec v1]].", [inbox], [])).toBe("See.");

  // Until its title loads, a design never shows the ID in its file name.
  const design = { id: "cq-internal/designs/a/design-7f3f0a52-1111.md", title: "" };
  expect(noteReferenceLabel(design)).toBe("Design");
});

it("offers specs and designs first and never role files, and completes the open reference", () => {
  const note = (id: string, modifiedAt: number, patch: Partial<KnowledgeNote> = {}) => ({
    id: `cq-internal/${id}.md`,
    title: id,
    summary: "",
    links: [],
    modifiedAt,
    pinned: false,
    ...patch,
  });
  const offered = referenceNotes([
    note("shipping", 9),
    note("roles/reviewer", 8),
    note("lead-memory", 7, { roleMemory: "lead" }),
    note("swarm/a/spec-v1", 1),
    note("designs/b/design-d2", 2),
  ]);
  expect(offered.map(({ title }) => title)).toEqual([
    "designs/b/design-d2",
    "swarm/a/spec-v1",
    "shipping",
  ]);

  const text = "Build [[des today";
  const open = openReference(text, 11);
  expect(open).toEqual({ start: 6, end: 11, query: "des" });
  expect(completeReference(text, open!, "Design D2")).toEqual({
    text: "Build [[Design D2]] today",
    caret: 19,
  });
  expect(openReference("See [[Spec v1]] ", 16)).toBeNull();
});
