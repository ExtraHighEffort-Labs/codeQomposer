import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  CUSTOM_THEMES_STORAGE_KEY,
  getCustomThemes,
  installCustomTheme,
  invalidateCustomThemes,
  themeColorToHex,
  THEME_FILE_VERSION,
} from "../../themePalette";
import type { OpenVsxThemeExtension } from "@t3tools/shared/openVsxThemes";
import { parseVsCodeThemeFile } from "@t3tools/shared/vscodeThemeImport";
import { ThemeImportDialog } from "./ThemeImportDialog";

const searchOpenVsxThemes = vi.hoisted(() => vi.fn());

vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));
vi.mock("../../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));
vi.mock("@t3tools/shared/openVsxThemes", () => ({
  searchOpenVsxThemes,
  importOpenVsxThemeExtension: vi.fn(),
}));

const extension: OpenVsxThemeExtension = {
  id: "acme.nightfall",
  collectionId: "acme.nightfall",
  name: "Nightfall",
  publisher: "acme",
  description: "A dark theme",
  downloadCount: 10,
  iconUrl: null,
  sourceUrl: null,
  manifestUrl: "https://example.test/manifest",
  sha256Url: "https://example.test/sha256",
  vsixUrl: "https://example.test/vsix",
  version: "1.0.0",
  license: "MIT",
};

function isolateThemes() {
  const previous = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
  localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
  invalidateCustomThemes();
  return {
    [Symbol.dispose]() {
      if (previous === null) localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
      else localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, previous);
      invalidateCustomThemes();
    },
  };
}

function themeJsonc(name: string, background: string) {
  return `{
    // Tuned for 16" MacBook display
    "$schema": "https://example.com/color-theme.json",
    /* "night" variant */
    "name": "${name}",
    "colors": {
      "editor.background": "${background}",
    },
    "tokenColors": [],
  }`;
}

describe("ThemeImportDialog JSONC imports", () => {
  it.each(["paste", "file"])("imports a VS Code JSONC theme from %s", async (source) => {
    using _themes = isolateThemes();
    await using _screen = await render(
      <ThemeImportDialog
        open
        onOpenChange={() => {}}
        onImported={() => true}
        onImportedMany={() => {}}
      />,
    );
    const json = themeJsonc("JSONC Night", "#002b36");
    if (source === "paste") {
      await page.getByRole("textbox", { name: "Theme JSON" }).fill(json);
    } else {
      const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      await userEvent.upload(input, new File([json], "night.json", { type: "application/json" }));
      await expect.element(page.getByRole("textbox", { name: "Theme JSON" })).toHaveValue(json);
    }
    expect(
      Array.from(document.querySelectorAll("pre code span"), (token) => token.textContent),
    ).toEqual([
      '"$schema"',
      '"https://example.com/color-theme.json"',
      '"name"',
      '"JSONC Night"',
      '"colors"',
      '"editor.background"',
      '"#002b36"',
      '"tokenColors"',
    ]);
    await page.getByRole("button", { name: "Add theme", exact: true }).click();

    expect(getCustomThemes().map((theme) => theme.label)).toEqual(["JSONC Night"]);
    expect(themeColorToHex(getCustomThemes()[0]!.colors.canvas)).toBe("#002b36");
  });
});

it("says under the JSON what is wrong with it, and adds nothing until it is fixed", async () => {
  using _themes = isolateThemes();
  await using _screen = await render(
    <ThemeImportDialog
      open
      onOpenChange={() => {}}
      onImported={() => true}
      onImportedMany={() => {}}
    />,
  );
  const json = page.getByRole("textbox", { name: "Theme JSON" });
  await json.fill("{ not json");
  await page.getByLabelText("Search Open VSX themes").click();

  await expect.element(json).toHaveAttribute("aria-invalid", "true");
  await expect.element(json).toHaveAccessibleDescription("That theme file is not valid JSON.");

  await page.getByRole("button", { name: "Add theme", exact: true }).click();
  expect(getCustomThemes()).toEqual([]);

  await json.fill(
    JSON.stringify({
      version: THEME_FILE_VERSION,
      name: "Dusk",
      appearance: "dark",
      colors: { accent: "#3b82f6" },
    }),
  );
  await expect.element(json).not.toHaveAttribute("aria-invalid");
  await page.getByRole("button", { name: "Add theme", exact: true }).click();
  expect(getCustomThemes().map((added) => added.label)).toEqual(["Dusk"]);
});

it("offers the search again when Open VSX cannot be reached", async () => {
  searchOpenVsxThemes.mockReset();
  searchOpenVsxThemes.mockRejectedValueOnce(new Error("Open VSX search is unavailable right now."));
  searchOpenVsxThemes.mockResolvedValueOnce([extension]);
  await using _screen = await render(
    <ThemeImportDialog
      open
      onOpenChange={() => {}}
      onImported={() => true}
      onImportedMany={() => {}}
    />,
  );
  await userEvent.fill(page.getByLabelText("Search Open VSX themes"), "night");
  await page.getByRole("button", { name: "Search again" }).click();

  await expect.element(page.getByRole("heading", { name: "Nightfall" })).toBeVisible();
});

function themeFile(fileName: string, name: string, type: "light" | "dark", background: string) {
  return new File(
    [JSON.stringify({ name, type, colors: { "editor.background": background }, tokenColors: [] })],
    fileName,
    { type: "application/json" },
  );
}

const githubBatch = [
  themeFile("github-dark.json", "GitHub Dark", "dark", "#0d1117"),
  themeFile("github-light.json", "GitHub Light", "light", "#ffffff"),
  themeFile("github.json", "GitHub", "dark", "#111827"),
];

describe("ThemeImportDialog batch imports", () => {
  it.each([false, true])(
    "numbers a paired theme that collides within the batch (installed: %s)",
    async (alreadyInstalled) => {
      using _themes = isolateThemes();
      if (alreadyInstalled) {
        installCustomTheme(
          parseVsCodeThemeFile({ name: "GitHub", colors: { "editor.background": "#222222" } }),
        );
      }
      const onOpenChange = vi.fn();
      await using _screen = await render(
        <ThemeImportDialog
          open
          onOpenChange={onOpenChange}
          onImported={() => true}
          onImportedMany={() => {}}
        />,
      );
      await userEvent.upload(
        document.querySelector<HTMLInputElement>('input[type="file"]')!,
        githubBatch,
      );

      if (alreadyInstalled) {
        await expect.element(page.getByText("Already installed")).toBeVisible();
      } else {
        await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      }
      expect(getCustomThemes().map((theme) => [theme.id, theme.label])).toEqual([
        ["github", "GitHub"],
        ["github-2", "GitHub 2"],
      ]);
      if (!alreadyInstalled) expect(getCustomThemes()[0]!.variants?.dark).toBeDefined();
    },
  );
});
