import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { expect, it } from "vite-plus/test";

import { chatRouteLocation } from "./mainAppLocation";

it.each([
  ["/runs", false],
  ["/environment/thread", false],
  ["/settings/general#startup", null],
  ["/usage", null],
  ["/draft/current", false],
  ["/draft/other#home", true],
] as const)("keeps Home on the active match until %s commits", async (href, destination) => {
  const root = createRootRoute({ beforeLoad: ({ location }) => chatRouteLocation(location) });
  const draft = createRoute({ getParentRoute: () => root, path: "draft/$draftId" });
  const other = createRoute({ getParentRoute: () => root, path: "$" });
  const router = createRouter({
    routeTree: root.addChildren([draft, other]),
    history: createMemoryHistory({ initialEntries: ["/draft/current#home"] }),
  });
  await router.load();
  const currentHome = () => {
    const context = router.state.matches[0]?.context;
    return context && "draftHome" in context ? context.draftHome : undefined;
  };
  const pending: Array<boolean | null | undefined> = [];
  using _listener = {
    [Symbol.dispose]: router.subscribe("onBeforeNavigate", () => {
      pending.push(currentHome());
    }),
  };
  await router.navigate({ href });
  expect(pending).toEqual([true]);
  expect(currentHome()).toBe(destination);
});
