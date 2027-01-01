import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  ALL_FEATURES,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerConfig,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import type { EnvironmentPresentation } from "../../state/environments";
import type { Project } from "../../types";

const environmentId = EnvironmentId.make("limits-settings");
const state = vi.hoisted(() => ({
  update: vi.fn<(patch: object) => void>(),
  updateEnvironment: vi.fn<(patch: object) => void>(),
  customHeadroom: false,
  swarm: true,
  canEditFeatures: true,
  saveFeatures: vi.fn<(patch: object) => void>(),
}));
const codex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-14T00:00:00.000Z",
  models: [
    { slug: "first", name: "First model", isCustom: false, capabilities: null },
    { slug: "second", name: "Second model", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
};
const config = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId,
    label: "Desk",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "1.0.0",
    orchestrationProtocolVersion: 2,
    capabilities: {},
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie"],
    sessionCookieName: "t3_session",
  },
  cwd: "/workspace/desk",
  keybindingsConfigPath: "/workspace/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/workspace/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
  },
  headroom: true,
  headroomControls: true,
  settings: {
    autoResumeLimitedThreads: false,
    snoozeLimitedThreads: false,
    idleCompaction: "onReturn",
    usageLimitSources: { hub: { kind: "cliproxy", label: "Hub", url: "https://hub.example" } },
    textGenerationModelSelection: { instanceId: "codex", model: "first" },
  },
});
const environments: EnvironmentPresentation[] = [
  {
    environmentId,
    label: "Desk",
    displayUrl: "http://localhost:12345",
    relayManaged: false,
    pinned: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: "Desk",
        httpBaseUrl: "http://localhost:12345",
        wsBaseUrl: "ws://localhost:12345/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig: config,
  },
];
const customHeadroomEnvironments = environments.map((environment) => ({
  ...environment,
  serverConfig: {
    ...config,
    settings: {
      ...config.settings,
      headroom: { ...config.settings.headroom, preset: "custom" as const },
    },
  },
}));
const projects: Project[] = [
  {
    id: ProjectId.make("ledger"),
    environmentId,
    title: "Ledger",
    workspaceRoot: "/workspace/ledger",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-11-14T00:00:00.000Z",
    updatedAt: "2026-11-14T00:00:00.000Z",
  },
];
const settingsAtom = Atom.make<ServerSettings | null>(config.settings);

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments: state.customHeadroom ? customHeadroomEnvironments : environments,
    presentationById: new Map(),
  }),
  useEnvironmentProvidersIgnoringCheckedAt: () => new Map([[environmentId, [codex]]]),
  usePrimaryEnvironmentId: () => environmentId,
  usePrimaryEnvironment: () => environments[0]!,
  readEnvironment: () => environments[0]!,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set([environmentId]),
  useEnvironmentSessionState: (() => ({
    data: { authenticated: true, permissions: ["providers:manage"] },
    hasError: false,
    isPending: false,
  })) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => projects,
  useServerConfigs: () => new Map([[environmentId, config]]),
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: () => settingsAtom,
    } as unknown as typeof actual.serverEnvironment,
  };
});
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentSettings: () => state.updateEnvironment as never,
}));
vi.mock(import("../../state/features"), async (original) => ({
  ...(await original()),
  useFeatureSettings: () => ({
    features: { ...ALL_FEATURES, swarm: state.swarm },
    canEdit: state.canEditFeatures,
    pending: false,
    save: state.saveFeatures,
  }),
}));
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useUpdateScopedSettings: () => state.update,
}));

import { InstructionsSettingsPanel } from "./InstructionsSettings";
import { SettingsFeatureGate } from "./SettingsFeatureGate";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { UsageLimitsSettingsPanel } from "./UsageLimitsSettings";

const settingsPage = (Panel: () => React.ReactNode, search = {}) => (
  <SettingsScopeProvider search={search} onChange={() => {}}>
    <Panel />
  </SettingsScopeProvider>
);
const renderPage = async (Panel: () => React.ReactNode, search = {}) => {
  await page.viewport(1280, 900);
  return render(settingsPage(Panel, search));
};

function setup() {
  state.update.mockReset();
  state.updateEnvironment.mockReset();
  state.customHeadroom = false;
  state.swarm = true;
  state.canEditFeatures = true;
  state.saveFeatures.mockReset();
}

it("saves what happens when a limit is reached", async () => {
  setup();
  await using screen = await renderPage(UsageLimitsSettingsPanel);

  await userEvent.click(screen.getByRole("switch", { name: "Resume after usage limits" }));
  expect(state.update).toHaveBeenLastCalledWith({ autoResumeLimitedThreads: true });
  await userEvent.click(screen.getByRole("switch", { name: "Snooze until limits reset" }));
  expect(state.update).toHaveBeenLastCalledWith({ snoozeLimitedThreads: true });
  await userEvent.click(screen.getByRole("combobox", { name: "Auto-resume quota guard" }));
  await userEvent.click(page.getByRole("option", { name: "Below 80%" }));
  expect(state.update).toHaveBeenLastCalledWith({ autoResumeQuotaPercent: 80 });
  expect(state.update).toHaveBeenCalledTimes(3);
});

it("removes a usage hub only once it is confirmed", async () => {
  setup();
  await using screen = await renderPage(UsageLimitsSettingsPanel);

  await userEvent.click(screen.getByRole("button", { name: "Remove Hub" }));
  expect(state.updateEnvironment).not.toHaveBeenCalled();
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog.getByText(/To add it again you need its URL and key/)).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Remove hub" }));
  expect(state.updateEnvironment).toHaveBeenCalledExactlyOnceWith({
    usageLimitSources: { hub: null },
  });
});

it("opens the fallback model on the environment, not on the project that cannot hold it", async () => {
  setup();
  const [group] = buildSidebarProjectSnapshots({
    projects,
    settings: DEFAULT_CLIENT_SETTINGS,
    primaryEnvironmentId: environmentId,
    resolveEnvironmentLabel: () => "Desk",
  });
  await using screen = await renderPage(UsageLimitsSettingsPanel, { project: group!.projectKey });

  await expect
    .element(screen.getByRole("link", { name: /^Fallback model/ }))
    .toHaveAttribute("href", `/settings/threads?machine=${environmentId}#fallback-model`);
});

it("saves the model, the instructions and the compaction that conversations share", async () => {
  setup();
  await using screen = await renderPage(InstructionsSettingsPanel);

  await userEvent.click(screen.getByRole("button", { name: "First model", exact: true }));
  await userEvent.click(page.getByRole("option", { name: /Second model/ }));
  expect(state.update).toHaveBeenLastCalledWith({
    textGenerationModelSelection: expect.objectContaining({
      instanceId: "codex",
      model: "second",
    }),
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Reset text generation model to default" }),
  );
  expect(state.update).toHaveBeenLastCalledWith({
    textGenerationModelSelection: DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
  });

  await userEvent.fill(
    screen.getByRole("textbox", { name: "Title instructions" }),
    "Keep it short.",
  );
  await userEvent.tab();
  expect(state.update).toHaveBeenLastCalledWith({ threadTitleInstructions: "Keep it short." });

  await userEvent.click(screen.getByRole("combobox", { name: "Compact idle conversations" }));
  await userEvent.click(page.getByRole("option", { name: "Never" }));
  expect(state.update).toHaveBeenLastCalledWith({ idleCompaction: "off" });
  expect(state.update).toHaveBeenCalledTimes(4);
});

it("shows manual resource limits only on Custom and saves each one alone", async () => {
  setup();
  await using screen = await renderPage(InstructionsSettingsPanel);
  await userEvent.click(screen.getByRole("button", { name: "Resource management" }));
  const memory = screen.getByRole("textbox", { name: "Memory per job, in GB" });
  await expect.element(memory).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("combobox", { name: "Resource preset" }));
  await userEvent.click(page.getByRole("option", { name: /^Custom/ }));
  expect(state.update).toHaveBeenLastCalledWith({ headroom: { preset: "custom" } });

  state.customHeadroom = true;
  await screen.rerender(settingsPage(InstructionsSettingsPanel));
  await expect.element(screen.getByRole("slider", { name: "Memory per job, in GB" })).toBeVisible();
  await memory.fill("6.5");
  await userEvent.keyboard("{Enter}");
  expect(state.update).toHaveBeenLastCalledWith(
    { headroom: { memoryMiB: 6656 } },
    expect.anything(),
  );
  await userEvent.click(screen.getByRole("switch", { name: "Prioritize the active project" }));
  expect(state.update).toHaveBeenLastCalledWith({ headroom: { prioritizeActiveProject: false } });
  await userEvent.click(screen.getByRole("switch", { name: "Wait for free resources" }));
  expect(state.update).toHaveBeenLastCalledWith({ headroom: { enabled: false } });
  const agents = screen.getByRole("slider", { name: "Agents at once" });
  agents.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(state.update).toHaveBeenLastCalledWith({ headroom: { maxAgents: 7 } }, expect.anything());
  expect(state.update).toHaveBeenCalledTimes(5);
});

it("hides resource limits while Swarm is off, and offers Swarm to a link that needs them", async () => {
  setup();
  state.swarm = false;
  await using screen = await renderPage(InstructionsSettingsPanel);
  await expect.element(screen.getByRole("heading", { name: "Agents", level: 1 })).toBeVisible();
  const resources = screen.getByRole("button", { name: "Resource management" });
  await expect.element(resources).not.toBeInTheDocument();

  // Fresh elements on every call, so a rerender reads the mocked features again.
  const linkedPage = () => (
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <div className="mh-set-body">
        <SettingsFeatureGate pathname="/settings/instructions" hash="resource-management">
          <InstructionsSettingsPanel />
        </SettingsFeatureGate>
      </div>
    </SettingsScopeProvider>
  );
  state.canEditFeatures = false;
  await screen.rerender(linkedPage());
  const enable = screen.getByRole("button", { name: "Enable Swarm" });
  await expect
    .element(screen.getByRole("note").getByText(/This connection cannot change features/))
    .toBeVisible();
  await expect.element(enable).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("link", { name: "See all features" }))
    .toHaveAttribute("href", "/settings/features");

  state.canEditFeatures = true;
  await screen.rerender(linkedPage());
  await userEvent.click(enable);
  expect(state.saveFeatures).toHaveBeenCalledExactlyOnceWith({ swarm: true });
  state.swarm = true;
  await screen.rerender(linkedPage());
  await expect.element(resources).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Agents", level: 1 })).toHaveFocus();
});
