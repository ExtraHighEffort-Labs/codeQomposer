import { createFileRoute } from "@tanstack/react-router";

import { InstructionsSettingsPanel } from "../components/settings/InstructionsSettings";

export const Route = createFileRoute("/_chat/settings/instructions")({
  component: InstructionsSettingsPanel,
});
