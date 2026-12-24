import * as Schema from "effect/Schema";
import { readLocalStorageValue, useLocalStorage } from "../../hooks/useLocalStorage";
import type { AlmanacPreferences } from "./AlmanacTypes";

const channel = Schema.Struct({ inbox: Schema.Boolean, notify: Schema.Boolean });
const preferences = Schema.Struct({
  approval: channel,
  failure: channel,
  finished: channel,
  skipped: channel,
});
const defaults: AlmanacPreferences = {
  approval: { inbox: true, notify: true },
  failure: { inbox: true, notify: true },
  finished: { inbox: true, notify: false },
  skipped: { inbox: false, notify: false },
};
const key = "t3code:automation-notices:v1";
export function readAlmanacPreferences() {
  return readLocalStorageValue(key, defaults, preferences);
}
export function useAlmanacPreferences() {
  return useLocalStorage(key, defaults, preferences);
}
