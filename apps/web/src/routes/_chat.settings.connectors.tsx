import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/settings/connectors")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/projects", search: true, hash: true, replace: true });
  },
});
