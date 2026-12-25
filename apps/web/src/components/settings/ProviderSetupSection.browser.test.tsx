import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthState,
  type ProviderInstallState,
  type ServerProvider,
} from "@t3tools/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { AsyncResult, type Atom } from "effect/reactivity";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { act, render } from "../../../test/render";

const setup = vi.hoisted(() => ({
  auth: null as ProviderAuthState | null,
  installation: null as ProviderInstallState | null,
  authState: vi.fn(() => "auth"),
  installState: vi.fn(() => "installation"),
  startAuth: vi.fn(),
  completeAuth: vi.fn(),
  respondAuth: vi.fn(),
  cancelAuth: vi.fn(),
  logoutAuth: vi.fn(),
  startInstall: vi.fn(),
  cancelInstall: vi.fn(),
  removeInstall: vi.fn(),
  refresh: vi.fn(),
  providers: null as unknown,
  confirm: vi.fn(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make<ReadonlyArray<ServerProvider>>([]).pipe(Atom.keepAlive);
  setup.providers = providers;
  const canRefresh = Atom.make(true);
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providerAuthState: setup.authState as never,
      providerInstallState: setup.installState as never,
      startProviderAuth: setup.startAuth as never,
      completeProviderAuth: setup.completeAuth as never,
      respondProviderAuth: setup.respondAuth as never,
      cancelProviderAuth: setup.cancelAuth as never,
      logoutProviderAuth: setup.logoutAuth as never,
      startProviderInstall: setup.startInstall as never,
      cancelProviderInstall: setup.cancelInstall as never,
      removeProviderInstallation: setup.removeInstall as never,
      refreshProviders: Object.assign(setup.refresh, { permissionAtom: () => canRefresh }) as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
const queryListeners = vi.hoisted(() => new Set<() => void>());
vi.mock(import("../../state/query"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    queryListeners.add(listener);
    return () => queryListeners.delete(listener);
  };
  return {
    ...(await original()),
    useEnvironmentQuery: ((atom: string) => ({
      data: useSyncExternalStore(subscribe, () =>
        atom === "auth" ? setup.auth : setup.installation,
      ),
      error: null,
      isPending: false,
      refresh: vi.fn(),
    })) as never,
  };
});
const publish = () =>
  act(async () => {
    for (const listener of queryListeners) listener();
  });
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: () => ({ dialogs: { confirm: setup.confirm } }) as never,
}));

vi.mock(import("./ProviderAuthTerminal"), () => ({
  default: ({ onResponse }) => (
    <button type="button" onClick={() => onResponse({ type: "terminal", data: "x" })}>
      Type in terminal
    </button>
  ),
}));

import { ProviderSetupSection } from "./ProviderSetupSection";
import { ProviderWizardAuthenticationStep } from "./ProviderWizardAuthenticationStep";

const environmentId = EnvironmentId.make("remote-google");
const instanceId = ProviderInstanceId.make("antigravity_work");
const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("antigravity"),
  installed: true,
  enabled: true,
  version: "test-version",
  status: "error",
  auth: { status: "unauthenticated" },
  checkedAt: "2026-09-02T00:00:00.000Z",
  models: [],
  skills: [],
  slashCommands: [],
  setup: { canAuthenticate: true, canInstall: true },
};

function authState(patch: Partial<ProviderAuthState> = {}): ProviderAuthState {
  return {
    instanceId,
    phase: "waiting",
    flowId: "flow-1",
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=test-only",
    expiresAt: "2026-09-02T00:05:00.000Z",
    message: null,
    ...patch,
  };
}

interface SectionOptions {
  readOnly?: boolean;
  provider?: ServerProvider;
  enabled?: boolean;
  binaryPath?: string;
}

function section(options: SectionOptions = {}) {
  return (
    <ProviderSetupSection
      environmentId={environmentId}
      environmentLabel="Remote Google device"
      instanceId={instanceId}
      provider={options.provider ?? provider}
      binaryPath={options.binaryPath}
      enabled={options.enabled ?? true}
      readOnly={options.readOnly ?? false}
      displayName="Antigravity"
      managedRuntime
    />
  );
}

async function renderSetup(options: SectionOptions = {}) {
  const screen = await render(section(options));
  const { container } = screen;
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (element) => element.textContent === label || element.getAttribute("aria-label") === label,
    ) ?? null;
  return Object.assign(screen, {
    button,
    async click(label: string) {
      const target = button(label);
      expect(target, `button ${label}`).not.toBeNull();
      expect(target!.disabled, `${label} disabled`).toBe(false);
      await act(async () => target!.click());
    },
    occurrences: (text: string) => (container.textContent ?? "").split(text).length - 1,
    callbackInput: () =>
      container.querySelector<HTMLInputElement>(`[id="provider-callback-${instanceId}"]`)!,
  });
}

function resetSetup() {
  vi.clearAllMocks();
  setup.auth = authState();
  setup.installation = {
    driver: ProviderDriverKind.make("antigravity"),
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: null,
  };
  for (const command of [
    setup.startAuth,
    setup.completeAuth,
    setup.cancelAuth,
    setup.logoutAuth,
    setup.startInstall,
    setup.cancelInstall,
    setup.removeInstall,
    setup.respondAuth,
    setup.refresh,
  ]) {
    command.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  }
  setup.confirm.mockReset().mockResolvedValue(false);
}

const agent: ServerProvider = {
  ...provider,
  driver: ProviderDriverKind.make("acpRegistry"),
  displayName: "Test agent",
  status: "ready",
  auth: { status: "unknown", canLogout: false },
  setup: { canAuthenticate: true, canInstall: false, documentationUrl: "https://example.com/docs" },
};
const agentAuth = (patch: Partial<ProviderAuthState> = {}) =>
  authState({
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    interaction: null,
    methods: [{ id: "login", name: "Log in", description: null, type: "terminal" }],
    ...patch,
  });
const setAgent = (value: ServerProvider) =>
  appAtomRegistry.set(setup.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [value]);

const agentStep = () => (
  <RegistryContext.Provider value={appAtomRegistry}>
    <ProviderWizardAuthenticationStep
      environmentId={environmentId}
      environmentLabel="Remote device"
      instanceId={instanceId}
      onFinish={vi.fn()}
    />
  </RegistryContext.Provider>
);

describe("agent sign-in step", () => {
  it("says why sign-in discovery failed and finds the methods on the next try", async () => {
    resetSetup();
    setAgent(agent);
    const reason = "Could not discover this agent's sign-in methods. It needs a newer Node.js.";
    setup.auth = agentAuth({ methods: [], message: reason });
    let finishRefresh!: () => void;
    setup.refresh.mockReturnValueOnce(
      new Promise((resolve) => {
        finishRefresh = () => resolve({ _tag: "Success", value: undefined });
      }),
    );
    await using screen = await render(agentStep());

    await expect.element(screen.getByText(reason)).toBeVisible();
    await expect.element(screen.getByText("Open docs")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Skip for now" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(setup.refresh).toHaveBeenCalledWith({ environmentId, input: { instanceId } });
    await expect.element(screen.getByText("Looking for ways to sign in…")).toBeVisible();
    await expect.element(screen.getByText(reason)).not.toBeInTheDocument();

    setup.auth = agentAuth();
    await publish();
    await act(async () => finishRefresh());
    await expect
      .element(screen.getByRole("button", { name: "Sign in", exact: true }))
      .toBeEnabled();
    await expect.element(screen.getByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("shows one sign-in result while an account changes and after its terminal closes", async () => {
    resetSetup();
    setAgent({ ...agent, auth: { ...agent.auth, status: "authenticated" } });
    setup.auth = agentAuth({
      phase: "waiting",
      flowId: "flow-1",
      interaction: { type: "terminal", id: "terminal", output: "", outputOffset: 0 },
    });
    let rejectInput!: () => void;
    setup.respondAuth.mockReturnValueOnce(
      new Promise((resolve) => {
        rejectInput = () =>
          resolve(AsyncResult.failure(Cause.fail(new Error("The terminal has closed."))));
      }),
    );
    await using screen = await render(agentStep());
    const done = screen.getByRole("button", { name: "Done" });
    const signedIn = screen.getByText("Signed in.");
    const problem = screen.getByRole("alert");

    await userEvent.click(screen.getByRole("button", { name: "Type in terminal" }));
    await expect.element(done).not.toBeInTheDocument();

    setup.auth = agentAuth({ phase: "verifying", flowId: "flow-1" });
    await publish();
    await act(async () => rejectInput());
    await expect.element(screen.getByText("Checking your account…")).toBeVisible();
    await expect.element(problem).not.toBeInTheDocument();

    setup.auth = agentAuth({ phase: "succeeded", flowId: "flow-1" });
    await publish();
    await expect.element(signedIn).toBeVisible();
    await expect.element(done).toBeEnabled();
    await expect.element(problem).not.toBeInTheDocument();

    const message = "The provider login command did not finish successfully.";
    setup.auth = agentAuth({ phase: "failed", flowId: "flow-2", message });
    await publish();
    await expect.element(screen.getByText(message)).toBeVisible();
    await expect.element(signedIn).not.toBeInTheDocument();
    await expect.element(done).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Change account" })).toBeEnabled();
  });
});

describe("Antigravity setup", () => {
  it("can start installation before the first install snapshot arrives", async () => {
    resetSetup();
    setup.auth = authState({ phase: "idle", flowId: null, authorizationUrl: null });
    const idleInstallation = setup.installation!;
    setup.installation = null;
    let resolveStart!: () => void;
    const command = new Promise<{ _tag: "Success"; value: undefined }>((resolve) => {
      resolveStart = () => resolve({ _tag: "Success", value: undefined });
    });
    setup.startInstall.mockReturnValueOnce(command);
    setup.confirm.mockResolvedValueOnce(true);
    await using screen = await renderSetup({ provider: { ...provider, installed: false } });

    await screen.click("Install Antigravity");
    expect(setup.confirm).toHaveBeenCalledWith(
      expect.stringContaining("Download Antigravity to Remote Google device?"),
      { variant: "default" },
    );
    await expect
      .element(screen.getByRole("status").filter({ hasText: "Starting installation." }))
      .toBeVisible();

    setup.installation = {
      ...idleInstallation,
      operationId: "install-1",
      phase: "downloading",
      downloadedBytes: 1_000_000,
      totalBytes: 2_000_000,
    };
    await publish();
    await expect
      .element(screen.getByRole("button", { name: "Cancel installation" }))
      .toBeDisabled();
    await act(async () => resolveStart());
    await expect.element(screen.getByRole("button", { name: "Cancel installation" })).toBeEnabled();
    await expect
      .element(screen.getByRole("status").filter({ hasText: "Downloading 1.0 MB of 2.0 MB." }))
      .toBeVisible();
  });

  it("waits for verified auth after submitting a callback to the selected environment", async () => {
    resetSetup();
    const callbackUrl = "http://127.0.0.1:5555/?state=test-only&code=test-only";
    await using screen = await renderSetup();
    await userEvent.fill(screen.callbackInput(), callbackUrl);
    await screen.click("Continue");

    expect(setup.completeAuth).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, flowId: "flow-1", callbackUrl },
    });
    expect(screen.occurrences("Signed in.")).toBe(0);
    expect(screen.callbackInput().value).toBe("");

    setup.auth = authState({ phase: "verifying", authorizationUrl: null });
    await publish();
    expect(screen.occurrences("Signed in.")).toBe(0);
    setup.auth = authState({ phase: "succeeded", authorizationUrl: null });
    await screen.rerender(
      section({
        provider: { ...provider, status: "ready", auth: { status: "authenticated" } },
      }),
    );
    expect(screen.occurrences("Signed in.")).toBe(1);
  });

  it("asks for a code only when the sign-in page gives one", async () => {
    resetSetup();
    const browser = {
      type: "browser",
      id: "browser",
      url: "https://example.com/sign-in",
      requiresConsent: false,
      acceptsCallback: true,
    } as const;
    setup.auth = authState({ interaction: { ...browser, callbackKind: "code" } });
    await using screen = await renderSetup();
    await expect.element(screen.getByText("Paste the code that page shows.")).toBeVisible();
    expect(screen.callbackInput().type).toBe("password");

    setup.auth = authState({ interaction: { ...browser, callbackKind: "url" } });
    await publish();
    await expect.element(screen.getByText("Address of the last page")).toBeVisible();
    expect(screen.callbackInput().type).toBe("url");
  });

  it("restarts a sign-in that goes on in another program", async () => {
    resetSetup();
    setup.auth = authState({ authorizationUrl: null, interaction: null });
    await using screen = await renderSetup({
      provider: { ...provider, driver: ProviderDriverKind.make("zcode") },
    });
    await expect.element(screen.getByText(/Sign in to Z\.ai in ZCode Desktop/)).toBeVisible();
    await screen.click("Open ZCode Desktop again");
    expect(setup.cancelAuth).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, flowId: "flow-1" },
    });
    await vi.waitFor(() => expect(setup.startAuth).toHaveBeenCalledOnce());
  });

  it("leaves an account another program owns to it, and says who else a sign-out affects", async () => {
    resetSetup();
    setup.auth = authState({ phase: "idle", flowId: null, authorizationUrl: null });
    const signedIn = (driver: string, canLogout: boolean): ServerProvider => ({
      ...provider,
      driver: ProviderDriverKind.make(driver),
      status: "ready",
      auth: { status: "authenticated", canLogout },
    });
    await using screen = await renderSetup({ provider: signedIn("zcode", false) });
    await expect.element(screen.getByText(/account in ZCode Desktop/)).toBeVisible();
    expect(screen.button("Change account")).toBeNull();

    await screen.rerender(section({ provider: signedIn("deepseekHarness", true) }));
    expect(screen.button("Change account")).not.toBeNull();
    await screen.click("Sign out");
    expect(setup.confirm).toHaveBeenCalledWith(
      expect.stringContaining("Other apps on that computer that use DeepSeek Harness"),
    );
    expect(setup.logoutAuth).not.toHaveBeenCalled();
  });

  it("changes nothing when a runtime question is declined or goes stale", async () => {
    resetSetup();
    setup.auth = authState({ phase: "idle", flowId: null, authorizationUrl: null });
    setup.installation = { ...setup.installation!, installedVersion: "1.2.0", canRemove: true };
    await using screen = await renderSetup();

    await screen.click("Remove downloaded runtime");
    expect(setup.confirm).toHaveBeenCalledWith(expect.stringContaining("Remote Google device"), {
      variant: "destructive",
    });
    await vi.waitFor(() => expect(screen.button("Reinstall Antigravity")?.disabled).toBe(false));
    expect(setup.removeInstall).not.toHaveBeenCalled();

    let answer!: (confirmed: boolean) => void;
    setup.confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
    await screen.click("Reinstall Antigravity");
    setup.installation = { ...setup.installation, version: "1.3.0" };
    await publish();
    await act(async () => answer(true));

    await expect
      .element(
        screen.getByText(
          "This runtime changed while the question was open. Review it and try again.",
        ),
      )
      .toBeVisible();
    expect(setup.startInstall).not.toHaveBeenCalled();
  });

  it("shows why a separately installed runtime cannot be removed", async () => {
    resetSetup();
    setup.auth = authState({ phase: "idle", flowId: null, authorizationUrl: null });
    await using screen = await renderSetup({
      provider: { ...provider, setup: { canAuthenticate: true, canInstall: false } },
      binaryPath: "/opt/antigravity",
    });

    const remove = screen.getByRole("button", { name: "Remove downloaded runtime" });
    await expect.element(remove).toBeDisabled();
    await expect
      .element(remove)
      .toHaveAccessibleDescription(
        "codeQomposer did not install this copy, so it cannot remove it. Uninstall it the way it was installed.",
      );
    await expect.element(screen.getByText("Installed separately")).toBeVisible();
  });
});
