import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderInstanceMutation,
} from "@t3tools/contracts";
import * as Equal from "effect/Equal";

import { randomUUID } from "../../lib/utils";

export function readConfigString(config: unknown, key: string): string {
  if (!config || typeof config !== "object") return "";
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" ? value.trim() : "";
}

export function addedProviderConfig(
  driver: string,
  draft: Record<string, unknown>,
  signIn: "default" | "device",
): Record<string, unknown> {
  if (driver === "codex") {
    const hasProfile =
      readConfigString(draft, "shadowHomePath") || readConfigString(draft, "homePath");
    return {
      ...draft,
      setupMode: "existing",
      // Reusing a deleted instance's ID must not reconnect its old login.
      ...(signIn === "device" && !hasProfile
        ? { shadowHomePath: `~/.codex-t3/${randomUUID()}` }
        : {}),
    };
  }
  if (driver === "opencode" && readConfigString(draft, "serverUrl")) {
    const { goApiKey: _localKey, ...remote } = draft;
    return remote;
  }
  return draft;
}

/** An add the server never answered, which may or may not have saved. */
export interface UnansweredAdd {
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  /** The sign-in step that follows the add, if any. */
  readonly signIn: "device" | "agent" | null;
}

/** What tells a saved provider apart from the one that was sent. */
interface SavedAddRules {
  /** Config fields the server keeps secret and shows only as set or not. */
  readonly secretFields: ReadonlyArray<string>;
  /** Fields a managed policy owns, so what it shows there is not what was sent. */
  readonly locks?:
    | {
        readonly configKeys: ReadonlySet<string>;
        readonly environmentNames: ReadonlySet<string>;
        readonly wholeEnvironment: boolean;
      }
    | undefined;
}

type SavedInstance = Omit<ProviderInstanceConfig, "driver"> & { readonly driver: string };

/** The parts of an instance that were sent, as the server shows them once saved. */
function savedForm(instance: SavedInstance, { secretFields, locks }: SavedAddRules) {
  const hidden = (value: unknown) => (typeof value === "string" && value ? "set" : value);
  return {
    driver: instance.driver,
    displayName: instance.displayName,
    accentColor: instance.accentColor,
    config: Object.fromEntries(
      Object.entries((instance.config ?? {}) as Record<string, unknown>)
        // The server moves `config.enabled` onto the instance, which the user can switch any time.
        .filter(([key]) => key !== "enabled" && !locks?.configKeys.has(key))
        .map(([key, value]) => [key, secretFields.includes(key) ? hidden(value) : value]),
    ),
    environment: locks?.wholeEnvironment
      ? []
      : (instance.environment ?? [])
          .filter(({ name }) => !locks?.environmentNames.has(name))
          .map(({ name, value, sensitive, valueRedacted }) => ({
            name: name.trim(),
            sensitive,
            value: !sensitive ? value : valueRedacted ? "set" : hidden(value),
          })),
  };
}

/** The unanswered add that the settings now hold, so a retry carries on from it. */
export function findSavedAdd(
  instances: Readonly<Record<string, SavedInstance>>,
  adds: ReadonlyArray<UnansweredAdd>,
  rules: SavedAddRules,
): UnansweredAdd | null {
  return (
    adds.find(({ instanceId, instance }) => {
      const saved = instances[instanceId];
      return (
        saved !== undefined && Equal.equals(savedForm(saved, rules), savedForm(instance, rules))
      );
    }) ?? null
  );
}

/**
 * What Continue does for a new ChatGPT account. An unanswered create keeps its ID: it carries on
 * if that account is there, and asks for the same one again if it is not.
 */
export function chatGptAccountStep(
  instances: ConfiguredInstances,
  unansweredId: ProviderInstanceId | null,
  instanceId: ProviderInstanceId,
  displayName: string,
):
  | { readonly saved: { readonly instanceId: ProviderInstanceId; readonly displayName: string } }
  | { readonly create: ProviderInstanceMutation } {
  const saved = unansweredId === null ? undefined : instances[unansweredId];
  if (unansweredId !== null && saved) {
    return {
      saved: { instanceId: unansweredId, displayName: saved.displayName ?? displayName },
    };
  }
  return {
    create: {
      operation: "create",
      instanceId: unansweredId ?? instanceId,
      instance: {
        driver: ProviderDriverKind.make("codex"),
        displayName,
        enabled: true,
        config: { enabled: true, setupMode: "managed" },
      },
    },
  };
}

export interface ProviderIdentityDraft {
  /** Null keeps the name made for this choice, so it follows the agent that is picked. */
  readonly label: string | null;
  readonly accentColor: string;
  readonly instanceIdOverride: string | null;
}

const EMPTY_PROVIDER_IDENTITY_DRAFT: ProviderIdentityDraft = {
  label: null,
  accentColor: "",
  instanceIdOverride: null,
};

export function getProviderIdentityDraft(
  drafts: Readonly<Record<string, ProviderIdentityDraft>>,
  choice: string,
): ProviderIdentityDraft {
  return drafts[choice] ?? EMPTY_PROVIDER_IDENTITY_DRAFT;
}

export function updateProviderIdentityDraft(
  drafts: Readonly<Record<string, ProviderIdentityDraft>>,
  choice: string,
  update: Partial<ProviderIdentityDraft>,
): Record<string, ProviderIdentityDraft> {
  return {
    ...drafts,
    [choice]: { ...getProviderIdentityDraft(drafts, choice), ...update },
  };
}

type ConfiguredInstances = Readonly<
  Record<
    string,
    {
      readonly driver: string;
      readonly displayName?: string | undefined;
      readonly config?: unknown;
    }
  >
>;

export function localOpenCodeAccounts(instances: ConfiguredInstances) {
  return Object.entries(instances).filter(
    ([, instance]) =>
      instance.driver === "opencode" && !readConfigString(instance.config, "serverUrl"),
  );
}

export function isConfiguredAcpRegistryAgent(
  instances: ConfiguredInstances,
  agentId: string,
): boolean {
  return Object.values(instances).some((instance) => {
    if (
      instance.driver !== "acpRegistry" ||
      !instance.config ||
      typeof instance.config !== "object"
    ) {
      return false;
    }
    const config = instance.config as Record<string, unknown>;
    return config.source !== "local" && config.agentId === agentId;
  });
}

/** Codex and Claude run under these IDs before anything is configured. */
const DEFAULT_INSTANCE_IDS: Readonly<Record<string, string>> = {
  codex: "codex",
  claudeAgent: "claudeAgent",
};

/**
 * The names this environment's agents of one driver show, by instance ID. An unnamed instance
 * shows the driver's own name, and an unconfigured default one still runs under it.
 */
export function sameDriverLabels(
  instances: ConfiguredInstances,
  driver: string,
  driverLabel: string,
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  for (const [id, instance] of Object.entries(instances)) {
    if (instance.driver !== driver) continue;
    labels.set(id, instance.displayName?.trim() || driverLabel);
  }
  const defaultId = DEFAULT_INSTANCE_IDS[driver];
  if (defaultId !== undefined && !(defaultId in instances)) labels.set(defaultId, driverLabel);
  return labels;
}

/** `base`, or `base 2`, `base 3`… when another agent of the same driver already shows that name. */
export function freeProviderLabel(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((label) => label.trim().toLowerCase()));
  if (!used.has(base.trim().toLowerCase())) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base} ${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/** The instance that already shows this name for the same driver, so the two can't be told apart. */
export function duplicateLabelOwner(labels: ReadonlyMap<string, string>, label: string) {
  const wanted = label.trim().toLowerCase();
  if (!wanted) return null;
  for (const [id, shown] of labels) {
    if (shown.trim().toLowerCase() === wanted) return { id, label: shown };
  }
  return null;
}

export type RegistrySearchOutcome =
  | { readonly kind: "searching" }
  | { readonly kind: "stopped" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "none"; readonly query: string }
  | { readonly kind: "results"; readonly count: number };

/**
 * Where a registry search stands. A stopped search stays stopped even if its answer arrives, and
 * the registry leaves out agents that can't run on the machine, so "none" covers both.
 */
export function resolveRegistrySearchOutcome(search: {
  readonly stopped: boolean;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly resultCount: number | null;
  readonly query: string;
}): RegistrySearchOutcome {
  if (search.stopped) return { kind: "stopped" };
  if (search.isPending && search.resultCount === null) return { kind: "searching" };
  if (search.error !== null) return { kind: "failed", message: search.error };
  if (search.resultCount === null) return { kind: "searching" };
  if (search.resultCount === 0) return { kind: "none", query: search.query.trim() };
  return { kind: "results", count: search.resultCount };
}
