import {
  type AnyRoute,
  type AnyRouter,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { Route as SettingsRoute } from "../../routes/_chat.settings";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { SidebarProvider } from "../ui/sidebar";
import { AdvancedSettings } from "./AdvancedSettings";
import { FeaturesSettingsPanel } from "./FeaturesSettings";
import { SettingsPageContainer, SettingsSearchTarget, SettingsSection } from "./settingsLayout";

const featureStore = vi.hoisted(() => {
  const focused = {
    design: false,
    swarm: false,
    knowledge: false,
    roles: false,
    studioRoom: false,
    workflows: false,
    automations: false,
  };
  const listeners = new Set<() => void>();
  const store = {
    current: focused,
    reset: () => {
      store.current = focused;
    },
    save: (patch: Partial<typeof focused>) => {
      store.current = { ...store.current, ...patch };
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return store;
});
vi.mock(import("../../state/features"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await original()),
    useFeatureSettings: () => ({
      features: useSyncExternalStore(featureStore.subscribe, () => featureStore.current),
      canEdit: true,
      pending: false,
      save: featureStore.save,
    }),
  };
});
vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));
vi.mock("../clerk/T3ConnectSidebarSignIn", () => ({
  T3ConnectSidebarSignIn: () => null,
  T3ConnectSidebarAvatar: () => null,
}));
vi.mock("./useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => [
    { id: "time-format", title: "Time format", to: "/settings/general" },
    { id: "folded-row", title: "Folded choice", to: "/settings/general" },
    { id: "unscrolled", title: "Plain anchor", to: "/settings/general" },
    { id: "theme", title: "Theme", to: "/settings/appearance" },
    { id: "browser-preview-position", title: "Preview position", to: "/settings/browser" },
    { id: "feature-swarm", title: "Swarm", to: "/settings/features", feature: "swarm" },
  ],
}));

function GeneralPage() {
  return (
    <SettingsPageContainer>
      <SettingsSection title="Language">
        <SettingsSearchTarget id="time-format">Time format</SettingsSearchTarget>
        {/* Reached by its id alone, so nothing clears its hash from the address. */}
        <div id="unscrolled" tabIndex={-1}>
          Plain anchor
        </div>
        <AdvancedSettings targetIds={["folded-row"]}>
          <SettingsSearchTarget id="folded-row">Folded choice</SettingsSearchTarget>
        </AdvancedSettings>
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function AppearancePage() {
  return (
    <SettingsPageContainer>
      <SettingsSection title="Theme">
        <SettingsSearchTarget id="theme">Theme library</SettingsSearchTarget>
      </SettingsSection>
    </SettingsPageContainer>
  );
}

/** Holds the last page back, as one whose code is not loaded yet is. */
const held: { until: Promise<void> } = { until: Promise.resolve() };

function createSettingsRouter(entry: string): AnyRouter {
  const root = createRootRoute({ component: Outlet });
  const chat = createRoute({ getParentRoute: () => root, id: "_chat", component: Outlet });
  const settings: AnyRoute = SettingsRoute.update({
    id: "/settings",
    path: "/settings",
    getParentRoute: () => chat,
  } as never);
  const pages = [
    createRoute({ getParentRoute: () => settings, path: "/general", component: GeneralPage }),
    createRoute({ getParentRoute: () => settings, path: "/appearance", component: AppearancePage }),
    createRoute({
      getParentRoute: () => settings,
      path: "/features",
      component: FeaturesSettingsPanel,
    }),
    createRoute({
      getParentRoute: () => settings,
      path: "/keybindings",
      loader: () => held.until,
      component: () => <SettingsPageContainer>Shortcuts</SettingsPageContainer>,
    }),
  ];
  return createRouter({
    routeTree: root.addChildren([chat.addChildren([settings.addChildren(pages)])]),
    history: createMemoryHistory({ initialEntries: [entry] }),
    disableGlobalCatchBoundary: true,
  });
}

async function renderSettings(entry = "/settings/general", width = 390) {
  await page.viewport(width, 800);
  featureStore.reset();
  const router = createSettingsRouter(entry);
  const screen = await render(
    <SidebarProvider defaultOpen>
      <RouterProvider router={router} />
      <ConfirmDialogHost />
    </SidebarProvider>,
    { router: false },
  );
  await expect.element(page.getByRole("heading", { name: "General", level: 1 })).toBeVisible();
  return { router, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
}

const opener = () => page.getByRole("button", { name: "All settings General" });
const search = () => page.getByRole("combobox", { name: "Search settings" });
const settingsDialog = () => page.getByRole("dialog", { name: "Settings" });

async function openSheet() {
  await userEvent.click(opener());
  await expect.element(search()).toBeVisible();
}

async function chooseResult(query: string) {
  await search().fill(query);
  await userEvent.keyboard("{Enter}");
}

/** A key press goes out to the browser and back, past the frame where a late focus change lands. */
async function expectFocusToStayOn(id: string) {
  await expect.poll(() => document.activeElement?.id).toBe(id);
  await userEvent.keyboard("{Shift}");
  expect(document.activeElement?.id).toBe(id);
  await expect.element(search()).not.toBeInTheDocument();
}

it("grows its text with the interface font size", async () => {
  await using _settings = await renderSettings();
  const root = document.documentElement;
  const previous = root.style.fontSize;
  using _size = { [Symbol.dispose]: () => void (root.style.fontSize = previous) };
  const sizes = () =>
    [
      page.getByRole("heading", { name: "General", level: 1 }),
      page.getByRole("heading", { name: "Language", level: 2 }),
      page.getByRole("button", { name: "Advanced" }),
    ].map((text) => Number.parseFloat(getComputedStyle(text.element()).fontSize));
  root.style.fontSize = "16px";
  const before = sizes();

  root.style.fontSize = "20px";

  expect(sizes()).toEqual(before.map((size) => size * 1.25));
});

it("names the page on screen while the next one loads, then brings it in from its side", async () => {
  const loaded = Promise.withResolvers<void>();
  held.until = loaded.promise;
  await using settings = await renderSettings();
  const from = () =>
    document.querySelector<HTMLElement>(".mh-set-main")!.style.getPropertyValue("--motion-from-y");
  void settings.router.navigate({ to: "/settings/keybindings" });
  await expect.poll(() => settings.router.state.location.pathname).toBe("/settings/keybindings");
  await expect.element(page.getByText("Plain anchor")).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "General", level: 1 })).toBeVisible();
  loaded.resolve();
  await expect
    .element(page.getByRole("heading", { name: "Keyboard shortcuts", level: 1 }))
    .toBeVisible();
  expect(from()).toBe("1");
  await settings.router.navigate({ to: "/settings/general" });
  await expect.element(page.getByRole("heading", { name: "General", level: 1 })).toBeVisible();
  expect(from()).toBe("-1");
});

it("sizes no settings text in pixels, which the interface font size cannot reach", () => {
  const sheets = import.meta.glob<string>("../../styles/settings*.css", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  expect(Object.keys(sheets).length).toBeGreaterThan(1);
  for (const [path, css] of Object.entries(sheets)) {
    expect(css.match(/font-size:\s*[\d.]+px/g) ?? [], path).toEqual([]);
  }
});

describe("Settings from the keyboard as it opens", () => {
  it("returns focus to the page after restoring removes the button that opened the dialog", async () => {
    const previous = getClientSettings();
    using cleanup = new DisposableStack();
    cleanup.defer(() => __setClientSettingsForTests(previous));
    __setClientSettingsForTests({ ...previous, interfaceDensity: "comfortable" });
    using _save = vi
      .spyOn(ensureLocalApi().persistence, "setClientSettings")
      .mockResolvedValue(undefined);
    await using settings = await renderSettings("/settings/general", 1280);
    await settings.router.navigate({ to: "/settings/appearance" });
    const restore = page.getByRole("button", { name: "Restore defaults", exact: true });
    await restore.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(restore).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(restore).not.toBeInTheDocument();
    await expect.element(page.getByRole("heading", { name: "Appearance", level: 1 })).toHaveFocus();
  });

  it.each([1280, 390])("opens its search on / at %ipx wide", async (width) => {
    await using _settings = await renderSettings("/settings/general", width);
    await expect.element(settingsDialog()).toHaveFocus();

    await userEvent.keyboard("/");

    await expect.element(search()).toHaveFocus();
  });

  it("changes a device preference from search without opening the result's page", async () => {
    const previous = getClientSettings();
    using cleanup = new DisposableStack();
    cleanup.defer(() => __setClientSettingsForTests(previous));
    __setClientSettingsForTests({ ...previous, browserPreviewPosition: "beside" });
    using _save = vi
      .spyOn(ensureLocalApi().persistence, "setClientSettings")
      .mockResolvedValue(undefined);
    await using settings = await renderSettings("/settings/general", 1280);
    await search().fill("preview");
    const position = page.getByRole("combobox", { name: "Preview position" });
    await position.click();
    await page.getByRole("option", { name: "Expanded" }).click();
    await expect.element(position).toHaveTextContent("Expanded");
    expect(getClientSettings().browserPreviewPosition).toBe("expanded");
    expect(settings.router.state.location.pathname).toBe("/settings/general");
    await expect.element(search()).toHaveValue("preview");
  });

  it("keeps the open page while searching, then focuses the chosen setting on another page", async () => {
    await using settings = await renderSettings("/settings/general", 1280);
    const row = page.getByText("Plain anchor").element();
    await search().fill("theme");
    await expect
      .element(page.getByRole("heading", { name: "Search results", level: 1 }))
      .toBeVisible();
    expect(row.isConnected).toBe(true);
    expect(row.checkVisibility()).toBe(false);
    await userEvent.keyboard("{Escape}");
    await expect.element(search()).toHaveFocus();
    expect(row.checkVisibility()).toBe(true);
    expect(settings.router.state.location.pathname).toBe("/settings/general");

    await chooseResult("theme");
    await expect.element(page.getByText("Theme library")).toHaveFocus();
    expect(settings.router.state.location.pathname).toBe("/settings/appearance");
    await expect.element(search()).toHaveValue("");
    await userEvent.click(page.getByRole("button", { name: "Back to search results" }));
    await expect.element(search()).toHaveValue("theme");
    await expect.element(search()).toHaveFocus();
    await expect
      .element(search())
      .toHaveAttribute("aria-activedescendant", "settings-search-result-theme");
    await vi.waitFor(() =>
      expect(settings.router.state.location.pathname).toBe("/settings/general"),
    );
  });

  it("enables a feature from its search result, then turns it off again on its page", async () => {
    await using settings = await renderSettings("/settings/general", 1280);
    await search().fill("swarm");
    const enable = page.getByRole("button", { name: "Enable Swarm" });
    await enable.click();
    await expect.element(enable).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Swarm", exact: true })).toHaveFocus();
    expect(settings.router.state.location.pathname).toBe("/settings/general");

    await userEvent.keyboard("{Enter}");
    const swarm = page.getByRole("checkbox", { name: "Swarm" });
    await expect.element(swarm).toHaveFocus();
    await expect.element(swarm).toHaveAttribute("aria-checked", "true");
    expect(settings.router.state.location.pathname).toBe("/settings/features");
    await userEvent.keyboard(" ");
    await expect.element(swarm).toHaveAttribute("aria-checked", "false");
  });

  it("leaves on Escape", async () => {
    await using _settings = await renderSettings("/settings/general", 1280);
    await expect.element(settingsDialog()).toHaveFocus();

    await userEvent.keyboard("{Escape}");

    await expect.element(settingsDialog()).not.toBeInTheDocument();
  });
});

it("keeps its navigation beside the page from 620px wide", async () => {
  await using _settings = await renderSettings("/settings/general", 620);

  await expect.element(search()).toBeVisible();
  await expect.element(opener()).not.toBeInTheDocument();
});

describe("Settings on a narrow window", () => {
  it("covers the page with its navigation below 620px wide", async () => {
    await using _settings = await renderSettings("/settings/general", 619);
    await expect.element(search()).not.toBeInTheDocument();

    await openSheet();
  });

  it("closes only the sheet on Escape and returns to the button that opened it", async () => {
    await using _settings = await renderSettings();
    await openSheet();

    await userEvent.keyboard("{Escape}");

    await expect.element(opener()).toHaveFocus();
    await expect.element(settingsDialog()).toBeVisible();
    await expect.element(search()).not.toBeInTheDocument();
  });

  it("closes only the sheet from the button at its head", async () => {
    await using _settings = await renderSettings();
    await openSheet();
    expect(page.getByRole("button", { name: "Back", exact: true }).query()).toBeNull();

    await userEvent.click(page.getByRole("button", { name: "Back to General" }));

    await expect.element(opener()).toHaveFocus();
    await expect.element(settingsDialog()).toBeVisible();
    await expect.element(search()).not.toBeInTheDocument();
  });

  it("names the page it opened when one is chosen from the list", async () => {
    await using settings = await renderSettings();
    await openSheet();

    await userEvent.click(page.getByRole("button", { name: "Appearance" }));

    await expect
      .element(page.getByRole("button", { name: "All settings Appearance" }))
      .toHaveFocus();
    expect(settings.router.state.location.pathname).toBe("/settings/appearance");
  });

  it.each([
    { where: "on the open page", query: "time format", id: "time-format" },
    { where: "inside a closed fold", query: "folded", id: "folded-row" },
    { where: "on another page", query: "theme", id: "theme" },
  ])("puts focus on a search result $where and marks it", async ({ query, id }) => {
    await using _settings = await renderSettings();
    await openSheet();

    await chooseResult(query);

    await expectFocusToStayOn(id);
    expect(document.activeElement?.classList).toContain("settings-search-target-pulse");
    await userEvent.click(page.getByRole("button", { name: "Back to search results" }));
    await expect.element(search()).toHaveValue(query);
    await expect.element(search()).toHaveFocus();
    await expect
      .element(search())
      .toHaveAttribute("aria-activedescendant", `settings-search-result-${id}`);
  });

  it("puts focus on a search result that is already in the address", async () => {
    await using settings = await renderSettings("/settings/general#unscrolled");
    await openSheet();

    await chooseResult("plain anchor");

    expect(settings.router.state.location.hash).toBe("unscrolled");
    await expectFocusToStayOn("unscrolled");
  });
});
