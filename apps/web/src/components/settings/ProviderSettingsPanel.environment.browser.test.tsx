import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProjectSettingsOverrides,
  type ProviderAuthState,
  type ServerProvider,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { AsyncResult, type Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  config: null as unknown as Atom.Writable<object | null>,
  providerAuthQuery: null as unknown,
  providerAuth: null as ProviderAuthState | null,
  settings: null as unknown as UnifiedSettings,
  canManageProviders: true,
  canWriteSettings: true,
  searchTargetId: null as string | null,
  readEnvironmentIds: [] as string[],
  updateEnvironmentIds: [] as string[],
  mutationEnvironmentIds: [] as string[],
  refresh: vi.fn(),
  updateProvider: vi.fn(),
  uninstall: vi.fn(),
  acceptUrlAuth: vi.fn(),
  updateSettings: vi.fn(),
  updateModelPreferences: vi.fn(),
  toggleFavorite: vi.fn(),
  mutateProviderInstance: vi.fn(),
  confirm: vi.fn<() => Promise<boolean>>(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make<ReadonlyArray<ServerProvider>>([]).pipe(Atom.keepAlive);
  state.providers = providers;
  const config = Atom.make<object | null>(null).pipe(Atom.keepAlive);
  state.config = config;
  const providerAuth = Atom.make(null);
  state.providerAuthQuery = providerAuth;
  const commandLabels = {
    refreshProviders: "refresh",
    updateProvider: "update",
    uninstallAcpRegistryManagedBinary: "uninstall",
    acceptAcpRegistryUrlAuth: "accept-url-auth",
  } as const;
  const labelled = Object.fromEntries(
    Object.entries(commandLabels).map(([key, label]) => [
      key,
      { ...actual.serverEnvironment[key as keyof typeof commandLabels], label },
    ]),
  );
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      ...labelled,
      configValueAtom: (() => config) as never,
      providerAuthState: (() => providerAuth) as never,
      providersValueAtom: (() => providers) as never,
    } as never,
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) =>
    ({
      refresh: state.refresh,
      update: state.updateProvider,
      uninstall: state.uninstall,
      "accept-url-auth": state.acceptUrlAuth,
    })[command.label ?? ""] ?? vi.fn()) as never,
}));
vi.mock(import("~/localApi"), async (original) => {
  const api = { dialogs: { confirm: state.confirm } };
  return {
    ...(await original()),
    readLocalApi: (() => api) as never,
    ensureLocalApi: (() => api) as never,
  };
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: unknown) => ({
    data: query === state.providerAuthQuery ? state.providerAuth : null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((environmentId: string) => {
    state.readEnvironmentIds.push(environmentId);
    return state.settings;
  }) as never,
  useUpdateEnvironmentSettings: ((environmentId: string) => {
    state.updateEnvironmentIds.push(environmentId);
    return state.updateSettings;
  }) as never,
  useUpdateEnvironmentModelPreferences: (() => state.updateModelPreferences) as never,
  useToggleEnvironmentModelFavorite: (() => state.toggleFavorite) as never,
  usePersistEnvironmentProviderInstanceMutation: ((environmentId: string) => {
    state.mutationEnvironmentIds.push(environmentId);
    return state.mutateProviderInstance;
  }) as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const scope = (environmentId: string, requested: string) =>
    environmentId === "remote-device" &&
    (requested === "providers:manage"
      ? state.canManageProviders
      : requested === "settings:write"
        ? state.canWriteSettings
        : requested === "orchestration:read");
  return {
    ...(await original()),
    useEnvironmentScope: scope as never,
    readEnvironmentScope: scope as never,
  };
});
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => []) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  useSettingsSearchTargetId: () => state.searchTargetId,
  SettingsRow: (({
    id,
    title,
    description,
    status,
    control,
    children,
  }: {
    id?: string;
    title: ReactNode;
    description?: ReactNode;
    status?: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div id={id}>
      <h4>{title}</h4>
      {description}
      {status}
      {control}
      {children}
    </div>
  )) as never,
}));
vi.mock(import("./UsageProviderSettings"), async (original) => ({
  ...(await original()),
  UsageProviderSettings: (() => null) as never,
}));
vi.mock(import("../ProviderUpdatesAction"), async (original) => ({
  ...(await original()),
  ProviderUpdatesAction: (() => null) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { providerManualRefreshStampAtom } from "../../state/server";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { EnvironmentProviderSettings } from "./ProviderSettingsPanel";

vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

const environmentId = EnvironmentId.make("remote-device");
const codexId = ProviderInstanceId.make("codex");
const customId = ProviderInstanceId.make("codex_work");

function provider(): ServerProvider {
  return {
    instanceId: codexId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-07-24T12:00:00.000Z",
    models: [{ slug: "chosen", name: "Chosen", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateCommand: "pnpm add -g @openai/codex@latest",
      canUpdate: true,
      checkedAt: "2026-07-24T12:00:00.000Z",
      message: "Update available.",
    },
  };
}

const setProviders = (providers: ReadonlyArray<ServerProvider>) =>
  act(async () => appAtomRegistry.set(state.providers, providers));

function panel(options?: {
  readonly readOnly?: boolean;
  readonly targetInstanceId?: ProviderInstanceId;
  readonly projectIds?: readonly ProjectId[];
}) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <div className="@container/providers">
        <EnvironmentProviderSettings
          environmentId={environmentId}
          environmentLabel="Remote device"
          {...(options?.readOnly === undefined ? {} : { readOnly: options.readOnly })}
          {...(options?.targetInstanceId === undefined
            ? {}
            : { targetInstanceId: options.targetInstanceId })}
          {...(options?.projectIds === undefined ? {} : { projectIds: options.projectIds })}
        />
      </div>
    </RegistryContext.Provider>
  );
}

async function setup() {
  await page.viewport(1280, 900);
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.canManageProviders = true;
  state.canWriteSettings = true;
  state.searchTargetId = null;
  state.providerAuth = null;
  state.readEnvironmentIds = [];
  state.updateEnvironmentIds = [];
  state.mutationEnvironmentIds = [];
  state.updateSettings.mockReset();
  state.updateModelPreferences.mockReset();
  state.toggleFavorite.mockReset();
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.confirm.mockReset().mockResolvedValue(false);
  state.refresh.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.updateProvider.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.uninstall.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.acceptUrlAuth.mockReset().mockResolvedValue(AsyncResult.success({ accepted: true }));
  appAtomRegistry.set(state.config, null);
  await setProviders([]);
}

describe("EnvironmentProviderSettings routing", () => {
  it("does not substitute another account when the requested instance was removed", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel({ targetInstanceId: customId }));
    await expect
      .element(page.getByText("This provider instance is no longer available on this device."))
      .toBeVisible();
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("names the plan of a provider that keeps its own account part", async () => {
    await setup();
    await setProviders([
      { ...provider(), auth: { status: "authenticated", type: "chatgpt", label: "ChatGPT Pro" } },
    ]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    await expect.element(page.getByText("ChatGPT Pro", { exact: true })).toBeVisible();
  });

  it("says what a provider can do, who is billed, and lists its sessions", async () => {
    await setup();
    const driver = ProviderDriverKind.make("deepseekHarness");
    const instanceId = ProviderInstanceId.make("deepseekHarness");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: { [instanceId]: { driver, enabled: true } },
    };
    const { versionAdvisory: _advisory, ...ready } = provider();
    await setProviders([
      {
        ...ready,
        instanceId,
        driver,
        setup: { canInstall: true, canAuthenticate: true },
        nativeSessions: { canList: true, canLoad: true, canResume: true },
        featureSupport: [
          { id: "chat", label: "Chat", status: "available" },
          { id: "plan", label: "Plans", status: "available" },
          { id: "team", label: "Teamwork", status: "available", detail: "Uses your plan." },
          { id: "titles", label: "Titles", status: "unavailable", detail: "It cannot write them." },
        ],
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: instanceId }));

    await expect.element(page.getByText(/Chat · Plans/)).toBeVisible();
    await expect.element(page.getByText(/Uses your plan\./)).toBeVisible();
    await expect.element(page.getByText(/It cannot write them\./)).toBeVisible();
    await expect.element(page.getByRole("tab", { name: "Sessions" })).toBeVisible();
    await expect
      .element(page.getByText(/Conversations use your DeepSeek account\. API keys are not used\./))
      .toBeVisible();
    const allowKeys = page.getByRole("switch", { name: "Allow API key billing" });
    await expect.element(allowKeys).toBeVisible();
    await act(async () => (allowKeys.element() as HTMLElement).click());
    expect(state.mutateProviderInstance.mock.calls[0]![0].instance.config).toEqual({
      allowApiKeyBilling: true,
    });
  });

  it("lets usage access be taken back from a provider that only reads limits", async () => {
    await setup();
    const driver = ProviderDriverKind.make("zcode");
    const instanceId = ProviderInstanceId.make("zcode");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: { [instanceId]: { driver, enabled: true, usageAccess: "allowed" } },
    };
    await setProviders([{ ...provider(), instanceId, driver }]);
    await using _screen = await render(panel({ targetInstanceId: instanceId }));

    await expect
      .element(page.getByText(/to ask Z\.ai how much of your plan is left/))
      .toBeVisible();
    const access = page.getByRole("switch", { name: /^Usage access for/ });
    await act(async () => (access.element() as HTMLElement).click());
    expect(state.mutateProviderInstance.mock.calls[0]![0].instance.usageAccess).toBe("denied");
  });

  it("opens the selected OpenCode account's Go key from another tab without editing it", async () => {
    await setup();
    const driver = ProviderDriverKind.make("opencode");
    const instanceId = ProviderInstanceId.make("opencode_work");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: { [instanceId]: { driver } },
    };
    appAtomRegistry.set(state.config, {
      environment: { capabilities: {} },
      openCodeGoKeyring: true,
    });
    await setProviders([{ ...provider(), driver, instanceId }]);
    await using _screen = await render(panel({ targetInstanceId: instanceId }));
    await page.getByRole("tab", { name: "Models" }).click();
    await page.getByRole("button", { name: "OpenCode Go API key", exact: true }).click();
    await expect.element(page.getByLabelText("OpenCode Go API key", { exact: true })).toHaveFocus();
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
  });

  it("updates one provider instance without sending a stale whole map", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          displayName: "Work",
        },
      },
    };
    await using _screen = await render(panel());
    await userEvent.click(page.getByRole("button", { name: "More options for Work" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Turn off" }));

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: customId,
        instance: { driver: ProviderDriverKind.make("codex"), enabled: false, displayName: "Work" },
      },
      {},
    );
  });

  it("routes explicit ACP browser authentication consent to the selected environment", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("acpRegistry_antigravity");
    const action = {
      elicitationId: "google-login-1",
      url: "https://accounts.google.com/login",
      message: "Continue with Google",
    };
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          config: { agentId: "antigravity" },
        },
      },
    };
    await setProviders([
      {
        ...provider(),
        instanceId,
        driver: ProviderDriverKind.make("acpRegistry"),
        auth: { status: "unauthenticated", action },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: instanceId }));
    const link = page.getByRole("link", { name: "Continue authentication" });
    link.element().addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(link);

    expect(state.acceptUrlAuth).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, elicitationId: action.elicitationId },
    });
  });

  it("connects the selected Codex CLI to ChatGPT without requiring terminal access", async () => {
    await setup();
    const driver = ProviderDriverKind.make("codex");
    const instance = {
      driver,
      displayName: "Work",
      enabled: true,
      config: { binaryPath: "/opt/codex" },
    };
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, providerInstances: { [customId]: instance } };
    await setProviders([
      {
        ...provider(),
        instanceId: customId,
        status: "warning",
        auth: { status: "unauthenticated" },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: customId }));
    await expect
      .element(page.getByRole("button", { name: "Sign in with Codex CLI" }))
      .toBeDisabled();
    await page.getByRole("button", { name: "Continue with ChatGPT" }).click();
    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: customId,
        instance: {
          ...instance,
          config: { ...instance.config, enabled: true, setupMode: "managed" },
        },
      },
      {},
    );
  });

  it("keeps the ChatGPT choice beside the Codex CLI sign-in the server runs itself", async () => {
    await setup();
    await setProviders([
      {
        ...provider(),
        status: "warning",
        auth: { status: "unauthenticated" },
        setup: { canAuthenticate: true, canInstall: false },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    await expect.element(page.getByRole("button", { name: "Continue with ChatGPT" })).toBeVisible();
    await expect
      .element(page.getByRole("tabpanel").getByRole("button", { name: "Sign in", exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Sign in with Codex CLI" }))
      .not.toBeInTheDocument();
  });

  it("keeps Muse sign-in unavailable without terminal access and removes it on provider revocation", async () => {
    await setup();
    const driver = ProviderDriverKind.make("muse");
    const instanceId = ProviderInstanceId.make("muse");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: { [instanceId]: { driver, enabled: true } },
    };
    await setProviders([
      {
        ...provider(),
        instanceId,
        driver,
        status: "warning",
        auth: { status: "unknown" },
        models: [],
      },
    ]);
    await using screen = await render(panel({ targetInstanceId: instanceId }));
    const signIn = page.getByRole("button", { name: "Sign in to Muse Code" });
    await expect.element(signIn).toBeDisabled();
    state.canManageProviders = false;
    await screen.rerender(panel({ targetInstanceId: instanceId, readOnly: true }));
    await expect.element(signIn).not.toBeInTheDocument();
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
  });

  it("lets a signed-out managed Codex account switch to the existing CLI", async () => {
    await setup();
    const codex = ProviderDriverKind.make("codex");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "managed" },
        },
      },
    };
    state.providerAuth = {
      instanceId: codexId,
      phase: "idle",
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message: null,
      methods: [{ id: "chatgpt-profile:work", name: "Work", description: null, type: "agent" }],
    };
    await setProviders([
      {
        ...provider(),
        auth: { status: "unauthenticated" },
        setup: { canAuthenticate: true, canInstall: true },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    await expect.element(page.getByRole("button", { name: "Reconnect account" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Use existing CLI" }).element());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: codexId,
        instance: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "existing" },
        },
      },
      {},
    );
  });
});

describe("EnvironmentProviderSettings provider list", () => {
  describe("with two providers of the same name", () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    const defaultId = ProviderInstanceId.make("claudeAgent");
    const namedId = ProviderInstanceId.make("claude_work");
    const instances = (enabled: { default: boolean; named: boolean }) => ({
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [defaultId]: { driver: claude, enabled: enabled.default },
        [namedId]: { driver: claude, displayName: "Claude", enabled: enabled.named },
      },
    });
    const cardOf = (container: HTMLElement, id: ProviderInstanceId) =>
      container.querySelector<HTMLElement>(`li[data-instance="${id}"]`)!;
    const toggleThrough = async (container: HTMLElement, id: ProviderInstanceId, item: string) => {
      await userEvent.click(
        page.elementLocator(
          cardOf(container, id).querySelector<HTMLElement>('button[aria-label^="More options"]')!,
        ),
      );
      await userEvent.click(page.getByRole("menuitem", { name: item }));
    };

    it("switches the right one", async () => {
      await setup();
      state.settings = instances({ default: false, named: true });
      await using screen = await render(panel());

      await toggleThrough(screen.container, namedId, "Turn off");
      expect(state.mutateProviderInstance).toHaveBeenLastCalledWith(
        {
          operation: "upsert",
          instanceId: namedId,
          instance: { driver: claude, displayName: "Claude", enabled: false },
        },
        {},
      );
      await toggleThrough(screen.container, defaultId, "Turn on");
      expect(state.mutateProviderInstance).toHaveBeenLastCalledWith(
        {
          operation: "upsert",
          instanceId: defaultId,
          instance: { driver: claude, enabled: true },
        },
        {},
      );
    });

    it("lists those in use first once the page is opened again", async () => {
      await setup();
      state.settings = instances({ default: false, named: true });
      const order = () =>
        Array.from(
          page
            .getByRole("list", { name: "Providers on Remote device", exact: true })
            .element()
            .querySelectorAll('li[data-instance^="claude"]'),
          (row) => row.getAttribute("data-instance"),
        );
      const isOff = (container: HTMLElement, id: ProviderInstanceId) =>
        cardOf(container, id).hasAttribute("data-off");
      {
        await using screen = await render(panel());
        expect(order()).toEqual([namedId, defaultId]);

        state.settings = instances({ default: true, named: false });
        await screen.rerender(panel());
        await vi.waitFor(() => expect(isOff(screen.container, namedId)).toBe(true));
        expect(isOff(screen.container, defaultId)).toBe(false);
        expect(order()).toEqual([namedId, defaultId]);
      }

      await using reopened = await render(panel());
      expect(order()).toEqual([defaultId, namedId]);
      expect(isOff(reopened.container, defaultId)).toBe(false);
      expect(isOff(reopened.container, namedId)).toBe(true);
    });
  });

  it("keeps what another client saved for the project meanwhile", async () => {
    await setup();
    const projectId = ProjectId.make("project");
    const stored = (entry: ProjectSettingsOverrides) => ({
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: { driver: ProviderDriverKind.make("codex"), displayName: "Work" },
      },
      projectSettingsOverrides: { [projectId]: entry },
    });
    state.settings = stored({ defaultAutoPull: true });
    appAtomRegistry.set(state.config, {
      environment: { capabilities: { projectProviderInstanceOverrides: true } },
    });
    await using _screen = await render(panel({ projectIds: [projectId] }));
    await userEvent.click(page.getByRole("button", { name: "More options for Work" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Turn off" }));

    const newer = stored({ defaultAutoPull: false, workflow: { allowExternalConnectors: false } });
    expect(
      applyServerSettingsPatch(newer, state.updateSettings.mock.calls[0]![0])
        .projectSettingsOverrides[projectId],
    ).toEqual({
      defaultAutoPull: false,
      workflow: { allowExternalConnectors: false },
      providerInstances: { [customId]: { enabled: false } },
    });
  });
});

describe("EnvironmentProviderSettings instance removal", () => {
  it("removes an unfinished provider in its driver's default slot and returns to the list", async () => {
    await setup();
    const antigravityId = ProviderInstanceId.make("antigravity");
    const antigravity = ProviderDriverKind.make("antigravity");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [antigravityId]: {
          driver: antigravity,
          enabled: true,
          config: { binaryPath: "/opt/antigravity/bin/agy" },
        },
      },
    };
    await using _screen = await render(panel({ targetInstanceId: antigravityId }));
    const remove = page.getByRole("button", { name: "Remove Antigravity" });
    await userEvent.click(remove);

    expect(state.confirm).toHaveBeenCalledWith(
      expect.stringContaining("Remove Antigravity from Remote device?"),
      {
        variant: "destructive",
      },
    );
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    state.confirm.mockResolvedValue(true);
    await userEvent.click(remove);
    await expect
      .element(page.getByRole("searchbox", { name: "Find provider or account" }))
      .toHaveFocus();
    expect(state.mutateProviderInstance).toHaveBeenCalledWith({
      operation: "remove",
      instanceId: antigravityId,
    });
  });

  it("clears a built-in setup from the list without re-enabling its default account", async () => {
    await setup();
    const driver = ProviderDriverKind.make("codex");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: { driver, enabled: true, config: { setupMode: "managed" } },
      },
    };
    await using _screen = await render(panel());
    const remove = page.getByRole("button", { name: "Remove setup for Codex" });
    state.confirm.mockResolvedValue(true);
    state.canManageProviders = false;
    await userEvent.click(remove);
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    state.canManageProviders = true;
    await userEvent.click(remove);
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "upsert",
        instanceId: codexId,
        instance: { driver, enabled: false },
      }),
    );
    expect(state.uninstall).not.toHaveBeenCalled();
  });

  it("deletes a custom instance only once the user confirms", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
    };
    await using _screen = await render(panel({ targetInstanceId: customId }));
    const remove = page.getByRole("button", { name: "Remove Codex" });
    await userEvent.click(remove);

    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.confirm).toHaveBeenCalledOnce();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(remove);
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: customId,
      }),
    );
  });
});

describe("EnvironmentProviderSettings in a narrow window", () => {
  it("opens a provider in place of the list and returns to its row", async () => {
    await setup();
    await page.viewport(600, 900);
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: { driver: ProviderDriverKind.make("codex"), displayName: "Work" },
      },
    };
    await using _screen = await render(
      <AppRouteModal label="Settings" presentation="page">
        <AppRouteModalClose />
        <div style={{ container: "settings-scroll / inline-size" }}>{panel()}</div>
      </AppRouteModal>,
      { router: "/settings/providers" },
    );
    const row = page.getByRole("button", { name: "Select Work" });
    const back = page.getByRole("button", { name: "All providers", exact: true });
    await expect.element(row).toBeVisible();
    await expect.element(back).not.toBeInTheDocument();

    await userEvent.click(row);
    await expect.element(page.getByRole("heading", { name: "Work", level: 2 })).toHaveFocus();
    await expect.element(back).toBeVisible();
    await expect.element(row).not.toBeInTheDocument();

    await userEvent.click(back);
    await expect.element(row).toHaveFocus();
    await expect.element(back).not.toBeInTheDocument();

    await userEvent.click(row);
    await page.getByRole("button", { name: "Back to All providers" }).click();
    await expect.element(row).toHaveFocus();

    await userEvent.click(row);
    await userEvent.keyboard("{Escape}");
    await expect.element(row).toHaveFocus();
    const search = page.getByRole("searchbox", { name: "Find provider or account" });
    await userEvent.keyboard("/");
    await expect.element(search).toHaveFocus();
    await search.fill("Work");
    await userEvent.keyboard("{Escape}");
    await expect.element(search).toHaveValue("");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
  });

  it("closes an open provider when a search lands on a section below the list", async () => {
    await setup();
    await page.viewport(600, 900);
    const content = () => (
      <div style={{ container: "settings-scroll / inline-size" }}>
        {panel({ targetInstanceId: codexId })}
      </div>
    );
    await setProviders([provider()]);
    await using screen = await render(content());
    const row = screen.getByRole("button", { name: "Select Codex" });
    await expect.element(screen.getByRole("button", { name: "All providers" })).toBeVisible();
    await expect.element(row).not.toBeInTheDocument();

    state.searchTargetId = "text-generators";
    await screen.rerender(content());
    await expect.element(row).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "All providers" }))
      .not.toBeInTheDocument();
  });
});

describe("EnvironmentProviderSettings preferences", () => {
  it("opens on automatic CLI updates from search, for a provider manager without settings access", async () => {
    await setup();
    state.canWriteSettings = false;
    state.searchTargetId = "provider-auto-update";
    await using _screen = await render(panel());
    await expect
      .element(page.getByRole("switch", { name: "Check for provider updates" }))
      .toBeDisabled();
    await userEvent.click(page.getByRole("switch", { name: "Automatically update provider CLIs" }));

    expect(state.updateSettings).toHaveBeenCalledWith({ autoUpdateProviders: true });
  });
});

describe("EnvironmentProviderSettings signed-out agent", () => {
  const instanceId = ProviderInstanceId.make("acpRegistry_example");
  const driver = ProviderDriverKind.make("acpRegistry");
  const message = "Example is not signed in. Run `example login`, then try again.";

  async function setupSignedOutAgent(methods: NonNullable<ProviderAuthState["methods"]>) {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: { [instanceId]: { driver, config: { agentId: "example" } } },
    };
    state.providerAuth = {
      instanceId,
      phase: "idle",
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message,
      methods,
    };
    await setProviders([
      {
        ...provider(),
        instanceId,
        driver,
        status: "warning",
        auth: { status: "unauthenticated" },
        setup: { canAuthenticate: true, canInstall: false },
        message,
      },
    ]);
  }

  it("tries only this agent again and says when nothing changed", async () => {
    await setupSignedOutAgent([]);
    const check = Promise.withResolvers<AsyncResult.AsyncResult<undefined>>();
    state.refresh.mockReturnValueOnce(check.promise);
    await using _screen = await render(panel({ targetInstanceId: instanceId }));

    await expect
      .element(page.getByRole("button", { name: "Sign in", exact: true }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Try again" }).click();
    expect(state.refresh).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, refreshModels: true, reloadSecrets: true },
    });
    await expect.element(page.getByRole("button", { name: "Checking" }).first()).toBeVisible();

    await act(async () => check.resolve(AsyncResult.success(undefined)));
    await expect
      .element(page.getByText("Checked again. The problem is still there."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Try again" })).toHaveFocus();
  });

  it("goes from another tab to the agent's sign-in control", async () => {
    await setupSignedOutAgent([
      { id: "browser", name: "Browser", description: null, type: "agent" },
    ]);
    await using _screen = await render(panel({ targetInstanceId: instanceId }));
    await page.getByRole("tab", { name: "Runtime" }).click();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect
      .element(page.getByRole("tabpanel").getByRole("button", { name: "Sign in", exact: true }))
      .toHaveFocus();
  });
});

describe("EnvironmentProviderSettings status refresh", () => {
  it("records the latest server checkedAt on refresh completion after a concurrent provider push", async () => {
    await setup();
    const initial = provider();
    await setProviders([initial]);
    let resolveRefresh!: (value: AsyncResult.AsyncResult<undefined>) => void;
    state.refresh.mockImplementationOnce(
      () =>
        new Promise<AsyncResult.AsyncResult<undefined>>((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    await using _screen = await render(panel());
    await userEvent.click(page.getByRole("button", { name: /Refresh provider status/ }));
    expect(state.refresh).toHaveBeenCalledTimes(1);

    // A concurrent provider push advances checkedAt before the refresh RPC resolves.
    const concurrentCheckedAt = "2026-07-24T12:01:00.000Z";
    await setProviders([{ ...initial, checkedAt: concurrentCheckedAt }]);

    await act(async () => {
      resolveRefresh(AsyncResult.success(undefined));
    });

    await expect
      .poll(
        () => appAtomRegistry.get(providerManualRefreshStampAtom(environmentId))?.serverCheckedAt,
      )
      .toBe(concurrentCheckedAt);
  });
});
