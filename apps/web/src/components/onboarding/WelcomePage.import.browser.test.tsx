import * as Cause from "effect/Cause";
import { RegistryContext } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthTerminalOperateScope,
  EnvironmentId,
  FOCUSED_FEATURES,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type AgentSessionProjectCandidate,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type FeatureSettings,
  type ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

type SessionResult = AsyncResult.AsyncResult<AuthSessionState, Error>;
type Project = { id: ProjectId; environmentId: EnvironmentId; workspaceRoot: string };
type CreateProjectInput = {
  environmentId: EnvironmentId;
  input: { projectId: ProjectId; workspaceRoot: string };
};
const state = vi.hoisted(() => ({
  sessions: new Map<string, unknown>(),
  projects: null as unknown,
  providers: null as unknown,
  config: null as unknown,
  candidates: null as unknown,
  createProject: vi.fn(),
  importThreads: vi.fn(),
  rescanProjects: vi.fn(),
  refreshProviders: vi.fn(),
  mutateProviderInstance: vi.fn(),
  completeOnboarding: vi.fn(),
  onDone: vi.fn(),
  scan: vi.fn(),
  refreshScan: vi.fn(),
  waitForProject: vi.fn(),
  scanError: null as string | null,
  scanPending: false,
  runningTerminalIds: null as unknown,
  openTerminal: vi.fn(),
  writeTerminal: vi.fn(),
  closeTerminal: vi.fn(),
  features: null as unknown,
  canEditFeatures: true,
  saveFeatures: vi.fn(),
}));

vi.mock(import("@t3tools/client-runtime/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((runtime: never) => ({
      ...actual.createEnvironmentSessionAtoms(runtime),
      sessionStateAtom: (id: EnvironmentId) => state.sessions.get(id),
    })) as never,
  };
});
vi.mock(import("../../onboarding/firstRun"), async (original) => ({
  ...(await original()),
  completeOnboarding: state.completeOnboarding,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentIdentities: (() => [
    {
      environmentId: "primary",
      label: "primary",
      connection: { phase: "connected" },
      serverConfig: null,
    },
  ]) as never,
  usePrimaryEnvironmentId: (() => "primary") as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const canRefresh = Atom.make(true);
  return {
    ...actual,
    environmentProvidersIgnoringCheckedAtAtom: (() => state.providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => state.config) as never,
      refreshProviders: { label: "refreshProviders", permissionAtom: () => canRefresh } as never,
      mutateProviderInstance: "mutateProviderInstance" as never,
    },
  };
});
vi.mock(import("../../state/entities"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjects: (() => useAtomValue(state.projects as Atom.Atom<Project[]>)) as never,
    readProjects: (() => appAtomRegistry.get(state.projects as Atom.Atom<Project[]>)) as never,
    waitForProject: ((ref: unknown) => state.waitForProject(ref)) as never,
  };
});
vi.mock(import("../../state/features"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useFeatureSettings: () => ({
      features: useAtomValue(state.features as Atom.Atom<FeatureSettings>),
      canEdit: state.canEditFeatures,
      pending: false,
      save: state.saveFeatures,
    }),
  };
});
vi.mock(import("../../state/projects"), async (original) => ({
  ...(await original()),
  projectEnvironment: { create: "createProject" } as never,
}));
vi.mock(import("../../state/agentSessions"), async (original) => ({
  ...(await original()),
  agentSessionImport: "importThreads" as never,
  agentSessionRescan: "rescanProjects" as never,
}));
vi.mock(import("../../onboarding/useProjectScans"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjectScans: (ids: readonly EnvironmentId[]) => {
      const candidates = useAtomValue(
        state.candidates as Atom.Atom<AgentSessionProjectCandidate[]>,
      );
      return ids.map((environmentId) => {
        state.scan({ environmentId });
        return {
          environmentId,
          data: (state.scanPending ? null : { candidates, truncated: false }) as never,
          isPending: state.scanPending,
          error: state.scanError,
          refresh: state.refreshScan,
        };
      });
    },
  };
});
vi.mock(import("../../state/terminal"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    terminalEnvironment: {
      ...actual.terminalEnvironment,
      open: "openTerminal",
      write: "writeTerminal",
      close: "closeTerminal",
    } as never,
  };
});
vi.mock(import("../../state/terminalSessions"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useThreadRunningTerminalIds: (() =>
      useAtomValue(state.runningTerminalIds as Atom.Atom<ReadonlyArray<string>>)) as never,
  };
});
vi.mock(import("../ThreadTerminalDrawer"), async (original) => ({
  ...(await original()),
  TerminalViewport: () => <div />,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((
    command:
      | "createProject"
      | "importThreads"
      | "rescanProjects"
      | "mutateProviderInstance"
      | { label: "refreshProviders" }
      | "openTerminal"
      | "writeTerminal"
      | "closeTerminal",
  ) => state[typeof command === "object" ? command.label : command]) as never,
}));

import { createWorkspaceFocusController } from "../../lib/workspaceFocus";
import { welcomeImportSelectionKey, welcomeImportToastId } from "../../onboarding/welcomeState";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { ToastProvider, toastManager } from "../ui/toast";
import { WelcomePage } from "./WelcomePage";

const primaryId = EnvironmentId.make("primary");
const readyClaude: ServerProvider = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

function session(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    scopes: [AuthOrchestrationReadScope, ...scopes],
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
  };
}

function sessionAtom(environmentId: EnvironmentId) {
  return state.sessions.get(environmentId) as Atom.Writable<SessionResult>;
}

function projectsAtom() {
  return state.projects as Atom.Writable<ReadonlyArray<Project>>;
}

function candidatesAtom() {
  return state.candidates as Atom.Writable<ReadonlyArray<AgentSessionProjectCandidate>>;
}

function setGrant(environmentId: EnvironmentId, allowed: boolean) {
  appAtomRegistry.set(
    sessionAtom(environmentId),
    AsyncResult.success(session(allowed ? [AuthOrchestrationOperateScope] : [])),
  );
}

// Default selection only picks recently active projects, so pin "now".
const NOW = Date.parse("2026-01-01T00:00:00.000Z");

function candidate(
  path: string,
  overrides: Partial<AgentSessionProjectCandidate> = {},
): AgentSessionProjectCandidate {
  return {
    path,
    title: path.split("/").at(-1)!,
    sources: ["codex"],
    threadCount: 10,
    lastActiveAt: new Date(NOW - 60_000).toISOString(),
    alreadyImported: false,
    ...overrides,
  };
}

function recordProject({ environmentId, input }: CreateProjectInput) {
  appAtomRegistry.set(projectsAtom(), [
    ...appAtomRegistry.get(projectsAtom()),
    { id: input.projectId, environmentId, workspaceRoot: input.workspaceRoot },
  ]);
  return AsyncResult.success(undefined);
}

// Resolves once the project reaches the mocked projects atom; the real helper's timeout is
// replaced per test with a rejection.
function waitForRecordedProject(ref: { environmentId: EnvironmentId; projectId: string }) {
  const find = () =>
    appAtomRegistry
      .get(projectsAtom())
      .find(
        (project) => project.id === ref.projectId && project.environmentId === ref.environmentId,
      );
  return new Promise<Project>((resolve) => {
    const current = find();
    if (current) return resolve(current);
    const unsubscribe = appAtomRegistry.subscribe(projectsAtom(), () => {
      const project = find();
      if (!project) return;
      unsubscribe();
      resolve(project);
    });
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function pageText() {
  return document.body.textContent ?? "";
}

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

async function click(label: string) {
  const target = button(label);
  expect(target.disabled).toBe(false);
  await act(async () => target.click());
}

async function mountWelcome() {
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage environmentId={primaryId} onDone={state.onDone} />
    </RegistryContext.Provider>,
  );
}

// The mocked modules read `state`, so every test starts by replacing all of it.
// Returns the clock spy so each test can `using` it; the spy would otherwise outlive the test.
function setup() {
  const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
  state.sessions.clear();
  for (const id of [primaryId]) {
    state.sessions.set(
      id,
      Atom.make<SessionResult>(AsyncResult.success(session([AuthOrchestrationOperateScope]))).pipe(
        Atom.keepAlive,
      ),
    );
  }
  state.projects = Atom.make<ReadonlyArray<Project>>([]).pipe(Atom.keepAlive);
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([readyClaude]).pipe(Atom.keepAlive);
  state.config = Atom.make(null).pipe(Atom.keepAlive);
  state.candidates = Atom.make<ReadonlyArray<AgentSessionProjectCandidate>>([
    candidate("/projects/first"),
    candidate("/projects/second"),
  ]).pipe(Atom.keepAlive);
  state.createProject
    .mockReset()
    .mockImplementation(async (input: CreateProjectInput) => recordProject(input));
  state.importThreads
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ importedCount: 1, skippedCount: 0 }));
  state.rescanProjects.mockReset().mockImplementation(async () =>
    AsyncResult.success({
      candidates: appAtomRegistry.get(candidatesAtom()),
      scannedAt: new Date(NOW).toISOString(),
    }),
  );
  state.refreshProviders.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.completeOnboarding.mockReset().mockResolvedValue(undefined);
  state.onDone.mockReset();
  state.scan.mockReset();
  state.refreshScan.mockReset();
  state.waitForProject.mockReset().mockImplementation(waitForRecordedProject);
  state.scanError = null;
  state.scanPending = false;
  state.runningTerminalIds = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);
  for (const command of [state.openTerminal, state.writeTerminal, state.closeTerminal]) {
    command.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  }
  const features = Atom.make<FeatureSettings>(FOCUSED_FEATURES).pipe(Atom.keepAlive);
  state.features = features;
  state.canEditFeatures = true;
  state.saveFeatures.mockReset().mockImplementation((patch: Partial<FeatureSettings>) => {
    appAtomRegistry.set(features, { ...appAtomRegistry.get(features), ...patch });
  });
  localStorage.removeItem(welcomeImportSelectionKey(primaryId));
  return now;
}

function connectHost() {
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    environment: { platform: { os: "darwin" } },
    settings: { providerInstances: {} },
  });
}

const FEATURE_NAMES = [
  "Design Mode",
  "Swarm",
  "Knowledge Vault",
  "Agent Team",
  "Workflows, Releases & Production",
  "Automations & Devices",
];

function checkedFeatures() {
  return FEATURE_NAMES.filter(
    (name) =>
      page.getByRole("checkbox", { name }).element().getAttribute("aria-checked") === "true",
  );
}

it("starts focused, then turns features on one by one or all at once", async () => {
  using _now = setup();
  connectHost();
  await using _screen = await mountWelcome();
  expect(checkedFeatures()).toEqual([]);

  await page.getByRole("checkbox", { name: "Swarm" }).click();
  expect(state.saveFeatures).toHaveBeenLastCalledWith({ swarm: true });
  await vi.waitFor(() => expect(checkedFeatures()).toEqual(["Swarm"]));

  await click("Enable all");
  await vi.waitFor(() => expect(checkedFeatures()).toEqual(FEATURE_NAMES));
  expect(button("Enable all").getAttribute("aria-pressed")).toBe("true");
  expect(button("Start focused").getAttribute("aria-pressed")).toBe("false");
  await click("Start focused");
  await vi.waitFor(() => expect(checkedFeatures()).toEqual([]));
  expect(state.completeOnboarding).not.toHaveBeenCalled();
});

it("shows features without offering to change them on a read-only connection", async () => {
  using _now = setup();
  connectHost();
  state.canEditFeatures = false;
  await using _screen = await mountWelcome();
  await expect.element(page.getByText("This connection cannot change features.")).toBeVisible();
  await expect
    .element(page.getByRole("checkbox", { name: "Swarm" }))
    .toHaveAttribute("aria-disabled", "true");
  expect(button("Enable all").disabled).toBe(true);
  expect(button("Start focused").disabled).toBe(true);
});

it("reads no agent history until Scan history is pressed, which can also allow usage stats", async () => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthProvidersManageScope])),
  );
  connectHost();
  await using _screen = await mountWelcome();
  expect(state.scan).not.toHaveBeenCalled();
  await page.getByRole("checkbox", { name: /Also show my usage stats/ }).click();

  await click("Scan history");
  expect(state.scan).toHaveBeenCalledWith({ environmentId: primaryId });
  expect(state.mutateProviderInstance).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: {
      patch: {},
      providerInstanceMutation: {
        operation: "upsert",
        instanceId: readyClaude.instanceId,
        instance: { driver: readyClaude.driver, usageAccess: "allowed" },
      },
    },
  });
  await vi.waitFor(() => button("Import 2 projects and start"));
});

it("completes accepted imports when permission is revoked after the final server write", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/first")]);
  const imported = deferred<{ importedCount: number; skippedCount: number }>();
  state.importThreads.mockImplementationOnce(async () =>
    AsyncResult.success(await imported.promise),
  );
  await using _screen = await mountWelcome();
  await click("Scan history");
  await click("Import 1 project and start");
  await act(async () => {
    setGrant(primaryId, false);
    imported.resolve({ importedCount: 1, skippedCount: 0 });
    await imported.promise;
  });
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.importThreads).toHaveBeenCalledOnce();
  expect(state.completeOnboarding).toHaveBeenCalledOnce();
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("leaves the Settings import with Back or Escape without importing or finishing setup", async () => {
  using _now = setup();
  const onCancel = vi.fn();
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage
        environmentId={primaryId}
        onDone={state.onDone}
        onCancel={onCancel}
        reviewProjects
      />
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() => button("Import 2 projects and start"));

  await click("Back");
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(onCancel).toHaveBeenCalledTimes(2);
  expect(state.createProject).not.toHaveBeenCalled();
  expect(state.completeOnboarding).not.toHaveBeenCalled();
  expect(state.onDone).not.toHaveBeenCalled();
});

it("waits for a ready agent to start, and Start without an agent still finishes setup", async () => {
  using _now = setup();
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, []);
  await using _screen = await mountWelcome();
  expect(button("Start without an agent").disabled).toBe(false);
  // With no agent turned on there is no history to look through.
  expect(() => button("Scan history")).toThrow();
  expect(state.scan).not.toHaveBeenCalled();

  await click("Start without an agent");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).not.toHaveBeenCalled();
});

it("imports a project the host already has once, and replaces its warning as later visits import the rest", async () => {
  using _now = setup();
  // The host has some of these projects, but this client's list never shows them.
  const known = (path: string) =>
    candidate(path, { alreadyImported: true, projectId: ProjectId.make(path) });
  const [first, second, third] = ["/projects/first", "/projects/second", "/projects/third"];
  appAtomRegistry.set(candidatesAtom(), [candidate(first), candidate(second), candidate(third)]);
  state.createProject.mockResolvedValue(
    AsyncResult.failure(Cause.fail(new Error("Failed to mutate project."))),
  );
  state.waitForProject.mockRejectedValue(new Error("The project did not appear."));
  state.rescanProjects.mockResolvedValueOnce(
    AsyncResult.success({
      candidates: [known(first), candidate(second), candidate(third)],
      scannedAt: new Date(NOW).toISOString(),
    }),
  );
  const importedFolders = () =>
    state.importThreads.mock.calls.map(([call]) => call.input.expectedWorkspaceRoot);
  // The app's toasts outlive the page, which mounts again on every visit.
  const visit = (key: number) => (
    <ToastProvider>
      <RegistryContext.Provider value={appAtomRegistry}>
        <WelcomePage key={key} environmentId={primaryId} onDone={state.onDone} />
      </RegistryContext.Provider>
    </ToastProvider>
  );
  await using screen = await render(visit(1));
  await act(async () => {
    // Without an id this also clears toasts other tests raised while no provider was mounted.
    toastManager.close();
    toastManager.add({
      id: welcomeImportToastId(EnvironmentId.make("laptop")),
      type: "warning",
      title: "Another computer's import",
      timeout: 0,
    });
  });
  const otherToast = page.getByText("Another computer's import");
  const bothLeft = page.getByText(/History from second and third could not be imported/);
  const thirdLeft = page.getByText(/History from third could not be imported/);

  await click("Scan history");
  await click("Import 3 projects and start");
  await expect.element(bothLeft).toBeInTheDocument();
  expect(state.rescanProjects).toHaveBeenCalledOnce();
  expect(importedFolders()).toEqual([first]);

  appAtomRegistry.set(candidatesAtom(), [known(first), known(second), candidate(third)]);
  await screen.rerender(visit(2));
  await expect.element(bothLeft).toBeInTheDocument();
  await click("Import 1 project and start");
  await expect.element(thirdLeft).toBeInTheDocument();
  await expect.element(bothLeft).not.toBeInTheDocument();
  expect(importedFolders()).toEqual([first, second]);

  appAtomRegistry.set(candidatesAtom(), [known(first), known(second), known(third)]);
  await screen.rerender(visit(3));
  await click("Import threads and start");
  await expect.element(thirdLeft).not.toBeInTheDocument();
  await expect.element(otherToast).toBeInTheDocument();
  expect(importedFolders()).toEqual([first, second, third]);
});

it("shows a pick that left the scan until it is unchecked or found again", async () => {
  using _now = setup();
  const both = appAtomRegistry.get(candidatesAtom());
  await using screen = await mountWelcome();
  await click("Scan history");
  const missing = screen.getByRole("checkbox", { name: "/projects/second" });
  const notice = screen.getByText(/A selected folder is no longer available/);

  await act(async () => appAtomRegistry.set(candidatesAtom(), both.slice(0, 1)));
  await expect.element(notice).toBeVisible();
  await expect.element(missing).toBeChecked();
  expect(button("Import 1 project and start").disabled).toBe(false);
  await click("Scan again");
  expect(state.refreshScan).toHaveBeenCalledOnce();

  await act(async () => appAtomRegistry.set(candidatesAtom(), both));
  await expect.element(notice).not.toBeInTheDocument();
  expect(button("Import 2 projects and start").disabled).toBe(false);

  await act(async () => appAtomRegistry.set(candidatesAtom(), both.slice(0, 1)));
  await userEvent.click(missing);
  await expect.element(missing).not.toBeChecked();
  await expect.element(missing).toHaveFocus();
  await expect.element(notice).not.toBeInTheDocument();
  await act(async () => appAtomRegistry.set(candidatesAtom(), both));
  expect(button("Import 1 project and start").disabled).toBe(false);
});

it("offers Update for a signed-in agent whose version is broken, and only starts without an agent", async () => {
  using _now = setup();
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
    {
      ...readyClaude,
      compatibilityAdvisory: {
        status: "broken",
        message: "Update Claude Code to 2.0 or later.",
        recommendedVersion: "2.0.0",
        recommendedRange: null,
      },
    },
  ]);
  await using _screen = await mountWelcome();
  await vi.waitFor(() => expect(pageText()).toContain("Update Claude Code to 2.0 or later."));
  const update = [...document.querySelectorAll("a")].find(
    (element) => element.textContent?.trim() === "Update",
  );
  expect(update?.getAttribute("href")).toContain("/settings/providers");
  expect(() => button("Import 2 projects and start")).toThrow();
  expect(button("Start without an agent").disabled).toBe(false);
});

it("checks an agent again once its install command finishes in the setup terminal", async () => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(
      session([AuthOrchestrationOperateScope, AuthTerminalOperateScope, AuthProvidersManageScope]),
    ),
  );
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" } },
    keybindings: [],
    settings: { providerInstances: {}, projectSettingsOverrides: {} },
  });
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
    { ...readyClaude, installed: false, status: "error", auth: { status: "unknown" } },
    {
      ...readyClaude,
      instanceId: ProviderInstanceId.make("muse"),
      driver: ProviderDriverKind.make("muse"),
      enabled: false,
      status: "disabled",
    },
    {
      ...readyClaude,
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      installed: false,
      status: "error",
      auth: { status: "unknown" },
    },
  ]);
  await using screen = await mountWelcome();
  // An older server cannot install Claude Code itself, so its row opens the terminal.
  await vi.waitFor(() => button("Install"));
  await click("Install");
  await vi.waitFor(() => expect(state.writeTerminal).toHaveBeenCalledOnce());
  const codex = screen.getByRole("button", { name: "Set up: Codex" });
  await expect.element(codex).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Browse folders" })).toBeEnabled();
  // An agent that is off waits under Add more agents.
  const more = screen.getByRole("button", { name: /^Add more agents/ });
  await more.click();
  await expect.element(screen.getByRole("button", { name: /Turn on: Muse/ })).toBeEnabled();
  await more.click();
  const { terminalId } = state.openTerminal.mock.calls[0]![0].input;
  const runningTerminalIds = state.runningTerminalIds as Atom.Writable<ReadonlyArray<string>>;
  const recheck = { environmentId: primaryId, input: { instanceId: readyClaude.instanceId } };

  await act(async () => appAtomRegistry.set(runningTerminalIds, [terminalId]));
  await userEvent.click(codex);
  await vi.waitFor(() => button("Cancel"));
  await click("Cancel");
  expect(state.closeTerminal).not.toHaveBeenCalled();
  expect(state.refreshProviders).not.toHaveBeenCalledWith(recheck);
  // The shell stays open at its prompt after the install, so only the command exits.
  await act(async () => appAtomRegistry.set(runningTerminalIds, []));
  expect(state.refreshProviders).toHaveBeenCalledWith(recheck);
  expect(state.closeTerminal).not.toHaveBeenCalled();
  await userEvent.click(codex);
  await vi.waitFor(() => button("Switch setup"));
  await click("Switch setup");
  await vi.waitFor(() =>
    expect(state.closeTerminal).toHaveBeenCalledWith({
      environmentId: primaryId,
      input: expect.objectContaining({ terminalId }),
    }),
  );
  await expect.element(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeVisible();
  expect(state.openTerminal).toHaveBeenCalledOnce();
});

it("focuses the heading on entry and lets the keyboard skip to Start without submitting", async () => {
  using _now = setup();
  await using screen = await mountWelcome();
  const focus = createWorkspaceFocusController(document);
  using _focus = { [Symbol.dispose]: focus.dispose };
  focus.focus("home", false);
  await expect.element(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect.element(screen.getByRole("button", { name: "Skip to finish setup" })).toHaveFocus();
  await userEvent.keyboard("{Enter}{Tab}");
  await expect.element(screen.getByRole("button", { name: "Start", exact: true })).toHaveFocus();
  expect(state.completeOnboarding).not.toHaveBeenCalled();
});

it("keeps pairing optional and starts without scanning or importing history", async () => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(
      session([AuthOrchestrationOperateScope, AuthAccessReadScope, AuthAccessWriteScope]),
    ),
  );
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    cwd: "C:\\dev",
    environment: { platform: { os: "windows" } },
    keybindings: [],
    settings: { providerInstances: {}, projectSettingsOverrides: {} },
  });
  await using screen = await mountWelcome();
  await expect
    .element(screen.getByRole("button", { name: "Set up pairing" }))
    .toHaveAttribute("aria-expanded", "false");
  await click("Start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.scan).not.toHaveBeenCalled();
  expect(state.importThreads).not.toHaveBeenCalled();
  expect(state.createProject).not.toHaveBeenCalled();
});

it("keeps a repository entered with no history across restart and opens it without importing any conversations", async () => {
  using _now = setup();
  appAtomRegistry.set(
    state.candidates as Atom.Writable<ReadonlyArray<AgentSessionProjectCandidate>>,
    [],
  );
  const path = "/projects/service-board";
  {
    await using screen = await mountWelcome();
    await screen.getByRole("textbox", { name: "Repository folder" }).fill(path);
    expect(state.createProject).not.toHaveBeenCalled();
    expect(state.completeOnboarding).not.toHaveBeenCalled();
  }
  await using screen = await mountWelcome();
  await expect
    .element(screen.getByRole("textbox", { name: "Repository folder" }))
    .toHaveValue(path);
  await click("Open repository");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({ workspaceRoot: path, createWorkspaceRootIfMissing: false }),
    }),
  );
  expect(state.importThreads).not.toHaveBeenCalled();
});

it("keeps setup open after an explicit folder fails and retries only that folder", async () => {
  using _now = setup();
  state.createProject.mockResolvedValueOnce(
    AsyncResult.failure(Cause.fail(new Error("missing directory"))),
  );
  await using screen = await mountWelcome();
  const input = screen.getByRole("textbox", { name: "Repository folder" });
  await input.fill("/projects/missing");
  await expect.element(input).toHaveFocus();
  const open = screen.getByRole("button", { name: "Open repository" });
  await userEvent.click(open);
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "Could not open this folder. Check its path and the server’s access, then try again.",
    );
  expect(state.onDone).not.toHaveBeenCalled();
  await input.fill("/projects/correct");
  await userEvent.click(open);
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).toHaveBeenCalledTimes(2);
  expect(state.importThreads).not.toHaveBeenCalled();
});

it("lets the developer recheck readiness after the connection rejects the lookup", async () => {
  using _now = setup();
  await using screen = await mountWelcome();
  state.refreshProviders.mockClear().mockRejectedValueOnce(new Error("connection closed"));
  await click("Recheck agents");
  await expect
    .element(
      screen.getByText("Could not refresh agent status. Check the connection and try again."),
    )
    .toBeVisible();
  await click("Recheck agents");
  await vi.waitFor(() => expect(pageText()).not.toContain("Could not refresh agent status."));
  expect(state.refreshProviders).toHaveBeenCalledTimes(2);
});

it("keeps the latest Welcome check result and busy state when checks overlap", async () => {
  using _now = setup();
  await using screen = await mountWelcome();
  const failure = AsyncResult.failure(Cause.fail(new Error("connection closed")));
  const success = AsyncResult.success(undefined);
  const message = "Could not refresh agent status.";
  for (const [older, newer] of [
    [failure, success],
    [success, failure],
  ] as const) {
    const row = deferred<typeof older>();
    state.refreshProviders.mockReturnValueOnce(row.promise).mockResolvedValueOnce(newer);
    await click("Check");
    await click("Recheck agents");
    await act(async () => row.resolve(older));
    expect(screen.container.textContent?.includes(message)).toBe(newer === failure);
  }

  const interrupted = AsyncResult.failure(Cause.interrupt());
  const first = deferred<typeof interrupted>();
  const second = deferred<typeof success>();
  state.refreshProviders.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const check = button("Check");
  await act(async () => {
    check.click();
    check.click();
  });
  await act(async () => first.resolve(interrupted));
  expect(check.disabled).toBe(true);
  expect(pageText()).not.toContain(message);
  await act(async () => second.resolve(success));
  expect(check.disabled).toBe(false);
  expect(pageText()).not.toContain(message);
});

it("passes vertical scrolling over the import list on to the Welcome page", async () => {
  using _now = setup();
  await using _screen = await mountWelcome();
  await click("Scan history");
  const review = [...document.querySelectorAll("button")].find((element) =>
    element.textContent?.trim().startsWith("Review all"),
  );
  if (!review) throw new Error("Missing button: Review all");
  await act(async () => review.click());

  const list = document.querySelector("fieldset [data-slot=scroll-area-viewport]");
  if (!(list instanceof HTMLElement)) throw new Error("Missing import list");
  expect(getComputedStyle(list).overscrollBehaviorY).toBe("auto");
});
