import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { retainSettingsScope, validateSettingsRouteSearch } from "./settingsScopeNavigation";
import {
  providerViewSearch,
  redirectToProviderView,
  usageLimitsLink,
  validateProviderSearch,
} from "./UsageNavigation";
import { selectSingleEnvironmentScope } from "./settingsScopeAxis";
import { resolveSettingsScope } from "./settingsScope";

it("keeps the implicit Accounts machine across provider views and honors all-machine limits", () => {
  const environments = ["local", "remote"].map((label) => ({
    label,
    environmentId: EnvironmentId.make(label),
    connection: { phase: "connected" as const },
  }));
  const all = resolveSettingsScope({}, [], environments);
  const accounts = selectSingleEnvironmentScope({}, all, environments, "remote");
  const limits = providerViewSearch(accounts, "limits");
  expect(resolveSettingsScope(limits, [], environments).environmentIds).toEqual(["remote"]);
  const checkout = { ...accounts, project: "shop", checkout: "remote:/shop" };
  expect(providerViewSearch(checkout, "usage")).toEqual({ ...checkout, view: "usage" });
  expect(providerViewSearch(checkout)).toEqual(checkout);
  expect(resolveSettingsScope(providerViewSearch({}, "limits"), [], environments).kind).toBe("all");
  // A chat's usage link stays on its own machine, whichever one the main window shows.
  const fromChat = usageLimitsLink(EnvironmentId.make("remote"), null).search;
  expect(
    resolveSettingsScope(validateSettingsRouteSearch(fromChat), [], environments).environmentIds,
  ).toEqual(["remote"]);
});

it.each([
  [
    "/usage?environmentId=remote&instanceId=work#limits",
    "usage",
    "limits",
    { environmentId: "remote", instanceId: "work" },
  ],
  [
    "/settings/limits?machine=remote&project=shop#auto-resume-quota-guard",
    "limits",
    "auto-resume-quota-guard",
    { machine: "remote", project: "shop" },
  ],
] as const)("preserves the scope and section of %s", async (url, view, hash, search) => {
  const root = createRootRoute();
  const settings = createRoute({
    getParentRoute: () => root,
    path: "settings",
    validateSearch: validateSettingsRouteSearch,
    search: { middlewares: [retainSettingsScope] },
  });
  const providers = createRoute({
    getParentRoute: () => settings,
    path: "providers",
    validateSearch: validateProviderSearch,
  });
  const limits = createRoute({
    getParentRoute: () => settings,
    path: "limits",
    beforeLoad: () => redirectToProviderView("limits"),
  });
  const usage = createRoute({
    getParentRoute: () => root,
    path: "usage",
    beforeLoad: () => redirectToProviderView("usage"),
  });
  const router = createRouter({
    routeTree: root.addChildren([settings.addChildren([providers, limits]), usage]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  await router.load();
  const redirect = router.state.redirect!.options;
  expect(redirect.replace).toBe(true);
  await router.navigate(redirect);
  expect(router.state.location).toMatchObject({
    pathname: "/settings/providers",
    hash,
    search: { ...search, view },
  });
});
