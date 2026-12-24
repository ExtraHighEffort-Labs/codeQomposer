import { createFileRoute, redirect } from "@tanstack/react-router";
import { scheduledTaskDestination } from "../components/automations/Almanac.logic";
import { validateScheduledTasksSearch } from "../components/settings/scheduledTasksSettings.logic";

export const Route = createFileRoute("/_chat/settings/scheduled-tasks")({
  validateSearch: validateScheduledTasksSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/automations", search: scheduledTaskDestination(search), replace: true });
  },
});
