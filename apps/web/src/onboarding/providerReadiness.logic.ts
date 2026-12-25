import {
  ClaudeSettings,
  CodexSettings,
  type ExecutionEnvironmentPlatformOs,
  isProviderAvailable,
  makeBinaryPathSetting,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);
const decodeMuseSettings = Schema.decodeUnknownOption(
  Schema.Struct({ binaryPath: makeBinaryPathSetting("muse") }),
);
const SAFE_SHELL_BINARY_PATTERN = /^[A-Za-z0-9_./:\\-]+$/;

function quoteProviderBinary(
  binaryPath: string,
  fallback: string,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  if (
    SAFE_SHELL_BINARY_PATTERN.test(binaryPath) &&
    (platform === "windows" || !binaryPath.includes("\\"))
  ) {
    return binaryPath;
  }
  if (platform === "windows") return `& '${binaryPath.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
  if (platform === "darwin" || platform === "linux") {
    if (binaryPath.startsWith("~/") || binaryPath.startsWith("~\\")) {
      return `~/'${binaryPath.slice(2).replaceAll("'", `'"'"'`)}'`;
    }
    return `'${binaryPath.replaceAll("'", `'"'"'`)}'`;
  }
  return fallback;
}

export function getOnboardingProviderState(provider: ServerProvider | undefined) {
  if (provider === undefined) return "checking";
  if (!provider.enabled || provider.status === "disabled") return "disabled";
  if (!provider.installed && provider.status === "warning" && provider.auth.status === "unknown")
    return "checking";
  if (!provider.installed) return "install";
  if (provider.auth.status === "unauthenticated") return "signIn";
  if (provider.status === "ready") return "ready";
  return "attention";
}

export type OnboardingProviderState = ReturnType<typeof getOnboardingProviderState>;

/**
 * What an agent row on Welcome says. A failed read of an installed agent, an agent this server
 * cannot run and an outdated CLI stay apart from one that is simply not installed.
 */
export function welcomeAgentStatus(
  provider: ServerProvider,
  state: OnboardingProviderState,
  /** What Set up is doing for it, which the agent's own status only shows once it is over. */
  setupWork: "installing" | "checking" | null = null,
):
  | "ready"
  | "checking"
  | "signIn"
  | "attention"
  | "outdated"
  | "failed"
  | "missing"
  | "installing"
  | "disabled"
  | "unsupported" {
  if (setupWork !== null && !provider.installed && state !== "attention") return setupWork;
  if (state === "install") return "missing";
  if (state !== "attention") return state;
  if (!isProviderAvailable(provider)) return "unsupported";
  if (provider.installed && provider.compatibilityAdvisory?.status === "broken") return "outdated";
  return provider.installed && provider.status === "error" ? "failed" : "attention";
}
export type WelcomeAgentStatus = ReturnType<typeof welcomeAgentStatus>;

/** Green only for confirmed readiness, amber for a step the user takes, red for a failed read. */
export const WELCOME_AGENT_TONE = {
  ready: "ok",
  checking: "busy",
  signIn: "wait",
  attention: "wait",
  outdated: "wait",
  failed: "bad",
  missing: "wait",
  installing: "busy",
  disabled: "quiet",
  unsupported: "quiet",
} as const satisfies Record<WelcomeAgentStatus, "ok" | "busy" | "wait" | "bad" | "quiet">;

function providerLoginCommand(
  binaryPath: string,
  cli: "claude" | "codex" | "muse",
  platform: ExecutionEnvironmentPlatformOs,
): string {
  // The browser may be on a different machine from the terminal's localhost callback.
  const args = cli === "codex" ? "login --device-auth" : cli === "claude" ? "auth login" : "login";
  // A PTY interprets control characters as keystrokes even inside shell quotes.
  if (/\p{Cc}/u.test(binaryPath)) return "";
  // npm also installs a .ps1 shim. Resolve the application on the target machine, keeping PATH order.
  if (platform === "windows" && binaryPath.toLowerCase() === cli) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- executable shell command
    return `powershell.exe -NoProfile -Command "& (Get-Command ${cli} -CommandType Application -TotalCount 1) ${args}"`;
  }
  return `${quoteProviderBinary(binaryPath, cli, platform)} ${args}`;
}

/** The terminal sign-in command for Claude Code, Codex and Muse; other agents have none. */
export function resolveOnboardingProviderLoginCommand(
  provider: ServerProvider,
  settings: ServerSettings,
  platform: ExecutionEnvironmentPlatformOs,
): string | null {
  const instance = settings.providerInstances[provider.instanceId];

  if (provider.driver === "claudeAgent") {
    const config = decodeClaudeSettings(instance?.config ?? {});
    const binaryPath = Option.isSome(config) ? config.value.binaryPath : "claude";
    return providerLoginCommand(binaryPath, "claude", platform);
  }

  if (provider.driver === "codex") {
    const config = decodeCodexSettings(instance?.config ?? {});
    const binaryPath = Option.isSome(config) ? config.value.binaryPath : "codex";
    return providerLoginCommand(binaryPath, "codex", platform);
  }

  if (provider.driver === "muse") {
    const config = decodeMuseSettings(instance?.config ?? {});
    return Option.isSome(config)
      ? providerLoginCommand(config.value.binaryPath, "muse", platform)
      : "";
  }

  return null;
}
