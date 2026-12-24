import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import {
  installCustomTheme,
  parseThemeFile,
  removeCustomTheme,
  THEME_FILE_VERSION,
} from "../../themePalette";
import { ThemeEditorPanel } from "./ThemeEditorPanel";

async function renderPanel() {
  await page.viewport(1280, 900);
  await using stack = new AsyncDisposableStack();

  // Tailwind is not loaded here; give the panel its fixed, card-sized box.
  const style = document.head.appendChild(document.createElement("style"));
  style.textContent = "[data-theme-editor-panel]{position:fixed;width:400px;height:300px}";
  stack.defer(() => style.remove());
  const screen = stack.use(
    await render(
      <ThemeEditorPanel
        open
        onOpenChange={() => {}}
        onSaved={() => true}
        editingTheme={null}
        initialAppearance="dark"
        restoreTheme={() => {}}
      />,
    ),
  );
  const panel = screen.getByRole("dialog", { name: "Create theme" });
  await expect.element(panel).toBeVisible();
  const owned = stack.move();
  return {
    panel: panel.element() as HTMLElement,
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

describe("ThemeEditorPanel", () => {
  it("asks for a name under the name field instead of creating a nameless theme", async () => {
    await using view = await renderPanel();
    const name = page.getByRole("textbox", { name: "Theme name" });
    await act(async () => {
      [...view.panel.querySelectorAll("button")]
        .find((button) => button.textContent === "Create theme")!
        .click();
    });

    await expect.element(name).toHaveFocus();
    await expect.element(name).toHaveAccessibleDescription("Name your theme first.");
    await name.fill("Aurora");
    await expect.element(name).not.toHaveAttribute("aria-invalid");
  });

  it("stops refusing a name once the CSS it clashed over is changed", async () => {
    const theme = installCustomTheme(
      parseThemeFile({
        version: THEME_FILE_VERSION,
        name: "Harbor",
        appearance: "light",
        colors: { accent: "#2a5cd8" },
        css: ".thread { color: red; }",
      }),
    );
    using _theme = { [Symbol.dispose]: () => void removeCustomTheme(theme.id) };
    await using view = await renderPanel();
    const name = page.getByRole("textbox", { name: "Theme name" });
    const clickInPanel = (text: string) =>
      act(async () => {
        [...view.panel.querySelectorAll("button")]
          .find((button) => button.textContent === text)!
          .click();
      });
    await name.fill("Harbor");
    await clickInPanel("Custom CSS");
    const css = page.getByRole("textbox", { name: "Custom CSS" });
    await css.fill(".thread { color: blue; }");
    await act(async () => {
      view.panel
        .querySelector<HTMLElement>(".mh-set-appearance-foot > button:last-of-type")!
        .click();
    });
    await expect.element(name).toHaveAccessibleDescription(/has different custom CSS/);

    await css.fill(".thread { color: red; }");

    await expect.element(name).not.toHaveAttribute("aria-invalid");
  });

  it("explains a value that is not a color once the field is left", async () => {
    await using _view = await renderPanel();
    const hex = page.getByRole("textbox", { name: "Accent hex value" });
    await hex.fill("blurple");
    await expect.element(hex).not.toHaveAttribute("aria-invalid");
    await userEvent.tab();

    await expect.element(hex).toHaveAttribute("aria-invalid", "true");
    await expect.element(hex).toHaveAccessibleDescription(/^That is not a color\./);
    await hex.fill("#2a5cd8");
    await expect.element(hex).not.toHaveAttribute("aria-invalid");
  });
});
