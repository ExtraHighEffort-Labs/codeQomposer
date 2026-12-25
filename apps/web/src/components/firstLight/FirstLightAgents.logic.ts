import {
  containsSignInAddress,
  providerAccountLabel,
} from "@t3tools/client-runtime/state/provider-instance-display";
import {
  ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";

import {
  welcomeAgentStatus,
  type WelcomeAgentStatus,
} from "../../onboarding/providerReadiness.logic";
import {
  codexNeedsSetup,
  isBrokenVersion,
  welcomeAgentState,
} from "../../onboarding/welcomePage.logic";
import { readCodexSetupMode } from "../settings/CodexSetupSection.logic";

export type FirstLightAgentStatus = WelcomeAgentStatus;

export type FirstLightAgentActionKind =
  | "continue"
  | "signIn"
  | "install"
  | "setup"
  | "turnOn"
  | "more"
  | "recheck"
  | "none";

export type FirstLightAgentBlockedReason =
  | "terminalPermission"
  | "managePermission"
  | "permissions"
  | "policy"
  | "checking"
  | "serverUnavailable"
  | null;

export interface FirstLightAgentItem {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly name: string;
  readonly shortName?: string | undefined;
  readonly account?: string | null | undefined;
  readonly status: FirstLightAgentStatus;
  readonly statusLabel?: string | undefined;
  readonly detail?: string | null | undefined;
  readonly steps?: ReadonlyArray<string> | undefined;
  readonly action?: FirstLightAgentActionKind | undefined;
  readonly actionLabel?: string | undefined;
  readonly actionHint?: string | null | undefined;
  readonly actionDisabled?: boolean | undefined;
  readonly secondaryActionLabel?: string | undefined;
  readonly secondaryActionDisabled?: boolean | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly iconUrl?: string | undefined;
}

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const isCliInstallable = (driver: ProviderDriverKind) =>
  driver === CLAUDE_DRIVER || driver === CODEX_DRIVER;

const ACTIONABLE_ALT_STATUSES = new Set<FirstLightAgentStatus>([
  "signIn",
  "missing",
  "attention",
  "outdated",
  "failed",
]);

function placeOf(order: ReadonlyArray<ProviderInstanceId>) {
  return (left: ServerProvider, right: ServerProvider) =>
    order.indexOf(left.instanceId) - order.indexOf(right.instanceId);
}

/** Keeps discovered rows and primary CLIs visible without reordering rows mid-check. */
export function resolveFirstLightListedProviders(input: {
  readonly found: ReadonlyArray<ServerProvider>;
  readonly available: ReadonlyArray<ServerProvider>;
  readonly order: ReadonlyArray<ProviderInstanceId>;
}): {
  readonly listed: ReadonlyArray<ServerProvider>;
  readonly nextOrder: ReadonlyArray<ProviderInstanceId>;
} {
  const seen = new Set<ProviderInstanceId>(input.found.map((provider) => provider.instanceId));
  const primary = [
    ...input.found,
    ...input.available.filter(
      (provider) => !seen.has(provider.instanceId) && isCliInstallable(provider.driver),
    ),
  ];
  const candidates = primary.length > 0 ? primary : input.available;
  const unseen = candidates
    .map((provider) => provider.instanceId)
    .filter((instanceId) => !input.order.includes(instanceId));
  const nextOrder = unseen.length > 0 ? [...input.order, ...unseen] : input.order;
  return {
    listed: [...candidates].sort(placeOf(nextOrder)),
    nextOrder,
  };
}

export function resolveFirstLightSelectedId(
  items: ReadonlyArray<Pick<FirstLightAgentItem, "instanceId">>,
  requestedId: ProviderInstanceId | null,
): ProviderInstanceId | null {
  if (requestedId !== null && items.some((item) => item.instanceId === requestedId)) {
    return requestedId;
  }
  return items[0]?.instanceId ?? null;
}

/** Honors explicit null (hide) and explicit id (if not selected), else prefers another ready agent. */
export function resolveFirstLightAlternative<
  T extends Pick<FirstLightAgentItem, "instanceId" | "status">,
>(
  items: ReadonlyArray<T>,
  selectedId: ProviderInstanceId | null,
  alternativeId: ProviderInstanceId | null | undefined,
): T | null {
  if (alternativeId === null || selectedId === null) return null;
  if (alternativeId !== undefined) {
    if (alternativeId === selectedId) return null;
    return items.find((item) => item.instanceId === alternativeId) ?? null;
  }
  const others = items.filter((item) => item.instanceId !== selectedId);
  return (
    others.find((item) => item.status === "ready") ??
    others.find((item) => ACTIONABLE_ALT_STATUSES.has(item.status)) ??
    others.find((item) => item.status === "disabled") ??
    null
  );
}

/** Builds row names and account nicknames without ever exposing sign-in email addresses. */
export function resolveFirstLightAgentDisplay(
  provider: ServerProvider,
  resolvedDisplayName: string,
  accounts: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly driverKind: ProviderDriverKind;
    readonly displayName: string;
    readonly snapshot: Pick<ServerProvider, "auth">;
  }>,
  authPlanFallback?: string,
): {
  readonly name: string;
  readonly shortName: string;
  readonly account: string | null;
} {
  const parsed = providerAccountLabel(
    {
      instanceId: provider.instanceId,
      driverKind: provider.driver,
      displayName: resolvedDisplayName,
      snapshot: provider,
    },
    accounts,
  );
  const name = provider.driver === CLAUDE_DRIVER ? "Claude Code" : parsed.provider;
  const shortName = provider.driver === CLAUDE_DRIVER ? "Claude" : parsed.provider;
  const candidate = parsed.nickname ?? authPlanFallback ?? parsed.plan ?? null;
  const account = candidate && !containsSignInAddress(candidate) ? candidate : null;
  return { name, shortName, account };
}

export function resolveFirstLightAgentAction(input: {
  readonly provider: ServerProvider;
  readonly settings: ServerSettings | null | undefined;
  readonly managedAllowed: boolean;
  readonly canOperateTerminal: boolean;
  readonly canManageProviders: boolean;
  readonly serverConfigLoaded: boolean;
  readonly cliTerminalActive: boolean;
  readonly cliTerminalWaiting: boolean;
  readonly terminalOpenForThis: boolean;
  readonly checkingThis: boolean;
}): {
  readonly status: FirstLightAgentStatus;
  readonly action: FirstLightAgentActionKind;
  readonly actionDisabled: boolean;
  readonly blockedReason: FirstLightAgentBlockedReason;
} {
  if (!input.managedAllowed) {
    const state = welcomeAgentState(input.provider, input.settings);
    return {
      status: welcomeAgentStatus(input.provider, state),
      action: "none",
      actionDisabled: true,
      blockedReason: "policy",
    };
  }

  const state = welcomeAgentState(input.provider, input.settings);
  if (input.checkingThis || state === "checking" || input.cliTerminalWaiting) {
    return {
      status: "checking",
      action: "none",
      actionDisabled: true,
      blockedReason: "checking",
    };
  }

  const status = welcomeAgentStatus(input.provider, state);
  if (state === "ready") {
    return { status, action: "continue", actionDisabled: false, blockedReason: null };
  }

  if (state === "disabled") {
    const blockedReason = !input.canManageProviders
      ? "managePermission"
      : !input.serverConfigLoaded
        ? "serverUnavailable"
        : null;
    return {
      status,
      action: "turnOn",
      actionDisabled: blockedReason !== null,
      blockedReason,
    };
  }

  if (isBrokenVersion(input.provider)) {
    return { status, action: "more", actionDisabled: false, blockedReason: null };
  }

  if (input.cliTerminalActive) {
    if (input.provider.installed && state !== "signIn") {
      return { status, action: "more", actionDisabled: false, blockedReason: null };
    }
    const blockedReason = !input.canOperateTerminal
      ? "terminalPermission"
      : !input.serverConfigLoaded
        ? "serverUnavailable"
        : null;
    return {
      status,
      action: input.provider.installed ? "signIn" : "install",
      actionDisabled: input.terminalOpenForThis || blockedReason !== null,
      blockedReason,
    };
  }

  if (input.serverConfigLoaded && codexNeedsSetup(input.provider, input.settings)) {
    const instance = input.settings?.providerInstances[input.provider.instanceId];
    const mode = readCodexSetupMode(instance?.config);
    if (
      mode === "existing" &&
      !input.canManageProviders &&
      input.canOperateTerminal &&
      (state === "install" || state === "signIn")
    ) {
      return {
        status,
        action: input.provider.installed ? "signIn" : "install",
        actionDisabled: input.terminalOpenForThis,
        blockedReason: "managePermission",
      };
    }
    const blockedReason =
      !input.canManageProviders && !input.canOperateTerminal
        ? "permissions"
        : !input.canManageProviders
          ? "managePermission"
          : !input.canOperateTerminal
            ? "terminalPermission"
            : null;
    return {
      status,
      action: "setup",
      actionDisabled: !input.canManageProviders && !input.canOperateTerminal,
      blockedReason,
    };
  }

  if (isCliInstallable(input.provider.driver) && (state === "install" || state === "signIn")) {
    const blockedReason = !input.canOperateTerminal
      ? "terminalPermission"
      : !input.serverConfigLoaded
        ? "serverUnavailable"
        : null;
    return {
      status,
      action: state === "signIn" ? "signIn" : "install",
      actionDisabled: input.terminalOpenForThis || blockedReason !== null,
      blockedReason,
    };
  }

  if (status === "failed") {
    return { status, action: "recheck", actionDisabled: false, blockedReason: null };
  }

  return { status, action: "more", actionDisabled: false, blockedReason: null };
}

export function defaultFirstLightAction(
  status: FirstLightAgentStatus,
  driver: ProviderDriverKind,
): FirstLightAgentActionKind {
  switch (status) {
    case "ready":
      return "continue";
    case "checking":
    case "installing":
      return "none";
    case "signIn":
      return isCliInstallable(driver) ? "signIn" : "more";
    case "missing":
      return isCliInstallable(driver) ? "install" : "more";
    case "disabled":
      return "turnOn";
    case "failed":
      return "recheck";
    case "outdated":
    case "attention":
    case "unsupported":
      return "more";
  }
}

export function resolveFirstLightKeyboardNextId(
  items: ReadonlyArray<Pick<FirstLightAgentItem, "instanceId">>,
  currentId: ProviderInstanceId,
  key: string,
): ProviderInstanceId | null {
  if (items.length === 0) return null;
  const index = items.findIndex((item) => item.instanceId === currentId);
  if (key === "Home") return items[0]!.instanceId;
  if (key === "End") return items[items.length - 1]!.instanceId;
  if (key === "ArrowDown" || key === "ArrowRight") {
    const nextIndex = index < 0 ? 0 : (index + 1) % items.length;
    return items[nextIndex]!.instanceId;
  }
  if (key === "ArrowUp" || key === "ArrowLeft") {
    const prevIndex = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    return items[prevIndex]!.instanceId;
  }
  return null;
}
