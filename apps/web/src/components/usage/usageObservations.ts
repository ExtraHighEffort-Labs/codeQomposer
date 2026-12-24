import {
  readCachedEnvironment,
  commitEnvironment,
  subscribeEnvironment,
} from "./usageObservationStore";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import {
  deriveProviderEntriesByEnvironment,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { environmentPresentations } from "../../state/presentation";
import { toastManager } from "../ui/toast";
import {
  applyProviderObservation,
  computeAuthIdentityHash,
  computeCredentialIdentityHash,
  DEFAULT_USAGE_OBSERVATION_SETTINGS,
  EMPTY_USAGE_OBSERVATION_ENV_STATE,
  getInstanceObservations,
  hasMatchingObservationIdentity,
  toggleUsageObservationSettingInState,
  type UsageObservationAlert,
  type UsageObservationAlertRecord,
  type UsageObservationSample,
  type UsageObservationSettingKey,
  type UsageObservationSettings,
  type UsageObservationWindowKind,
} from "./usageObservations.logic";

export type {
  UsageObservationAlert,
  UsageObservationSample,
  UsageObservationSettingKey,
  UsageObservationSettings,
};

const EMPTY_SAMPLES: readonly UsageObservationSample[] = [];
const EMPTY_ALERTS: readonly UsageObservationAlert[] = [];
const NOOP_TOGGLE = (_key: UsageObservationSettingKey): void => {};

function windowKindLabel(kind: UsageObservationWindowKind, gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "session":
      return gt`Session window`;
    case "weekly":
      return gt`Weekly window`;
    case "monthly":
      return gt`Monthly window`;
    case "other":
      return gt`Allowance window`;
  }
}

function formatAlertLabel(
  alert: UsageObservationAlertRecord,
  windows: readonly ServerProviderUsageWindow[] | undefined,
  gt: ReturnType<typeof useGT>,
): string {
  const windowLabel =
    windows?.find((candidate) => candidate.id === alert.windowId)?.label ??
    windowKindLabel(alert.windowKind, gt);
  const percent = Math.round(alert.usedPercent);
  if (alert.kind === "reset") {
    return percent === 0
      ? gt`${{ window: windowLabel }} reset`
      : gt`${{ window: windowLabel }} reset (${{ percent }}% used)`;
  }
  return gt`${{ window: windowLabel }} reached ${{ percent }}%`;
}

/**
 * Mount once near the app root so streamed provider allowance readings are sampled and
 * opted-in limit toasts fire regardless of which usage view is open.
 */
export function UsageObservationHost(): null {
  const gt = useGT();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);

  const emitToast = useEffectEvent(
    (
      account: string,
      windows: readonly ServerProviderUsageWindow[] | undefined,
      alert: UsageObservationAlertRecord,
    ) => {
      toastManager.add({
        type: alert.kind === "reset" ? "info" : "warning",
        title:
          alert.kind === "reset" ? gt`${{ account }} limit reset` : gt`${{ account }} limit alert`,
        description: formatAlertLabel(alert, windows, gt),
      });
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes streamed provider limit pushes into local storage and emits opted-in toasts
  useEffect(() => {
    const nowMs = Date.now();
    const providersByEnv: Array<readonly [string, ReadonlyArray<ServerProvider>]> = [];
    for (const [environmentId, presentation] of presentations) {
      const providers = presentation.serverConfig?.providers;
      if (providers !== undefined) providersByEnv.push([environmentId, providers]);
    }
    const entriesByEnv = deriveProviderEntriesByEnvironment(providersByEnv);
    for (const [environmentId, providers] of providersByEnv) {
      let state = readCachedEnvironment(environmentId);
      let changed = false;
      const pending: Array<{
        readonly account: string;
        readonly windows: readonly ServerProviderUsageWindow[] | undefined;
        readonly alert: UsageObservationAlertRecord;
      }> = [];
      for (const provider of providers) {
        const result = applyProviderObservation(state, provider.instanceId, provider, nowMs);
        if (result.changed) {
          state = result.state;
          changed = true;
        }
        if (result.events.length > 0) {
          const account =
            entriesByEnv.get(environmentId)?.get(provider.instanceId)?.displayName ??
            provider.displayName?.trim() ??
            provider.instanceId;
          for (const alert of result.events) {
            pending.push({ account, windows: provider.usageLimits?.windows, alert });
          }
        }
      }
      if (changed) {
        commitEnvironment(environmentId, state);
      }
      for (const item of pending) {
        emitToast(item.account, item.windows, item.alert);
      }
    }
  }, [presentations]);

  return null;
}

export function useUsageObservations(
  environmentId: EnvironmentId,
  entry: ProviderInstanceEntry | null,
): {
  readonly samples: readonly UsageObservationSample[];
  readonly alerts: readonly UsageObservationAlert[];
  readonly settings: UsageObservationSettings;
  readonly toggle: (key: UsageObservationSettingKey) => void;
} {
  const gt = useGT();
  const hasEntry = entry !== null;
  const subscribe = (onChange: () => void) =>
    hasEntry ? subscribeEnvironment(environmentId, onChange) : () => {};
  const getSnapshot = () =>
    entry === null ? EMPTY_USAGE_OBSERVATION_ENV_STATE : readCachedEnvironment(environmentId);
  const envState = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => EMPTY_USAGE_OBSERVATION_ENV_STATE,
  );

  const instance = entry === null ? null : getInstanceObservations(envState, entry.instanceId);
  const identityMatches =
    entry !== null && instance !== null && hasMatchingObservationIdentity(instance, entry.snapshot);

  const alertRecords = identityMatches ? instance.alerts : null;
  const windows = entry?.snapshot.usageLimits?.windows;
  const alerts: readonly UsageObservationAlert[] =
    !alertRecords || alertRecords.length === 0
      ? EMPTY_ALERTS
      : alertRecords.map((alert) => ({
          at: alert.at,
          label: formatAlertLabel(alert, windows, gt),
        }));

  if (entry === null || instance === null) {
    return {
      samples: EMPTY_SAMPLES,
      alerts: EMPTY_ALERTS,
      settings: DEFAULT_USAGE_OBSERVATION_SETTINGS,
      toggle: NOOP_TOGGLE,
    };
  }

  const toggle = (key: UsageObservationSettingKey): void => {
    const current = readCachedEnvironment(environmentId);
    const hasUsableLimits =
      entry.snapshot.usageLimits !== undefined &&
      entry.snapshot.usageLimits.unavailable === undefined;
    const next = toggleUsageObservationSettingInState(
      current,
      entry.instanceId,
      key,
      Date.now(),
      entry.snapshot.auth.status === "unauthenticated"
        ? undefined
        : {
            authHash: computeAuthIdentityHash(entry.snapshot),
            credentialHash: hasUsableLimits ? computeCredentialIdentityHash(entry.snapshot) : null,
          },
    );
    commitEnvironment(environmentId, next);
  };

  return {
    samples: identityMatches ? instance.samples : EMPTY_SAMPLES,
    alerts,
    settings: instance.settings,
    toggle,
  };
}
