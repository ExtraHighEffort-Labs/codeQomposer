import { createFileRoute } from "@tanstack/react-router";
import { ConnectionsSettings } from "../components/settings/ConnectionsSettings";
import { machineDetailsSearch } from "../components/machines/machineNavigation";
import { redirectConnectionsEntry } from "../components/settings/settingsScopeNavigation";

export const Route = createFileRoute("/_chat/settings/connections")({
  validateSearch: machineDetailsSearch,
  beforeLoad: redirectConnectionsEntry,
  component: SettingsConnectionsRoute,
});

function SettingsConnectionsRoute() {
  return <ConnectionsSettings search={Route.useSearch()} />;
}
