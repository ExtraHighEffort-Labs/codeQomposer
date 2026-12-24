import { createFileRoute, redirect } from "@tanstack/react-router";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { DevicesSettingsPanel } from "../components/settings/IntegrationsSettings";

export const Route = createFileRoute("/_chat/settings/devices")({
  // Device hubs pair with hosted mobile services that a build without cloud configuration lacks.
  beforeLoad: () => {
    if (!hasCloudPublicConfig()) {
      throw redirect({ to: "/settings/general", replace: true });
    }
  },
  component: DevicesSettingsPanel,
});
