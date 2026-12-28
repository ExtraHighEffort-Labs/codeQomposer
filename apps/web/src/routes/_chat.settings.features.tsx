import { createFileRoute } from "@tanstack/react-router";

import { FeaturesSettingsPanel } from "../components/settings/FeaturesSettings";

export const Route = createFileRoute("/_chat/settings/features")({
  component: FeaturesSettingsPanel,
});
