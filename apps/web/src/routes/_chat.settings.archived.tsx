import { createFileRoute, redirect } from "@tanstack/react-router";

import { ArchivedThreadsPanel } from "../components/settings/ArchivedThreadsPanel";

export const Route = createFileRoute("/_chat/settings/archived")({
  validateSearch: (raw: Record<string, unknown>): { manage?: boolean } =>
    raw.manage === true ? { manage: true } : {},
  beforeLoad: ({ search }) => {
    // A machine or checkout can be narrower than the logical project filter.
    if (search.manage || search.machine || search.checkout) return;
    throw redirect({
      to: "/runs",
      search: {
        view: "history",
        filter: "archived",
        ...(search.project ? { project: search.project } : {}),
      },
      replace: true,
    });
  },
  component: ArchivedThreadsPanel,
});
