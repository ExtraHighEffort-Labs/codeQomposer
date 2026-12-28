import "~/index.css";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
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
  refreshStatus: vi.fn(),
  threads: [] as unknown[],
  projects: [] as unknown[],
  delegatedUnderParent: new Set<string>() as ReadonlySet<string>,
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
    useFeatures: () => ({ ...ALL_FEATURES, workflows: fixture.workflows }),
  };
});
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
  useConnectedEnvironmentIds: () => [LOCAL],
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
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

function seed() {
  fixture.readable = false;
  fixture.directory = false;
  fixture.workflows = true;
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
  await screen.getByRole("button", { name: "New conversation" }).click();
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
  await expect
    .element(screen.getByRole("button", { name: "New conversation" }))
    .not.toBeInTheDocument();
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
  await screen.getByRole("button", { name: "Usage and timing" }).click();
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
