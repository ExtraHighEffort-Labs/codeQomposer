import { EnvironmentId } from "@t3tools/contracts";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import type { EnvironmentPresentation } from "~/state/environments";
import { render } from "../../../test/render";
import { LocalMachineRow } from "./SavedEnvironmentRows";
import { retainSettingsScope, validateSettingsRouteSearch } from "./settingsScopeNavigation";

const localId = EnvironmentId.make("local");

const localMachine: EnvironmentPresentation = {
  environmentId: localId,
  label: "Desk",
  displayUrl: "http://127.0.0.1:3773",
  relayManaged: false,
  pinned: false,
  entry: {
    target: new PrimaryConnectionTarget({
      environmentId: localId,
      label: "Desk",
      httpBaseUrl: "http://127.0.0.1:3773",
      wsBaseUrl: "ws://127.0.0.1:3773",
    }),
    profile: Option.none(),
    enabled: true,
  },
  connection: { phase: "connected", error: null, traceId: null },
  serverConfig: null,
  refusedRouteIds: [],
};

it("opens this machine's access while another machine is the settings scope", async () => {
  const root = createRootRoute();
  const settings = createRoute({
    getParentRoute: () => root,
    path: "settings",
    validateSearch: validateSettingsRouteSearch,
    search: { middlewares: [retainSettingsScope] },
  });
  const connections = createRoute({
    getParentRoute: () => settings,
    path: "connections",
    component: () => <LocalMachineRow environment={localMachine} primary />,
  });
  const access = createRoute({
    getParentRoute: () => settings,
    path: "access",
    component: () => <p>Access</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([settings.addChildren([connections, access])]),
    history: createMemoryHistory({
      initialEntries: ["/settings/connections?machine=remote&project=repository%3At3code"],
    }),
  });
  await router.load();
  await using _screen = await render(<RouterProvider router={router as never} />, {
    router: false,
  });

  await userEvent.click(page.getByRole("link", { name: "Sharing and access" }));

  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/access"));
  expect(router.state.location.search).toEqual({ machine: localId });
});
