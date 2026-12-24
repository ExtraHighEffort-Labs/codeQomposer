import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { TypographySection } from "./TypographySettings";

const state = vi.hoisted(() => ({
  searchTargetId: null as string | null,
  settings: null as UnifiedSettings | null,
  listeners: new Set<() => void>(),
  updateSettings: vi.fn(),
}));

type FontEnumeration =
  | { status: "unavailable" }
  | { status: "granted"; families: readonly string[] };
const fonts = vi.hoisted(() => {
  let current: FontEnumeration = { status: "unavailable" };
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    set: (next: FontEnumeration) => {
      current = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
});

vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() =>
    useSyncExternalStore(
      (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
      () => state.settings ?? DEFAULT_UNIFIED_SETTINGS,
    )) as never,
  useUpdateScopedSettings: (() => (patch: Partial<UnifiedSettings>) => {
    state.updateSettings(patch);
    state.settings = { ...(state.settings ?? DEFAULT_UNIFIED_SETTINGS), ...patch };
    for (const listener of state.listeners) listener();
  }) as never,
}));
// The previews mount Ghostty and Shiki, which this test does not exercise.
vi.mock(import("./SettingsFontPreviews"), () => ({
  CodeFontPreview: () => <div />,
  PromptFontPreview: () => <div />,
  TerminalFontPreview: () => <div />,
}));
// Typing is the fallback where installed fonts cannot be listed.
vi.mock(import("./FontFamilyPicker"), async (original) => ({
  ...(await original()),
  discoverInstalledFonts: () => {},
  useFontEnumeration: () => useSyncExternalStore(fonts.subscribe, fonts.read),
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  useSettingsSearchTargetId: () => state.searchTargetId,
}));

function setup(searchTargetId: string | null) {
  state.searchTargetId = searchTargetId;
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.listeners.clear();
  removeLocalStorageItem(TYPOGRAPHY_ADVANCED_STORAGE_KEY);
  return {
    [Symbol.dispose]: () => {
      state.settings = DEFAULT_UNIFIED_SETTINGS;
      state.listeners.clear();
      removeLocalStorageItem(TYPOGRAPHY_ADVANCED_STORAGE_KEY);
    },
  };
}

async function dispatchEscape(input: { element(): Element }) {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  let propagated = false;
  const onDocumentKeyDown = (received: KeyboardEvent) => {
    if (received === event) propagated = true;
  };
  document.addEventListener("keydown", onDocumentKeyDown);
  try {
    await act(() => input.element().dispatchEvent(event));
  } finally {
    document.removeEventListener("keydown", onDocumentKeyDown);
  }
  return { defaultPrevented: event.defaultPrevented, propagated };
}

describe("TypographySection", () => {
  it("drops the reason with the field when the list of installed fonts replaces it", async () => {
    using _storage = setup(null);
    using _fonts = { [Symbol.dispose]: () => fonts.set({ status: "unavailable" }) };
    await using screen = await render(<TypographySection />);
    const field = screen.getByRole("textbox", { name: "Interface font family" });
    await field.fill("Nonexistent Face");
    await userEvent.tab();
    await expect.element(field).toHaveAccessibleDescription(/is not installed/);

    await act(() => fonts.set({ status: "granted", families: ["Arial"] }));

    await expect.element(field).not.toBeInTheDocument();
    await expect.element(screen.getByText(/is not installed/)).not.toBeInTheDocument();
  });

  it.each([
    { row: "Interface font family", font: "Nonexistent Face", reason: /is not installed/ },
    { row: "Monospace font family", font: "serif", reason: /is not fixed-width/ },
  ])("explains why $font is not taken for $row, and does not save it", async (example) => {
    using _storage = setup(null);
    state.updateSettings.mockReset();
    await using screen = await render(<TypographySection />);

    const field = screen.getByRole("textbox", { name: example.row });
    await field.fill(example.font);
    await expect.element(field).not.toHaveAttribute("aria-invalid");
    await userEvent.tab();

    await expect.element(field).toHaveAttribute("aria-invalid", "true");
    await expect.element(field).toHaveAccessibleDescription(example.reason);
    expect(state.updateSettings).not.toHaveBeenCalled();

    await field.fill("monospace");
    await expect.element(field).not.toHaveAttribute("aria-invalid");
    await userEvent.tab();
    expect(state.updateSettings).toHaveBeenCalledOnce();
  });

  it("trims whitespace from font family input before saving", async () => {
    using _storage = setup(null);
    await using screen = await render(<TypographySection />);
    using _timers = fakeTimers();
    const input = screen.getByRole("textbox", { name: "Interface font family" });
    const resetButton = screen.getByRole("button", { name: "Reset interface font to default" });

    const initialSettings = state.settings;
    await input.fill("   ");
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveValue("");
    await expect.element(resetButton).not.toBeInTheDocument();
    expect(state.settings).toBe(initialSettings);

    await input.fill("  monospace  ");
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveValue("monospace");
    expect(state.settings?.fontFamilySans).toBe("monospace");

    // A debounced save of the trimmed value must not strip the space the user is typing.
    const savedSettings = state.settings;
    await userEvent.keyboard(" ");
    await act(() => vi.advanceTimersByTime(400));
    expect(state.settings).toBe(savedSettings);
    await expect.element(input).toHaveValue("monospace ");
    expect(await dispatchEscape(input)).toEqual({ defaultPrevented: false, propagated: true });
    await userEvent.tab();
    await expect.element(input).toHaveValue("monospace");

    await input.fill("  NoSuchFont  ");
    await userEvent.tab();
    await expect.element(input).toHaveValue("  NoSuchFont  ");
    await expect.element(input).toHaveAttribute("aria-invalid", "true");
    expect(state.settings).toBe(savedSettings);
  });
});
