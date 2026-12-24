import { createFileRoute } from "@tanstack/react-router";
import { ToolsSettings } from "../components/settings/ToolsSettings";
import {
  retainToolConversation,
  validateToolsSearch,
} from "../components/settings/toolConversations.logic";

function SettingsToolsRoute() {
  const search = Route.useSearch();
  return <ToolsSettings env={search.env ?? search.machine} thread={search.thread} />;
}

export const Route = createFileRoute("/_chat/settings/tools")({
  validateSearch: validateToolsSearch,
  search: { middlewares: [retainToolConversation] },
  component: SettingsToolsRoute,
});
