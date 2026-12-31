import {
  ALL_FEATURES,
  EnvironmentId,
  FOCUSED_FEATURES,
  type ManagedPolicySummary,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { LAST_USED_PROJECT_STORAGE_KEY } from "../hooks/useHandleNewThread";
import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import { makeThreadFixture } from "../test-fixtures";
import type { Project, Thread } from "../types";
import { CommandPalette } from "./CommandPalette";

const entities = vi.hoisted(() => ({
  projects: [] as ReadonlyArray<Project>,
  threads: [] as ReadonlyArray<Thread>,
  activeThread: undefined as Thread | undefined,
  policy: undefined as ManagedPolicySummary | undefined,
  handleNewThread: vi.fn(async () => undefined),
  preloadThreadPullRequestsPanel: vi.fn(),
}));
const useFeatureStore = await vi.hoisted(async () => {
  const [{ create }, contracts] = await Promise.all([
    import("zustand"),
    import("@t3tools/contracts"),
  ]);
  return create(() => contracts.ALL_FEATURES);
});
vi.mock("../state/features", () => ({
  useFeaturesEnvironmentId: (id?: EnvironmentId) => id ?? EnvironmentId.make("local"),
  useFeatures: () => useFeatureStore(),
  useFeatureSettings: () => ({
    features: useFeatureStore(),
    canEdit: true,
    pending: false,
    save: useFeatureStore.setState,
  }),
}));
vi.mock("../state/managedPolicy", async (original) => ({
  ...(await original<typeof import("../state/managedPolicy")>()),
  useManagedPolicy: (id?: EnvironmentId | null) => (id === "local" ? entities.policy : undefined),
}));
vi.mock("./chat/rightPanelSurfacePreload", async (original) => ({
  ...(await original<typeof import("./chat/rightPanelSurfacePreload")>()),
  preloadThreadPullRequestsPanel: entities.preloadThreadPullRequestsPanel,
}));
vi.mock("../state/server", async (original) => {
  const actual = await original<typeof import("../state/server")>();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const { THREAD_JUMP_KEYBINDING_COMMANDS } = await import("@t3tools/contracts");
  // The default jump bindings are desktop-only; these hold in the browser too.
  const jumpBindings = compileResolvedKeybindingsConfig(
    THREAD_JUMP_KEYBINDING_COMMANDS.map((command, index) => ({
      key: `mod+${index + 1}`,
      command,
    })),
  );
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(jumpBindings) };
});
vi.mock("../hooks/useHandleNewThread", async (original) => {
  const actual = await original<typeof import("../hooks/useHandleNewThread")>();
  return {
    ...actual,
    useHandleNewThread: () => ({
      ...actual.useHandleNewThread(),
      activeThread: entities.activeThread,
      handleNewThread: entities.handleNewThread,
    }),
  };
});
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => entities.projects,
  usePaletteThreadShells: () => entities.threads,
  readVisibleThreadShells: () => entities.threads,
  useServerConfigs: () =>
    new Map([
      [
        EnvironmentId.make("local"),
        {
          environment: { capabilities: { agentRoles: true, studioRoom: true } },
          settings: { projectSettingsOverrides: {} },
        },
      ],
    ]),
}));

function setup(state: Partial<typeof entities> = {}) {
  // Earlier browser test files share this origin's localStorage; a remembered project
  // that is not listed here hides the default "New thread in <project>" row.
  removeLocalStorageItem(LAST_USED_PROJECT_STORAGE_KEY);
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  useFeatureStore.setState(ALL_FEATURES);
  entities.projects = state.projects ?? [];
  entities.threads = state.threads ?? [];
  entities.activeThread = state.activeThread;
  entities.policy = state.policy;
  entities.handleNewThread.mockClear();
  entities.preloadThreadPullRequestsPanel.mockClear();
}

function setupThreadWithLinkedPullRequest() {
  const thread = makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/app",
        number: 1,
        url: "https://github.com/acme/app/pull/1",
        source: "manual",
        linkedAt: "2026-03-01T00:00:00.000Z",
        snapshot: null,
        stack: null,
      },
    ],
  });
  setup({ threads: [thread], activeThread: thread });
}

function makeProject(title: string): Project {
  return {
    id: ProjectId.make(title),
    environmentId: EnvironmentId.make("local"),
    title,
    workspaceRoot: `/work/${title}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("CommandPalette open intents", () => {
  it("steps back from a submenu on one fresh Escape, to the row that opened it", async () => {
    setup({ projects: [makeProject("Acme"), makeProject("Beta")] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await expect.element(page.getByRole("combobox", { name: "Search workspace" })).toHaveFocus();
    await userEvent.click(page.getByRole("button", { name: "Commands", exact: true }));
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(page.getByRole("option", { name: /^New thread in\.\.\./ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");

    const submenuInput = page.getByPlaceholder("Search...");
    await expect.element(submenuInput).toHaveFocus();
    await act(() =>
      submenuInput
        .element()
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", repeat: true, bubbles: true }),
        ),
    );
    await expect.element(submenuInput).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("combobox", { name: "Search workspace" })).toHaveFocus();
    await expect
      .element(page.getByRole("option", { name: /^New thread in\.\.\./ }))
      .toHaveAttribute("aria-selected", "true");
  });

  it("offers to enable a feature that is off only when it is searched for", async () => {
    setup({ projects: [makeProject("Acme")] });
    useFeatureStore.setState(FOCUSED_FEATURES);
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    const search = page.getByRole("combobox", { name: "Search workspace" });
    await expect.element(search).toHaveFocus();
    const offers = page.getByRole("option", { name: /^Enable / });
    await userEvent.click(page.getByRole("button", { name: "Commands", exact: true }));
    await expect.element(page.getByRole("option", { name: /^New thread in\.\.\./ })).toBeVisible();
    await expect.element(offers).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("option", { name: /^Open (workflows|automations)/ }))
      .not.toBeInTheDocument();

    for (const [query, feature] of [
      ["mockups", "Design"],
      ["specs", "Swarm"],
      ["headroom", "Swarm"],
      ["notes", "Knowledge"],
      ["handoffs", "Agent Team"],
      ["group chat", "Studio Room"],
      ["releases", "Workflows"],
      ["production", "Workflows"],
      ["schedules", "Automations"],
    ] as const) {
      await userEvent.fill(search, query);
      await expect
        .element(page.getByRole("option", { name: new RegExp(`^Enable ${feature}`) }))
        .toBeVisible();
    }

    await page.getByRole("option", { name: /^Enable Automations/ }).click();
    await expect
      .element(page.getByRole("option", { name: /^Automations & Devices enabled/ }))
      .toBeVisible();
    await expect.element(page.getByRole("option", { name: /^Open automations/ })).toBeVisible();
    await expect.element(search).toHaveValue("schedules");
    expect(useFeatureStore.getState()).toEqual({ ...FOCUSED_FEATURES, automations: true });
  });

  it("does not offer a feature that the only machine's administrator locked", async () => {
    setup({ policy: { organization: "Acme", lockedSettings: ["features.roles"] } });
    useFeatureStore.setState({ ...FOCUSED_FEATURES, roles: false });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    const search = page.getByRole("combobox", { name: "Search workspace" });
    await userEvent.fill(search, "handoffs");
    const locked = page.getByRole("option", { name: /^Enable Agent Team/ });
    await expect.element(locked).toMatchTextContent("Managed by Acme.");
    await expect.element(locked).toHaveAttribute("aria-disabled", "true");
    await userEvent.fill(search, "releases");
    await expect
      .element(page.getByRole("option", { name: /^Enable Workflows/ }))
      .not.toHaveAttribute("aria-disabled", "true");
  });

  it("opens the searched project overview and restores the highlighted result on Back", async () => {
    const environmentId = EnvironmentId.make("local");
    const projectId = ProjectId.make("acme");
    const parentId = ThreadId.make("parent");
    const delegatedId = ThreadId.make("delegated");
    setup({
      projects: [
        {
          id: projectId,
          environmentId,
          title: "Acme",
          workspaceRoot: "/work/acme",
          repositoryIdentity: null,
          defaultModelSelection: null,
          createdAt: "2026-03-01T00:00:00.000Z",
          updatedAt: "2026-03-01T00:00:00.000Z",
          scripts: [],
        },
      ],
      threads: [
        makeThreadFixture({
          id: parentId,
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-02T00:00:00.000Z",
        }),
        makeThreadFixture({
          id: ThreadId.make("subagent"),
          environmentId,
          projectId,
          updatedAt: "2026-03-03T00:00:00.000Z",
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        }),
        makeThreadFixture({
          id: delegatedId,
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-04T00:00:00.000Z",
          delegatedFrom: {
            environmentId,
            threadId: parentId,
            title: "Parent",
          },
        }),
        makeThreadFixture({
          id: ThreadId.make("settled"),
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-05T00:00:00.000Z",
          settledOverride: "settled",
        }),
        makeThreadFixture({
          id: ThreadId.make("snoozed"),
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-06T00:00:00.000Z",
          snoozedUntil: "2999-01-01T00:00:00.000Z",
        }),
      ],
    });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Acme" });
    await page.getByRole("option", { name: /Acme/ }).first().click();

    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe("/projects/local%3A%2Fwork%2Facme"),
    );
    await act(() => screen.router?.history.back());
    const search = page.getByRole("combobox", { name: "Search workspace" });
    await expect.element(search).toHaveFocus();
    await expect.element(search).toHaveValue("Acme");
    await expect
      .element(page.getByRole("option", { name: /Acme/ }).first())
      .toHaveAttribute("aria-selected", "true");
  });

  it("numbers filtered New thread in... rows from 1 and jumps to them", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    setup({ projects: [makeProject("server"), makeProject("lima")] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });
    await userEvent.fill(page.getByPlaceholder("Search..."), "li");
    await expect.element(page.getByRole("option", { name: /server/ })).not.toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: /lima/ })).toMatchTextContent("Ctrl1");
    await userEvent.keyboard("{Control>}1{/Control}");

    await vi.waitFor(() =>
      expect(entities.handleNewThread).toHaveBeenCalledWith({
        environmentId: EnvironmentId.make("local"),
        projectId: ProjectId.make("lima"),
      }),
    );
  });

  it("lets Shift+Home and Shift+End select text in the search input", async () => {
    setup({ projects: [makeProject("server"), makeProject("lima")] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "lima" });
    const input = page.getByRole("combobox", { name: "Search workspace" });
    await expect.element(input).toHaveValue("lima");
    await expect.element(page.getByRole("option", { name: /lima/ }).first()).toBeVisible();
    const element = input.element() as HTMLInputElement;
    element.setSelectionRange(4, 4);

    await userEvent.keyboard("{Shift>}{Home}{/Shift}");
    expect([element.selectionStart, element.selectionEnd]).toEqual([0, 4]);

    element.setSelectionRange(0, 0);
    await userEvent.keyboard("{Shift>}{End}{/Shift}");
    expect([element.selectionStart, element.selectionEnd]).toEqual([0, 4]);
  });

  it("shows the environment label on scratch threads without a project", async () => {
    const environmentId = EnvironmentId.make("remote");
    setup({
      projects: [],
      threads: [
        makeThreadFixture({
          id: ThreadId.make("scratch-thread"),
          environmentId,
          projectId: ProjectId.make("missing-scratch-project"),
          title: "Scratchpad investigation",
          branch: null,
        }),
      ],
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Scratchpad" });

    const option = page.getByRole("option", { name: /Scratchpad investigation/ });
    await expect.element(option).toBeVisible();
    await expect.element(option.getByText("Remote")).toBeVisible();
  });

  it("preloads the linked items panel when hover after typing highlights its row", async () => {
    setupThreadWithLinkedPullRequest();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await userEvent.fill(page.getByRole("combobox", { name: "Search workspace" }), "linked");
    const option = page.getByRole("option", { name: /Show linked items/ });
    // Typing already highlights the best row here; the pointer has to move over it to count.
    await option.hover({ position: { x: 8, y: 8 } });
    await option.hover({ position: { x: 24, y: 10 } });

    await expect.element(option).toHaveAttribute("data-highlighted");
    expect(entities.preloadThreadPullRequestsPanel).toHaveBeenCalled();
  });

  it("preloads the linked items panel when ArrowDown after typing highlights its row", async () => {
    setupThreadWithLinkedPullRequest();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await userEvent.fill(page.getByRole("combobox", { name: "Search workspace" }), "linked");
    const option = page.getByRole("option", { name: /Show linked items/ });
    await expect.element(option).toBeVisible();
    // Typing already highlights the best row here, so step off it and back.
    await userEvent.keyboard("{ArrowUp}{ArrowDown}");

    await expect.element(option).toHaveAttribute("data-highlighted");
    expect(entities.preloadThreadPullRequestsPanel).toHaveBeenCalled();
  });
});
