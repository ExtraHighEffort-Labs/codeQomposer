import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import { describe, expect, it } from "vite-plus/test";
import {
  autoSettleDaysField,
  type AutoSettleDaysField,
  cancelAutoSettleDaysField,
  commitAutoSettleDaysField,
  devicePreferenceDefaults,
  editAutoSettleDaysField,
  getChangedDevicePreferences,
  getChangedSettingIds,
  syncAutoSettleDaysField,
} from "./SettingsPanels.logic";

describe("getChangedSettingIds", () => {
  it("names nothing at the defaults", () => {
    expect(getChangedSettingIds(DEFAULT_UNIFIED_SETTINGS)).toEqual([]);
  });

  it("names each changed setting by the row that shows it", () => {
    expect(
      getChangedSettingIds({
        ...DEFAULT_UNIFIED_SETTINGS,
        confirmThreadDelete: !DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
        fontSizeCode: DEFAULT_UNIFIED_SETTINGS.fontSizeCode + 1,
        automaticGitFetchInterval: Duration.seconds(45),
      }),
    ).toEqual(["delete-confirmation", "background-activity", "code-font"]);
  });

  it("ignores a saved layout that shows the same as the default", () => {
    expect(
      getChangedSettingIds({
        ...DEFAULT_UNIFIED_SETTINGS,
        threadDetailsItems: { gitActions: true, repositories: true },
        threadDetailsOrder: ["environment"],
      }),
    ).toEqual([]);
    expect(
      getChangedSettingIds({ ...DEFAULT_UNIFIED_SETTINGS, threadDetailsItems: { usage: false } }),
    ).toEqual(["thread-details-items"]);
  });
});

describe("device preferences", () => {
  const changed: UnifiedSettings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    interfaceDensity: "comfortable",
    fontSizeCode: DEFAULT_UNIFIED_SETTINGS.fontSizeCode + 1,
    browserCustomSearchUrl: "https://search.example/?q=%s",
    enableAgentBrowserAccess: !DEFAULT_UNIFIED_SETTINGS.enableAgentBrowserAccess,
    openPreviewWhenSiteReady: !DEFAULT_UNIFIED_SETTINGS.openPreviewWhenSiteReady,
    browserPreviewPosition: "expanded",
    snoozePresets: [],
  };

  it("names changed preferences by their page and leaves out environment settings", () => {
    expect(getChangedDevicePreferences(changed).map(({ id, page }) => [page, id])).toEqual([
      ["/settings/appearance", "interface-density"],
      ["/settings/appearance", "code-font"],
      ["/settings/browser", "browser-search-engine"],
      ["/settings/browser", "browser-preview-position"],
    ]);
  });

  it("restores one page without touching another page or an environment", () => {
    const restored = { ...changed, ...devicePreferenceDefaults("/settings/appearance") };
    expect(getChangedDevicePreferences(restored).map(({ id }) => id)).toEqual([
      "browser-search-engine",
      "browser-preview-position",
    ]);
    expect(getChangedSettingIds(restored)).toEqual([
      "snooze-options",
      "agent-browser-access",
      "browser-search-engine",
      "browser-open-ready-site",
      "browser-preview-position",
    ]);
    expect(devicePreferenceDefaults("/settings/threads")).toEqual({});
  });
});

describe("auto-settle days field", () => {
  const type = (field: AutoSettleDaysField, ...drafts: string[]) =>
    drafts.reduce(editAutoSettleDaysField, field);

  it("saves only the finished edit, never a value typed on the way", () => {
    const typed = type(autoSettleDaysField(14), "1", "", "3", "30");
    expect(typed.pending).toBeNull();

    const committed = commitAutoSettleDaysField(typed);
    expect(committed.submit).toBe(30);
    expect(commitAutoSettleDaysField(committed.field).submit).toBeNull();

    const confirmed = syncAutoSettleDaysField(committed.field, 30);
    expect(confirmed).toMatchObject({ saved: 30, draft: "30", pending: null });
  });

  it.each(["", "0", "91", "1.5", "abc"])(
    "keeps %j on screen as a problem and saves nothing",
    (draft) => {
      const { field, submit } = commitAutoSettleDaysField(type(autoSettleDaysField(14), draft));
      expect(submit).toBeNull();
      expect(field).toMatchObject({ saved: 14, draft, invalid: true });

      expect(type(field, "3").invalid).toBe(false);
      expect(cancelAutoSettleDaysField(field)).toMatchObject({ draft: "14", invalid: false });
      expect(commitAutoSettleDaysField(type(field, "30"))).toMatchObject({
        submit: 30,
        field: { draft: "30", invalid: false },
      });
    },
  );
});
