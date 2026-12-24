import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import "../../index.css";
import { SidebarProvider } from "../ui/sidebar";
import { SettingsSidebarNav, type SettingsNavSheet } from "./SettingsSidebarNav";
import type { SettingsSearchItem } from "./settingsSearch";

vi.mock("./useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => [
    { id: "theme", title: "Theme", to: "/settings/appearance" },
  ],
}));

// The pane itself has its own tests; here it only needs to be found in the page.
vi.mock("./SettingsResults", () => ({
  SettingsResults: ({ results }: { results: readonly SettingsSearchItem[] }) => (
    <div role="grid" id="settings-search-results" aria-label="Search results">
      {results.map((item) => (
        <div key={item.id} role="row" id={`settings-search-result-${item.id}`}>
          <span role="gridcell">{item.id}</span>
        </div>
      ))}
    </div>
  ),
}));
vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

it("ignores composing keys in the search", async () => {
  await page.viewport(1280, 800);
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" />
    </SidebarProvider>,
    { router: "/settings/general" },
  );
  const search = page.getByRole("combobox", { name: "Search settings" });
  await search.fill("theme");
  await expect.element(page.getByRole("option", { name: /Theme/ })).toBeVisible();

  for (const composition of [
    { key: "Enter", isComposing: true, keyCode: 13 },
    { key: "Enter", isComposing: false, keyCode: 229 },
    { key: "Escape", isComposing: true, keyCode: 27 },
    { key: "Escape", isComposing: false, keyCode: 229 },
    { key: "ArrowDown", isComposing: true, keyCode: 40 },
    { key: "ArrowUp", isComposing: true, keyCode: 38 },
  ]) {
    const event = new KeyboardEvent("keydown", { ...composition, bubbles: true, cancelable: true });
    await act(() => search.element().dispatchEvent(event));
    expect(event.defaultPrevented, JSON.stringify(composition)).toBe(false);
    expect(screen.router?.state.location.pathname).toBe("/settings/general");
    await expect.element(search).toHaveValue("theme");
  }

  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/appearance"),
  );
  await expect.element(search).toHaveValue("");
});

it("clears the search with Escape on its Clear button without leaving Settings", async () => {
  await page.viewport(1280, 800);
  await using _screen = await renderNav();
  let documentEscapes = 0;
  const countEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") documentEscapes += 1;
  };
  document.addEventListener("keydown", countEscape);
  using _listener = {
    [Symbol.dispose]: () => document.removeEventListener("keydown", countEscape),
  };
  const search = page.getByRole("combobox", { name: "Search settings" });
  await search.fill("theme");
  await userEvent.keyboard("{Tab}");
  await expect.element(page.getByRole("button", { name: "Clear settings search" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();
  expect(documentEscapes).toBe(0);
});

function renderNav(
  sheet: SettingsNavSheet = "closed",
  onSheetChange?: (sheet: SettingsNavSheet) => void,
) {
  return render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav
        pathname="/settings/general"
        sheet={sheet}
        {...(onSheetChange ? { onSheetChange } : {})}
      />
    </SidebarProvider>,
    { router: "/settings/general" },
  );
}

it("marks the sub-page a deep link leads to and lets its entry open the parent", async () => {
  await page.viewport(1280, 800);
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/browser" />
    </SidebarProvider>,
    { router: "/settings/browser" },
  );
  const owner = page.getByRole("button", { name: "Workspace", exact: true });
  await expect
    .element(page.getByRole("button", { name: "Browser", exact: true }))
    .toHaveAttribute("aria-current", "page");
  await expect.element(owner).not.toHaveAttribute("aria-current");
  expect(document.querySelectorAll("[data-settings-section][aria-current]")).toHaveLength(1);
  await userEvent.click(owner);
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/settings/projects"));
});

it("shows results in place of the page on a wide window, counted in the sidebar", async () => {
  await page.viewport(1280, 800);
  const host = document.body.appendChild(document.createElement("div"));
  using _host = { [Symbol.dispose]: () => host.remove() };
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" resultsHost={host} />
    </SidebarProvider>,
    { router: "/settings/general" },
  );
  const search = page.getByRole("combobox", { name: "Search settings" });
  await search.fill("theme");
  await expect.element(search).toHaveAttribute("aria-controls", "settings-search-results");
  await expect
    .element(search)
    .toHaveAttribute("aria-activedescendant", "settings-search-result-theme");
  expect(host.querySelector("#settings-search-results")).not.toBeNull();
  expect(page.getByRole("option").query()).toBeNull();
  await expect
    .element(page.getByRole("button", { name: "Appearance 1 match" }))
    .toHaveAttribute("data-match");

  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/appearance"),
  );
  await expect.element(search).toHaveValue("");
  expect(host.childElementCount).toBe(0);
});

it("keeps results in the sheet on a narrow window", async () => {
  await page.viewport(390, 800);
  const host = document.body.appendChild(document.createElement("div"));
  using _host = { [Symbol.dispose]: () => host.remove() };
  await using _screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" sheet="search" resultsHost={host} />
    </SidebarProvider>,
    { router: "/settings/general" },
  );
  await page.getByRole("combobox", { name: "Search settings" }).fill("theme");
  await expect.element(page.getByRole("option", { name: /Theme/ })).toBeVisible();
  expect(host.childElementCount).toBe(0);
});

it("brings the open page's entry into view when a link leads to it", async () => {
  await page.viewport(1100, 480);
  const at = (pathname: string) => (
    <SidebarProvider defaultOpen className="h-dvh min-h-0">
      <SettingsSidebarNav pathname={pathname} />
    </SidebarProvider>
  );
  await using screen = await render(at("/settings/general"), { router: "/settings/general" });
  const last = page.getByRole("button", { name: "About" });
  const shown = () => {
    const row = last.element().getBoundingClientRect();
    return row.top >= 0 && row.bottom <= window.innerHeight;
  };
  expect(shown()).toBe(false);

  await screen.rerender(at("/settings/about"));
  await vi.waitFor(() => expect(shown()).toBe(true));
});

it("covers a narrow page only while its list is open, and closes when a page is chosen", async () => {
  await page.viewport(390, 800);
  const onSheetChange = vi.fn<(sheet: SettingsNavSheet) => void>();
  await using screen = await renderNav("closed", onSheetChange);
  expect(page.getByRole("button", { name: "About" }).query()).toBeNull();

  await screen.rerender(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" sheet="list" onSheetChange={onSheetChange} />
    </SidebarProvider>,
  );
  await userEvent.click(page.getByRole("button", { name: "About" }));
  expect(onSheetChange).toHaveBeenCalledWith("closed");
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/settings/about"));
});
