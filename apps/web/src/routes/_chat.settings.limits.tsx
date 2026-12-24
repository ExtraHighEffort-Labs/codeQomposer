import { createFileRoute } from "@tanstack/react-router";
import { redirectToProviderView } from "../components/settings/UsageNavigation";

export const Route = createFileRoute("/_chat/settings/limits")({
  beforeLoad: () => redirectToProviderView("limits"),
});
