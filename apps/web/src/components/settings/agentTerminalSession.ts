import {
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  CodexSettings,
  type EnvironmentId,
  isManagedDriverAllowed,
  isProviderAvailable,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { vendorCliInstallCommand } from "@t3tools/shared/vendorCliInstall";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { readEnvironmentScope } from "../../state/session";
import { resolveOnboardingProviderLoginCommand } from "../../onboarding/providerReadiness.logic";

export const INSTALLABLE_DRIVERS = ["codex", "claudeAgent"] as const;
type OnboardingAgentDriver = (typeof INSTALLABLE_DRIVERS)[number];
export const isInstallableDriver = (driver: string): driver is OnboardingAgentDriver =>
  (INSTALLABLE_DRIVERS as ReadonlyArray<string>).includes(driver);

export interface AgentTerminalSession {
  readonly environmentId: EnvironmentId;
  readonly driver: ServerProvider["driver"];
  readonly signIn: boolean;
  readonly requireManage: boolean;
  readonly providerInstanceId: ServerProvider["instanceId"];
  readonly cwd: string;
  readonly command: string;
  readonly keybindings: ServerConfig["keybindings"];
}

export function canRunAgentTerminal(environmentId: EnvironmentId, requireManage: boolean) {
  return (
    readEnvironmentScope(environmentId, AuthTerminalOperateScope) &&
    (!requireManage || readEnvironmentScope(environmentId, AuthProvidersManageScope))
  );
}

const decodeCodex = Schema.decodeUnknownOption(CodexSettings);

// The provider snapshot and the saved settings can arrive in either order after creation.
export function createCodexDeviceSession(
  environmentId: EnvironmentId,
  provider: ServerProvider,
  serverConfig: ServerConfig | null,
  expectedConfig: Record<string, unknown>,
): AgentTerminalSession | null {
  const instance = serverConfig?.settings.providerInstances[provider.instanceId];
  if (provider.driver !== "codex" || instance?.driver !== "codex" || instance.enabled === false)
    return null;
  const saved = decodeCodex(instance.config);
  const expected = decodeCodex(expectedConfig);
  if (
    Option.isNone(saved) ||
    Option.isNone(expected) ||
    saved.value.setupMode !== "existing" ||
    !saved.value.enabled ||
    !(saved.value.shadowHomePath || saved.value.homePath) ||
    saved.value.shadowHomePath !== expected.value.shadowHomePath ||
    saved.value.homePath !== expected.value.homePath ||
    saved.value.binaryPath !== expected.value.binaryPath
  )
    return null;
  return createAgentTerminalSession(environmentId, provider, serverConfig, "settings");
}

/** The server config an agent's terminal command depends on. */
export type AgentTerminalServerConfig = Pick<
  ServerConfig,
  "cwd" | "environment" | "keybindings" | "managedPolicy" | "settings"
>;

export function createAgentTerminalSession(
  environmentId: EnvironmentId,
  provider: ServerProvider,
  serverConfig: AgentTerminalServerConfig | null,
  source: "welcome" | "settings",
): AgentTerminalSession | null {
  const { driver } = provider;
  const requireManage = source === "settings";
  const instance = serverConfig?.settings.providerInstances[provider.instanceId];
  if (
    !serverConfig ||
    !provider.enabled ||
    provider.status === "disabled" ||
    (instance && instance.driver !== driver) ||
    (requireManage &&
      (provider.auth.status === "authenticated" ||
        provider.setup?.canAuthenticate ||
        provider.auth.action)) ||
    !isProviderAvailable(provider) ||
    !isManagedDriverAllowed(serverConfig.managedPolicy, driver) ||
    !canRunAgentTerminal(environmentId, requireManage) ||
    (requireManage ? driver !== "codex" && driver !== "muse" : !isInstallableDriver(driver))
  )
    return null;
  const platform = serverConfig.environment.platform.os;
  const command = provider.installed
    ? resolveOnboardingProviderLoginCommand(provider, serverConfig.settings, platform)
    : isInstallableDriver(driver) && !requireManage
      ? vendorCliInstallCommand(driver, platform)
      : "";
  if (!command) return null;
  return {
    environmentId,
    driver,
    signIn: provider.installed,
    requireManage,
    providerInstanceId: provider.instanceId,
    cwd: serverConfig.cwd,
    command,
    keybindings: serverConfig.keybindings,
  };
}
