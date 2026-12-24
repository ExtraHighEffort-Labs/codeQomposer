import { EnvironmentId, ProjectId, ServerConfig } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import type { Project } from "../../types";

const state = vi.hoisted(() => ({ environments: [] as unknown[], projects: [] as Project[] }));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: state.environments })) as never,
  usePrimaryEnvironmentId: () => null,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => state.projects,
}));

import { ProjectDefaultsSettings } from "./ProjectDefaultsSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { resolveSettingsScope, type SettingsScopeSearch } from "./settingsScope";
import { retainSettingsScope, validateSettingsRouteSearch } from "./settingsScopeNavigation";
import { getSettingsSearchTargetScope, isSettingsSearchScopeAvailable } from "./settingsSearch";

const decodeServerConfig = Schema.decodeSync(ServerConfig);
const desk = EnvironmentId.make("desk");
const laptop = EnvironmentId.make("laptop");

function environment(environmentId: EnvironmentId, capabilities = {}) {
  return {
    environmentId,
    label: environmentId,
    connection: { phase: "connected" as const },
    serverConfig: decodeServerConfig({
      environment: {
        environmentId,
        label: environmentId,
        platform: { os: "linux", arch: "x64" },
        serverVersion: "1.0.0",
        orchestrationProtocolVersion: 2,
        capabilities,
      },
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["browser-session-cookie"],
        sessionCookieName: "t3_session",
      },
      cwd: "/work",
      keybindingsConfigPath: "/work/keybindings.json",
      keybindings: [],
      issues: [],
      providers: [],
      availableEditors: [],
      observability: {
        logsDirectoryPath: "/work/logs",
        localTracingEnabled: false,
        otlpTracesEnabled: false,
        otlpMetricsEnabled: false,
      },
      settings: {},
    }),
  };
}

const checkout = (environmentId: EnvironmentId): Project => ({
  id: ProjectId.make(`project-${environmentId}`),
  environmentId,
  title: "Shared repo",
  workspaceRoot: `/work/${environmentId}`,
  repositoryIdentity: {
    canonicalKey: "github.com/example/shared-repo",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/example/shared-repo.git",
    },
  },
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-11-14T00:00:00.000Z",
  updatedAt: "2026-11-14T00:00:00.000Z",
});

it.each([
  { where: "one environment", on: [desk], opened: { machine: desk } },
  { where: "several environments", on: [desk, laptop], opened: {} },
])("opens the fallback model where it is set, for a project on $where", async ({ on, opened }) => {
  const environments = [desk, laptop].map((id) => environment(id));
  state.environments = environments;
  state.projects = on.map(checkout);
  const groups = buildSidebarProjectSnapshots({
    projects: state.projects,
    settings: DEFAULT_CLIENT_SETTINGS,
    primaryEnvironmentId: null,
    resolveEnvironmentLabel: (id) => id,
  });
  const root = createRootRoute();
  const settings = createRoute({
    getParentRoute: () => root,
    path: "settings",
    validateSearch: validateSettingsRouteSearch,
    search: { middlewares: [retainSettingsScope] },
  });
  const projects = createRoute({
    getParentRoute: () => settings,
    path: "projects",
    component: () => (
      <SettingsScopeProvider search={settings.useSearch()} onChange={() => {}}>
        <ProjectDefaultsSettings category="project" />
      </SettingsScopeProvider>
    ),
  });
  const threads = createRoute({ getParentRoute: () => settings, path: "threads" });
  const query = new URLSearchParams({ project: groups[0]!.projectKey });
  const router = createRouter({
    routeTree: root.addChildren([settings.addChildren([projects, threads])]),
    history: createMemoryHistory({ initialEntries: [`/settings/projects?${query}`] }),
  });
  await router.load();
  // This route needs the real scope-retention middleware the settings pages share.
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <RouterProvider router={router} />
    </AppAtomRegistryProvider>,
    { router: false },
  );

  await userEvent.click(page.getByRole("link", { name: /^Fallback model/ }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/threads"));
  const search: SettingsScopeSearch = router.state.location.search;
  expect(search).toEqual(opened);
  // The page it opens refuses a target that cannot hold the setting.
  expect(
    isSettingsSearchScopeAvailable(
      getSettingsSearchTargetScope(router.state.location.hash)!.scope,
      resolveSettingsScope(search, groups, environments).kind,
    ),
  ).toBe(true);
});
