import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/settings/diffs")({
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/settings/source-control",
      search: true,
      hash: location.hash || "diffs",
      replace: true,
    });
  },
});
