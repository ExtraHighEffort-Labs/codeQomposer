import { createMemoryHistory } from "@tanstack/react-router";
import { expect, it } from "vite-plus/test";

import { getRouter } from "~/router";
import { projectKeyFromPath, projectKeyToPath } from "~/sidebarProjectGrouping";

/** The folder key the overview receives after its address goes through the app's router. */
function throughRouter(projectKey: string) {
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  const location = router.buildLocation({
    to: "/projects/$projectKey",
    params: { projectKey: projectKeyToPath(projectKey) },
  });
  const params = router.matchRoutes(location).at(-1)?.params as { projectKey: string };
  return { pathname: location.pathname, received: projectKeyFromPath(params.projectKey) };
}

// The sidebar, the command palette and a draft open the overview by the folder's own key.
it("keeps No project's key through the overview's address", () => {
  expect(throughRouter("\0no-project")).toEqual({
    pathname: "/projects/~no-project",
    received: "\0no-project",
  });
});

it("keeps a project's own key, with its path, through the overview's address", () => {
  const key = "local:c:\\work\\receipts";
  expect(throughRouter(key).received).toBe(key);
  expect(throughRouter("github.com/example/shared-notes").received).toBe(
    "github.com/example/shared-notes",
  );
});
