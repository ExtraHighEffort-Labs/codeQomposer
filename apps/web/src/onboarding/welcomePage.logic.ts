import {
  isProviderAvailable,
  managedCapabilityDenial,
  type ManagedPolicySummary,
  type ProviderInstanceConfig,
  ProviderDriverKind,
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";

import { getOnboardingProviderState } from "./providerReadiness.logic";

type ComputerSettings = Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;

// Ready agents first, then ones that need a sign-in or a look. Never ranked by vendor.
const FOUND_ORDER = { ready: 0, signIn: 1, attention: 2 } as const;
type FoundState = keyof typeof FOUND_ORDER;

const isFoundState = (state: string): state is FoundState => state in FOUND_ORDER;

const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");
// Dev servers register this free agent (see ProviderInstanceRegistryHydration.ts). It is always
// ready, so it would tell a new machine it is set up; it waits under More agents instead.
const DEV_REPLAY_INSTANCE_ID = ProviderInstanceId.make("devReplay");

/**
 * An agent's state for new threads on this computer. The server also lists agents that only some
 * projects turn on, lists an agent it could not load as off, which Turn on cannot fix, and can pass
 * a CLI whose version it knows is broken.
 */
export function welcomeAgentState(
  provider: ServerProvider,
  settings: ComputerSettings | null | undefined,
) {
  if (!isProviderAvailable(provider)) return "attention";
  if (settings && !resolveProjectProviderInstanceEnabled(settings, null, provider.instanceId)) {
    return "disabled";
  }
  const state = getOnboardingProviderState(provider);
  if (
    state === "ready" &&
    (provider.driver === "codex" || provider.driver === "claudeAgent") &&
    provider.auth.status === "unknown"
  )
    return "attention";
  if (state === "ready" && provider.compatibilityAdvisory?.status === "broken") return "attention";
  // An ACP agent that is not prepared reports the same fields as one still being checked.
  return state === "checking" && provider.driver === ACP_REGISTRY_DRIVER ? "attention" : state;
}

/** These head the Welcome page in this order, whatever their state. */
const FIRST_CLASS_AGENT_DRIVERS = [
  "claudeAgent",
  "codex",
  "deepseekHarness",
  "zcode",
  "antigravity",
] as const;
export type FirstClassAgentDriver = (typeof FIRST_CLASS_AGENT_DRIVERS)[number];
export const isFirstClassAgentDriver = (driver: string): driver is FirstClassAgentDriver =>
  (FIRST_CLASS_AGENT_DRIVERS as ReadonlyArray<string>).includes(driver);

const firstClassAgents = (allowed: ReadonlyArray<ServerProvider>) =>
  FIRST_CLASS_AGENT_DRIVERS.flatMap((driver) => {
    const pick =
      allowed.find((provider) => provider.instanceId === driver && provider.driver === driver) ??
      allowed.find((provider) => provider.driver === driver);
    return pick === undefined ? [] : [pick];
  });

/**
 * Whether the Welcome page guides this instance's setup. It guides only the first-class rows, so
 * a second account of the same agent, such as `codex-work`, is set up in Settings instead.
 */
export const welcomeGuidesInstance = (
  allowed: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId,
) => firstClassAgents(allowed).some((provider) => provider.instanceId === instanceId);

/**
 * Splits allowed providers into first-class agents (each driver's default instance, else its
 * first), other agents already on the computer, and agents to add. Other groups sort by state,
 * then name. Agents still being checked go with the ones to add, so a slow check drops none.
 * `readyCount` leaves out the dev-only replay agent, which goes with the ones to add.
 */
export function groupWelcomeAgents(
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  settings: ComputerSettings | null | undefined,
  nameOf: (provider: ServerProvider) => string,
  isAllowed: (provider: ServerProvider) => boolean,
) {
  const found: Array<{ readonly provider: ServerProvider; readonly state: FoundState }> = [];
  const available: ServerProvider[] = [];
  const allowed = (providers ?? []).filter(isAllowed);
  const firstClass = firstClassAgents(allowed);
  let checking = providers == null;
  let readyCount = 0;
  for (const provider of allowed) {
    const state = welcomeAgentState(provider, settings);
    const devReplay = provider.instanceId === DEV_REPLAY_INSTANCE_ID;
    if (state === "ready" && !devReplay) readyCount += 1;
    if (state === "checking") checking = true;
    if (firstClass.includes(provider)) continue;
    if (isFoundState(state) && !devReplay) found.push({ provider, state });
    else available.push(provider);
  }
  const byName = (a: ServerProvider, b: ServerProvider) => nameOf(a).localeCompare(nameOf(b));
  found.sort(
    (a, b) => FOUND_ORDER[a.state] - FOUND_ORDER[b.state] || byName(a.provider, b.provider),
  );
  available.sort(byName);
  return {
    checking,
    readyCount,
    firstClass,
    found: found.map((entry) => entry.provider),
    available,
  };
}

/** Older settings can also keep `enabled: false` inside `config`, which still turns the agent off. */
export function turnedOnInstance(instance: ProviderInstanceConfig): ProviderInstanceConfig {
  const { config } = instance;
  const configOff =
    typeof config === "object" &&
    config !== null &&
    "enabled" in config &&
    config.enabled === false;
  return {
    ...instance,
    enabled: true,
    ...(configOff ? { config: { ...config, enabled: true } } : {}),
  };
}

/** A CLI the server knows is too old or otherwise broken for codeQomposer; Settings updates it. */
export function isBrokenVersion(provider: ServerProvider) {
  return provider.installed && provider.compatibilityAdvisory?.status === "broken";
}

/**
 * Whether Codex's row opens its setup card, which offers ChatGPT sign-in or the CLI. A signed-in
 * or broken Codex gets its plain row action instead, since the card has nothing left for it.
 */
export function codexNeedsSetup(
  provider: ServerProvider,
  settings: ComputerSettings | null | undefined,
) {
  if (
    provider.driver !== "codex" ||
    provider.auth.status === "authenticated" ||
    isBrokenVersion(provider)
  ) {
    return false;
  }
  const state = welcomeAgentState(provider, settings);
  return (
    state === "install" ||
    state === "signIn" ||
    (state === "attention" && isProviderAvailable(provider))
  );
}

// Welcome needs the access snapshot to display and revoke the one-time link it creates.
export function welcomeOffersPairing(input: {
  readonly isPrimary: boolean;
  readonly canReadAccess: boolean;
  readonly canWriteAccess: boolean;
  readonly policy: ManagedPolicySummary | undefined;
}) {
  return (
    input.isPrimary &&
    input.canReadAccess &&
    input.canWriteAccess &&
    managedCapabilityDenial(input.policy, "remoteClients") === undefined
  );
}

/**
 * The Codex instance the setup card shows, or null when the card is closed. A rebuild briefly
 * drops an instance from the list, so the card keeps its last status meanwhile instead of
 * unmounting and losing a sign-in in progress.
 */
export function codexCardProvider(input: {
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly instanceId: ProviderInstanceId | null;
  readonly last: ServerProvider | null;
  readonly settings: ComputerSettings | null | undefined;
}) {
  if (input.instanceId === null) return null;
  const provider =
    input.providers?.find((candidate) => candidate.instanceId === input.instanceId) ??
    (input.last?.instanceId === input.instanceId ? input.last : undefined);
  if (provider === undefined) return null;
  const open =
    codexNeedsSetup(provider, input.settings) ||
    welcomeAgentState(provider, input.settings) === "checking";
  return open ? provider : null;
}

/**
 * Welcome's one forward action. Open needs a ready agent; without one, continuing without an
 * agent leads and the missing step is named beside it, so there is never a dead primary button.
 * A typed folder takes over from history picks, as it does on Start.
 */
export function welcomeFinish(input: {
  readonly agentReady: boolean;
  readonly folder: string;
  readonly folderProblem: "permission" | "relative" | null;
  // Projects Start would import, and how many of them are not projects yet.
  readonly selectedCount: number;
  readonly newCount: number;
  readonly importing: boolean;
}) {
  const hasFolder = input.folder.trim().length > 0;
  const lands = hasFolder ? "folder" : input.selectedCount > 0 ? "import" : "scratch";
  const via = input.agentReady ? "open" : "skip";
  const label =
    via === "skip"
      ? hasFolder
        ? "openWithoutAgent"
        : "startWithoutAgent"
      : lands === "folder"
        ? "open"
        : input.newCount > 0
          ? "importNew"
          : lands === "import"
            ? "importThreads"
            : "start";
  const blocked = hasFolder && input.folderProblem === "permission" ? "permission" : null;
  return {
    via,
    label,
    lands,
    busy: lands === "folder" ? "opening" : lands === "import" ? "importing" : "starting",
    enabled: !input.importing && blocked === null,
    blocked,
    missing: via === "skip" ? "agent" : null,
  } as const;
}

export type WelcomeArtMood = "ready" | "hold" | "quiet";

/** The scene Welcome shows and the one cue it may play. */
export interface WelcomeArtState {
  readonly mood: WelcomeArtMood;
  readonly workspace: string | null;
  // The workspace the cabin last arrived with, so choosing it again never glides again.
  readonly glided: string | null;
  readonly cue: "" | "glide" | "warm" | "glide warm";
  readonly cues: number;
}

/** A mount always starts still: returning, Back, Reload and a remount show the final picture. */
export function startWelcomeArt(
  mood: WelcomeArtMood | null,
  workspace: string | null,
): WelcomeArtState {
  return { mood: mood ?? "quiet", workspace, glided: workspace, cue: "", cues: 0 };
}

/**
 * One cue per real change: warm lights on becoming ready, a glide for a newly confirmed workspace.
 * A null mood (a check in progress) keeps the last settled one, so a poll or retry never dims the
 * lights. On a problem the cabin holds still and glides once the hold clears.
 */
export function advanceWelcomeArt(
  seen: WelcomeArtState,
  mood: WelcomeArtMood | null,
  workspace: string | null,
): WelcomeArtState {
  const next = mood ?? seen.mood;
  if (next === seen.mood && workspace === seen.workspace) return seen;
  const glide = workspace !== null && workspace !== seen.glided && next !== "hold";
  const warm = next === "ready" && seen.mood !== "ready";
  const cue = glide && warm ? "glide warm" : glide ? "glide" : warm ? "warm" : "";
  return {
    mood: next,
    workspace,
    glided: glide ? workspace : seen.glided,
    cue,
    cues: seen.cues + (cue ? 1 : 0),
  };
}
