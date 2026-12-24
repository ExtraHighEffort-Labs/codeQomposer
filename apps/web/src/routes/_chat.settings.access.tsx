import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/settings/access")({
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/settings/connections",
      search: { ...location.search, view: "access" },
      hash: true,
      replace: true,
    });
  },
});
