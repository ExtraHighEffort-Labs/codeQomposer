import { expect, it } from "vite-plus/test";
import { validateSettingsRouteSearch } from "../settings/settingsScopeNavigation";
import {
  connectionViewForAnchor,
  legacyConnectionWorkspace,
  machineDestination,
  machineSearch,
  workspaceReturn,
} from "./machineNavigation";

it("keeps legacy machine project IDs out of the next Settings scope", () => {
  const legacy = {
    machine: "shop",
    project: "raw-id",
    thread: "plan",
    workspace: "harbor",
    view: "routes",
  } as const;
  const details = machineSearch(legacy);
  expect(legacyConnectionWorkspace(legacy)).toEqual(details);
  expect(legacyConnectionWorkspace(details)).toBeNull();
  expect(validateSettingsRouteSearch({ ...details })).toEqual({ machine: "shop" });
  expect(details.workspaceProject).toBe("raw-id");
  const scope = { machine: "shop", project: "repository:repo", checkout: "shop:/repo" };
  expect(legacyConnectionWorkspace(scope)).toBeNull();
  const routes = machineDestination(scope, "shop", "routes", undefined);
  expect(validateSettingsRouteSearch(routes.search)).toEqual(scope);
  expect(machineDestination(routes.search, "other", "access", undefined).search).toEqual({
    machine: "other",
    view: "access",
  });
});

it.each([
  ["harbor", "preview"],
  ["harbor", "files"],
  ["workspace", "terminal"],
] as const)(
  "returns to the same %s conversation and %s tool through connection details",
  (view, tool) => {
    const original = {
      machine: "shop",
      workspaceProject: "repo",
      thread: "plan",
      view,
      tool,
    };
    const state = { machineArrivalId: "handoff" };
    const routes = machineDestination(
      machineSearch({ ...original, file: "private/path", previewTabId: "private-tab" }),
      "shop",
      "routes",
      state.machineArrivalId,
    );
    expect(routes).toEqual({ search: { ...original, workspace: view, view: "routes" }, state });
    const back = machineDestination(
      routes.search,
      "shop",
      undefined,
      routes.state.machineArrivalId,
    );
    const details = back.search;
    expect(workspaceReturn(details, back.state.machineArrivalId)).toEqual({
      search: original,
      state,
    });
    expect(machineDestination(details, "other", "routes", back.state.machineArrivalId)).toEqual({
      search: { machine: "other", view: "routes" },
      state: {},
    });
  },
);

it("rejects incomplete and malformed workspace references", () => {
  const details = { machine: "shop", workspaceProject: "repo", thread: "plan" };
  expect(workspaceReturn(machineSearch({ ...details, machine: undefined }))).toBeNull();
  expect(workspaceReturn(machineSearch({ ...details, thread: ["plan"] }))).toBeNull();
  expect(
    workspaceReturn(machineSearch({ ...details, workspaceProject: "x".repeat(513) })),
  ).toBeNull();
  expect(
    machineSearch({ machine: "shop", view: "unknown", tool: "other", token: "discard" }),
  ).toEqual({ machine: "shop" });
  expect(connectionViewForAnchor("authorized-clients")).toBe("access");
  expect(connectionViewForAnchor("linked-environments")).toBeUndefined();
});
