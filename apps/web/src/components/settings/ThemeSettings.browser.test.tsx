import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import {
  CUSTOM_THEMES_STORAGE_KEY,
  installCustomTheme,
  invalidateCustomThemes,
  parseThemeFile,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_FILE_VERSION,
  THEME_HALVES_STORAGE_KEY,
} from "../../themePalette";
import { ThemeLibrary } from "./ThemeSettings";

const KEYS = [
  CUSTOM_THEMES_STORAGE_KEY,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
  "t3code:theme",
];

function isolateThemes() {
  const clear = () => {
    for (const key of KEYS) localStorage.removeItem(key);
    invalidateCustomThemes();
    // The theme store reads storage again when another tab changes it.
    for (const key of KEYS) window.dispatchEvent(new StorageEvent("storage", { key }));
  };
  clear();
  return { [Symbol.dispose]: clear };
}

function installTheme(name: string, appearance: "light" | "dark", collection?: string) {
  installCustomTheme({
    ...parseThemeFile({
      version: THEME_FILE_VERSION,
      name,
      appearance,
      colors: { accent: "#2a5cd8" },
    }),
    ...(collection ? { collection: { id: collection, label: "Harbor" } } : {}),
  });
}

describe("ThemeLibrary", () => {
  it("says which theme light and dark use, in words and in state", async () => {
    using _themes = isolateThemes();
    await using screen = await render(<ThemeLibrary />);
    await expect.element(screen.getByText("In use", { exact: true })).toBeVisible();

    await screen.getByRole("button", { name: "Use Grove dark mode" }).click();

    await expect.element(screen.getByText("In use for dark")).toBeVisible();
    await expect.element(screen.getByText("In use for light")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Use Grove dark mode" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByRole("button", { name: "Use Grove theme", exact: true }))
      .toHaveAttribute("aria-pressed", "false");

    await screen.getByRole("button", { name: "Use Grove theme", exact: true }).click();

    await expect
      .element(screen.getByRole("button", { name: "Use Grove theme", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByText("In use for light")).not.toBeInTheDocument();
  });

  it("keeps a theme with one appearance out of the other column", async () => {
    using _themes = isolateThemes();
    installTheme("Midnight", "dark");
    await using screen = await render(<ThemeLibrary />);

    await expect.element(screen.getByText("Dark only")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Use Midnight light mode" }))
      .not.toBeInTheDocument();
  });

  it("folds the variants of one extension under its name", async () => {
    using _themes = isolateThemes();
    installTheme("Harbor day", "light", "open-vsx:example.harbor");
    installTheme("Harbor night", "dark", "open-vsx:example.harbor");
    await using screen = await render(<ThemeLibrary />);
    const variant = screen.getByRole("button", { name: "Use Harbor night theme" });
    await expect.element(variant).not.toBeInTheDocument();

    const fold = screen.getByRole("button", { name: "2 variants of Harbor" });
    await expect.element(fold).toHaveAttribute("aria-expanded", "false");
    await fold.click();
    await expect.element(fold).toHaveAttribute("aria-expanded", "true");

    await expect.element(variant).toBeVisible();
    await act(async () => {
      (variant.element() as HTMLElement).click();
    });
    await expect.element(variant).toHaveAttribute("aria-pressed", "true");

    // The collection is in use only when pressing its name would change nothing.
    const collection = screen.getByRole("button", { name: "Use Harbor theme", exact: true });
    await expect.element(collection).toHaveAttribute("aria-pressed", "false");
    await collection.click();
    await expect.element(collection).toHaveAttribute("aria-pressed", "true");
  });
});
