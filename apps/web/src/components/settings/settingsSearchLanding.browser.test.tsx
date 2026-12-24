import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { KeybindingsSettingsPanel } from "./KeybindingsSettings";
import { GeneralSettingsPanel } from "./SettingsPanels";
import {
  filterAvailableSettingsSearchItems,
  settingsForThisPlatform,
  type SettingsPath,
} from "./settingsSearch";

vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    scope: { kind: "all", environmentIds: [], members: [] },
    search: {},
    groups: [],
    environment: null,
    environments: [],
    connectedEnvironments: [],
    targets: [],
    target: null,
  })) as never,
}));
// The previews mount Ghostty and Shiki, which this test does not exercise.
vi.mock(import("./SettingsFontPreviews"), () => ({
  CodeFontPreview: () => <div />,
  PromptFontPreview: () => <div />,
  TerminalFontPreview: () => <div />,
}));

const PAGES: ReadonlyArray<{ path: SettingsPath; panel: ReactNode }> = [
  { path: "/settings/general", panel: <GeneralSettingsPanel /> },
  { path: "/settings/appearance", panel: <AppearanceSettingsPanel /> },
  { path: "/settings/keybindings", panel: <KeybindingsSettingsPanel /> },
];

it.each(PAGES)(
  "lands every search result of $path on an element of the page",
  async ({ path, panel }) => {
    removeLocalStorageItem(TYPOGRAPHY_ADVANCED_STORAGE_KEY);
    const targets = settingsForThisPlatform(
      filterAvailableSettingsSearchItems({
        hasCloudPublicConfig: false,
        hasEnvironment: true,
        hasProviderSettingsEnvironment: true,
        canManageLocalBackend: false,
        isWslSettingsRowVisible: false,
        hasThreadAutoSettlement: true,
      }),
    )
      .filter((item) => item.to === path)
      .map((item) => item.targetId ?? item.id);
    const ids = [...new Set(targets)];
    expect(ids.length).toBeGreaterThan(0);
    await using screen = await render(panel, { router: path });

    if (path === "/settings/general") {
      const toggle = document.getElementById("notifications")!;
      const panel = document.getElementById(toggle.getAttribute("aria-controls")!)!;
      expect(panel.getAttribute("hidden")).toBe("until-found");
      await act(() => {
        panel.dispatchEvent(new Event("beforematch", { bubbles: true }));
      });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(panel.hasAttribute("hidden")).toBe(false);
      toggle.focus();
      await userEvent.keyboard("{Enter}");
      expect(panel.getAttribute("hidden")).toBe("until-found");
    }

    // Shortcuts are all one kind of row and never folded, so the last one is visited for the rest.
    const shortcuts = path === "/settings/keybindings";
    if (shortcuts) for (const id of ids) expect(document.getElementById(id), id).not.toBeNull();

    // One page visits every target, so a row inside a fold only counts if its fold opens for it.
    for (const id of shortcuts ? ids.slice(-1) : ids) {
      await act(() => screen.router!.navigate({ to: path, hash: id }));
      await vi.waitFor(() => {
        const target = document.getElementById(id);
        expect(target?.contains(document.activeElement), id).toBe(true);
        if (id === "reopen-last-workspace") {
          expect(document.activeElement?.getAttribute("role")).toBe("switch");
        }
      });
      expect((document.activeElement as HTMLElement).checkVisibility(), id).toBe(true);
    }
  },
);
