import {
  FEATURE_KEYS,
  isManagedSettingPath,
  type EnvironmentId,
  type FeatureKey,
} from "@t3tools/contracts";

import { useServerConfigs } from "~/state/entities";
import { useFeaturesEnvironmentId, useFeatureSettings } from "~/state/features";

const KEYS_WITHOUT_ROLES = FEATURE_KEYS.filter((key) => key !== "roles");

/** The features a machine can keep a choice for. A server older than Agent Team drops that one. */
export function useFeatureKeys(
  environmentId: EnvironmentId | undefined,
): ReadonlyArray<FeatureKey> {
  const configs = useServerConfigs();
  const target = useFeaturesEnvironmentId(environmentId);
  const config = target === null ? undefined : configs.get(target);
  return config && config.environment.capabilities.agentRoles !== true
    ? KEYS_WITHOUT_ROLES
    : FEATURE_KEYS;
}

/** A machine's features, and which of them this connection and its administrator leave open. */
export function useFeatureControls(environmentId: EnvironmentId | undefined) {
  const control = useFeatureSettings(environmentId);
  const keys = useFeatureKeys(environmentId);
  const configs = useServerConfigs();
  const target = useFeaturesEnvironmentId(environmentId);
  const policy = target === null ? undefined : configs.get(target)?.managedPolicy;
  const isManaged = (feature: FeatureKey) => isManagedSettingPath(policy, `features.${feature}`);
  return {
    ...control,
    keys,
    organization: policy?.organization ?? "",
    isManaged,
    canChange: (feature: FeatureKey) =>
      control.canEdit && keys.includes(feature) && !isManaged(feature),
  };
}
