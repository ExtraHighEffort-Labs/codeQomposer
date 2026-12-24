import {
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { readEnvironmentScope } from "../../state/session";
import {
  canRunAgentTerminal,
  createAgentTerminalSession,
  createCodexDeviceSession,
} from "./agentTerminalSession";

vi.mock("../../state/session", () => ({ readEnvironmentScope: vi.fn() }));

it("waits for the new Codex profile and binds device login to its instance and machine", () => {
  const target = EnvironmentId.make("remote");
  const instanceId = ProviderInstanceId.make("codex_work");
  const driver = ProviderDriverKind.make("codex");
  const provider: ServerProvider = {
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "error",
    auth: { status: "unauthenticated" },
    checkedAt: "2026-08-23T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
  const expected = {
    setupMode: "existing",
    shadowHomePath: "~/.codex-t3/work",
    binaryPath: "/opt/work/codex",
  };
  const grants = new Set<string>([AuthProvidersManageScope, AuthTerminalOperateScope]);
  vi.mocked(readEnvironmentScope).mockImplementation(
    (id, scope) => id === target && grants.has(scope),
  );
  const open = (config: unknown, snapshot = provider) =>
    createCodexDeviceSession(
      target,
      snapshot,
      {
        cwd: "/home/developer",
        keybindings: [],
        environment: { platform: { os: "linux" } },
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            codex: { driver, enabled: true, config: { setupMode: "existing" } },
            ...(config ? { [instanceId]: { driver, enabled: true, config } } : {}),
          },
        },
      } as unknown as ServerConfig,
      expected,
    );
  expect(open(undefined)).toBeNull();
  expect(open({ ...expected, shadowHomePath: "~/.codex-t3/old" })).toBeNull();
  expect(open({ ...expected, setupMode: "managed" })).toBeNull();
  expect(open({ ...expected, binaryPath: "codex" })).toBeNull();
  expect(open(expected, { ...provider, auth: { status: "authenticated" } })).toBeNull();
  expect(open(expected)).toMatchObject({
    environmentId: target,
    providerInstanceId: instanceId,
    command: "/opt/work/codex login --device-auth",
    requireManage: true,
  });
  grants.delete(AuthTerminalOperateScope);
  expect(open(expected)).toBeNull();
});

it("binds Muse login to its environment and instance, refusing missing or revoked grants", () => {
  const target = EnvironmentId.make("remote");
  const instanceId = ProviderInstanceId.make("muse_work");
  const driver = ProviderDriverKind.make("muse");
  const provider: ServerProvider = {
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "warning",
    auth: { status: "unknown" },
    checkedAt: "2026-08-23T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
  const config = {
    cwd: "/home/developer",
    keybindings: [],
    environment: { platform: { os: "linux" } },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver, enabled: true, config: { binaryPath: "/opt/work/muse" } },
      },
    },
  } as unknown as ServerConfig;
  const grants = new Set<string>([AuthProvidersManageScope]);
  vi.mocked(readEnvironmentScope).mockImplementation(
    (id, scope) => id === target && grants.has(scope),
  );
  const open = (server = config) =>
    createAgentTerminalSession(target, provider, server, "settings");
  expect(open()).toBeNull();
  grants.add(AuthTerminalOperateScope);
  expect(open()).toMatchObject({
    providerInstanceId: instanceId,
    environmentId: target,
    command: "/opt/work/muse login",
    cwd: config.cwd,
  });
  expect(
    createAgentTerminalSession(EnvironmentId.make("other"), provider, config, "settings"),
  ).toBeNull();
  expect(
    open({
      ...config,
      managedPolicy: {
        organization: "Example",
        lockedSettings: [],
        limits: { providers: { allowedDrivers: [ProviderDriverKind.make("codex")] } },
      },
    }),
  ).toBeNull();
  expect(
    createAgentTerminalSession(target, { ...provider, installed: false }, config, "settings"),
  ).toBeNull();
  grants.delete(AuthProvidersManageScope);
  expect(canRunAgentTerminal(target, true)).toBe(false);
  expect(open()).toBeNull();
});
