import { BLANK_ROLE, patchRole } from "@t3tools/client-runtime/state/role-cards";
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
  ProviderInstanceId,
  ProviderSessionId,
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
  type SaveRoleInput,
  type SaveRoleMemoryInput,
  type ServerSettings,
  type ServerSettingsPatch,
  type StudioRoomState,
  type StudioStopInput,
  WS_METHODS,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, type Locator, page, userEvent } from "vite-plus/test/browser";

import { refreshTheme } from "~/hooks/useTheme";
import { useRightPanelStore } from "~/rightPanelStore";
import { THEME_APPEARANCE_MODE_STORAGE_KEY } from "~/themePalette";
import { useThreadSelectionStore } from "~/threadSelectionStore";
import { STUDIO_VIEW_STORAGE_KEY } from "./studio/studioView";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  assistantItem,
  dispatchedCommands,
  emitProviders,
  emitServerSettings,
  emitThreadEvent,
  emitThreadShell,
  isThreadSubscribed,
  runningRun,
  threadWithHistory,
  threadWithQuestion,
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
  settings: Record<string, unknown> = {},
  capabilities?: Record<string, boolean>,
) {
  return openApp(
    1280,
    true,
    undefined,
    undefined,
    undefined,
    others,
    { ...settings, features: { ...FOCUSED_FEATURES, roles: true, ...features } },
    true,
    scopes,
    capabilities,
  );
}

/** Makes the page a touch screen until disposed. */
async function touchScreen() {
  const emulateTouch = async (enabled: boolean) => {
    await cdp().send("Emulation.setTouchEmulationEnabled", { enabled, maxTouchPoints: 1 });
  };
  await emulateTouch(true);
  return {
    /** A finger on the control where it is now. The browser makes the mouse events and the click. */
    async press(control: Locator | Element, end: "touchEnd" | "touchCancel" = "touchEnd") {
      const target = control instanceof Element ? control : control.element();
      const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
      const box = target.getBoundingClientRect();
      const x = frame.left + box.left + box.width / 2;
      const y = frame.top + box.top + box.height / 2;
      await cdp().send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await cdp().send("Input.dispatchTouchEvent", { type: end, touchPoints: [] });
    },
    [Symbol.asyncDispose]: () => emulateTouch(false),
  };
}

it("gives the phone's Projects drawer focus and taps, over the Role panel too, until Escape", async () => {
  using _team = serveRoleTeams();
  await using _app = await openRoleApp();
  await page.viewport(390, 844);
  // The role's badge shows once its team has loaded, and with it the drawer's rows.
  const badge = page.getByRole("button", { name: /^Role: Project Lead\./ });
  await expect.element(badge).toBeVisible();

  /** The open drawer holds the focus and its rows take taps, until Escape closes it. */
  const useAndCloseDrawer = async () => {
    const drawer = page.getByRole("dialog", { name: "Projects", exact: true });
    const actions = drawer.getByRole("button", { name: "More actions for Project Lead" });
    await expect.element(actions).toBeVisible();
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
    await expect.element(drawer).not.toBeInTheDocument();
  };

  const open = page.getByRole("button", { name: "Open projects", exact: true });
  await open.click();
  await useAndCloseDrawer();
  await expect.element(open).toHaveFocus();

  await badge.click();
  const workspace = page.getByRole("dialog", { name: "Workspace panel" });
  const role = workspace.getByRole("region", { name: "Role", exact: true });
  await expect.element(role).toBeVisible();
  await expect.element(workspace).toHaveFocus();
  // The panel covers the header and its menu button, but the shortcut still reaches the drawer.
  await userEvent.keyboard("{Control>}b{/Control}");
  await useAndCloseDrawer();
  await expect.element(role).toBeVisible();
  await expect.element(workspace).toHaveFocus();

  // The header is drawn again once the panel closes, so this is a new button by the same name.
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
  const teamFor = ({ projectId, threadId }: RoleTeamInput) =>
    projectId === PROJECT_ID
      ? watch().pipe(
          // The host sends handoffs only to someone watching one of the chats they are between.
          Stream.map((current) => ({
            ...current,
            handoffs: current.handoffs.filter(
              (item) =>
                threadId !== undefined &&
                (item.threadId === threadId || item.targetThreadId === threadId),
            ),
          })),
        )
      : Stream.concat(
          Stream.make({ projectId, roles: [], bindings: [], handoffs: [] }),
          Stream.never,
        );
  const subscription = answerRpc(WS_METHODS.roleSubscribe, teamFor);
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

it("marks a teammate's message as read when its chat opens below it, and not before", async () => {
  using _focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const threadId = ThreadId.make("review-chat");
  const summary = "Look at the cart.";
  const history = threadWithHistory("review-chat", 12);
  const chat: FakeThread = {
    ...history,
    items: history.items.map((item, index) =>
      index === 0 && item.type === "user_message"
        ? {
            ...item,
            messageId: MessageId.make("message:role-handoff:first:1"),
            text: `Handoff from @Project Lead\n\n${summary}`,
            context: {
              version: 1,
              records: [],
              roleHandoff: {
                handoffId: "first",
                sourceRoleId: "lead",
                sourceName: "Project Lead",
                sourceThreadId: ThreadId.make("home"),
                summary,
                notes: [],
              },
            },
          }
        : item,
    ),
  };
  const lead = homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") });
  const reviewer = homeRole("reviewer", "Reviewer", { primaryThreadId: threadId, unread: 1 });
  using team = serveHomeTeam({
    roles: [lead, reviewer],
    bindings: [
      { threadId: ThreadId.make("home"), roleId: "lead", unread: 0 },
      { threadId, roleId: "reviewer", unread: 1 },
    ],
    handoffs: [sentHandoff("first", { summary, targetThreadId: threadId })],
  });
  const reads: ReadRoleHandoffsInput[] = [];
  using _read = answerRpc(WS_METHODS.roleRead, (input: ReadRoleHandoffsInput) => {
    reads.push(input);
    return Effect.sync(() =>
      team.update(({ bindings, handoffs }) => ({
        roles: [lead, { ...reviewer, unread: 0 }],
        bindings: bindings.map((binding) => ({ ...binding, unread: 0 })),
        handoffs: handoffs.map((item) => ({ ...item, read: true })),
      })),
    );
  });
  await using app = await openRoleApp([chat]);
  const badge = list().getByText("1 unread handoff", { exact: true });
  await expect.element(badge).toBeInTheDocument();
  // The sender's own chat lists the message too, and reading that one settles nothing.
  await expect.element(page.getByRole("button", { name: /^Role: Project Lead\./ })).toBeVisible();
  expect(reads).toEqual([]);

  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId },
  });
  await expect.element(page.getByText(/^Answer 11 for review-chat/)).toBeInViewport();
  await expect.element(badge).not.toBeInTheDocument();
  expect(reads).toEqual([{ projectId: PROJECT_ID, threadId, handoffIds: ["first"] }]);
  const onScreen = page
    .getByText(summary)
    .elements()
    .filter((element) => element.getBoundingClientRect().bottom > 0);
  expect(onScreen).toEqual([]);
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
  await using touch = await touchScreen();
  const { press } = touch;
  await using _app = await openRoleApp();
  await page.viewport(390, 844);
  // A chat has the whole screen: no tabs under it, and none coming back under the finger.
  const tabs = page.getByRole("navigation", { name: "Workspace", exact: true });
  await expect.element(tabs).not.toBeInTheDocument();
  await press(page.getByRole("button", { name: proposal.summary }), "touchEnd");
  await press(page.getByRole("button", { name: "Edit message" }), "touchEnd");
  const summary = page
    .getByRole("article", { name: "Message to @Reviewer" })
    .getByRole("textbox", { name: "Message" });
  await expect.element(summary).toHaveFocus();
  await summary.fill("Check only the migration.");

  const approve = page.getByRole("button", { name: "Approve & send" });
  await userEvent.keyboard("{Tab}");
  await summary.click();
  await press(approve, "touchCancel");
  await expect.element(summary).toHaveFocus();
  expect(approvals).toEqual([]);

  await press(approve, "touchEnd");
  await expect.element(page.getByRole("button", { name: "Open @Reviewer" })).toBeVisible();
  expect(approvals.map(({ summary }) => summary)).toEqual(["Check only the migration."]);
  await expect.element(tabs).not.toBeInTheDocument();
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
      // Its card follows the project's Codex, but a handoff goes to its chat, on Antigravity.
      homeRole("reviewer", "Reviewer", {
        permissionMode: "read-only",
        primaryThreadId: ThreadId.make("review-chat"),
      }),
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
  await using app = await openRoleApp(
    [threadWithHistory("review-chat", 1, ANTIGRAVITY)],
    undefined,
    { studioRoom: true },
    ANTIGRAVITY_ON,
  );
  using _providers = emitAntigravity("checked");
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

  // An agent that can't lock the project can't be sent to, but its suggestion can still go.
  const approve = (name: string) => card(name).getByRole("button", { name: "Approve & send" });
  await expect.element(approve("Reviewer")).toHaveAccessibleDescription(CANNOT_LOCK);
  await expect.element(approve("Reviewer")).toBeDisabled();
  await expect.element(approve("Writer")).toBeEnabled();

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

it("keeps a desk working past a stopped handoff, and idles a reviewed one", async () => {
  const review = threadWithHistory("review-chat", 1);
  const design = threadWithHistory("design-chat", 1);
  const lead = homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") });
  const reviewer = homeRole("reviewer", "Reviewer", { primaryThreadId: review.id, unread: 1 });
  const designer = homeRole("designer", "Designer", { primaryThreadId: design.id });
  using team = serveHomeTeam({
    roles: [lead, reviewer, designer],
    bindings: [
      { threadId: ThreadId.make("home"), roleId: "lead", unread: 0, studio: true },
      { threadId: review.id, roleId: "reviewer", unread: 1, studio: true },
      { threadId: design.id, roleId: "designer", unread: 0, studio: true },
    ],
    handoffs: [sentHandoff("first", { targetThreadId: review.id })],
  });
  const post = (id: string, patch: Partial<StudioRoomState["posts"][number]>) => ({
    id,
    threadId: design.id,
    messageId: MessageId.make(id),
    roleId: "designer",
    roleName: "Designer",
    text: "Design the checkout.",
    createdAt: "2026-12-28T10:00:00.000Z",
    status: "working" as const,
    ...patch,
  });
  using _room = serveStudioRoom({
    posts: [
      post("asked", { runId: RunId.make("design-chat-run-0") }),
      post("queued", {
        author: "agent",
        sourceRoleId: "lead",
        autoApproved: true,
        createdAt: "2026-12-28T10:01:00.000Z",
        status: "cancelled",
      }),
    ],
  });
  const reads: ReadRoleHandoffsInput[] = [];
  using _read = answerRpc(WS_METHODS.roleRead, (input: ReadRoleHandoffsInput) => {
    reads.push(input);
    return Effect.sync(() =>
      team.update(({ bindings, handoffs }) => ({
        roles: [lead, { ...reviewer, unread: 0 }, designer],
        bindings: bindings.map((binding) => ({ ...binding, unread: 0 })),
        handoffs: handoffs.map((item) => ({ ...item, read: true })),
      })),
    );
  });
  await using app = await openRoleApp([review, design], undefined, { studioRoom: true });
  await app.router.navigate({
    to: "/projects/$projectKey",
    params: { projectKey: `${ENVIRONMENT_ID}:/workspace/render` },
  });
  const scene = page.getByRole("region", { name: "Studio room", exact: true });
  const desk = (name: string) => scene.getByRole("button", { name, exact: true });
  await expect.element(desk("Designer, Working")).toBeVisible();
  // Its last turn finished before the person's last visit.
  await expect.element(desk("Project Lead, Idle")).toBeVisible();

  await pressRow(desk("Reviewer, Needs you"));
  const peek = page.getByRole("complementary", { name: "Room details" });
  await expect.element(peek.getByText("Unread handoff from @Project Lead")).toBeVisible();
  await peek.getByRole("button", { name: "Mark reviewed", exact: true }).click();
  await expect.element(desk("Reviewer, Idle")).toBeVisible();
  expect(reads).toEqual([{ projectId: PROJECT_ID, threadId: review.id, handoffIds: ["first"] }]);
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "thread.visit", threadId: review.id }),
    ),
  );
  await expect.element(desk("Designer, Working")).toBeVisible();
});

it("returns to Team chat from a role's open Design tab, by its header and by the sidebar", async () => {
  const projectKey = `${ENVIRONMENT_ID}:/workspace/render`;
  const design = threadWithHistory("design-chat", 1);
  const designRef = scopeThreadRef(ENVIRONMENT_ID, design.id);
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    window.localStorage.removeItem(STUDIO_VIEW_STORAGE_KEY);
    useRightPanelStore.getState().removeThread(designRef);
  });
  // A project last left on its Overview still leads back to the team.
  const views = JSON.stringify({ [projectKey]: "overview" });
  window.localStorage.setItem(STUDIO_VIEW_STORAGE_KEY, views);
  using _team = serveHomeTeam({
    roles: [
      homeRole("designer", "Designer", { workspaceMode: "design", primaryThreadId: design.id }),
    ],
    bindings: [{ threadId: design.id, roleId: "designer", unread: 0, studio: true }],
  });
  using _room = serveStudioRoom({ posts: [] });
  await using app = await openRoleApp(
    [design],
    undefined,
    { studioRoom: true, design: true },
    {},
    { designMode: true },
  );
  const showDesign = async () => {
    await app.router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: design.id },
    });
    await act(() => useRightPanelStore.getState().open(designRef, "design"));
    await expect.element(page.getByRole("tabpanel", { name: "Design", exact: true })).toBeVisible();
  };
  const composer = page.getByRole("textbox", { name: "Message the team" });

  await showDesign();
  await page.getByRole("button", { name: "Team chat", exact: true }).click();
  await expect.element(composer).toBeVisible();

  await showDesign();
  await expect.element(composer).not.toBeInTheDocument();
  await list()
    .getByRole("button", { name: /^Studio · Team chat/ })
    .click();
  await expect.element(composer).toBeVisible();
});

it("answers a teammate's permission and questions from the Studio Room, in the chat that asked", async () => {
  const asks = (name: string, change: (thread: FakeThread) => FakeThread): FakeThread => ({
    ...change(threadWithQuestion(name, "Which layout?")),
    shellRequest: true,
  });
  const room = asks("lead-room", (thread) => ({
    ...thread,
    items: thread.items.map((item) =>
      item.type === "user_input_request"
        ? {
            ...item,
            type: "approval_request",
            requestKind: "command",
            prompt: "pnpm build",
          }
        : item,
    ),
    runtimeRequests: thread.runtimeRequests!.map((request) => ({
      ...request,
      kind: "command",
      responseCapability: {
        type: "live",
        providerSessionId: ProviderSessionId.make("lead-room-session"),
      },
    })),
  }));
  const tester = asks("tester-chat", (thread) => ({
    ...thread,
    items: thread.items.map((item) =>
      item.type === "user_input_request"
        ? {
            ...item,
            questions: [
              ...item.questions,
              { id: "note", header: "Note", question: "Anything else?", options: [] },
            ],
          }
        : item,
    ),
  }));
  using _team = serveHomeTeam({
    roles: [
      homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") }),
      homeRole("tester", "Tester", { primaryThreadId: tester.id }),
    ],
    // The chat an earlier version kept for the room still belongs to its role.
    bindings: [
      { threadId: ThreadId.make("home"), roleId: "lead" },
      { threadId: room.id, roleId: "lead", studio: true },
      { threadId: tester.id, roleId: "tester" },
    ],
  });
  using _room = serveStudioRoom({ posts: [] });
  await using app = await openRoleApp([room, tester], undefined, { studioRoom: true });
  await app.router.navigate({
    to: "/projects/$projectKey",
    params: { projectKey: `${ENVIRONMENT_ID}:/workspace/render` },
  });
  const responses = () =>
    dispatchedCommands().filter((command) => command.type === "runtime-request.respond");
  const waiting = page.getByRole("region", { name: "Waiting for you" });
  const lead = waiting.getByRole("article", { name: "@Project Lead", exact: true });
  const question = waiting.getByRole("article", { name: "@Tester", exact: true });

  await expect.element(lead.getByText("pnpm build")).toBeVisible();
  const allow = lead.getByRole("button", { name: "Allow once", exact: true });
  await allow.click();
  await expect.element(lead.getByText("Decision sent")).toBeVisible();
  await expect.element(allow).toBeDisabled();
  expect(responses()).toEqual([
    expect.objectContaining({
      threadId: room.id,
      requestId: "lead-room-request",
      decision: "accept",
    }),
  ]);

  const [request] = room.runtimeRequests!;
  await emitThreadEvent(room.id, {
    type: "runtime-request.updated",
    payload: { ...request!, status: "resolved", resolvedAt: request!.createdAt },
  });
  await expect.element(lead).not.toBeInTheDocument();
  // The question below it takes the focus its button held.
  expect(question.element().contains(document.activeElement)).toBe(true);

  await question.getByRole("button", { name: /Continue/ }).click();
  await question.getByRole("button", { name: "Next" }).click();
  await question.getByRole("textbox", { name: "Your answer" }).fill("Keep it short");
  await question.getByRole("button", { name: "Review answers" }).click();
  expect(responses()).toHaveLength(1);
  await question.getByRole("button", { name: "Start new turn" }).click();
  await expect.element(question.getByText("Answer sent")).toBeVisible();
  expect(responses().slice(1)).toEqual([
    expect.objectContaining({
      threadId: tester.id,
      requestId: "tester-chat-request",
      answers: { choice: "continue", note: "Keep it short" },
    }),
  ]);
});

it("opens Team chat cards beside the chat and leaves their requests unsent", async () => {
  const designChat = ThreadId.make("design-chat");
  const leadChat = ThreadId.make("home");
  using _team = serveHomeTeam({
    roles: [
      homeRole("lead", "Project Lead", { primaryThreadId: leadChat }),
      homeRole("designer", "Designer", { workspaceMode: "design", primaryThreadId: designChat }),
      homeRole("reviewer", "Reviewer", { permissionMode: "read-only" }),
    ],
    bindings: [
      { threadId: leadChat, roleId: "lead", unread: 0, studio: true },
      { threadId: designChat, roleId: "designer", unread: 0, studio: true },
    ],
  });
  using _room = serveStudioRoom({
    posts: [
      {
        id: "drawn",
        threadId: designChat,
        messageId: MessageId.make("drawn"),
        roleId: "designer",
        roleName: "Designer",
        text: "Design the checkout.",
        createdAt: "2026-12-28T10:00:00.000Z",
        status: "completed",
        reply: "Ready, following [[spec-v3|Spec v3]].",
        designs: [
          {
            id: "11111111-1111-4111-8111-111111111111" as never,
            number: 1,
            title: "Checkout",
          },
        ],
      },
    ],
  });
  const sent: unknown[] = [];
  using _send = answerRpc(WS_METHODS.studioSend, (input: unknown) => {
    sent.push(input);
    return Effect.never;
  });
  using _versions = answerRpc(WS_METHODS.previewVersionList, (input: { threadId: ThreadId }) =>
    Effect.succeed({
      versions:
        input.threadId === designChat
          ? [
              {
                threadId: designChat,
                version: 1,
                id: "ae94041c-47a6-4842-b1a1-2f192d328ba1",
                runId: RunId.make("design-chat-run-0"),
                tabId: "closed",
                siteKey: "shop",
                runtime: "server",
                root: "",
                route: "/",
                port: 5173,
                branch: "main",
                checkpoint: null,
                profileId: null,
                width: 1280,
                height: 800,
                scrollX: 0,
                scrollY: 0,
                // Before the message, so only the switcher offers it.
                createdAt: "2026-12-27T10:00:00.000Z",
              },
            ]
          : [],
    }),
  );
  const url = "https://github.com/acme/shop/pull/12";
  await using app = await openRoleApp(
    [
      {
        ...threadWithHistory("design-chat", 1),
        pullRequests: [
          {
            host: "github.com",
            repository: "acme/shop",
            number: 12,
            url,
            source: "created",
            linkedAt: "2026-12-28T11:00:00.000Z",
            snapshot: {
              state: "open",
              title: "Build the checkout",
              headBranch: "checkout",
              baseBranch: "main",
              isDraft: false,
              updatedAt: null,
              syncedAt: "2026-12-28T11:00:00.000Z",
              checksState: "failing",
            },
            stack: null,
          },
        ],
      },
    ],
    undefined,
    { studioRoom: true, design: true },
  );
  await app.router.navigate({
    to: "/projects/$projectKey",
    params: { projectKey: `${ENVIRONMENT_ID}:/workspace/render` },
  });
  const room = app.router.state.location.pathname;
  const composer = page.getByRole("textbox", { name: "Message the team" });
  const messages = page.getByRole("group", { name: "Messages" });
  await expect
    .element(messages.getByText("Ready, following Spec v3.", { exact: true }))
    .toBeVisible();

  // The chat's own tab opens beside the messages, which stay in use.
  const design = messages.getByRole("group", { name: "Design D1" });
  await design.getByRole("button", { name: "Open D1" }).click();
  const panel = page.getByRole("complementary", { name: "Design", exact: true });
  await expect.element(panel).toBeVisible();
  await expect.element(messages).toBeVisible();
  expect(app.router.state.location.pathname).toBe(room);

  await design.getByRole("button", { name: "Revise D1" }).click();
  await expect.element(composer).toHaveValue("Revise D1: ");
  await expect.element(page.getByText("To Designer", { exact: true })).toBeInTheDocument();
  await expect.element(panel).toBeVisible();

  // The header switches between the project's work without leaving the Room.
  const browse = page.getByRole("group", { name: "Browse project work" });
  const beside = (name: string) => page.getByRole("complementary", { name, exact: true });
  for (const [button, opened] of [
    ["PRs", "Pull request #12"],
    ["Preview", "Preview"],
    ["Designs", "Design"],
  ] as const) {
    const control = browse.getByRole("button", { name: button, exact: true });
    await control.click();
    await expect.element(beside(opened)).toBeVisible();
    await expect.element(control).toHaveAttribute("aria-current", "true");
    await expect.element(messages).toBeVisible();
    expect(app.router.state.location.pathname).toBe(room);
  }

  // On a phone the same tab covers the chat, and closing it returns to the button.
  await using _touch = await touchScreen();
  await page.viewport(390, 844);
  await expect.element(composer).not.toBeInTheDocument();
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(panel).not.toBeInTheDocument();
  await expect.element(design.getByRole("button", { name: "Open D1" })).toHaveFocus();

  // A phone shows the team as one line, with its picture in the composer's options. The keyboard
  // puts both away until it closes, and leaves the messages and the composer in view.
  const scene = page.getByRole("region", { name: "Studio room", exact: true });
  const team = page.getByRole("list", { name: "Teammates" });
  const thread = document.querySelector("[data-studio-thread]")!;
  const box = (part: Element) => part.getBoundingClientRect();
  const togglePicture = async () => {
    await page.getByRole("button", { name: "Team chat options" }).click();
    await page
      .getByRole("dialog", { name: "Team chat options" })
      .getByRole("button", { name: "Room", exact: true })
      .click();
  };
  await expect.element(scene).not.toBeInTheDocument();
  await togglePicture();
  await expect.element(scene).toBeVisible();
  await page.viewport(390, 360);
  await expect.element(scene).not.toBeInTheDocument();
  await expect.element(team).not.toBeInTheDocument();
  await vi.waitFor(() => {
    const field = box(composer.element());
    expect(box(thread).bottom).toBeLessThanOrEqual(field.top);
    expect(field.bottom).toBeLessThanOrEqual(360);
  });
  await page.viewport(390, 844);
  await expect.element(scene).toBeVisible();
  await togglePicture();
  await expect.element(scene).not.toBeInTheDocument();
  await expect.element(team).toBeVisible();
  expect(box(team.element()).bottom).toBeLessThanOrEqual(box(thread).top);

  await userEvent.clear(composer);
  const pullRequest = messages.getByRole("group", { name: "Pull request #12" });
  await expect
    .element(pullRequest.getByText("Some checks were not successful", { exact: true }))
    .toBeVisible();
  await pullRequest.getByRole("button", { name: "Send to @Reviewer" }).click();
  await expect.element(composer).toHaveValue(`Review pull request #12: ${url}`);
  await expect
    .element(page.getByRole("status").getByText("Send to Reviewer", { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Send to Reviewer", exact: true }))
    .toBeVisible();
  expect(sent).toEqual([]);
  useRightPanelStore.getState().removeThread(scopeThreadRef(ENVIRONMENT_ID, designChat));
});

it.each([
  { theme: "light", width: 390, height: 844 },
  { theme: "dark", width: 360, height: 780 },
] as const)(
  "opens a teammate's details as a sheet on a $width px $theme phone, and leaves the chat its space",
  async ({ theme, width, height }) => {
    using _theme = {
      [Symbol.dispose]: () => {
        window.localStorage.removeItem(THEME_APPEARANCE_MODE_STORAGE_KEY);
        refreshTheme();
      },
    };
    window.localStorage.setItem(THEME_APPEARANCE_MODE_STORAGE_KEY, theme);
    refreshTheme();
    const roles = (
      [
        ["lead", "Lead Dev", "LD"],
        ["designer", "UI Designer", "UI"],
        ["reviewer", "Reviewer", "RV"],
        ["qa", "QA Tester", "QA"],
      ] as const
    ).map(([id, name, shortLabel]) =>
      homeRole(id, name, { shortLabel, primaryThreadId: ThreadId.make(`${id}-chat`) }),
    );
    using _team = serveHomeTeam({
      roles,
      bindings: roles.map(({ id, primaryThreadId }) => ({
        threadId: primaryThreadId!,
        roleId: id,
        studio: true as const,
      })),
    });
    // Everyone is at work on a spec, which makes each chip and the card as full as they get.
    using _room = serveStudioRoom({
      posts: roles.map(({ id, name, primaryThreadId }) => ({
        id,
        threadId: primaryThreadId!,
        messageId: MessageId.make(id),
        roleId: id,
        roleName: name,
        text: "Improve the checkout.",
        createdAt: "2026-12-28T10:00:00.000Z",
        status: "working",
        runId: RunId.make(`${primaryThreadId}-run-0`),
        specVersion: 1,
      })),
    });
    const stops: StudioStopInput[] = [];
    using _stop = answerRpc(WS_METHODS.studioStop, (input: StudioStopInput) => {
      stops.push(input);
      return Effect.void;
    });
    await using touch = await touchScreen();
    await using app = await openRoleApp(
      roles.map(({ id }) => ({ ...threadWithHistory(`${id}-chat`, 1), shellRunning: true })),
      undefined,
      { studioRoom: true },
    );
    await page.viewport(width, height);
    await app.router.navigate({
      to: "/projects/$projectKey",
      params: { projectKey: `${ENVIRONMENT_ID}:/workspace/render` },
    });

    const team = page.getByRole("list", { name: "Teammates" });
    const chip = (name: string) => team.getByRole("button", { name: new RegExp(`^${name}, `) });
    const details = page.getByRole("dialog", { name: "Room details" });
    const composer = page.getByRole("textbox", { name: "Message the team" });
    const chatHeight = () =>
      document.querySelector("[data-studio-thread]")!.getBoundingClientRect().height;
    /** Whole on the screen, with no edge, scroller or keyboard cutting into it. */
    const showsWhole = (control: Locator) =>
      expect.element(control).toBeInViewport({ ratio: 0.99 });
    const showsActions = async () => {
      for (const name of ["Stop Lead Dev", "Spec v1", "View turn", "Open chat", "Message"]) {
        await showsWhole(details.getByRole("button", { name, exact: true }));
      }
    };

    for (const { name } of roles) await showsWhole(chip(name));
    expect(document.documentElement.classList.contains("dark")).toBe(theme === "dark");

    // The sheet lies over the chat, which keeps its height, and a tap beside the sheet closes it.
    const lead = chip("Lead Dev").element();
    await touch.press(lead);
    await showsActions();
    const covered = chatHeight();
    await touch.press(lead);
    await expect.element(details).not.toBeInTheDocument();
    await expect.element(chip("Lead Dev")).toHaveFocus();
    expect(chatHeight()).toBe(covered);

    // Message trades the sheet for the composer, set to that teammate.
    await touch.press(chip("UI Designer"));
    await details.getByRole("button", { name: "Message", exact: true }).click();
    await expect.element(details).not.toBeInTheDocument();
    await expect.element(composer).toHaveFocus();
    await composer.fill("Start on the checkout.");
    const send = page.getByRole("button", { name: /^(Send to|Queue for|Steer) UI Designer$/ });

    // With the keyboard up, the chat has at least half of what is left.
    await page.viewport(width, 360);
    await expect.element(team).not.toBeInTheDocument();
    await vi.waitFor(() => expect(chatHeight()).toBeGreaterThanOrEqual(180));
    await showsWhole(composer);
    await showsWhole(send);

    // A name in the chat still opens the sheet there, with every action in reach.
    await page
      .getByRole("group", { name: "Messages" })
      .getByRole("button", { name: "@Lead Dev", exact: true })
      .first()
      .click();
    await showsActions();
    await userEvent.keyboard("{Escape}");
    await expect.element(details).not.toBeInTheDocument();

    await page.getByRole("button", { name: "Team chat options" }).click();
    const stopTeam = page
      .getByRole("dialog", { name: "Team chat options" })
      .getByRole("button", { name: "Stop team", exact: true });
    await showsWhole(stopTeam);
    await stopTeam.click();
    await vi.waitFor(() => expect(stops).toEqual([{ projectId: PROJECT_ID }]));
  },
);

it("keeps Auto-collaborate off until chosen for one project, and stops a teammate or the team", async () => {
  const threads = ["review-chat", "design-chat"].map((name) => threadWithHistory(name, 1));
  const [review, design] = threads;
  using _team = serveHomeTeam({
    roles: [
      homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") }),
      homeRole("reviewer", "Reviewer", { primaryThreadId: review!.id }),
      homeRole("designer", "Designer", { primaryThreadId: design!.id }),
    ],
    bindings: [
      { threadId: ThreadId.make("home"), roleId: "lead", studio: true },
      { threadId: review!.id, roleId: "reviewer", studio: true },
      { threadId: design!.id, roleId: "designer", studio: true },
    ],
  });
  const post = (
    { id, runs }: FakeThread,
    roleId: string,
    roleName: string,
  ): StudioRoomState["posts"][number] => ({
    id: `post-${roleId}`,
    threadId: id,
    messageId: MessageId.make(`post-${roleId}`),
    roleId,
    roleName,
    text: "Improve the checkout.",
    createdAt: "2026-12-28T10:00:00.000Z",
    status: "working",
    runId: runs[0]!.id,
  });
  const posts = [post(review!, "reviewer", "Reviewer"), post(design!, "designer", "Designer")];
  using room = serveStudioRoom({ posts });
  let settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    features: { ...FOCUSED_FEATURES, roles: true, studioRoom: true },
  };
  using _settings = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { patch: ServerSettingsPatch }) =>
      Effect.sync(() => {
        settings = applyServerSettingsPatch(settings, patch);
        emitServerSettings(settings);
        return settings;
      }),
  );
  const stops: StudioStopInput[] = [];
  using _stop = answerRpc(WS_METHODS.studioStop, (input: StudioStopInput) => {
    stops.push(input);
    return Effect.void;
  });
  await using app = await openRoleApp(
    threads.map((thread) => ({ ...thread, shellRunning: true })),
    undefined,
    { studioRoom: true },
  );
  await app.router.navigate({
    to: "/projects/$projectKey",
    params: { projectKey: `${ENVIRONMENT_ID}:/workspace/render` },
  });

  const auto = page.getByRole("switch", { name: "Auto-collaborate" });
  await expect.element(auto).not.toBeChecked();
  await auto.click();
  await expect.element(auto).toBeChecked();
  expect(settings.projectSettingsOverrides[PROJECT_ID]?.autoApproveRoleHandoffs).toBe(true);
  // Other projects keep asking.
  expect(settings.autoApproveRoleHandoffs).toBe(false);
  expect(Object.keys(settings.projectSettingsOverrides)).toEqual([PROJECT_ID]);
  // The switch is disabled until the host has answered the save.
  await expect.element(auto).toBeEnabled();
  await auto.click();
  await expect.element(auto).not.toBeChecked();
  expect(settings.projectSettingsOverrides[PROJECT_ID]?.autoApproveRoleHandoffs ?? false).toBe(
    false,
  );

  const messages = page.getByRole("group", { name: "Messages" });
  const stopTeam = page.getByRole("button", { name: "Stop team", exact: true });
  await messages.getByRole("button", { name: "Stop Reviewer", exact: true }).click();
  await vi.waitFor(() =>
    expect(stops).toEqual([
      { projectId: PROJECT_ID, threadId: review!.id, expectedLatestRunId: review!.runs[0]!.id },
    ]),
  );
  await expect.element(stopTeam).toBeVisible();

  // Every turn has ended, but the Designer's subagent can still wake it to hand off again.
  await emitThreadShell(review!);
  await emitThreadShell({ ...design!, runningSubagentCount: 1 });
  room.update({ posts: posts.map((item) => ({ ...item, status: "completed" })) });
  const stopDesigner = messages.getByRole("button", { name: "Stop Designer", exact: true });
  await expect
    .element(messages.getByRole("button", { name: /^Stop(ping)? Reviewer$/ }))
    .not.toBeInTheDocument();
  await expect.element(stopDesigner).toBeVisible();
  await stopTeam.click();
  await vi.waitFor(() => expect(stops.slice(1)).toEqual([{ projectId: PROJECT_ID }]));

  await emitThreadShell(design!);
  await expect.element(stopDesigner).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: /^Stop(ping the)? team$/ }))
    .not.toBeInTheDocument();
});

it("shows all of a sent handoff's notes, and holds a repeated one until a person approves it", async () => {
  const ending = "Keep the old totals until the migration lands.";
  const repeated = sentHandoff("repeated", {
    origin: "agent",
    status: "pending",
    targetThreadId: null,
    summary: "Check the totals again.",
    autoPaused: true,
  });
  using _team = serveHomeTeam({
    roles: [
      homeRole("lead", "Project Lead", { primaryThreadId: ThreadId.make("home") }),
      homeRole("reviewer", "Reviewer"),
    ],
    handoffs: [repeated],
  });
  using _room = serveStudioRoom({
    posts: [
      {
        id: "handed",
        threadId: ThreadId.make("receipts"),
        messageId: MessageId.make("handed"),
        roleId: "reviewer",
        roleName: "Reviewer",
        author: "agent",
        sourceRoleId: "lead",
        handoffId: "handed",
        autoApproved: true,
        text: [...Array.from({ length: 30 }, (_, i) => `Check total ${i + 1}.`), ending].join(
          "\n\n",
        ),
        createdAt: "2026-12-28T10:00:00.000Z",
        status: "completed",
        reply: "The totals match.",
      },
    ],
    pendingHandoffs: [repeated],
  });
  const decisions: DecideRoleHandoffInput[] = [];
  using _decide = answerRpc(WS_METHODS.roleDecide, (input: DecideRoleHandoffInput) => {
    decisions.push(input);
    return Effect.succeed({
      ...repeated,
      status: "sent" as const,
      targetThreadId: ThreadId.make("receipts"),
    });
  });
  await using app = await openRoleApp(
    [],
    undefined,
    { studioRoom: true },
    { projectSettingsOverrides: { [PROJECT_ID]: { autoApproveRoleHandoffs: true } } },
  );
  await app.router.navigate({
    to: "/projects/$projectKey",
    params: { projectKey: `${ENVIRONMENT_ID}:/workspace/render` },
  });

  const messages = page.getByRole("group", { name: "Messages" });
  const card = messages.getByRole("article", { name: "@Project Lead handed off to @Reviewer" });
  const notes = card.getByText("Handoff notes", { exact: true });
  const last = card.getByText(ending, { exact: true });
  const shown = () => last.query()?.checkVisibility() ?? false;
  /** Whether a box around the last line cuts it off. The list itself only scrolls. */
  const cutOff = () => {
    const { bottom } = last.element().getBoundingClientRect();
    for (let box = last.element().parentElement; box; box = box.parentElement) {
      if (box === messages.element()) return false;
      const clips = /hidden|clip/.test(getComputedStyle(box).overflowY);
      if (clips && bottom > box.getBoundingClientRect().bottom + 1) return true;
    }
    return false;
  };
  await expect.element(card.getByText("Sent automatically")).toBeVisible();
  await vi.waitFor(() => expect(cutOff()).toBe(true));
  await card.getByRole("button", { name: "Show more" }).click();
  await vi.waitFor(() => expect([shown(), cutOff()]).toEqual([true, false]));
  await card.getByRole("button", { name: "Show less" }).click();
  await vi.waitFor(() => expect(cutOff()).toBe(true));
  await notes.click();
  await vi.waitFor(() => expect(shown()).toBe(false));
  await notes.click();
  await vi.waitFor(() => expect(shown()).toBe(true));

  const held = page.getByRole("article", { name: "Message to @Reviewer" });
  await expect
    .element(
      held.getByText("Auto-collaborate paused on a repeated handoff. Approve to continue.", {
        exact: true,
      }),
    )
    .toBeVisible();
  expect(decisions).toEqual([]);
  await held.getByRole("button", { name: "Approve & send" }).click();
  await expect.element(held.getByText("Sent to @Reviewer")).toBeVisible();
  expect(decisions).toEqual([
    expect.objectContaining({ handoffId: repeated.id, decision: "approve" }),
  ]);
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
  // Answered, since role requests queue behind it. The host settles this message only on removal.
  using _read = answerRpc(WS_METHODS.roleRead, () => Effect.void);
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

const ANTIGRAVITY = { instanceId: ProviderInstanceId.make("antigravity"), model: "gpt-5.4" };
// Antigravity is off until the host's settings turn it on, even when it reports itself ready.
const ANTIGRAVITY_ON = {
  providerInstances: { antigravity: { driver: "antigravity", enabled: true } },
};
/** Reports how Antigravity holds a project unchanged. An older host names no protection. */
const emitAntigravity = (protection?: "checked") =>
  emitProviders([
    CODEX_PROVIDER,
    {
      ...CODEX_PROVIDER,
      instanceId: ANTIGRAVITY.instanceId,
      driver: "antigravity",
      design: { available: true, ...(protection && { protection }) },
    },
  ]);
const CANNOT_LOCK = /Antigravity can't keep the project read-only/;
const sentMessages = () =>
  dispatchedCommands().filter((command) => command.type === "message.dispatch");

/** The open chat's composer. While it can't send, its button is named by the reason. */
async function chatComposer(roleName: string) {
  await expect
    .element(page.getByRole("button", { name: new RegExp(`^Role: ${roleName}\\.`) }))
    .toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  return {
    editor,
    notice: page.getByText(CANNOT_LOCK),
    blocked: page.getByRole("button", { name: CANNOT_LOCK }),
    send: page.getByRole("button", { name: "Send message", exact: true }),
  };
}

it("shows and saves the role's own permissions in its chat, and sends only once its agent can hold them", async () => {
  const threadId = ThreadId.make("review-chat");
  const reviewer = homeRole("reviewer", "Reviewer", {
    primaryThreadId: threadId,
    permissionMode: "read-only",
    modelSelection: ANTIGRAVITY,
  });
  using team = serveHomeTeam({
    roles: [reviewer],
    bindings: [{ threadId, roleId: "reviewer", unread: 0 }],
  });
  const newer: ProjectRole = { ...reviewer, name: "Senior Reviewer", revision: 2 };
  const saves: SaveRoleInput[] = [];
  using _save = answerRpc(WS_METHODS.roleSave, (input: SaveRoleInput) => {
    saves.push(input);
    if (input.expectedRevision !== newer.revision) {
      return Effect.fail(new RoleError({ message: "This role changed. Try again." }));
    }
    return Effect.sync(() => {
      const saved: ProjectRole = { ...newer, ...input.role, revision: 3 };
      team.update(() => ({ roles: [saved] }));
      return saved;
    });
  });
  // The fake thread itself is recorded with full access.
  await using app = await openRoleApp(
    [threadWithHistory("review-chat", 1, ANTIGRAVITY)],
    undefined,
    undefined,
    ANTIGRAVITY_ON,
  );
  using _providers = emitAntigravity("checked");
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId },
  });
  const readOnly = page.getByRole("button", { name: "Role permissions: Read-only", exact: true });
  const menu = page.getByRole("menu");
  const choice = (name: string) => menu.getByRole("menuitemradio", { name, exact: true });
  await expect.element(readOnly).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /^Permissions: / }))
    .not.toBeInTheDocument();

  // The reason is there before anything is written, and neither the button nor Enter sends.
  const composer = await chatComposer("Reviewer");
  await expect.element(composer.notice.first()).toBeVisible();
  const text = "Check the migration.";
  await userEvent.type(composer.editor, text);
  await expect.element(composer.blocked).toBeDisabled();
  await userEvent.keyboard("{Enter}");
  await expect.element(composer.editor).toHaveTextContent(text);
  {
    using _enforced = emitAntigravity();
    await expect.element(composer.send).toBeEnabled();
    await expect.element(composer.notice).not.toBeInTheDocument();
  }
  await expect.element(composer.blocked).toBeDisabled();

  await readOnly.click();
  await expect.element(menu.getByText(CANNOT_LOCK)).toBeVisible();
  for (const name of ["Read-only", "Supervised", "Auto-accept edits", "Auto", "Full access"]) {
    await expect.element(choice(name)).toBeVisible();
  }

  // Someone else saved the role first, so this pick is refused and nothing looks changed.
  await choice("Auto").click();
  await expect.element(menu.getByRole("alert")).toHaveTextContent("This role changed. Try again.");
  await expect.element(choice("Read-only")).toHaveAttribute("aria-checked", "true");
  team.update(() => ({ roles: [newer] }));
  // The open menu can hide the page behind it from assistive technology.
  await expect
    .element(page.getByRole("button", { name: /^Role: Senior Reviewer\./, includeHidden: true }))
    .toBeInTheDocument();
  await choice("Auto").click();

  await expect
    .element(page.getByRole("button", { name: "Role permissions: Auto", exact: true }))
    .toBeVisible();
  expect(saves).toEqual(
    [reviewer, newer].map((role) => ({
      projectId: PROJECT_ID,
      role: patchRole(role, { permissionMode: "auto" }),
      expectedRevision: role.revision,
    })),
  );
  // The host moves the role's chats itself, so the app never edits this one alone.
  expect(
    dispatchedCommands().filter((command) => command.type === "thread.runtime-mode.set"),
  ).toEqual([]);

  // The person's own change of permission is the way out, and the draft is still there to send.
  await expect.element(composer.notice).not.toBeInTheDocument();
  await expect.element(composer.send).toBeEnabled();
  expect(sentMessages()).toEqual([]);
  await composer.send.click();
  await vi.waitFor(() =>
    expect(sentMessages()).toEqual([expect.objectContaining({ threadId, text })]),
  );
});

it("holds a read-only role to the same lock in Design, where other roles keep the checked one", async () => {
  const chat: FakeThread = {
    ...threadWithHistory("design-chat", 1, ANTIGRAVITY),
    design: { mode: "design" },
  };
  using cleanup = new DisposableStack();
  cleanup.defer(() =>
    useRightPanelStore.getState().removeThread(scopeThreadRef(ENVIRONMENT_ID, chat.id)),
  );
  const designer = homeRole("designer", "Designer", {
    primaryThreadId: chat.id,
    workspaceMode: "design",
    permissionMode: "read-only",
    modelSelection: ANTIGRAVITY,
  });
  using team = serveHomeTeam({
    roles: [designer],
    bindings: [{ threadId: chat.id, roleId: "designer", unread: 0 }],
  });
  await using app = await openRoleApp([chat], undefined, { design: true }, ANTIGRAVITY_ON, {
    designMode: true,
  });
  using _providers = emitAntigravity("checked");
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: chat.id },
  });
  const { editor, notice, blocked, send } = await chatComposer("Designer");
  await expect.element(notice.first()).toBeVisible();
  const text = "Design the checkout.";
  await userEvent.type(editor, text);
  await expect.element(blocked).toBeDisabled();
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveTextContent(text);

  team.update(() => ({ roles: [{ ...designer, permissionMode: "auto", revision: 2 }] }));
  await expect.element(send).toBeEnabled();
  await expect.element(notice).not.toBeInTheDocument();
  await expect
    .element(
      page.getByRole("button", {
        name: /^(Checked after each turn|Can't be checked: no Git)$/,
      }),
    )
    .toBeVisible();
  expect(sentMessages()).toEqual([]);
  await send.click();
  await vi.waitFor(() =>
    expect(sentMessages()).toEqual([expect.objectContaining({ threadId: chat.id, text })]),
  );
});

it("sends from Team chat to a read-only role only while its agent can lock the project", async () => {
  const role = (id: string, name: string, patch: Partial<ProjectRole>) =>
    homeRole(id, name, { modelSelection: ANTIGRAVITY, ...patch });
  const readers = [
    role("reviewer", "Reviewer", { permissionMode: "read-only" }),
    role("designer", "Designer", { permissionMode: "read-only", workspaceMode: "design" }),
    role("planner", "Planner", { permissionMode: "read-only", workspaceMode: "swarm" }),
  ];
  const writers = [
    role("lead", "Project Lead", { permissionMode: "auto" }),
    role("painter", "Painter", { permissionMode: "auto", workspaceMode: "design" }),
  ];
  using _team = serveHomeTeam({
    roles: [...writers, ...readers],
    bindings: [],
    studioTarget: true,
  });
  using _room = serveStudioRoom({ posts: [] });
  const sent: unknown[] = [];
  using _send = answerRpc(WS_METHODS.studioSend, (input: unknown) => {
    sent.push(input);
    return Effect.succeed(ThreadId.make("review-chat"));
  });
  await using app = await openRoleApp([], undefined, { studioRoom: true }, ANTIGRAVITY_ON);
  using _providers = emitAntigravity("checked");
  await app.router.navigate({
    to: "/projects/$projectKey",
    params: { projectKey: `${ENVIRONMENT_ID}:/workspace/render` },
  });
  const composer = page.getByRole("textbox", { name: "Message the team" });
  const notice = page.getByText(CANNOT_LOCK);
  const send = ({ name }: ProjectRole) =>
    page.getByRole("button", { name: `Send to ${name}`, exact: true });
  const address = async (to: ProjectRole) => {
    await composer.fill(`@${to.name} Check the checkout.`);
    await expect.element(send(to)).toBeVisible();
  };

  for (const reader of readers) {
    await address(reader);
    await expect.element(notice.first()).toBeVisible();
    await expect.element(send(reader)).toBeDisabled();
    await userEvent.keyboard("{Enter}");
    await expect.element(composer).toHaveValue(`@${reader.name} Check the checkout.`);
  }
  for (const writer of writers) {
    await address(writer);
    await expect.element(send(writer)).toBeEnabled();
    await expect.element(notice).not.toBeInTheDocument();
  }

  using _enforced = emitAntigravity();
  for (const reader of readers.toReversed()) {
    await address(reader);
    await expect.element(send(reader)).toBeEnabled();
    await expect.element(notice).not.toBeInTheDocument();
  }
  expect(sent).toEqual([]);
  await send(readers[0]!).click();
  await vi.waitFor(() =>
    expect(sent).toEqual([expect.objectContaining({ targetRoleId: "reviewer" })]),
  );
});
