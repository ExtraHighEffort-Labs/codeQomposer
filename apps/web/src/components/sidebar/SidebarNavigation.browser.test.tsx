import "~/index.css";

import { useSortable } from "@dnd-kit/sortable";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useRightPanelStore } from "../../rightPanelStore";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { AppSidebarLayout } from "../AppSidebarLayout";

const useFeatureStore = await vi.hoisted(async () => {
  const [{ create }, contracts] = await Promise.all([
    import("zustand"),
    import("@t3tools/contracts"),
  ]);
  return create(() => contracts.ALL_FEATURES);
});
vi.mock("../../state/features", async (original) => ({
  ...(await original<typeof import("../../state/features")>()),
  useFeatures: () => useFeatureStore(),
}));
vi.mock("@dnd-kit/sortable", { spy: true });
vi.mock("../../hooks/useNowMinute", { spy: true });
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

function Shell() {
  return <AppSidebarLayout>{null}</AppSidebarLayout>;
}

it("keeps sidebar choices across routes and panels without re-indexing unchanged rows", async () => {
  await page.viewport(1280, 800);
  using stack = new DisposableStack();
  const settings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(settings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, projectFoldersEnabled: false });
  const thread = threadWithHistory("navigation", 1);
  using _environment = installFakeEnvironment([thread], {
    settings: { defaultThreadEnvMode: "local" },
    capabilities: { issues: true },
    acceptCommands: true,
  });
  vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
  const root = createRootRoute({ component: Shell });
  const routes = [
    "/",
    "/runs",
    "/settings/general",
    "/usage",
    "/pull-requests",
    "/issues",
    "/workflows",
    "/draft/$draftId",
    "/$environmentId/$threadId",
  ].map((path) => createRoute({ getParentRoute: () => root, path }));
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await using screen = await render(
    <AppAtomRegistryProvider>
      <RouterProvider router={router} />
    </AppAtomRegistryProvider>,
    // Use real route matches so Settings changes the modal state.
    { router: false },
  );
  const rail = screen.getByRole("navigation", { name: "Navigation" });
  const toggle = rail.getByRole("button", { name: "Projects", exact: true });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  const row = screen.getByTestId("sidebar-row-card");
  await expect.element(row).toBeVisible();
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const key = scopedThreadKey(ref);
  const renders = () => vi.mocked(useSortable).mock.calls.filter(([row]) => row.id === key).length;
  const before = renders();
  expect(before).toBeGreaterThan(0);

  await expect.element(rail.getByRole("button", { name: "Source Control" })).toBeVisible();
  const footer = screen.container.querySelector('[data-postcard-chrome="foot"]');
  expect(footer).not.toBeNull();
  expect(footer?.querySelector('[data-sidebar="menu"] > *')).toBeNull();
  for (const [name, path, activeButton] of [
    ["Conversations", "/runs", "Conversations"],
    ["Settings", "/settings/general", "Settings"],
    ["Source Control", "/pull-requests", "Source Control"],
    ["Issues", "/issues", "Source Control"],
    ["Workflows", "/workflows", "Workflows"],
    ["Home", "/", "Home"],
  ] as const) {
    const button = rail.getByRole("button", { name: activeButton, exact: true });
    if (name === activeButton) await button.click();
    else await router.navigate({ href: path });
    if (name !== "Home") await vi.waitFor(() => expect(router.state.location.pathname).toBe(path));
    await expect.element(button).toHaveAttribute("aria-current", "page");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    expect(renders(), name).toBe(before);
  }

  const optional = rail.getByRole("button", { name: /^(Workflows|Automations)$/ });
  await act(() => useFeatureStore.setState({ workflows: false, automations: false }));
  await expect.element(optional).not.toBeInTheDocument();
  await expect
    .element(rail.getByRole("button", { name: "Conversations", exact: true }))
    .toBeVisible();
  await expect.element(row).toBeVisible();
  await act(() => useFeatureStore.setState({ workflows: true, automations: true }));
  await vi.waitFor(() => expect(optional.elements()).toHaveLength(2));

  await row.click();
  await expect.element(row).toHaveAttribute("aria-current", "page");
  const panels = useRightPanelStore.getState();
  stack.defer(() => panels.removeThread(ref));
  stack.defer(() => removeLocalStorageItem("chat_thread_sidebar_open"));
  await act(() => panels.open(ref, "preview"));
  expect(
    rail
      .getByRole("button", { name: "Conversations", exact: true })
      .element()
      .getAttribute("aria-current"),
  ).toBe("page");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await act(() => panels.close(ref));
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await act(() => panels.open(ref, "files"));
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await act(() => panels.open(ref, "preview"));
  await toggle.click();
  await act(() => {
    panels.open(ref, "diff");
    panels.setMaximized(ref, true);
  });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  const conversations = rail.getByRole("button", { name: "Conversations", exact: true });
  await conversations.click();
  await expect.element(conversations).toHaveAttribute("aria-current", "page");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await vi.waitFor(() => expect(router.state.location.search).toMatchObject({ view: "history" }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/runs"));
  await expect.element(conversations).toHaveAttribute("aria-current", "page");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
});
