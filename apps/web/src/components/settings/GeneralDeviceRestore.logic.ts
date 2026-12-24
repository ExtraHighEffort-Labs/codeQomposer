import {
  DEFAULT_UNIFIED_SETTINGS,
  type ClientSettingsPatch,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import { getChangedDevicePreferences } from "./SettingsPanels.logic";

export function generalDeviceRestore(settings: UnifiedSettings) {
  const changes = getChangedDevicePreferences(settings);
  const patch: ClientSettingsPatch = Object.fromEntries(
    changes.flatMap(({ keys }) => keys.map((key) => [key, DEFAULT_UNIFIED_SETTINGS[key]])),
  );
  return { ids: changes.map(({ id }) => id), patch };
}
