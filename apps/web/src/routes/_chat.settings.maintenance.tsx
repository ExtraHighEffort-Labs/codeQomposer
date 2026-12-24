import { createFileRoute, redirect } from "@tanstack/react-router";
import { MaintenanceSettingsPanel } from "../components/settings/SettingsPanels";

export const Route = createFileRoute("/_chat/settings/maintenance")({
  beforeLoad: ({ location }) => {
    if (location.hash === "app-version") {
      throw redirect({ to: "/settings/about", search: true, hash: true, replace: true });
    }
    if (["app-updates", "update-track", "cli-command"].includes(location.hash)) {
      throw redirect({ to: "/settings/general", search: true, hash: true, replace: true });
    }
  },
  component: MaintenanceSettingsPanel,
});
