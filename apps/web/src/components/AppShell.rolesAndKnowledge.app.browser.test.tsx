import { BLANK_ROLE } from "@t3tools/client-runtime/state/role-cards";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type AuthEnvironmentScope,
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  DEFAULT_KNOWLEDGE_PROJECT,
  DEFAULT_SERVER_SETTINGS,
  FOCUSED_FEATURES,
  type FeatureSettings,
  type KnowledgeNote,
  type KnowledgeReadInput,
  type KnowledgeState,
  type KnowledgeSubscribeInput,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  type DecideRoleHandoffInput,
  type ProposeRoleHandoffInput,
  type ReadRoleHandoffsInput,
  type ResetRoleChatInput,
  type RestoreRoleChatInput,
  RoleError,
  type RoleMemory,
  type ProjectRole,
  type RoleOpenInput,
  type RoleTeam,
  type RoleTeamInput,
  type RoleHandoff,
  type SaveRoleMemoryInput,
  type ServerSettingsPatch,
  type StudioRoomState,
  WS_METHODS,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, type Locator, page, userEvent } from "vite-plus/test/browser";

import { useRightPanelStore } from "~/rightPanelStore";
import { useThreadSelectionStore } from "~/threadSelectionStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  assistantItem,
  emitThreadEvent,
  isThreadSubscribed,
  runningRun,
  threadWithHistory,
  userItem,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act } from "../../test/render";

// Register the socket mocks before importing the app modules.
const { NORTHWIND_ID, list, openApp } = await vi.hoisted(() => import("../../test/appShell"));

function serveRoleTeams(handoffs: RoleTeam["handoffs"] = []) {
  const home = ThreadId.make("home");
  const primary = {
    ...threadWithHistory("lead-main", 1),
    projectId: NORTHWIND_ID,
    title: "Add chat",
  };
  const earlier = {
    ...threadWithHistory("lead-task", 0),
    projectId: NORTHWIND_ID,
    title: "Fix the cart",
  };
  const role = (
    projectId: ProjectId,
    id: string,
    name: string,
    shortLabel: string,
    primaryThreadId: ThreadId | null,
  ): ProjectRole => ({
    ...BLANK_ROLE,
    id,
    slug: id,
    projectId,
    revision: 1,
    primaryThreadId,
    name,
    shortLabel,
    instructions: "Check the work.",
    rolePath: `cq-internal/roles/${id}.md`,
    archived: false,
    unread: 0,
  });
  const teams: [RoleTeam, RoleTeam] = [
    {
      projectId: PROJECT_ID,
      roles: [
        role(PROJECT_ID, "lead", "Project Lead", "PL", home),
        role(PROJECT_ID, "reviewer", "Reviewer", "RV", null),
      ],
      bindings: [{ threadId: home, roleId: "lead" }],
      handoffs,
    },
    {
      projectId: NORTHWIND_ID,
      roles: [
        {
          ...role(NORTHWIND_ID, "lead", "Lead Dev", "LD", primary.id),
          memoryPath: "cq-internal/roles/lead.memory.md",
        },
      ],
      bindings: [primary, earlier].map(({ id }) => ({ threadId: id, roleId: "lead" })),
      handoffs: [],
    },
  ];
  let northwind = teams[1];
  let changed = Deferred.makeUnsafe<void>();
  const watchNorthwind = (): Stream.Stream<RoleTeam> =>
    Stream.concat(
      Stream.make(northwind),
      Stream.unwrap(Deferred.await(changed).pipe(Effect.map(watchNorthwind))),
    );
  const subscription = answerRpc(
    WS_METHODS.roleSubscribe,
    ({ projectId, threadId }: RoleTeamInput) => {
      if (projectId === NORTHWIND_ID) return watchNorthwind();
      const team = teams[0];
      const relevant = team.handoffs.filter((item) => item.threadId === threadId);
      const initial = Stream.make({ ...team, handoffs: relevant });
      return Stream.concat(initial, Stream.never);
    },
  );
  return {
    primary,
    earlier,
    /** Makes this Lead Dev's one chat, the way a reset or a restore does. */
    showLeadChat: (primaryThreadId: ThreadId, others: ReadonlyArray<ThreadId>) =>
      Effect.sync(() => {
        northwind = {
          ...northwind,
          roles: northwind.roles.map((lead) => ({ ...lead, primaryThreadId })),
          bindings: [primaryThreadId, ...others].map((threadId) => ({ threadId, roleId: "lead" })),
        };
        const previous = changed;
        changed = Deferred.makeUnsafe();
        Deferred.doneUnsafe(previous, Effect.void);
        return primaryThreadId;
      }),
    [Symbol.dispose]: () => {
      subscription[Symbol.dispose]();
      useRightPanelStore.getState().removeThread(scopeThreadRef(ENVIRONMENT_ID, primary.id));
    },
  };
}

function openRoleApp(
  others: ReadonlyArray<FakeThread> = [],
  scopes?: ReadonlyArray<AuthEnvironmentScope>,
  features?: Partial<FeatureSettings>,
) {
  return openApp(
    1280,
    true,
    undefined,
    undefined,
    undefined,
    others,
    { features: { ...FOCUSED_FEATURES, roles: true, ...features } },
    true,
    scopes,
  );
}

it("gives the mobile sidebar focus and taps over the Role panel until Escape", async () => {
  using _team = serveRoleTeams();
  await using _app = await openRoleApp();
  await page.viewport(390, 844);
  const toggle = page.getByRole("button", { name: "Toggle main sidebar" });
  await expect.element(toggle).toBeVisible();
  const trigger = toggle.element();
  await page.getByRole("button", { name: /^Role: Project Lead\./ }).click();
  const workspace = page.getByRole("dialog", { name: "Workspace panel" });
  const role = workspace.getByRole("region", { name: "Role", exact: true });
  await expect.element(role).toBeVisible();

  await userEvent.click(trigger);
  const drawer = page.getByRole("dialog", { name: "Threads" });
  const actions = drawer.getByRole("button", { name: "More actions for Project Lead" });
  await vi.waitFor(() => {
    expect(drawer.element().contains(document.activeElement)).toBe(true);
    const button = actions.element();
    const { x, y, width, height } = button.getBoundingClientRect();
    expect(button.contains(document.elementFromPoint(x + width / 2, y + height / 2))).toBe(true);
  });
  // The sidebar drops taps on rows that moved while the team loaded, so tap again until one lands.
  const resume = page.getByRole("menuitem", { name: "Continue chat" });
  await vi.waitFor(
    async () => {
      if (!resume.query()) await actions.click();
      expect(resume.query()).not.toBeNull();
    },
    { timeout: 5_000 },
  );
  await expect.element(resume).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(actions).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(role).toBeVisible();
  await expect.element(workspace).toHaveFocus();
  // The header is drawn again once the panel closes, so this is a new button by the same name.
  const badge = page.getByRole("button", { name: /^Role: Project Lead\./ });
  await userEvent.keyboard("{Escape}");
  await expect.element(workspace).not.toBeInTheDocument();
  await expect.element(badge).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(workspace).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(workspace).not.toBeInTheDocument();
  await expect.element(badge).toHaveFocus();
});

/** By keyboard, because the sidebar drops pointer presses on rows that loading just moved. */
async function pressRow(button: Locator) {
  await expect.element(button).toBeInTheDocument();
  // Loading can replace the row, and some of its buttons only show while it has focus.
  await vi.waitFor(() => {
    const live = button.element();
    live.focus();
    expect(live).toHaveFocus();
    expect(live).toBeVisible();
  });
  await userEvent.keyboard("{Enter}");
}

it("shows each role as one Team row, whichever of its chats is open", async () => {
  using team = serveRoleTeams();
  using _open = answerRpc(WS_METHODS.roleOpen, ({ projectId, roleId, fresh }: RoleOpenInput) => {
    if (projectId !== NORTHWIND_ID || roleId !== "lead" || fresh) {
      return Effect.die("Unexpected role chat");
    }
    return Effect.succeed(team.primary.id);
  });
  await using app = await openRoleApp([team.primary, team.earlier]);
  const rosters = list().getByRole("region", { name: /^Team, / });
  const homeLead = rosters.getByRole("button", { name: /^Project Lead\b/ });
  const lead = rosters.getByRole("button", { name: /^Lead Dev\b/ });
  const folder = list().getByRole("button", { name: "Northwind conversations" });
  await expect.element(homeLead).toHaveAttribute("aria-current", "true");
  await expect.element(lead).toBeVisible();
  await expect.element(lead).not.toHaveAttribute("aria-current");
  // The sidebar ignores pointer presses on rows moved by the first team loading above them.
  await expect.element(folder).toHaveAttribute("aria-expanded", "true");
  folder.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(folder).toHaveAttribute("aria-expanded", "false");
  await expect.element(lead).not.toBeInTheDocument();
  await expect.element(homeLead).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(folder).toHaveAttribute("aria-expanded", "true");
  await pressRow(lead);
  await expect.element(lead).toHaveAttribute("aria-current", "true");
  await expect.element(homeLead).not.toHaveAttribute("aria-current");
  expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${team.primary.id}`);

  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: team.earlier.id },
  });
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${team.earlier.id}`),
  );
  await expect.element(lead).toHaveAttribute("aria-current", "true");
  for (const { id } of [team.primary, team.earlier]) {
    const key = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, id));
    expect(list().element().querySelector(`[data-thread-item="${key}"]`)).toBeNull();
  }
  await pressRow(lead);
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${team.primary.id}`),
  );
  await expect.element(lead).toHaveAttribute("aria-current", "true");

  // Every project's team and role menu says whose it is.
  await expect
    .element(list().getByRole("region", { name: "Team, Northwind", exact: true }))
    .toBeVisible();
  await expect
    .element(list().getByRole("button", { name: "More actions for Lead Dev in Northwind" }))
    .toBeInTheDocument();

  // Selecting hides Team, so its chats take rows of their own.
  const rowOf = ({ id }: FakeThread) =>
    list()
      .element()
      .querySelector(
        `[data-thread-item="${scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(id)))}"]`,
      );
  await act(() => useThreadSelectionStore.getState().startSelection([]));
  await expect.element(lead).not.toBeInTheDocument();
  expect([team.primary, team.earlier].map(rowOf)).not.toContain(null);
  await act(() => useThreadSelectionStore.getState().clearSelection());
  await expect.element(lead).toBeVisible();
  expect([team.primary, team.earlier].map(rowOf)).toEqual([null, null]);

  await list().getByRole("combobox", { name: "Search threads" }).fill(team.primary.title);
  await expect.element(lead).not.toBeInTheDocument();
  await list()
    .getByRole("option", { name: /Add chat/ })
    .click();
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${team.primary.id}`),
  );
});

it("leaves someone who went elsewhere where they are when a role's chat opens late", async () => {
  using _team = serveRoleTeams();
  const opening: Deferred.Deferred<ThreadId>[] = [];
  using _open = answerRpc(WS_METHODS.roleOpen, () => {
    const chat = Deferred.makeUnsafe<ThreadId>();
    opening.push(chat);
    return Deferred.await(chat);
  });
  await using app = await openRoleApp();
  const requested = (count: number) => vi.waitFor(() => expect(opening).toHaveLength(count));
  const answer = (index: number) =>
    act(() => Deferred.doneUnsafe(opening[index]!, Effect.succeed(ThreadId.make("billing"))));
  const showsChat = (id: string) =>
    vi.waitFor(() => expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${id}`));

  await pressRow(list().getByRole("button", { name: "Overview of render", exact: true }));
  await pressRow(
    page.getByRole("list", { name: "Team" }).getByRole("button", { name: /Reviewer/ }),
  );
  await requested(1);
  app.router.history.back();
  await showsChat("home");
  await answer(0);
  // A project's role requests run one at a time, so this one starts after the first has ended.
  const reviewer = list().getByRole("button", { name: /^Reviewer\b/ });
  await pressRow(reviewer);
  await requested(2);
  await showsChat("home");

  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: "receipts" },
  });
  await answer(1);
  await expect.element(reviewer).not.toHaveAttribute("aria-disabled");
  await showsChat("receipts");

  await pressRow(reviewer);
  await requested(3);
  await answer(2);
  await showsChat("billing");
});

it("leads from a role's archived chat to the one it uses now", async () => {
  using team = serveRoleTeams();
  using _open = answerRpc(WS_METHODS.roleOpen, () => Effect.succeed(team.primary.id));
  await using app = await openRoleApp([team.primary, { ...team.earlier, archived: true }]);
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: team.earlier.id },
  });
  await expect.element(page.getByText(/^It belongs to Lead Dev\./)).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Open archived conversations" }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Hand off" })).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Go to the role's chat" }).click();
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${team.primary.id}`),
  );
});

it("archives a role's chat, undoes that and brings back an earlier chat", async () => {
  using team = serveRoleTeams();
  const old = team.primary.id;
  const earlier = team.earlier.id;
  const clean = {
    ...threadWithHistory("lead-clean", 0),
    projectId: NORTHWIND_ID,
    title: "Clean start",
  };
  const requests: unknown[] = [];
  using _open = answerRpc(WS_METHODS.roleOpen, () => Effect.succeed(old));
  using _memory = answerRpc(
    WS_METHODS.roleMemorySubscribe,
    ({ projectId, roleId }: Pick<RoleMemory, "projectId" | "roleId">) =>
      Stream.concat(
        Stream.make<[RoleMemory]>({
          projectId,
          roleId,
          path: "cq-internal/roles/lead.memory.md",
          content: "- Ship small changes",
          revision: "1",
          updatedAt: null,
          automatic: true,
        }),
        Stream.never,
      ),
  );
  using _reset = answerRpc(WS_METHODS.roleChatReset, (input: ResetRoleChatInput) => {
    requests.push(input);
    return team.showLeadChat(clean.id, [old, earlier]);
  });
  using _restore = answerRpc(WS_METHODS.roleChatRestore, (input: RestoreRoleChatInput) => {
    requests.push(input);
    return team.showLeadChat(
      input.threadId,
      [old, earlier].filter((id) => id !== input.threadId),
    );
  });
  await using app = await openRoleApp([team.primary, team.earlier, clean]);
  const showsChat = (id: ThreadId) =>
    vi.waitFor(() => expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${id}`));
  const lead = list().getByRole("button", { name: /^Lead Dev\b/ });
  await pressRow(lead);
  await showsChat(old);

  await pressRow(list().getByRole("button", { name: "More actions for Lead Dev in Northwind" }));
  await page.getByRole("menuitem", { name: "Archive & reset chat" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Archive & reset", exact: true })
    .click();
  await showsChat(clean.id);
  await expect.element(lead).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await showsChat(old);

  await page.getByRole("button", { name: /^Role: Lead Dev\./ }).click();
  const panel = page.getByRole("region", { name: "Role", exact: true });
  await expect.element(panel.getByText("Ship small changes")).toBeVisible();
  await panel.getByRole("button", { name: /^Earlier chats/ }).click();
  await panel.getByRole("button", { name: "Use as this role's chat" }).click();
  await showsChat(earlier);
  await expect.element(lead).toHaveAttribute("aria-current", "true");

  const role = { projectId: NORTHWIND_ID, roleId: "lead" };
  expect(requests).toEqual([
    { ...role, expectedThreadId: old },
    { ...role, threadId: old, expectedThreadId: clean.id },
    { ...role, threadId: earlier, expectedThreadId: old },
  ]);
});

it("sends a teammate message in one step, and resumes it after a lost answer", async () => {
  const lead = homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") });
  using _team = serveHomeTeam({ roles: [lead, homeRole("reviewer", "Reviewer")] });
  const proposals: ProposeRoleHandoffInput[] = [];
  using _propose = answerRpc(WS_METHODS.rolePropose, (input: ProposeRoleHandoffInput) => {
    proposals.push(input);
    return Effect.succeed(
      sentHandoff("draft", { ...input, status: "pending", targetThreadId: null }),
    );
  });
  const decisions: DecideRoleHandoffInput[] = [];
  using _decide = answerRpc(WS_METHODS.roleDecide, (input: DecideRoleHandoffInput) => {
    decisions.push(input);
    return decisions.length === 1
      ? Effect.fail(new RoleError({ message: "The answer was lost." }))
      : Effect.succeed(sentHandoff("draft"));
  });
  await using _app = await openRoleApp();
  await page.getByRole("button", { name: "Hand off", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Message a teammate" });
  await form.getByRole("textbox", { name: "Message" }).fill("Check the migration.");
  const send = form.getByRole("button", { name: "Send", exact: true });
  await send.click();
  await expect.element(form.getByRole("alert")).toHaveTextContent("The answer was lost.");
  await send.click();
  await expect.element(form).not.toBeInTheDocument();
  await expect.element(page.getByText("Sent to @Reviewer")).toBeVisible();
  expect(proposals).toHaveLength(1);
  expect(decisions.map(({ handoffId, decision }) => [handoffId, decision])).toEqual([
    ["draft", "approve"],
    ["draft", "approve"],
  ]);
});

it("says a message was not sent when its form closed first, and sends it from there", async () => {
  const lead = homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") });
  using _team = serveHomeTeam({ roles: [lead, homeRole("reviewer", "Reviewer")] });
  const answer = Deferred.makeUnsafe<RoleHandoff, RoleError>();
  const proposals: ProposeRoleHandoffInput[] = [];
  using _propose = answerRpc(WS_METHODS.rolePropose, (input: ProposeRoleHandoffInput) => {
    proposals.push(input);
    return proposals.length === 1
      ? Deferred.await(answer)
      : Effect.succeed(sentHandoff("draft", { ...input, status: "pending", targetThreadId: null }));
  });
  using _decide = answerRpc(WS_METHODS.roleDecide, () => Effect.succeed(sentHandoff("draft")));
  await using _app = await openRoleApp();
  await page.getByRole("button", { name: "Hand off", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Message a teammate" });
  await form.getByRole("textbox", { name: "Message" }).fill("Check the migration.");
  await form.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => proposals.length).toBe(1);
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(form).not.toBeInTheDocument();
  Deferred.doneUnsafe(answer, Effect.fail(new RoleError({ message: "The host is offline." })));

  await expect.element(page.getByText("Message to @Reviewer was not sent")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.element(page.getByText("Sent to @Reviewer")).toBeVisible();
  expect(proposals.map(({ summary }) => summary)).toEqual([
    "Check the migration.",
    "Check the migration.",
  ]);
});

function homeRole(id: string, name: string, patch: Partial<ProjectRole> = {}): ProjectRole {
  return {
    ...BLANK_ROLE,
    id,
    slug: id,
    projectId: PROJECT_ID,
    revision: 1,
    primaryThreadId: null,
    name,
    shortLabel: id.slice(0, 2).toUpperCase(),
    instructions: "Check the work.",
    rolePath: `cq-internal/roles/${id}.md`,
    memoryPath: `cq-internal/roles/${id}.memory.md`,
    archived: false,
    unread: 0,
    ...patch,
  };
}

/** The open project's team, where `update` pushes a change the way the host does. */
function serveHomeTeam(initial: Partial<RoleTeam>) {
  let team: RoleTeam = {
    projectId: PROJECT_ID,
    roles: [homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") })],
    bindings: [{ threadId: ThreadId.make("home"), roleId: "lead", unread: 0 }],
    handoffs: [],
    ...initial,
  };
  let changed = Deferred.makeUnsafe<void>();
  const watch = (): Stream.Stream<RoleTeam> =>
    Stream.concat(
      Stream.make(team),
      Stream.unwrap(Deferred.await(changed).pipe(Effect.map(watch))),
    );
  const subscription = answerRpc(WS_METHODS.roleSubscribe, ({ projectId }: RoleTeamInput) =>
    projectId === PROJECT_ID
      ? watch()
      : Stream.concat(
          Stream.make({ projectId, roles: [], bindings: [], handoffs: [] }),
          Stream.never,
        ),
  );
  return {
    update(change: (current: RoleTeam) => Partial<RoleTeam>) {
      team = { ...team, ...change(team) };
      const previous = changed;
      changed = Deferred.makeUnsafe();
      Deferred.doneUnsafe(previous, Effect.void);
    },
    [Symbol.dispose]: () => subscription[Symbol.dispose](),
  };
}

const sentHandoff = (id: string, patch: Partial<RoleHandoff> = {}): RoleHandoff => ({
  projectId: PROJECT_ID,
  threadId: ThreadId.make("home"),
  id,
  sourceRoleId: "lead",
  targetRoleId: "reviewer",
  origin: "human",
  status: "sent",
  summary: "Check the migration.",
  targetThreadId: ThreadId.make("retired"),
  createdAt: "2026-12-28T10:00:00.000Z",
  read: false,
  ...patch,
});

function serveRoleMemory(roleId = "lead") {
  const memory: RoleMemory = {
    projectId: PROJECT_ID,
    roleId,
    path: `cq-internal/roles/${roleId}.memory.md`,
    content: "- Ship small changes",
    revision: "1",
    updatedAt: null,
    automatic: true,
  };
  const subscription = answerRpc(WS_METHODS.roleMemorySubscribe, () =>
    Stream.concat(Stream.make(memory), Stream.never),
  );
  return { memory, [Symbol.dispose]: () => subscription[Symbol.dispose]() };
}

it("asks for a new recipient when the chosen teammate is archived", async () => {
  const lead = homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") });
  const reviewer = homeRole("reviewer", "Reviewer");
  const writer = homeRole("writer", "Writer");
  using team = serveHomeTeam({
    roles: [lead, reviewer, writer],
    handoffs: [sentHandoff("earlier")],
  });
  const proposals: ProposeRoleHandoffInput[] = [];
  using _propose = answerRpc(WS_METHODS.rolePropose, (input: ProposeRoleHandoffInput) => {
    proposals.push(input);
    return Effect.succeed(sentHandoff("draft", { ...input, status: "pending" }));
  });
  using _decide = answerRpc(WS_METHODS.roleDecide, () => Effect.succeed(sentHandoff("draft")));
  await using _app = await openRoleApp();
  await page.getByRole("button", { name: "Hand off", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Message a teammate" });
  const recipient = form.getByRole("combobox", { name: "Send to" });
  const summary = form.getByRole("textbox", { name: "Message" });
  await recipient.click();
  await page.getByRole("option", { name: /^@Reviewer/ }).click();
  await summary.fill("Only for the reviewer.");

  team.update(() => ({ roles: [lead, { ...reviewer, archived: true }, writer] }));
  const notice = form.getByRole("alert").getByText(/@Reviewer is no longer/);
  await expect.element(notice).toBeVisible();
  await expect.element(recipient).toHaveTextContent("Choose a role");
  await expect.element(summary).toHaveValue("Only for the reviewer.");
  await expect.element(summary).toHaveFocus();
  await form.getByRole("button", { name: "Send", exact: true }).click();
  await expect.element(recipient).toHaveFocus();

  await form.getByText("Reuse an earlier message").click();
  await form.getByRole("button", { name: "Use the message to @Reviewer again" }).click();
  await expect.element(summary).toHaveValue("Check the migration.");
  await expect.element(notice).toBeVisible();
  await expect.element(recipient).toHaveFocus();
  expect(proposals).toEqual([]);

  await recipient.click();
  await page.getByRole("option", { name: /^@Writer/ }).click();
  await form.getByRole("button", { name: "Send", exact: true }).click();
  await vi.waitFor(() =>
    expect(proposals).toEqual([expect.objectContaining({ targetRoleId: "writer" })]),
  );
});

it("shows a teammate's message once in the chat, and retries marking it as read", async () => {
  const name = "review-chat";
  const threadId = ThreadId.make(name);
  const summary = "Look at the cart.";
  const note = { id: "cq-internal/swarm/a/spec-v1.md", title: "Spec v1 · Shop · Cart" };
  const thread = threadWithHistory(name, 1);
  const arrived = userItem(
    threadId,
    RunId.make(`${name}-run-0`),
    "message:role-handoff:first:1",
    2,
    `Handoff from @Project Lead\n\n${summary}`,
  );
  const chat: FakeThread = {
    ...thread,
    items: [
      ...thread.items,
      {
        ...arrived,
        context: {
          version: 1,
          records: [],
          roleHandoff: {
            handoffId: "first",
            sourceRoleId: "lead",
            sourceName: "Project Lead",
            sourceThreadId: ThreadId.make("home"),
            summary,
            notes: [note],
          },
        },
      },
    ],
  };
  using team = serveHomeTeam({
    roles: [
      homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") }),
      homeRole("reviewer", "Reviewer", { primaryThreadId: threadId, unread: 1 }),
    ],
    bindings: [
      { threadId: ThreadId.make("home"), roleId: "lead", unread: 0 },
      { threadId, roleId: "reviewer", unread: 1 },
    ],
    handoffs: [sentHandoff("first", { summary, targetThreadId: threadId, noteIds: [note.id] })],
  });
  const reads: string[] = [];
  using _read = answerRpc(WS_METHODS.roleRead, ({ handoffIds }: ReadRoleHandoffsInput) => {
    reads.push(...handoffIds);
    if (reads.length === 1) return Effect.fail(new RoleError({ message: "Offline" }));
    return Effect.sync(() =>
      team.update(({ handoffs }) => ({
        handoffs: handoffs.map((item) => ({ ...item, read: true })),
      })),
    );
  });
  await using app = await openRoleApp([chat]);
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId },
  });
  const retry = page.getByRole("button", { name: "Try again" });
  await expect.element(retry).toBeVisible();
  expect(page.getByText(summary).elements()).toHaveLength(1);
  await expect.element(page.getByText("[[Spec v1]]")).toBeVisible();
  await expect
    .element(page.getByRole("region", { name: "Messages to teammates" }))
    .not.toBeInTheDocument();

  await retry.click();
  await expect.element(retry).not.toBeInTheDocument();
  expect(reads).toEqual(["first", "first"]);
});

it("opens a role's current chat from a sent handoff, and fits a long name on a phone", async () => {
  const name = "Finch Copy Editor (Accessibility and Release Notes)";
  const lead = homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") });
  const current = ThreadId.make("receipts");
  const editor = homeRole("reviewer", name, { primaryThreadId: current });
  const old = ThreadId.make("retired");
  using team = serveHomeTeam({
    roles: [lead, editor],
    bindings: [
      { threadId: ThreadId.make("home"), roleId: "lead", unread: 0 },
      { threadId: current, roleId: "reviewer", unread: 0 },
      { threadId: old, roleId: "reviewer", unread: 0, archived: true },
    ],
    handoffs: [sentHandoff("copy", { origin: "agent", status: "pending", targetThreadId: null })],
  });
  using _decide = answerRpc(WS_METHODS.roleDecide, () =>
    Effect.succeed(sentHandoff("copy", { targetThreadId: old })),
  );
  using _open = answerRpc(WS_METHODS.roleOpen, () => Effect.succeed(current));
  await using app = await openRoleApp();
  await page.viewport(390, 844);
  await page.getByRole("button", { name: "Approve & send" }).click();
  const card = page.getByRole("article", { name: `Sent to @${name}` });
  const open = card.getByRole("button", { name: `Open @${name}`, exact: true });
  await expect.element(open).toBeEnabled();
  const [outer, inner] = [card, open].map((item) => item.element().getBoundingClientRect());
  expect(inner!.left).toBeGreaterThanOrEqual(outer!.left);
  expect(inner!.right).toBeLessThanOrEqual(outer!.right);
  expect(open.element().scrollWidth).toBeLessThanOrEqual(open.element().clientWidth);

  team.update(() => ({ roles: [lead, { ...editor, primaryThreadId: null }] }));
  await expect.element(open).toBeDisabled();
  team.update(() => ({ roles: [lead, editor] }));
  await open.click();
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${current}`),
  );
});

it("keeps newer memory edits when a save that started before leaving the chat finishes", async () => {
  // The app keeps unsaved memory for each role, so only this test may use this one.
  const home = ThreadId.make("home");
  using _team = serveHomeTeam({
    roles: [homeRole("archivist", "Archivist", { primaryThreadId: home })],
    bindings: [{ threadId: home, roleId: "archivist", unread: 0 }],
  });
  using served = serveRoleMemory("archivist");
  const saves: SaveRoleMemoryInput[] = [];
  const saved = Deferred.makeUnsafe<RoleMemory>();
  using _save = answerRpc(WS_METHODS.roleMemorySave, (input: SaveRoleMemoryInput) => {
    saves.push(input);
    return Deferred.await(saved);
  });
  let refreshes = 0;
  using _refresh = answerRpc(WS_METHODS.roleMemoryRefresh, () => {
    refreshes += 1;
    return Effect.never;
  });
  await using app = await openRoleApp();
  await page.getByRole("button", { name: /^Role: Archivist\./ }).click();
  const panel = page.getByRole("region", { name: "Role", exact: true });
  await panel.getByRole("button", { name: "Refresh now" }).click();
  await panel.getByRole("button", { name: "Edit memory" }).click();
  const text = panel.getByRole("textbox", { name: "Memory", exact: true });
  await text.fill("- First edit");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await vi.waitFor(() => expect(saves).toHaveLength(1));

  const visit = (threadId: string) =>
    app.router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId },
    });
  await visit("receipts");
  await expect.element(panel).not.toBeInTheDocument();
  await visit("home");
  await expect.element(text).toHaveValue("- First edit");
  await expect.element(panel.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await expect.element(panel.getByRole("button", { name: "Updating…" })).toBeDisabled();
  await text.fill("- Second edit");

  Deferred.doneUnsafe(
    saved,
    Effect.succeed({ ...served.memory, content: "- First edit", revision: "2" }),
  );
  await expect.element(page.getByText("Memory saved")).toBeVisible();
  await expect.element(text).toHaveValue("- Second edit");
  await expect.element(panel.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await expect
    .element(panel.getByText("This memory changed while you were editing", { exact: false }))
    .not.toBeInTheDocument();
  expect(refreshes).toBe(1);
});

it("offers no memory refresh in an archived chat and no Knowledge link without built-in notes", async () => {
  const home = ThreadId.make("home");
  using team = serveHomeTeam({
    roles: [homeRole("lead", "Project Lead")],
    bindings: [{ threadId: home, roleId: "lead", unread: 0, archived: true }],
  });
  using _memory = serveRoleMemory();
  await using _app = await openApp(
    1280,
    true,
    undefined,
    undefined,
    undefined,
    [],
    {
      features: { ...FOCUSED_FEATURES, roles: true, knowledge: true },
      projectSettingsOverrides: {
        [PROJECT_ID]: { knowledge: { ...DEFAULT_KNOWLEDGE_PROJECT, internal: false } },
      },
    },
    true,
  );
  await page.getByRole("button", { name: /^Role: Project Lead\./ }).click();
  const panel = page.getByRole("region", { name: "Role", exact: true });
  await expect.element(panel.getByRole("button", { name: "Edit memory" })).toBeVisible();
  const refresh = panel.getByRole("button", { name: "Refresh now" });
  await expect.element(refresh).not.toBeInTheDocument();
  await expect
    .element(panel.getByRole("button", { name: "Open memory in Knowledge" }))
    .not.toBeInTheDocument();
  await expect
    .element(panel.getByRole("button", { name: "Open role file in Knowledge" }))
    .not.toBeInTheDocument();
  const handOff = page.getByRole("button", { name: "Hand off", exact: true });
  expect(handOff.elements()).toEqual([]);
  team.update(({ bindings }) => ({
    bindings: bindings.map((binding) => ({ ...binding, archived: false })),
  }));
  await expect.element(refresh).toBeVisible();
  await expect.element(panel.getByRole("button", { name: "Hand off", exact: true })).toBeVisible();
});

it("keeps an agent handoff pending until a person approves its edits and new recipient", async () => {
  const threadId = ThreadId.make("home");
  const projectId = PROJECT_ID;
  const proposal: RoleHandoff = {
    projectId,
    threadId,
    id: "pending-review",
    sourceRoleId: "lead",
    targetRoleId: "reviewer",
    origin: "agent",
    status: "pending",
    summary: "Check both changes.",
    targetThreadId: null,
    createdAt: "2026-12-28T10:00:00.000Z",
    read: false,
  };
  using _team = serveHomeTeam({
    roles: [
      homeRole("lead", "Project Lead", { primaryThreadId: threadId }),
      homeRole("reviewer", "Reviewer"),
      homeRole("designer", "UI Designer", { workspaceMode: "design" }),
    ],
    handoffs: [proposal],
    handoffRedirect: true,
  });
  const approvals: DecideRoleHandoffInput[] = [];
  using _approval = answerRpc(WS_METHODS.roleDecide, (input: DecideRoleHandoffInput) => {
    approvals.push(input);
    return Effect.succeed({
      ...proposal,
      status: "sent" as const,
      summary: input.summary ?? proposal.summary,
      targetRoleId: input.targetRoleId ?? proposal.targetRoleId,
      targetThreadId: ThreadId.make("receipts"),
    });
  });
  await using _app = await openRoleApp();
  const card = page.getByRole("article", { name: "Message to @Reviewer" });
  await card.getByRole("button", { name: proposal.summary }).click();
  await card.getByRole("button", { name: "Edit message" }).click();
  const summary = card.getByRole("textbox", { name: "Message" });
  await expect.element(summary).toHaveFocus();
  await summary.fill("Check only the migration.");
  await page.getByRole("combobox", { name: "Send to" }).click();
  await page.getByRole("option", { name: /^@UI Designer/ }).click();
  expect(approvals).toEqual([]);
  await page.getByRole("button", { name: "Approve & send" }).click();
  await expect.element(page.getByRole("button", { name: "Open @UI Designer" })).toBeVisible();
  expect(approvals).toEqual([
    {
      threadId,
      projectId,
      handoffId: proposal.id,
      decision: "approve",
      expectedSummary: proposal.summary,
      summary: "Check only the migration.",
      expectedTargetRoleId: "reviewer",
      targetRoleId: "designer",
    },
  ]);
});

/** Project Lead's archived chat "retired" still holds a handoff to approve. */
const strandedDraft = (): Partial<RoleTeam> => ({
  bindings: [
    { threadId: ThreadId.make("home"), roleId: "lead", unread: 0 },
    {
      threadId: ThreadId.make("retired"),
      roleId: "lead",
      unread: 0,
      archived: true,
      pendingHandoffs: 1,
    },
  ],
});

it("restores a role's archived chat from the Team menu when a handoff waits there", async () => {
  using _team = serveHomeTeam(strandedDraft());
  const refusal = "Approve or dismiss the handoff waiting in this chat, then retry.";
  const requests: RestoreRoleChatInput[] = [];
  using _restore = answerRpc(WS_METHODS.roleChatRestore, (input: RestoreRoleChatInput) => {
    requests.push(input);
    return Effect.fail(new RoleError({ message: refusal }));
  });
  await using app = await openRoleApp();
  await pressRow(list().getByRole("button", { name: "More actions for Project Lead" }));
  await page.getByRole("menuitem", { name: /Restore as this role's chat/ }).click();
  await expect.element(page.getByText(refusal)).toBeVisible();
  expect(requests).toEqual([
    { projectId: PROJECT_ID, roleId: "lead", threadId: "retired", expectedThreadId: "home" },
  ]);
  expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/home`);
});

it("offers no archived role chat to someone who can only read", async () => {
  using _team = serveHomeTeam(strandedDraft());
  await using _app = await openRoleApp([], [AuthOrchestrationReadScope, AuthFilesystemReadScope]);
  await expect.element(list().getByRole("button", { name: /^Project Lead\b/ })).toBeVisible();
  await expect
    .element(list().getByRole("button", { name: "More actions for Project Lead" }))
    .not.toBeInTheDocument();
  await expect
    .element(list().getByText("Handoff waiting in an earlier chat"))
    .not.toBeInTheDocument();
});

it("approves an edited handoff with one tap on a phone", async () => {
  const proposal: RoleHandoff = {
    projectId: PROJECT_ID,
    threadId: ThreadId.make("home"),
    id: "pending-review",
    sourceRoleId: "lead",
    targetRoleId: "reviewer",
    origin: "agent",
    status: "pending",
    summary: "Check both changes.",
    targetThreadId: null,
    createdAt: "2026-12-28T10:00:00.000Z",
    read: false,
  };
  using _team = serveRoleTeams([proposal]);
  const approvals: DecideRoleHandoffInput[] = [];
  using _approval = answerRpc(WS_METHODS.roleDecide, (input: DecideRoleHandoffInput) => {
    approvals.push(input);
    return Effect.succeed({
      ...proposal,
      status: "sent" as const,
      summary: input.summary ?? proposal.summary,
      targetThreadId: ThreadId.make("receipts"),
    });
  });
  const emulateTouch = async (enabled: boolean) => {
    await cdp().send("Emulation.setTouchEmulationEnabled", { enabled, maxTouchPoints: 1 });
  };
  await emulateTouch(true);
  await using _touch = { [Symbol.asyncDispose]: () => emulateTouch(false) };
  /** A finger on the control where it is now. The browser makes the mouse events and the click. */
  const press = async (control: Locator, end: "touchEnd" | "touchCancel") => {
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const box = control.element().getBoundingClientRect();
    const x = frame.left + box.left + box.width / 2;
    const y = frame.top + box.top + box.height / 2;
    await cdp().send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await cdp().send("Input.dispatchTouchEvent", { type: end, touchPoints: [] });
  };
  await using _app = await openRoleApp();
  await page.viewport(390, 844);
  const tabs = page.getByRole("navigation", { name: "Workspace", exact: true });
  await expect.element(tabs).toBeVisible();
  await press(page.getByRole("button", { name: proposal.summary }), "touchEnd");
  await press(page.getByRole("button", { name: "Edit message" }), "touchEnd");
  const summary = page
    .getByRole("article", { name: "Message to @Reviewer" })
    .getByRole("textbox", { name: "Message" });
  await expect.element(summary).toHaveFocus();
  await expect.element(tabs).not.toBeInTheDocument();
  await summary.fill("Check only the migration.");

  const approve = page.getByRole("button", { name: "Approve & send" });
  await userEvent.keyboard("{Tab}");
  await expect.element(tabs).toBeVisible();
  await summary.click();
  await expect.element(tabs).not.toBeInTheDocument();
  await press(approve, "touchCancel");
  await expect.element(summary).toHaveFocus();
  expect(approvals).toEqual([]);

  await press(approve, "touchEnd");
  await expect.element(page.getByRole("button", { name: "Open @Reviewer" })).toBeVisible();
  expect(approvals.map(({ summary }) => summary)).toEqual(["Check only the migration."]);
  await expect.element(tabs).toBeVisible();
});

it("saves a single feature through the host settings command without changing the others", async () => {
  const writes: ServerSettingsPatch[] = [];
  using _answer = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { patch: ServerSettingsPatch }) => {
      writes.push(patch);
      return Effect.succeed(
        applyServerSettingsPatch({ ...DEFAULT_SERVER_SETTINGS, features: FOCUSED_FEATURES }, patch),
      );
    },
  );
  await using app = await openApp(1280, false, undefined, undefined, undefined, undefined, {
    features: FOCUSED_FEATURES,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await app.router.navigate({ to: "/settings/features" });
  const design = page.getByRole("checkbox", { name: "Design Mode", exact: true });
  await expect.element(design).toBeEnabled();
  await expect.element(design).not.toBeChecked();
  await design.click();
  await vi.waitFor(() => expect(writes).toEqual([{ features: { design: true } }]));
});

/** A thread whose replies link notes, and a vault with a receipt for its first run only. */
function serveLinkedNotes() {
  const threadId = ThreadId.make("notes");
  const history = threadWithHistory("notes", 2);
  const thread: FakeThread = {
    ...history,
    items: history.items.map((item) =>
      String(item.id) === "notes-assistant-0" && item.type === "assistant_message"
        ? {
            ...item,
            text: "Follow [[Setup]] and [[Auth/Rules#Policy|the login policy]]. [[Rules]], [[Missing]] and `[[Setup]]` stay.",
          }
        : item,
    ),
  };
  const note = (id: string, title: string): KnowledgeNote => ({
    id,
    title,
    summary: "",
    links: [],
    modifiedAt: 1,
    pinned: false,
  });
  const notes = [note("docs/Setup.md", "Setup"), note("docs/Other/Rules.md", "Other rules")];
  // The qualified link is off the first page. Its basename also collides with a visible note.
  const login = note("docs/Auth/Rules.md", "Login rules");
  const citation = { revision: "0123456789abcdef", citation: "[[Setup]]" };
  const receipt = {
    runId: RunId.make("notes-run-0"),
    notes: [
      { ...citation, noteId: "docs/Setup.md", title: "Setup", via: "auto" as const },
      {
        ...citation,
        noteId: "docs/Setup.md",
        title: "Setup",
        via: "tool" as const,
        snippet: "Install the tools first.",
      },
      { ...citation, noteId: "docs/Auth/Rules.md", title: "Login rules", via: "pinned" as const },
    ],
    mapTokens: 0,
    deliveredTokens: 0,
  };
  /** The runs the chat asked about, newest request last. */
  const asked: (readonly RunId[])[] = [];
  const answers = new DisposableStack();
  answers.use(
    answerRpc(
      WS_METHODS.knowledgeSubscribe,
      ({ receiptRunIds, threadId: owner, includeLinkTargets }: KnowledgeSubscribeInput) => {
        if (receiptRunIds && owner === threadId) asked.push(receiptRunIds);
        const state: KnowledgeState = {
          connected: true,
          policy: "balanced",
          budget: 600,
          mapTokens: 0,
          notes,
          ...(includeLinkTargets && { moreLinkTargets: [{ id: login.id, title: login.title }] }),
          receipts: [],
          turnReceipts: receiptRunIds?.includes(receipt.runId) ? [receipt] : [],
          warnings: [],
        };
        return Stream.concat(Stream.make(state), Stream.never);
      },
    ),
  );
  answers.use(
    answerRpc(WS_METHODS.knowledgeRead, ({ noteId }: KnowledgeReadInput) =>
      Effect.succeed({
        note: [...notes, login].find(({ id }) => id === noteId)!,
        content: `Body of ${noteId}`,
        revision: citation.revision,
      }),
    ),
  );
  answers.defer(() =>
    useRightPanelStore.getState().removeThread(scopeThreadRef(ENVIRONMENT_ID, threadId)),
  );
  const reply = (turn: number) =>
    document.querySelector(`[data-assistant-citation-source="notes-assistant-${turn}"]`);
  return { thread, threadId, asked, reply, [Symbol.dispose]: () => answers.dispose() };
}

it("opens a reply's note links and lists only the sources the server recorded", async () => {
  using vault = serveLinkedNotes();
  await using app = await openApp(1280, false, undefined, vault.thread);
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: vault.threadId },
  });

  const setup = page.getByRole("button", { name: "Open note Setup", exact: true });
  await expect.element(setup).toBeVisible();
  // A name two notes share, an unknown one and code all stay as written.
  expect(vault.reply(0)?.querySelectorAll("[data-note-link]")).toHaveLength(2);
  expect(vault.reply(0)?.textContent).toContain("[[Rules]], [[Missing]] and [[Setup]] stay.");
  expect(vault.asked).toEqual([["notes-run-0", "notes-run-1"]]);

  const lookup = vi.fn(() => Effect.succeed({ map: "", mapTokens: 0, pins: [], matches: [] }));
  using _lookup = answerRpc(WS_METHODS.knowledgeLookup, lookup);
  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("Explain the login rules and setup");
  const chips = page.getByRole("group", { name: "Knowledge for this message" });
  await expect.element(chips).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Reference a note" }).click();
  const picker = page.getByRole("dialog", { name: "Reference a note" });
  await picker.getByRole("button", { name: /^Setup/ }).click();
  await expect.element(chips).toBeVisible();
  await chips.getByRole("button", { name: "Remove Setup" }).click();
  await expect.element(chips).not.toBeInTheDocument();
  expect(lookup).not.toHaveBeenCalled();

  await page.getByRole("button", { name: "Open note the login policy", exact: true }).click();
  await expect.element(page.getByText("Body of docs/Auth/Rules.md")).toBeVisible();

  const sources = page.getByRole("button", { name: /^Sources/ });
  expect(sources.elements()).toHaveLength(1);
  await expect.element(sources).toHaveTextContent("Sources · 2 notes");
  await sources.click();
  const list = page.getByRole("dialog", { name: "Sources" });
  const entry = list.getByRole("button", { name: /^Setup/ });
  for (const text of ["Suggested", "Read", "Install the tools first.", "Revision 01234567"]) {
    await expect.element(entry.getByText(text, { exact: true })).toBeVisible();
  }
  await expect
    .element(list.getByRole("button", { name: /^Login rules/ }).getByText("Pinned"))
    .toBeVisible();
  await entry.click();
  await expect.element(page.getByText("Body of docs/Setup.md")).toBeVisible();
  await expect.element(list).not.toBeInTheDocument();
});

it("keeps a note link as text until the streamed reply settles it", async () => {
  using vault = serveLinkedNotes();
  await using app = await openApp(1280, true, undefined, vault.thread);
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: vault.threadId },
  });
  const links = (turn: number) => vault.reply(turn)?.querySelectorAll("[data-note-link]").length;
  await vi.waitFor(() => expect(links(0)).toBe(2));

  const { threadId } = vault;
  await vi.waitFor(() => expect(isThreadSubscribed(threadId)).toBe(true));
  const running = runningRun(threadId, "notes-run-2", 3, "notes-user-2");
  const stream = (text: string, streaming = true) =>
    act(() =>
      emitThreadEvent(threadId, {
        type: "turn-item.updated",
        payload: assistantItem(threadId, running.id, "notes-assistant-2", 5, text, streaming),
      }),
    );
  await act(() => emitThreadEvent(threadId, { type: "run.updated", payload: running }));
  await act(() =>
    emitThreadEvent(threadId, {
      type: "turn-item.updated",
      payload: userItem(threadId, running.id, "notes-user-2", 4, "Where next?"),
    }),
  );
  await stream("Run `cat [[Setup]] now");
  await vi.waitFor(() => expect(vault.reply(2)?.textContent).toContain("cat [[Setup]] now"));
  expect(links(2)).toBe(0);
  // The new run asks for its own receipt without the earlier links turning back into text.
  await vi.waitFor(() =>
    expect(vault.asked.at(-1)).toEqual(["notes-run-0", "notes-run-1", "notes-run-2"]),
  );
  expect(links(0)).toBe(2);

  await stream("Run `cat [[Setup]] now`, then read [[Setup]] twice");
  await vi.waitFor(() => expect(links(2)).toBe(1));
  await stream("Run `cat [[Setup]] now`, then read [[Setup]] twice.", false);
  await act(() =>
    emitThreadEvent(threadId, {
      type: "run.updated",
      payload: { ...running, status: "completed", completedAt: running.startedAt },
    }),
  );
  await vi.waitFor(() => expect(vault.reply(2)?.textContent).toContain("twice."));
  expect(vault.reply(2)?.querySelector("code")?.textContent).toBe("cat [[Setup]] now");
  // A link in a reply is not a source: only the first run has a receipt.
  expect(page.getByRole("button", { name: /^Sources/ }).elements()).toHaveLength(1);
});

it("leaves replies as written and asks for no notes while Knowledge is hidden", async () => {
  using vault = serveLinkedNotes();
  await using app = await openApp(1280, false, undefined, vault.thread, undefined, undefined, {
    features: { knowledge: false },
  });
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: vault.threadId },
  });
  await vi.waitFor(() => expect(vault.reply(0)?.textContent).toContain("Follow [[Setup]] and"));
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  expect(vault.reply(0)?.querySelector("[data-note-link]")).toBeNull();
  expect(page.getByRole("button", { name: /^Sources/ }).elements()).toHaveLength(0);
  expect(vault.asked).toEqual([]);
});

/** The open project's Studio Room, where `update` pushes a change the way the host does. */
function serveStudioRoom(initial: Omit<StudioRoomState, "projectId">) {
  let room: StudioRoomState = { projectId: PROJECT_ID, ...initial };
  let changed = Deferred.makeUnsafe<void>();
  const watch = (): Stream.Stream<StudioRoomState> =>
    Stream.concat(
      Stream.make(room),
      Stream.unwrap(Deferred.await(changed).pipe(Effect.map(watch))),
    );
  const subscription = answerRpc(WS_METHODS.studioSubscribe, watch);
  return {
    update(next: Omit<StudioRoomState, "projectId">) {
      room = { projectId: PROJECT_ID, ...next };
      const previous = changed;
      changed = Deferred.makeUnsafe();
      Deferred.doneUnsafe(previous, Effect.void);
    },
    [Symbol.dispose]: () => subscription[Symbol.dispose](),
  };
}

it("keeps keyboard focus beside a dismissed Studio suggestion", async () => {
  const suggestion = (id: string) =>
    sentHandoff(id, {
      targetRoleId: id,
      origin: "agent",
      status: "pending",
      targetThreadId: null,
      summary: `Ask the ${id}.`,
    });
  const [inline, first, moved, last] = ["reviewer", "writer", "tester", "designer"].map(suggestion);
  const post: StudioRoomState["posts"][number] = {
    id: "post",
    threadId: ThreadId.make("home"),
    messageId: MessageId.make("post"),
    roleId: "lead",
    roleName: "Project Lead",
    text: "Plan the release.",
    createdAt: "2026-12-28T10:00:00.000Z",
    status: "completed",
    reply: "Planned.",
  };
  using team = serveHomeTeam({
    roles: [
      homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") }),
      homeRole("reviewer", "Reviewer"),
      homeRole("writer", "Writer"),
      homeRole("tester", "Tester"),
      homeRole("designer", "Designer"),
    ],
    handoffs: [inline!, first!, moved!, last!],
  });
  using room = serveStudioRoom({
    posts: [{ ...post, suggestions: [inline!] }],
    pendingHandoffs: [first!, moved!, last!],
  });
  // One per suggestion, so an answer released before its request arrives still reaches it.
  const answers = new Map(
    [inline!, first!, moved!, last!].map(({ id }) => [id, Deferred.makeUnsafe<void>()]),
  );
  const decisions: string[] = [];
  using _decide = answerRpc(WS_METHODS.roleDecide, ({ handoffId }: DecideRoleHandoffInput) => {
    decisions.push(handoffId);
    return Deferred.await(answers.get(handoffId)!).pipe(
      Effect.as({ ...suggestion(handoffId), status: "dismissed" as const }),
    );
  });
  /** The host drops a decided suggestion from the room and records it for the team. */
  const drop = (pending: ReadonlyArray<RoleHandoff>) => {
    team.update(({ handoffs }) => ({
      handoffs: handoffs.map((item) =>
        item.id === inline!.id || pending.some(({ id }) => id === item.id)
          ? item
          : { ...item, status: "dismissed" },
      ),
    }));
    room.update({ posts: [post], pendingHandoffs: [...pending] });
  };
  await using app = await openRoleApp([], undefined, { studioRoom: true });
  await app.router.navigate({
    to: "/projects/$projectKey",
    params: { projectKey: `${ENVIRONMENT_ID}:/workspace/render` },
  });
  const card = (name: string) => page.getByRole("article", { name: `Message to @${name}` });
  const composer = page.getByRole("textbox", { name: "Message the team" });
  async function dismiss(name: string) {
    const button = card(name).getByRole("button", { name: "Dismiss" });
    await expect.element(button).toBeEnabled();
    (button.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
  }
  const release = ({ id }: RoleHandoff) => Deferred.doneUnsafe(answers.get(id)!, Effect.void);

  // A suggestion under a reply hands focus to that reply.
  await dismiss("Reviewer");
  release(inline!);
  await expect.element(card("Reviewer").getByText(/Dismissed/)).toBeVisible();
  room.update({ posts: [post], pendingHandoffs: [first!, moved!, last!] });
  await expect.element(card("Reviewer")).not.toBeInTheDocument();
  await expect
    .element(
      page.getByRole("group", { name: "Messages" }).getByRole("button", { name: "Open chat" }),
    )
    .toHaveFocus();

  // One of several earlier drafts hands focus to the next, even when the room answers first.
  await dismiss("Writer");
  drop([moved!, last!]);
  await expect.element(card("Writer")).not.toBeInTheDocument();
  await expect.element(card("Tester").getByRole("button", { name: "Open chat" })).toHaveFocus();
  release(first!);

  // Someone who has moved on stays where they are.
  await dismiss("Tester");
  await composer.click();
  release(moved!);
  drop([last!]);
  await expect.element(card("Tester")).not.toBeInTheDocument();
  await expect.element(composer).toHaveFocus();

  // The last earlier draft takes its whole list away, so focus goes to the composer below it.
  await dismiss("Designer");
  release(last!);
  await expect.element(card("Designer").getByText(/Dismissed/)).toBeVisible();
  drop([]);
  await expect.element(card("Designer")).not.toBeInTheDocument();
  await expect.element(composer).toHaveFocus();
  expect(decisions).toEqual([inline!.id, first!.id, moved!.id, last!.id]);
});

it("clears the unread badge when a queued handoff is removed before it runs", async () => {
  const threadId = ThreadId.make("review-chat");
  const reviewer = homeRole("reviewer", "Reviewer", { primaryThreadId: threadId, unread: 1 });
  const lead = homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") });
  using team = serveHomeTeam({
    roles: [lead, reviewer],
    bindings: [{ threadId, roleId: "reviewer", unread: 1 }],
    handoffs: [sentHandoff("queued", { targetThreadId: threadId })],
  });
  await using app = await openRoleApp([threadWithHistory("review-chat", 1)]);
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId },
  });
  const badge = page.getByText("1 unread handoff", { exact: true });
  const notice = page.getByText("1 unread message from a teammate");
  await expect.element(badge).toBeInTheDocument();
  await page.getByRole("button", { name: /^Role: Reviewer\./ }).click();
  await expect.element(notice).toBeVisible();

  team.update(({ handoffs }) => ({
    roles: [lead, { ...reviewer, unread: 0 }],
    bindings: [{ threadId, roleId: "reviewer", unread: 0 }],
    handoffs: handoffs.map((item) => ({ ...item, read: true })),
  }));
  await expect.element(badge).not.toBeInTheDocument();
  await expect.element(notice).not.toBeInTheDocument();
});
