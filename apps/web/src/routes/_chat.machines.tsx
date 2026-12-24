import { createFileRoute, redirect } from "@tanstack/react-router";
import { MachinesPage } from "../components/machines/MachinesPage";
import { isMachineWorkspace, machineSearch } from "../components/machines/machineNavigation";

export const Route = createFileRoute("/_chat/machines")({
  validateSearch: machineSearch,
  beforeLoad: ({ search, location }) => {
    const workspace = isMachineWorkspace(search.view);
    if (workspace && !Object.hasOwn(location.search, "project")) return;
    throw redirect({
      to: workspace ? "/machines" : "/settings/connections",
      search: machineSearch({ ...location.search }),
      state: true,
      hash: true,
      replace: true,
    });
  },
  component: MachineWorkspaceRoute,
});

function MachineWorkspaceRoute() {
  return <MachinesPage search={Route.useSearch()} />;
}
