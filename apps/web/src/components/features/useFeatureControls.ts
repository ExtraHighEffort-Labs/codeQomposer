import { isFeatureManaged, supportedFeatureKeys } from "@t3tools/client-runtime/state/server";
import { FEATURE_KEYS, type EnvironmentId, type FeatureKey } from "@t3tools/contracts";

import { useServerConfigs } from "~/state/entities";
import { useFeaturesEnvironmentId, useFeatureSettings } from "~/state/features";

/** The features a machine can keep a choice for. Older servers drop the ones they lack. */
export function useFeatureKeys(
  environmentId: EnvironmentId | undefined,
): ReadonlyArray<FeatureKey> {
  const configs = useServerConfigs();
  const target = useFeaturesEnvironmentId(environmentId);
  const config = target === null ? undefined : configs.get(target);
  return config ? supportedFeatureKeys(config) : FEATURE_KEYS;
}

/** A machine's features, and which of them this connection and its administrator leave open. */
export function useFeatureControls(environmentId: EnvironmentId | undefined) {
  const control = useFeatureSettings(environmentId);
  const keys = useFeatureKeys(environmentId);
  const configs = useServerConfigs();
  const target = useFeaturesEnvironmentId(environmentId);
  const policy = target === null ? undefined : configs.get(target)?.managedPolicy;
  const isManaged = (feature: FeatureKey) => isFeatureManaged(policy, control.features, feature);
  return {
    ...control,
    keys,
    organization: policy?.organization ?? "",
    isManaged,
    canChange: (feature: FeatureKey) =>
      control.canEdit && keys.includes(feature) && !isManaged(feature),
  };
}
