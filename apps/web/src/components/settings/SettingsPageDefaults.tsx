import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { localSidebarRowLayoutSetAt } from "../../hooks/useDefaultTheme";
import { useMergedSettings } from "../../hooks/useSettings";
import { getThemeSnapshot, setAppearanceMode, setTheme, useTheme } from "../../hooks/useTheme";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useSettingsFrame } from "./SettingsFrameContext";
import { devicePreferenceDefaults, getChangedDevicePreferences } from "./SettingsPanels.logic";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { type SettingsSearchItemId, useSearchableSetting } from "./settingsSearch";
import { useUpdateScopedSettings } from "./useScopedSettings";

const APPEARANCE = "/settings/appearance";

/** What a page's restore resets: one of its rows, or on Appearance a part of the theme. */
type PageChange = SettingsSearchItemId | "theme-mix";

function useThemeChanges(): PageChange[] {
  const { theme, followSystem, themeHalves } = useTheme();
  return [
    ...(theme === "system" ? [] : (["theme"] as const)),
    ...(followSystem ? [] : (["color-scheme"] as const)),
    ...(themeHalves === null ? [] : (["theme-mix"] as const)),
  ];
}

/** Settings pages that show a preference this device changed from its default. */
export function useChangedSettingsPages(): ReadonlySet<string> {
  const pages = useMergedSettings(DEFAULT_SERVER_SETTINGS, (settings) =>
    getChangedDevicePreferences(settings).map((row) => row.page),
  );
  const themeChanged = useThemeChanges().length > 0;
  return new Set(themeChanged ? [...pages, APPEARANCE] : pages);
}

/** What Restore defaults would reset on the page, or nothing where the page cannot offer it. */
export function useRestorablePageChanges(pathname: string): readonly PageChange[] {
  const context = useOptionalSettingsScope();
  const ids = useMergedSettings(DEFAULT_SERVER_SETTINGS, (settings) =>
    getChangedDevicePreferences(settings).flatMap((row) => (row.page === pathname ? [row.id] : [])),
  );
  const theme = useThemeChanges();
  const kind = context?.scope.kind;
  // A project keeps no device preferences, so their rows are read-only under one.
  if (context === null || (!context.deviceOnly && (kind === "project" || kind === "checkout"))) {
    return [];
  }
  return pathname === APPEARANCE ? [...theme, ...ids] : ids;
}

// Only what differs is written, so a storage failure on an untouched key cannot block the rest.
function restoreThemeDefaults(clearThemeHalves: () => boolean): boolean {
  const { theme, followSystem, themeHalves } = getThemeSnapshot();
  return (
    (theme === "system" || setTheme("system")) &&
    (themeHalves === null || clearThemeHalves()) &&
    (followSystem || setAppearanceMode("system"))
  );
}

/** Puts the page's changed device preferences back once the person confirms the list. */
export function RestorePageDefaultsButton({
  page,
  pageLabel,
  changes,
}: {
  page: string;
  pageLabel: string;
  changes: readonly PageChange[];
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const updateSettings = useUpdateScopedSettings();
  const { clearThemeHalves } = useTheme();
  const { remountPage } = useSettingsFrame();

  const restore = async () => {
    const settings = changes
      .map((change) => (change === "theme-mix" ? gt`Theme mix` : setting(change).title))
      .join(", ");
    const confirmed = await ensureLocalApi().dialogs.confirm(
      [gt`Restore defaults in ${{ page: pageLabel }}?`, gt`This will reset: ${{ settings }}.`].join(
        "\n",
      ),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    if (page === APPEARANCE && !restoreThemeDefaults(clearThemeHalves)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not restore theme settings`,
          description: gt`Try again.`,
        }),
      );
      return;
    }
    updateSettings({
      ...devicePreferenceDefaults(page),
      ...(page === APPEARANCE ? { sidebarRowLayoutSetAt: localSidebarRowLayoutSetAt() } : {}),
    });
    remountPage();
  };

  return (
    <Button size="sm" variant="outline" onClick={() => void restore()}>
      <T>Restore defaults</T>
    </Button>
  );
}
