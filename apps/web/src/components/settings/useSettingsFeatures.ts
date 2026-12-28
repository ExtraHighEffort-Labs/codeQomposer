import { useFeatureControls } from "../features/useFeatureControls";
import { useOptionalSettingsScope } from "./SettingsScopeContext";

/** Features of the machine Settings shows. With every machine selected, that is the primary one. */
export function useSettingsFeatures() {
  const scope = useOptionalSettingsScope();
  return useFeatureControls(scope?.environment?.environmentId);
}
