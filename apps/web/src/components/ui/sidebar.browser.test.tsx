import { page, userEvent } from "vite-plus/test/browser";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { SidebarProvider, SidebarTrigger } from "./sidebar";

it("restores collapsed and expanded desktop state after remounting", async () => {
  await page.viewport(1280, 800);
  const storageKey = "sidebar_persistence_test";
  localStorage.removeItem(storageKey);
  const layout = () => (
    <SidebarProvider storageKey={storageKey}>
      <SidebarTrigger />
    </SidebarProvider>
  );
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(trigger);
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  }
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(trigger);
  }
  await using screen = await render(layout(), { router: false /* no routes involved */ });
  await expect
    .element(screen.getByRole("button", { name: "Toggle Sidebar" }))
    .toHaveAttribute("aria-pressed", "true");
  localStorage.removeItem(storageKey);
});
it("starts collapsed in a compact window without changing what is saved for a wide one", async () => {
  const storageKey = "sidebar_compact_test";
  localStorage.removeItem(storageKey);
  await page.viewport(900, 800);
  await using screen = await render(
    <SidebarProvider
      storageKey={storageKey}
      compactQuery="(min-width: 768px) and (max-width: 999px)"
    >
      <SidebarTrigger />
    </SidebarProvider>,
    { router: false /* no routes involved */ },
  );
  const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  await page.viewport(1280, 800);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");

  await page.viewport(900, 800);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  await userEvent.click(trigger);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(trigger);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  expect(localStorage.getItem(storageKey)).not.toBe("false");

  await page.viewport(1280, 800);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
  localStorage.removeItem(storageKey);
});
