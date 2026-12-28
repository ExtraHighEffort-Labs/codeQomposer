import { useAtomValue } from "@effect/atom-react";
import {
  ALL_FEATURES,
  type EnvironmentId,
  FEATURE_KEYS,
  type FeatureKey,
  type FeatureSettings,
  isManagedSettingPath,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { activeProjectRefAtom } from "./activeProject";
import { useEnvironmentConnectedWithConfig } from "./environments";
import { localEnvironmentIdAtom } from "./primaryEnvironment";
import { serverEnvironment } from "./server";

const NO_ENVIRONMENT_FEATURES_ATOM = Atom.make(ALL_FEATURES).pipe(
  Atom.withLabel("web-features:empty"),
);
const NOT_EDITABLE_ATOM = Atom.make(false).pipe(Atom.withLabel("web-features-editable:empty"));
const NO_SAVES_ATOM = Atom.make(0).pipe(Atom.withLabel("web-feature-saves:empty"));

/** The environment of the project on screen, else this computer's, else the only one there is. */
const activeEnvironmentIdAtom = Atom.make((get): EnvironmentId | null => {
  const active = get(activeProjectRefAtom)?.environmentId ?? get(localEnvironmentIdAtom);
  if (active !== null) return active;
  const { entries } = get(environmentCatalog.catalogValueAtom);
  const [only] = entries.keys();
  return entries.size === 1 && only !== undefined ? only : null;
}).pipe(Atom.withLabel("web-features-active-environment-id"));

/** Saves awaiting an answer, shared so every place that shows the switches agrees. */
const savesInFlightAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`web-feature-saves:${environmentId}`)),
);

export function useFeaturesEnvironmentId(
  environmentId: EnvironmentId | undefined,
): EnvironmentId | null {
  const active = useAtomValue(activeEnvironmentIdAtom);
  return environmentId ?? active;
}

function useFeaturesOf(environmentId: EnvironmentId | null): FeatureSettings {
  return useAtomValue(
    environmentId === null
      ? NO_ENVIRONMENT_FEATURES_ATOM
      : serverEnvironment.featuresAtom(environmentId),
  );
}

/** The optional features to show for an environment, the active one unless named. */
export function useFeatures(environmentId?: EnvironmentId): FeatureSettings {
  return useFeaturesOf(useFeaturesEnvironmentId(environmentId));
}

export interface FeatureSettingsControl {
  readonly features: FeatureSettings;
  /** False on hosts too old to keep a choice, without permission, and while disconnected. */
  readonly canEdit: boolean;
  /** Whether a save is waiting for the environment's answer. */
  readonly pending: boolean;
  /** Changes only the features given. Ones the policy locks are left out. */
  readonly save: (patch: Partial<FeatureSettings>) => void;
}

export function useFeatureSettings(environmentId?: EnvironmentId): FeatureSettingsControl {
  const target = useFeaturesEnvironmentId(environmentId);
  const features = useFeaturesOf(target);
  const editable = useAtomValue(
    target === null ? NOT_EDITABLE_ATOM : serverEnvironment.featuresEditableAtom(target),
  );
  const connected = useEnvironmentConnectedWithConfig(target);
  const permitted = useAtomValue(serverEnvironment.updateSettings.permissionAtom(target));
  const pending = useAtomValue(target === null ? NO_SAVES_ATOM : savesInFlightAtom(target)) > 0;
  const updateSettings = useUpdateEnvironmentSettings(target);

  const save = (patch: Partial<FeatureSettings>) => {
    if (
      target === null ||
      !connected ||
      !appAtomRegistry.get(serverEnvironment.updateSettings.permissionAtom(target)) ||
      !appAtomRegistry.get(serverEnvironment.featuresEditableAtom(target))
    ) {
      return;
    }
    // The server refuses a whole patch that moves one locked key.
    const policy = appAtomRegistry.get(serverEnvironment.configValueAtom(target))?.managedPolicy;
    const changes: Partial<Record<FeatureKey, boolean>> = {};
    for (const key of FEATURE_KEYS) {
      const visible = patch[key];
      if (visible !== undefined && !isManagedSettingPath(policy, `features.${key}`)) {
        changes[key] = visible;
      }
    }
    if (Object.keys(changes).length === 0) return;

    const savesInFlight = savesInFlightAtom(target);
    const settled = () => appAtomRegistry.update(savesInFlight, (count) => count - 1);
    appAtomRegistry.update(savesInFlight, (count) => count + 1);
    // Checks the grant again as it sends, and says why a save was refused.
    updateSettings({ features: changes }, { onSaved: settled, onFailed: settled });
  };

  return { features, canEdit: editable && connected && permitted, pending, save };
}
