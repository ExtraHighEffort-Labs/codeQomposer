import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  AuthProvidersManageScope,
  defaultInstanceIdForDriver,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  isUnconfiguredDefaultInstanceEnabled,
  type EnvironmentId,
  type ProjectId,
  type ProjectSettingsOverrides,
  type ProviderInstanceId,
  sessionGrantsScope,
  type ServerProvider,
  type ServerSettings,
  type SessionGrantInput,
} from "@t3tools/contracts";
import type { ProjectEntriesPatch } from "@t3tools/shared/projectSettings";

import { getProviderStatusKey } from "./providerStatus";

export interface ProviderEnvironmentOptionLike {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly pinned?: boolean;
}

export function isProviderSettingsEnvironmentAvailable(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
}): boolean {
  return input.connectionPhase === "connected" && input.hasServerConfig;
}

export function compareProviderEnvironmentBaseOrder(
  left: ProviderEnvironmentOptionLike,
  right: ProviderEnvironmentOptionLike,
  primaryEnvironmentId: EnvironmentId | null,
): number {
  const leftIsPrimary = left.environmentId === primaryEnvironmentId;
  const rightIsPrimary = right.environmentId === primaryEnvironmentId;
  if (leftIsPrimary !== rightIsPrimary) {
    return leftIsPrimary ? -1 : 1;
  }
  return (
    left.label.localeCompare(right.label) ||
    String(left.environmentId).localeCompare(String(right.environmentId))
  );
}

export function buildProviderEnvironmentOptions<T extends ProviderEnvironmentOptionLike>(
  environments: ReadonlyArray<T>,
  primaryEnvironmentId: EnvironmentId | null,
  environmentIds?: readonly EnvironmentId[],
): ReadonlyArray<T> {
  const allowed = environmentIds ? new Set(environmentIds) : null;
  return environments
    .filter((environment) => !allowed || allowed.has(environment.environmentId))
    .toSorted((left, right) => {
      const leftPinned = left.pinned === true;
      const rightPinned = right.pinned === true;
      if (leftPinned !== rightPinned) {
        return leftPinned ? -1 : 1;
      }
      return compareProviderEnvironmentBaseOrder(left, right, primaryEnvironmentId);
    });
}

export function resolveSelectedProviderEnvironmentId(
  environments: ReadonlyArray<ProviderEnvironmentOptionLike>,
  selectedEnvironmentId: EnvironmentId | null,
  primaryEnvironmentId: EnvironmentId | null,
): EnvironmentId | null {
  if (
    selectedEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === selectedEnvironmentId)
  ) {
    return selectedEnvironmentId;
  }
  if (
    primaryEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === primaryEnvironmentId)
  ) {
    return primaryEnvironmentId;
  }
  return (
    environments.toSorted((left, right) =>
      compareProviderEnvironmentBaseOrder(left, right, primaryEnvironmentId),
    )[0]?.environmentId ?? null
  );
}

export type ProviderEnvironmentAccess =
  | { readonly kind: "editable" }
  | { readonly kind: "loading"; readonly reason: "config" | "permissions" }
  | { readonly kind: "read-only" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "error" };

export type ProviderOperateAccess = "granted" | "denied" | "pending";

export function resolveRemoteOperateAccess(input: {
  readonly session: SessionGrantInput | null;
  readonly isPending: boolean;
  readonly hasError: boolean;
}): ProviderOperateAccess {
  if (input.hasError) return "denied";
  if (input.session === null) return input.isPending ? "pending" : "denied";
  return sessionGrantsScope(input.session, AuthProvidersManageScope) ? "granted" : "denied";
}

export interface InstanceRow {
  readonly instanceId: ProviderInstanceId;
  /** Undefined for a default slot the user never configured. */
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly driver: ProviderDriverKind;
  readonly isBuiltIn: boolean;
}

/** Older servers save an instance without the fields their schema lacks (e.g. `usageAccess`). */
export function providerInstanceFieldsDropped(
  sent: ProviderInstanceConfig,
  saved: ProviderInstanceConfig | undefined,
): boolean {
  if (saved === undefined) return false;
  return Object.entries(sent).some(
    ([key, value]) =>
      key !== "config" &&
      value !== undefined &&
      saved[key as keyof ProviderInstanceConfig] === undefined,
  );
}

export function providerInstanceRows(
  visibleProviderSettings: ReadonlyArray<{
    readonly provider: ProviderDriverKind;
    readonly hasDefaultInstance: boolean;
  }>,
  providerInstances: ServerSettings["providerInstances"],
  targetInstanceId?: ProviderInstanceId,
): InstanceRow[] {
  const instancesByDriver = new Map<
    ProviderDriverKind,
    Array<[ProviderInstanceId, ProviderInstanceConfig]>
  >();
  for (const [rawId, instance] of Object.entries(providerInstances)) {
    const driver = instance.driver;
    const list = instancesByDriver.get(driver) ?? [];
    list.push([rawId as ProviderInstanceId, instance]);
    instancesByDriver.set(driver, list);
  }

  const rows: InstanceRow[] = [];
  for (const providerSettings of visibleProviderSettings) {
    const driver = providerSettings.provider;
    const defaultInstanceId = defaultInstanceIdForDriver(driver);
    const explicitInstance = providerInstances[defaultInstanceId];
    // Add provider can give an optional driver's id to its first account or to another driver.
    const isBuiltIn =
      providerSettings.hasDefaultInstance &&
      isUnconfiguredDefaultInstanceEnabled(defaultInstanceId);
    if (
      explicitInstance?.driver === driver ||
      (explicitInstance === undefined &&
        providerSettings.hasDefaultInstance &&
        (isBuiltIn || defaultInstanceId === targetInstanceId))
    ) {
      rows.push({
        instanceId: defaultInstanceId,
        explicitInstance,
        driver,
        isBuiltIn,
      });
    }
    for (const [id, instance] of instancesByDriver.get(driver) ?? []) {
      if (id === defaultInstanceId) continue;
      rows.push({ instanceId: id, explicitInstance: instance, driver, isBuiltIn: false });
    }
    instancesByDriver.delete(driver);
  }
  for (const [driver, list] of instancesByDriver) {
    for (const [id, instance] of list) {
      rows.push({ instanceId: id, explicitInstance: instance, driver, isBuiltIn: false });
    }
  }

  return rows;
}

export interface ProviderListSnapshot {
  /** What the list was read for, such as the project it is scoped to. */
  readonly scope: string;
  readonly known: ReadonlySet<ProviderInstanceId>;
  readonly on: ReadonlySet<ProviderInstanceId>;
}

export function snapshotProviderList(
  scope: string,
  rows: ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly on: boolean }>,
): ProviderListSnapshot {
  return {
    scope,
    known: new Set(rows.map((row) => row.instanceId)),
    on: new Set(rows.filter((row) => row.on).map((row) => row.instanceId)),
  };
}

/**
 * The providers in use first and the rest after them, as they were when the list was read, so
 * switching one on or off does not move its row. One added since then joins the first part.
 */
export function splitProviderList<T extends { readonly instanceId: ProviderInstanceId }>(
  rows: ReadonlyArray<T>,
  list: ProviderListSnapshot,
): { readonly main: ReadonlyArray<T>; readonly more: ReadonlyArray<T> } {
  const isMain = (row: T) => list.on.has(row.instanceId) || !list.known.has(row.instanceId);
  const main = rows.filter(isMain);
  return main.length === 0
    ? { main: rows, more: [] }
    : { main, more: rows.filter((row) => !isMain(row)) };
}

/**
 * Send providerInstances even when empty; omission preserves the stored map for older clients. The
 * instance the person acted on differs from its base, so every checkout takes the choice, also one
 * whose stored choice this client's copy does not show yet.
 */
export function buildProviderInstanceOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: readonly ProjectId[],
  instanceId: ProviderInstanceId,
  value: boolean | undefined,
): ProjectEntriesPatch {
  const entries: Record<ProjectId, ProjectSettingsOverrides | null> = {};
  const bases: Record<ProjectId, ProjectSettingsOverrides> = {};
  for (const projectId of projectIds) {
    const current = settings.projectSettingsOverrides[projectId];
    const instances = { ...current?.providerInstances };
    const instance = { ...instances[instanceId] };
    if (value === undefined) delete instance.enabled;
    else instance.enabled = value;
    if (Object.keys(instance).length > 0) instances[instanceId] = instance;
    else delete instances[instanceId];

    const { providerInstances: _omit, ...rest } = current ?? {};
    const nextEntry: ProjectSettingsOverrides = { ...rest, providerInstances: instances };
    entries[projectId] =
      Object.keys(rest).length === 0 && Object.keys(instances).length === 0 ? null : nextEntry;

    const seen = { ...current?.providerInstances };
    if (value === undefined) seen[instanceId] ??= {};
    else delete seen[instanceId];
    bases[projectId] = { ...rest, providerInstances: seen };
  }
  return { projectSettingsOverrides: entries, projectSettingsBase: bases };
}

export function classifyProviderEnvironmentAccess(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
  readonly operateAccess: ProviderOperateAccess;
}): ProviderEnvironmentAccess {
  if (input.connectionPhase === "error") {
    return { kind: "error" };
  }
  if (input.connectionPhase !== "connected") {
    return { kind: "unavailable" };
  }
  if (!input.hasServerConfig) {
    return { kind: "loading", reason: "config" };
  }
  if (input.operateAccess === "pending") {
    return { kind: "loading", reason: "permissions" };
  }
  if (input.operateAccess === "denied") {
    return { kind: "read-only" };
  }
  return { kind: "editable" };
}

export type ProviderListFilter = "all" | "ready" | "attention";

/** Which status filter a provider card answers to; a provider that is off answers only to All. */
export function providerListStanding(input: {
  readonly enabled: boolean;
  readonly provider: ServerProvider | undefined;
}): Exclude<ProviderListFilter, "all"> | null {
  const { enabled, provider } = input;
  if (!enabled || provider === undefined) return null;
  if (!provider.installed || provider.auth.status === "unauthenticated") return "attention";
  const status = getProviderStatusKey({ ...provider, enabled: true });
  if (status === "ready") return "ready";
  return status === "warning" || status === "error" ? "attention" : null;
}

/** Every word of the query appears somewhere in the provider's names, account or models. */
export function matchesProviderQuery(
  query: string,
  values: ReadonlyArray<string | null | undefined>,
): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = values.filter(Boolean).join(" ").toLowerCase();
  return words.every((word) => haystack.includes(word));
}
