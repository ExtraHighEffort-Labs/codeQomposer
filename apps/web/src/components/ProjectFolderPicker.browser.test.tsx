import {
  type EnvironmentId,
  type ProjectCreateNewInput,
  SourceControlProviderKind,
  SourceControlRepositoryError,
  type SourceControlRepositoryListResult,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render, type Screen } from "../../test/render";
import type { Project } from "../types";
import { CloneOrCreateProject } from "./CommandPaletteAddProject";
import { ProjectFolderPicker } from "./ProjectFolderPicker";
import type { AddProjectMachine } from "./ProjectFolderPicker.logic";

const desktopId = "env-desktop" as EnvironmentId;
const serverId = "env-server" as EnvironmentId;
const github = SourceControlProviderKind.make("github");

type ListAnswer = AsyncResult.AsyncResult<
  SourceControlRepositoryListResult,
  SourceControlRepositoryError
>;

const state = vi.hoisted(() => ({
  machines: [] as AddProjectMachine[],
  projects: [] as Project[],
  listsRepositories: true,
  createNew: vi.fn<(request: { input: ProjectCreateNewInput }) => Promise<unknown>>(),
  listRepositories: vi.fn<(request: { input: unknown }) => Promise<unknown>>(),
}));

vi.mock(import("../hooks/useAddProjectTargets"), async (original) => ({
  ...(await original()),
  useAddProjectMachines: () => state.machines,
}));
vi.mock(import("../hooks/useSidebarProjectGroups"), async (original) => ({
  ...(await original()),
  useSidebarProjectGroups: (() => []) as never,
}));
vi.mock(import("../hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => async () => undefined) as never,
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => state.projects) as never,
  useProject: (() => null) as never,
  useVisibleThreadShells: (() => []) as never,
  waitForProject: (async () => true) as never,
}));
vi.mock(import("../state/projectClones"), async (original) => ({
  ...(await original()),
  useProjectClone: () => null,
}));
vi.mock(import("../state/filesystem"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useFilesystemReadAccess: (() => ({
      canReadFiles: true,
      isPending: false,
      error: null,
    })) as never,
    filesystemEnvironment: {
      ...actual.filesystemEnvironment,
      browse: ({ input }: { input: { partialPath: string } }) => ({ browse: input.partialPath }),
    } as never,
  };
});
vi.mock(import("../state/sourceControl"), () => ({
  sourceControlEnvironment: {
    discovery: () => "discovery",
    listRepositories: "listRepositories",
  } as never,
}));
vi.mock(import("../state/projects"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    projectEnvironment: { ...actual.projectEnvironment, createNew: "createNew" } as never,
  };
});
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) =>
    command === "createNew"
      ? state.createNew
      : command === "listRepositories"
        ? state.listRepositories
        : async () => AsyncResult.success(undefined)) as never,
}));
vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: { browse: string } | "discovery" | null) => ({
    data:
      query === null
        ? null
        : query === "discovery"
          ? {
              sourceControlProviders: [
                { kind: github, label: "GitHub", listsRepositories: state.listsRepositories },
              ],
            }
          : { parentPath: query.browse.replace(/[\\/]$/, ""), entries: [] },
    error: null,
    failure: null,
    isPending: false,
    refresh: () => {},
  })) as never,
}));

function machine(environmentId: EnvironmentId, label: string, canChoose = true): AddProjectMachine {
  return {
    host: {
      environmentId,
      label,
      machine: "desktop",
      platform: "Linux",
      isPrimary: environmentId === desktopId,
      desktopInstanceId: null,
      connected: true,
      statusText: null,
      canAdd: true,
      canClone: true,
      canBrowse: true,
      canSaveSettings: true,
      wslDistribution: null,
      baseDirectory: "",
      ghqCloneLayout: false,
      newProjectsRoot: `/home/${label.toLowerCase()}/projects`,
      canChooseNewProjectFolder: canChoose,
    },
    distributions: [],
  };
}

function setup(answer?: ListAnswer) {
  localStorage.clear();
  state.machines = [machine(desktopId, "Desktop"), machine(serverId, "Server")];
  state.projects = [];
  state.listsRepositories = true;
  state.createNew.mockReset().mockResolvedValue(new Promise(() => {}));
  state.listRepositories.mockReset().mockResolvedValue(answer);
}

function AddProject(props: { readonly method: "create" | "clone" }) {
  const [method, setMethod] = useState<"open" | "create" | "clone">(props.method);
  return (
    <ProjectFolderPicker
      method={method}
      onMethodChange={setMethod}
      renderCreate={(location) => <CloneOrCreateProject method={method} location={location} />}
    />
  );
}

const createForm = (screen: Screen) => screen.getByRole("region", { name: "Create a new project" });

it("creates a named project in the folder picked for this machine, and starts there next time", async () => {
  setup();
  state.createNew.mockResolvedValue(
    AsyncResult.success({
      projectId: "project-1",
      workspaceRoot: "/srv/work/TestingGame",
      commitError: null,
    }),
  );
  const name = page.getByRole("textbox", { name: "Project name" });
  {
    await using screen = await render(<AddProject method="create" />);
    await name.fill("TestingGame");
    await expect.element(screen.getByText("/home/desktop/projects/TestingGame")).toBeVisible();

    await screen.getByRole("button", { name: "Change folder" }).click();
    await screen.getByRole("textbox", { name: "Parent folder on Desktop" }).fill("/srv/work");
    await expect.element(name).toHaveValue("TestingGame");
    await expect.element(screen.getByText("/srv/work/TestingGame")).toBeVisible();

    await createForm(screen).getByRole("button", { name: "Create project" }).click();
    await vi.waitFor(() =>
      expect(state.createNew.mock.lastCall?.[0]).toMatchObject({
        environmentId: desktopId,
        input: { name: "TestingGame", parentDirectory: "/srv/work" },
      }),
    );
  }

  await using screen = await render(<AddProject method="create" />);
  await name.fill("Next");
  await expect.element(screen.getByText("/srv/work/Next")).toBeVisible();
  await screen.getByRole("radio", { name: /Server/ }).click();
  await expect.element(screen.getByText("/home/server/projects/Next")).toBeVisible();
});

it("keeps the server's own folder when it cannot take another one", async () => {
  setup();
  state.machines = [machine(desktopId, "Desktop", false)];
  await using screen = await render(<AddProject method="create" />);

  await screen.getByRole("textbox", { name: "Project name" }).fill("Notes");
  await createForm(screen).getByRole("button", { name: "Create project" }).click();

  await vi.waitFor(() =>
    expect(state.createNew.mock.lastCall?.[0]).toMatchObject({ input: { name: "Notes" } }),
  );
  expect(state.createNew.mock.lastCall?.[0].input).not.toHaveProperty("parentDirectory");
  expect(screen.getByRole("button", { name: "Change folder" }).query()).toBeNull();
});

const repository = (nameWithOwner: string, isPrivate = false) => ({
  nameWithOwner,
  url: `https://github.com/${nameWithOwner}`,
  sshUrl: `git@github.com:${nameWithOwner}.git`,
  private: isPrivate,
});

it("fills the clone step from the account's repositories", async () => {
  setup(
    AsyncResult.success({
      repositories: [repository("acme/web"), repository("acme/Secret-Plans", true)],
      truncated: true,
    }),
  );
  state.projects = [
    {
      environmentId: desktopId,
      id: "project-web",
      title: "web",
      workspaceRoot: "/home/desktop/web",
      repositoryIdentity: {
        canonicalKey: "github.com/acme/web",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "git@github.com:acme/web.git",
        },
      },
    } as unknown as Project,
  ];
  await using screen = await render(<AddProject method="clone" />);

  await screen.getByRole("button", { name: "Browse GitHub repositories" }).click();
  await expect.element(screen.getByRole("button", { name: "acme/web Added" })).toBeVisible();
  await expect.element(screen.getByText(/Showing the 2 most recently updated/)).toBeVisible();

  await userEvent.keyboard("plans");
  expect(screen.getByRole("button", { name: /acme\/web/ }).query()).toBeNull();
  await userEvent.keyboard("{Enter}");
  await screen.getByRole("button", { name: "acme/Secret-Plans Private" }).click();

  const address = screen.getByRole("textbox", { name: "Repository address" });
  await expect.element(address).toHaveValue("https://github.com/acme/Secret-Plans");
  await expect.element(address).toHaveFocus();
  await expect
    .element(screen.getByRole("textbox", { name: "Folder name" }))
    .toHaveValue("Secret-Plans");
  expect(state.listRepositories).toHaveBeenCalledExactlyOnceWith({
    environmentId: desktopId,
    input: { provider: github },
  });
});

it("says how to sign in when the list fails, keeps the address field and tries again", async () => {
  setup(
    AsyncResult.failure(
      Cause.fail(
        new SourceControlRepositoryError({
          provider: github,
          operation: "listRepositories",
          detail: "GitHub is not authenticated. Run `gh auth login` (or set GH_TOKEN) and retry.",
        }),
      ),
    ),
  );
  await using screen = await render(<AddProject method="clone" />);
  await screen.getByRole("textbox", { name: "Repository address" }).fill("acme/typed");

  await screen.getByRole("button", { name: "Browse GitHub repositories" }).click();
  await expect.element(screen.getByRole("alert").getByText(/gh auth login/)).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "Repository address" }))
    .toHaveValue("acme/typed");

  state.listRepositories.mockResolvedValue(
    AsyncResult.success({ repositories: [], truncated: false }),
  );
  await screen.getByRole("button", { name: "Try again" }).click();
  await expect
    .element(screen.getByText("This GitHub account has no repositories to clone."))
    .toBeVisible();
});

it("offers only the address field on a server that cannot list repositories", async () => {
  setup();
  state.listsRepositories = false;
  await using screen = await render(<AddProject method="clone" />);

  await expect.element(screen.getByRole("textbox", { name: "Repository address" })).toBeVisible();
  expect(screen.getByRole("button", { name: /Browse/ }).query()).toBeNull();
});
