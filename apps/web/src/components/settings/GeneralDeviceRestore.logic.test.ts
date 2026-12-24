import { DEFAULT_UNIFIED_SETTINGS, ServerSettings } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";
import { generalDeviceRestore } from "./GeneralDeviceRestore.logic";

it("confirms and restores changed device settings without resetting a selected machine", () => {
  const { ids, patch } = generalDeviceRestore({
    ...DEFAULT_UNIFIED_SETTINGS,
    confirmThreadDelete: !DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
    enableProviderUpdateChecks: !DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks,
    continueThreadsAfterServerUpdate: !DEFAULT_UNIFIED_SETTINGS.continueThreadsAfterServerUpdate,
  });
  expect(Object.keys(patch).filter((key) => Object.hasOwn(ServerSettings.fields, key))).toEqual([]);
  expect(ids).toEqual(["delete-confirmation"]);
  expect(patch).toEqual({ confirmThreadDelete: DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete });
});
