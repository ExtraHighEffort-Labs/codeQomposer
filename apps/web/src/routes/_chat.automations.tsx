import { createFileRoute } from "@tanstack/react-router";
import { AlmanacPage } from "../components/automations/AlmanacPage";
import type { AlmanacView } from "../components/automations/AlmanacTypes";
import {
  validateSettingsScopeSearch,
  type SettingsScopeSearch,
} from "../components/settings/settingsScope";

interface AlmanacSearch extends SettingsScopeSearch {
  listMachine?: string | undefined;
  editor?: "new" | "edit" | undefined;
  task?: string | undefined;
  view?: AlmanacView | undefined;
  run?: string | undefined;
}

function identifier(value: unknown) {
  return typeof value === "string" && value.length > 0 && value.length <= 512 ? value : undefined;
}

export const Route = createFileRoute("/_chat/automations")({
  validateSearch: ({
    task,
    view,
    run,
    editor,
    listMachine,
    ...scope
  }: Record<string, unknown>): AlmanacSearch => ({
    ...validateSettingsScopeSearch(scope),
    listMachine: identifier(listMachine),
    editor: editor === "new" || editor === "edit" ? editor : undefined,
    task: identifier(task),
    view:
      view === "overview" ||
      view === "schedule" ||
      view === "webhook" ||
      view === "inbox" ||
      view === "runs"
        ? view
        : undefined,
    run: identifier(run),
  }),
  component: AlmanacPage,
});
