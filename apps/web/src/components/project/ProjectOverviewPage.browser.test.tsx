import "~/index.css";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { derivePhysicalProjectKey } from "@t3tools/client-runtime/state/project-grouping";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type ProjectRole,
  type RoleOpenInput,
  type RoleTeam,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import type { Project } from "../../types";
import { makeThreadFixture } from "../../test-fixtures";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { groupSidebarThreadsByProject } from "../Sidebar.logic";
import { SidebarProvider } from "../ui/sidebar";

const fixture = vi.hoisted(() => ({
  readable: false,
  directory: false,
  workflows: true,
  studioRoom: false,
  offline: false,
  denied: false,
  refreshStatus: vi.fn(),
  threads: [] as unknown[],
  projects: [] as unknown[],
  delegatedUnderParent: new Set<string>() as ReadonlySet<string>,
  team: { projectId: "receipts", roles: [], bindings: [], handoffs: [] } as unknown,
  openRole: vi.fn(async (_input: unknown): Promise<ThreadId> => "role-chat" as ThreadId),
  navigate: vi.fn(async (_options: unknown) => undefined),
  newThread: vi.fn(async (_ref: unknown) => undefined),
  workspace: vi.fn((_destination: string, _ref?: unknown, _projectKey?: string) => undefined),
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => fixture.navigate) as never,
}));
// Projects and conversations as the servers list them; the page groups them itself.
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShells: (() => fixture.threads) as never,
  useProjects: (() => fixture.projects) as never,
  useDelegatedUnderParent: (() => fixture.delegatedUnderParent) as never,
}));
vi.mock(import("../../state/features"), async (original) => {
  const { ALL_FEATURES } = await import("@t3tools/contracts");
  return {
    ...(await original()),
    useFeatures: () => ({
      ...ALL_FEATURES,
      workflows: fixture.workflows,
      studioRoom: fixture.studioRoom,
    }),
  };
});
vi.mock(import("../studio/StudioRoom"), () => ({
  StudioRoom: ({ projectId, restoreDesk, onFocusRole }) => (
    <section aria-label="Studio" data-desk={restoreDesk}>
      <button type="button" onClick={() => onFocusRole({ ...role("lead", "Lead"), projectId })}>
        Lead’s desk
      </button>
    </section>
  ),
}));
// The widest bar: every kind of work, each with a list to choose from.
vi.mock(import("../studio/useStudioBrowse"), () => ({
  useStudioBrowse: () => {
    const two = (tag: string) =>
      ["1", "2"].map((number) => ({
        key: tag + number,
        threadId: "done" as ThreadId,
        tag: tag + number,
        title: "Receipt",
        address: false,
        from: "Lead",
        select: () => undefined,
      }));
    return { design: two("D"), preview: two("V"), "pull-request": two("#"), earlier: null };
  },
}));
vi.mock(import("../../hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => fixture.newThread) as never,
}));
vi.mock(import("../ProjectFavicon"), () => ({
  ProjectFavicon: () => <span aria-hidden>R</span>,
}));
vi.mock(import("../sidebar/useWorkspaceNavigation"), () => ({
  useWorkspaceNavigation: (() => fixture.workspace) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useConnectedEnvironmentIds: () => (fixture.offline ? [] : [LOCAL]),
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScopeDenied: () => fixture.denied,
  useEnvironmentScope: (id, scope) =>
    id === LOCAL &&
    (scope === AuthOrchestrationOperateScope ||
      (fixture.readable &&
        (scope === AuthFilesystemReadScope || scope === AuthOrchestrationReadScope))),
}));
vi.mock(import("../../state/projects"), async (original) => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const folder = Atom.make(() =>
    AsyncResult.success({ entries: [fixture.directory ? { kind: "directory" as const } : null] }),
  );
  return { ...(await original()), projectFolderMetadata: () => folder };
});
vi.mock(import("../../state/roles"), async (original) => {
  const actual = await original();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Effect = await import("effect/Effect");
  const permitted = Atom.make(true);
  const { roleEnvironment } = actual;
  const studio = Atom.make(AsyncResult.success({ projectId: "receipts" as ProjectId, posts: [] }));
  let shown = {
    team: fixture.team,
    atom: Atom.make(AsyncResult.success(fixture.team as RoleTeam)),
  };
  return {
    ...actual,
    roleEnvironment: {
      ...roleEnvironment,
      state: () => {
        const { team } = fixture;
        if (shown.team !== team) {
          shown = { team, atom: Atom.make(AsyncResult.success(team as RoleTeam)) };
        }
        return shown.atom;
      },
      studio: () => studio,
      save: { ...roleEnvironment.save, permissionAtom: () => permitted },
      open: {
        ...roleEnvironment.open,
        permissionAtom: () => permitted,
        run: (_registry, { input }) => Effect.promise(() => fixture.openRole(input)),
      },
    },
  };
});
vi.mock(import("../../state/vcs"), async (original) => {
  const actual = await original();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const { mergeGitStatusParts } = await import("@t3tools/shared/git");
  const Effect = await import("effect/Effect");
  const plain = mergeGitStatusParts(
    {
      isRepo: false,
      hasPrimaryRemote: false,
      isDefaultRef: false,
      refName: null,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
    },
    null,
  );
  const status = Atom.make(AsyncResult.success(plain));
  return {
    ...actual,
    vcsEnvironment: {
      ...actual.vcsEnvironment,
      status: () => status,
      refreshStatus: {
        ...actual.vcsEnvironment.refreshStatus,
        run: (_registry, input) => {
          fixture.refreshStatus(input);
          return Effect.succeed(plain);
        },
      },
    },
  };
});

import { STUDIO_VIEW_STORAGE_KEY } from "../studio/studioView";
import { ProjectOverviewPage } from "./ProjectOverviewPage";

const LOCAL = EnvironmentId.make("local");
const REMOTE = EnvironmentId.make("studio");
const RECEIPTS = ProjectId.make("receipts");
const receiptsRepository = {
  canonicalKey: "github.com/example/receipts",
  locator: {
    source: "git-remote" as const,
    remoteName: "origin",
    remoteUrl: "https://github.com/example/receipts.git",
  },
  name: "receipts",
};

const project = (overrides: Partial<Project> & Pick<Project, "id">): Project => ({
  environmentId: LOCAL,
  title: "receipts",
  workspaceRoot: "C:\\work\\receipts",
  repositoryIdentity: receiptsRepository,
  defaultModelSelection: { instanceId: ProviderInstanceId.make("devReplay"), model: "replay" },
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-20T00:00:00.000Z",
  scripts: [],
  ...overrides,
});
const RECEIPTS_KEY = receiptsRepository.canonicalKey;
/** The page reads this as now; fixture times are set back from it. */
const NOW = new Date("2026-11-27T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** Mocks only Date, so the page's clock reads NOW while polling still runs in real time. */
function pinClock() {
  vi.setSystemTime(NOW);
  return { [Symbol.dispose]: () => vi.useRealTimers() };
}

const run = (id: string, status: string, completedAt: string | null = null) =>
  ({
    runId: RunId.make(id),
    status,
    requestedAt: "2026-11-27T09:00:00.000Z",
    startedAt: "2026-11-27T09:00:05.000Z",
    completedAt,
    assistantMessageId: null,
  }) as EnvironmentThreadShell["latestRun"];

const runtime = (activeRunId: string) =>
  ({
    status: "running",
    activeRunId: RunId.make(activeRunId),
    activityStartedAt: "2026-11-27T09:00:05.000Z",
    providerInstanceId: "devReplay",
    providerName: null,
    lastError: null,
    updatedAt: "2026-11-27T09:00:05.000Z",
  }) as EnvironmentThreadShell["runtime"];

const thread = (id: string, title: string, extra: Partial<EnvironmentThreadShell> = {}) => ({
  ...makeThreadFixture({ environmentId: LOCAL, id: ThreadId.make(id), projectId: RECEIPTS, title }),
  updatedAt: minutesAgo(60),
  ...extra,
});

const role = (id: string, name: string): ProjectRole => ({
  projectId: RECEIPTS,
  id,
  slug: id,
  name,
  shortLabel: "RV",
  modelSelection: null,
  permissionMode: "read-only",
  workspaceMode: "code",
  sessionCadence: "continuous",
  autoRefreshMemory: false,
  instructions: "Review receipts.",
  rolePath: `cq-internal/roles/${id}.md`,
  revision: 1,
  primaryThreadId: null,
  archived: false,
  unread: 0,
});

function seed() {
  fixture.team = { projectId: RECEIPTS, roles: [], bindings: [], handoffs: [] } satisfies RoleTeam;
  fixture.openRole.mockReset();
  fixture.readable = false;
  fixture.directory = false;
  fixture.workflows = true;
  fixture.studioRoom = false;
  fixture.offline = false;
  fixture.denied = false;
  localStorage.removeItem(STUDIO_VIEW_STORAGE_KEY);
  fixture.refreshStatus.mockClear();
  const recently = minutesAgo(30);
  fixture.projects = [project({ id: RECEIPTS })];
  fixture.delegatedUnderParent = new Set();
  fixture.threads = [
    thread("plan", "Ship printable receipts", {
      latestRun: run("run-print", "running"),
      runtime: runtime("run-print"),
      updatedAt: minutesAgo(10),
    }),
    // At work with a follow-up queued behind the turn, as the sidebar reads it: Working.
    thread("login", "Fix the login redirect", {
      latestRun: run("run-login-follow-up", "queued"),
      runtime: runtime("run-login"),
    }),
    thread("asks", "Choose the tax rounding rule", { hasPendingUserInput: true }),
    thread("done", "Write the release notes", {
      latestRun: run("run-done", "completed", recently),
    }),
  ];
  fixture.navigate.mockClear();
  fixture.newThread.mockClear();
  fixture.workspace.mockClear();
}

const overviewOf = (projectKey: string) => (
  <SidebarProvider>
    <ProjectOverviewPage projectKey={projectKey} />
  </SidebarProvider>
);
const ui = overviewOf(RECEIPTS_KEY);

it("distinguishes a missing checkout from a plain folder and recovers on refresh", async () => {
  seed();
  fixture.readable = true;
  await using screen = await render(ui);
  await expect.element(screen.getByText(/folder is missing or inaccessible/)).toBeVisible();
  fixture.directory = true;
  await screen.getByRole("button", { name: "Refresh status" }).click();
  await expect.element(screen.getByText("This folder isn’t a Git repository.")).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "receipts" })).toBeVisible();
  expect(fixture.refreshStatus).toHaveBeenCalledWith({
    environmentId: LOCAL,
    input: { cwd: "C:\\work\\receipts", localOnly: true },
  });
});

it("opens a role chat from the overview unless the person has left", async () => {
  seed();
  fixture.readable = true;
  const prefix = "Receipts and printable statements reviewer for the";
  const [north, south] = [`${prefix} north shops`, `${prefix} south shops`];
  fixture.team = {
    projectId: RECEIPTS,
    roles: [role("north", north), role("south", south)],
    bindings: [],
    handoffs: [],
  } satisfies RoleTeam;
  const opening: Array<PromiseWithResolvers<ThreadId>> = [];
  fixture.openRole.mockImplementation(() => {
    const request = Promise.withResolvers<ThreadId>();
    opening.push(request);
    return request.promise;
  });
  await page.viewport(1280, 900);
  await using screen = await render(ui);
  const chip = screen.getByRole("button", { name: north, exact: true });
  // Both names are cut at the same place, so the tooltip tells them apart.
  await chip.hover();
  await expect.element(page.getByText(north).nth(1)).toBeVisible();

  await act(() => screen.router?.history.push("/?from=sidebar"));
  await chip.click();
  await vi.waitFor(() => expect(opening).toHaveLength(1));
  await act(async () => {
    screen.router?.history.back();
    await vi.waitFor(() => expect(screen.router?.state.location.href).toBe("/"));
    opening[0]?.resolve(ThreadId.make("late"));
  });
  await expect.element(chip).toBeEnabled();
  expect(fixture.navigate).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: south, exact: true }).click();
  await vi.waitFor(() => expect(opening).toHaveLength(2));
  expect(fixture.openRole).toHaveBeenLastCalledWith({
    projectId: RECEIPTS,
    roleId: "south",
    fresh: false,
  } satisfies RoleOpenInput);
  await act(() => opening[1]?.resolve(ThreadId.make("south-chat")));
  await vi.waitFor(() =>
    expect(fixture.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: LOCAL, threadId: "south-chat" },
    }),
  );
});

it("opens on the Room, keeps the choice of Overview and still follows section links", async () => {
  seed();
  fixture.readable = true;
  await page.viewport(1280, 720);
  const room = page.getByRole("region", { name: "Studio" });
  const toggle = (name: string) =>
    page.getByRole("group", { name: "Project page" }).getByRole("button", { name });
  {
    await using _off = await render(ui);
    await expect.element(page.getByRole("heading", { name: "receipts" })).toBeVisible();
    await expect.element(toggle("Room")).not.toBeInTheDocument();
  }
  fixture.studioRoom = true;
  fixture.team = {
    projectId: RECEIPTS,
    roles: [role("lead", "Lead")],
    bindings: [],
    handoffs: [],
  } satisfies RoleTeam;
  fixture.openRole.mockResolvedValue(ThreadId.make("lead-chat"));
  {
    await using screen = await render(ui);
    await expect.element(room).toBeVisible();
    const pane = document.querySelector("[data-studio-pane]")!;
    expect(pane.getBoundingClientRect().bottom).toBeCloseTo(720, 0);
    expect(room.element().getBoundingClientRect().height).toBeCloseTo(pane.clientHeight, 0);

    await act(() =>
      screen.router?.history.push("/", {
        projectOverview: {
          projectKey: RECEIPTS_KEY,
          checkout: JSON.stringify([derivePhysicalProjectKey(project({ id: RECEIPTS })), null]),
          desk: "lead",
        },
      } as never),
    );
    await expect.element(room).toHaveAttribute("data-desk", "lead");

    await screen.getByRole("button", { name: "Lead’s desk" }).click();
    await vi.waitFor(() =>
      expect(fixture.navigate).toHaveBeenCalledExactlyOnceWith({
        to: "/$environmentId/$threadId",
        params: { environmentId: LOCAL, threadId: "lead-chat" },
      }),
    );
    expect(fixture.openRole).toHaveBeenCalledExactlyOnceWith({
      projectId: RECEIPTS,
      roleId: "lead",
      fresh: false,
    } satisfies RoleOpenInput);

    // The project's name and both pages stay readable, and the other tools stay in reach.
    for (const width of [390, 768, 980]) {
      await page.viewport(width, 844);
      const bar = document.querySelector(".cq-overview-bar")!;
      const name = bar.querySelector<HTMLElement>(".cq-overview-project > span:last-of-type")!;
      await vi.waitFor(() => {
        expect(name.textContent).toBe("receipts");
        expect(name.clientWidth).toBeGreaterThan(0);
        expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
        for (const button of bar.querySelectorAll("button")) {
          expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(width);
        }
      });
    }
    await page.viewport(390, 844);
    await screen.getByRole("button", { name: "More actions" }).click();
    await expect
      .element(page.getByRole("menuitem", { name: "Unattributed helper requests" }))
      .toBeVisible();
    await page.getByRole("menuitem", { name: "Explore workspace" }).click();
    expect(fixture.workspace).toHaveBeenCalledOnce();
    // A phone's bar has no place for the pages, so they are in the same menu.
    await screen.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitemradio", { name: "Overview" }).click();
    await expect.element(room).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitemradio", { name: "Room" }).click();
    await expect.element(room).toBeVisible();
    await page.viewport(1280, 720);

    await toggle("Overview").click();
    await expect.element(room).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Agent Setup" })).toBeVisible();
    // Choosing the Room again starts afresh instead of moving focus to the old desk.
    await toggle("Room").click();
    await expect.element(room).not.toHaveAttribute("data-desk");
    await toggle("Overview").click();
  }
  {
    await using _reopened = await render(ui);
    await expect.element(toggle("Overview")).toHaveAttribute("aria-pressed", "true");
    await expect.element(room).not.toBeInTheDocument();
    await toggle("Room").click();
    await expect.element(room).toBeVisible();
  }
  await using linked = await render(ui, { router: "/#releases" });
  await expect
    .element(linked.getByRole("button", { name: "Releases" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(room).not.toBeInTheDocument();
});

it("pauses an open Room while its machine is away, and closes it when access is gone", async () => {
  seed();
  fixture.readable = true;
  fixture.studioRoom = true;
  const room = () => document.querySelector('[aria-label="Studio"]');
  const pane = () => document.querySelector("[data-studio-pane]");
  await using screen = await render(overviewOf(RECEIPTS_KEY));
  await vi.waitFor(() => expect(room()).not.toBeNull());
  const opened = room();

  fixture.offline = true;
  fixture.readable = false;
  await screen.rerender(overviewOf(RECEIPTS_KEY));
  expect(room()).toBe(opened);
  expect(pane()?.hasAttribute("inert")).toBe(true);
  await expect.element(screen.getByRole("button", { name: "Connections" })).toBeVisible();

  // Reconnected, with the host yet to confirm this session.
  fixture.offline = false;
  await screen.rerender(overviewOf(RECEIPTS_KEY));
  expect(pane()?.hasAttribute("inert")).toBe(true);
  fixture.readable = true;
  await screen.rerender(overviewOf(RECEIPTS_KEY));
  expect(room()).toBe(opened);
  expect(pane()?.hasAttribute("inert")).toBe(false);

  fixture.readable = false;
  fixture.denied = true;
  await screen.rerender(overviewOf(RECEIPTS_KEY));
  expect(room()).toBeNull();
});

it("starts nothing new from an archived checkout", async () => {
  seed();
  fixture.readable = true;
  const archived = project({
    id: ProjectId.make("receipts-old"),
    workspaceRoot: "C:\\work\\receipts-old",
    archivedAt: "2026-11-21T00:00:00.000Z",
  });
  fixture.projects = [project({ id: RECEIPTS }), archived];
  await page.viewport(1280, 900);
  await using screen = await render(ui);
  const start = screen.getByRole("button", { name: /^New (chat|role)$/ });
  await vi.waitFor(() => expect(start.elements()).toHaveLength(2));
  fixture.team = {
    projectId: archived.id,
    roles: [{ ...role("lead", "Lead"), projectId: archived.id }],
    bindings: [],
    handoffs: [],
  } satisfies RoleTeam;
  await act(() =>
    screen.router?.history.push("/", {
      projectOverview: {
        projectKey: RECEIPTS_KEY,
        checkout: JSON.stringify([derivePhysicalProjectKey(archived), null]),
      },
    } as never),
  );
  await expect.element(screen.getByRole("button", { name: /receipts-old/ })).toBeVisible();
  await expect.element(start).not.toBeInTheDocument();
  await expect.element(screen.getByRole("list", { name: "Team" })).not.toBeInTheDocument();
});

it("shows the overview for a saved Releases link while Workflows is off", async () => {
  seed();
  fixture.workflows = false;
  await using screen = await render(ui, { router: "/#releases" });
  await expect
    .element(screen.getByRole("button", { name: "Overview", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("button", { name: /^Working now/ })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Agent Setup" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^(Production|Releases)$/ }))
    .not.toBeInTheDocument();
});

const lane = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".mh-lane")].find(
    (section) => section.querySelector(".mh-lane-head span")?.textContent === name,
  )!;
const titles = (name: string) =>
  [...lane(name).querySelectorAll(".mh-lane-title")].map((node) => node.textContent);

it("keeps every lane readable and in place at phone width", async () => {
  seed();
  using _clock = pinClock();
  await page.viewport(390, 844);
  await using screen = await render(ui);
  await expect.element(screen.getByRole("heading", { name: "receipts" })).toBeVisible();
  // One column, Needs you first, and nothing wider than the screen.
  const order = [...document.querySelectorAll(".mh-lane-head span:first-child")].map(
    (node) => node.textContent,
  );
  expect(order).toEqual(["Needs you", "Working now", "Recent chats"]);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  for (const row of document.querySelectorAll<HTMLElement>(".mh-lane-row")) {
    expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(390);
    expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  }

  const working = screen.getByRole("button", { name: /^Working now/ });
  await working.click();
  await expect.element(working).toHaveAttribute("aria-expanded", "false");
  await expect
    .element(screen.getByRole("button", { name: /^Working\. Ship printable receipts/ }))
    .not.toBeInTheDocument();
  // Widening the window keeps what the person opened.
  await screen.getByRole("button", { name: "New chat" }).click();
  expect(fixture.newThread).toHaveBeenCalledOnce();
  await page.viewport(1280, 900);
  await expect.element(screen.getByRole("heading", { name: "receipts" })).toBeVisible();
  await expect.element(working).toHaveAttribute("aria-expanded", "false");
  await working.click();
  await expect
    .element(screen.getByRole("button", { name: /^Working\. Ship printable receipts/ }))
    .toBeVisible();
  await page.viewport(390, 844);
  await screen.getByRole("button", { name: "All threads" }).click();
  await expect
    .element(screen.getByRole("searchbox", { name: "Search conversations" }))
    .toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
});

it("says where each conversation stands and which agent it is set to", async () => {
  seed();
  using _clock = pinClock();
  await page.viewport(1440, 900);
  await using screen = await render(ui);
  await expect.element(screen.getByRole("heading", { name: "receipts" })).toBeVisible();
  const roles = (name: string) =>
    [...lane(name).querySelectorAll(".mh-lane-row")].map((row) => [
      row.querySelector(".mh-lane-title")?.textContent,
      row.querySelector("[data-agent-role]")?.textContent ?? null,
    ]);
  expect(roles("Working now")).toEqual([
    ["Working", null],
    ["Working", null],
  ]);
  await screen.getByRole("button", { name: /^Threads 4/ }).click();
  const expand = screen.getByRole("button", { name: "View all", exact: true });
  await expect.element(expand).toHaveAttribute("aria-expanded", "false");
  await expand.click();
  await expect
    .element(screen.getByRole("button", { name: "Show less" }))
    .toHaveAttribute("aria-expanded", "true");
  const rows = [...lane("Conversations").querySelectorAll(".mh-lane-row")].map((row) => [
    row.querySelector(".mh-lane-title")?.textContent,
    row.querySelector(".mh-lane-where")?.textContent,
    row.querySelector(".mh-lane-agent")?.textContent,
  ]);
  expect(rows).toEqual([
    ["Ship printable receipts", "Working", "codexgpt-5.4"],
    ["Fix the login redirect", "Working", "codexgpt-5.4"],
    ["Choose the tax rounding rule", "Waiting for your answer", "codexgpt-5.4"],
    ["Write the release notes", "Finished", "codexgpt-5.4"],
  ]);
  expect(roles("Conversations").every(([, role]) => role === null)).toBe(true);

  const search = screen.getByRole("searchbox", { name: "Search conversations" });
  const filter = screen.getByRole("button", { name: "Filter by state" });
  await filter.click();
  await page.getByRole("menuitemradio", { name: "Working now" }).click();
  await expect.element(filter).toHaveAttribute("aria-expanded", "false");
  await vi.waitFor(() =>
    expect(titles("Conversations")).toEqual(["Ship printable receipts", "Fix the login redirect"]),
  );
  expect(lane("Conversations").querySelector(".mh-lane-where")?.textContent).toBe("Working");
  await search.click();
  await userEvent.fill(search, "CODEX redirect");
  await vi.waitFor(() => expect(titles("Conversations")).toEqual(["Fix the login redirect"]));
  await userEvent.fill(search, "rounding");
  await expect.element(screen.getByText("No results found.")).toBeVisible();
  await screen.getByRole("button", { name: "Clear search" }).click();
  await expect.element(search).toHaveFocus();
  expect(titles("Conversations")).toHaveLength(2);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(titles("Conversations")).toHaveLength(4));
  await filter.click();
  await page.getByRole("menuitemradio", { name: "Recent results" }).click();
  await vi.waitFor(() => expect(titles("Conversations")).toEqual(["Write the release notes"]));
  expect(lane("Conversations").querySelector(".mh-lane-where")?.textContent).toBe("Finished");
  expect(fixture.navigate).not.toHaveBeenCalled();
  await search.click();
  await userEvent.fill(search, "release");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(fixture.navigate).toHaveBeenLastCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: LOCAL, threadId: "done" },
    }),
  );
});

/**
 * One repository opened on this PC, under its current id and an older one at the same path, and on
 * a second server, plus No project on both. Returns the titles each sidebar folder lists.
 */
function seedWorkspace() {
  seed();
  fixture.projects = [
    project({ id: RECEIPTS }),
    project({ id: ProjectId.make("receipts-2025"), updatedAt: "2025-06-01T00:00:00.000Z" }),
    project({
      id: ProjectId.make("receipts-studio"),
      environmentId: REMOTE,
      workspaceRoot: "/srv/receipts",
    }),
    project({
      id: ProjectId.make("scratch-local"),
      title: "No project",
      workspaceRoot: "C:\\Users\\me\\.t3\\scratch",
      repositoryIdentity: null,
      isScratch: true,
    }),
    project({
      id: ProjectId.make("scratch-studio"),
      environmentId: REMOTE,
      title: "No project",
      workspaceRoot: "/home/me/.t3/scratch",
      repositoryIdentity: null,
      isScratch: true,
    }),
  ];
  const conversation = (
    environmentId: EnvironmentId,
    projectId: string,
    id: string,
    title: string,
  ) => thread(id, title, { environmentId, projectId: ProjectId.make(projectId) });
  fixture.threads = [
    conversation(LOCAL, "receipts", "current", "Round the totals"),
    conversation(LOCAL, "receipts-2025", "older", "Started before the reinstall"),
    conversation(REMOTE, "receipts-studio", "studio", "Print on the studio server"),
    // Shown under the conversation that delegated it, as in the sidebar.
    conversation(LOCAL, "receipts", "delegated", "Task a linked server runs"),
    conversation(LOCAL, "scratch-local", "quick", "Quick question"),
    conversation(REMOTE, "scratch-studio", "remote-quick", "Studio scratchpad"),
  ];
  fixture.delegatedUnderParent = new Set([
    threadKey(scopeThreadRef(LOCAL, ThreadId.make("delegated"))),
  ]);

  // The sidebar's folders, from the same records.
  const folders = groupSidebarThreadsByProject(
    buildSidebarProjectSnapshots({
      projects: fixture.projects as Project[],
      groupScratchProjects: true,
      settings: { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} },
      primaryEnvironmentId: null,
      resolveEnvironmentLabel: () => null,
    }),
    filterVisibleThreadListThreads(fixture.threads as EnvironmentThreadShell[], {
      delegatedUnderParent: fixture.delegatedUnderParent,
    }),
  );
  return (key: string) =>
    folders
      .find((folder) => folder.group.projectKey === key)
      ?.threads.map((entry) => entry.title)
      .toSorted();
}

it("says it is opening the project until every server has listed its projects", async () => {
  seed();
  // Loaded straight from a link or a reload: no server has listed its projects yet.
  fixture.projects = [];
  using _clock = pinClock();
  await page.viewport(1280, 900);
  await using screen = await render(overviewOf(RECEIPTS_KEY));
  await expect
    .element(screen.getByRole("heading", { level: 1, name: "Opening this project…" }))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("This project is not available");
});

// The sidebar opens a folder's overview by the folder's own key.
it("lists what a grouped folder lists, including conversations under a project's older id", async () => {
  const folderTitles = seedWorkspace();
  expect(folderTitles(RECEIPTS_KEY)).toEqual([
    "Print on the studio server",
    "Round the totals",
    "Started before the reinstall",
  ]);
  using _clock = pinClock();
  await page.viewport(1280, 900);
  await using screen = await render(overviewOf(RECEIPTS_KEY));
  await expect.element(screen.getByRole("heading", { level: 1, name: "receipts" })).toBeVisible();
  expect(titles("Conversations").toSorted()).toEqual(folderTitles(RECEIPTS_KEY));
  await expect.element(screen.getByRole("button", { name: "New chat" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Choose machine and checkout" }).click();
  await expect
    .element(page.getByRole("menuitemradio", { name: /studio.*Unavailable/ }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  const search = screen.getByRole("searchbox", { name: "Search conversations" });
  await userEvent.fill(search, "stúdio");
  await vi.waitFor(() => expect(titles("Conversations")).toEqual(["Print on the studio server"]));
  await screen.getByRole("button", { name: "Open Print on the studio server" }).click();
  expect(fixture.navigate).toHaveBeenLastCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: REMOTE, threadId: "studio" },
  });
  await screen.getByRole("button", { name: "More actions", exact: true }).click();
  await expect.element(page.getByText("Usage on studio")).toBeVisible();
  await expect.element(page.getByText("Usage on local")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await screen.rerender(overviewOf("\0no-project"));
  await expect
    .element(screen.getByRole("searchbox", { name: "Search conversations" }))
    .toHaveValue("");
  expect(titles("Conversations").toSorted()).toEqual(folderTitles("\0no-project"));
});

it("opens No project's overview with the conversations of every server", async () => {
  const folderTitles = seedWorkspace();
  expect(folderTitles("\0no-project")).toEqual(["Quick question", "Studio scratchpad"]);
  using _clock = pinClock();
  await page.viewport(1280, 900);
  await using screen = await render(overviewOf("\0no-project"));
  await expect
    .element(screen.getByRole("heading", { level: 1, name: "No project" }), { timeout: 2000 })
    .toBeVisible();
  expect(titles("Conversations").toSorted()).toEqual(folderTitles("\0no-project"));
});
