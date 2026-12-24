import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { Columns2Icon, KeyboardIcon } from "lucide-react";
import type { CommandPaletteActionItem } from "../CommandPalette.logic";
import { comparisonRows } from "../chat/modelComparison.logic";
import { showComparison, useComparisons } from "../chat/modelComparisonStore";
import { useComparisonThreads } from "../chat/useComparisonThreads";
import { WORKSPACE_DESTINATION_COPY, WORKSPACE_GROUP_TITLES } from "./WorkspaceExplorerCatalog";
import { WORKSPACE_DESTINATIONS } from "./WorkspaceExplorer.logic";
import { useWorkspaceDestination } from "./useWorkspaceNavigation";

export function useWorkspaceActions(): CommandPaletteActionItem[] {
  const m = useMessages();
  const gt = useGT();
  const go = useWorkspaceDestination();
  const navigate = useNavigate();
  const [groups] = useComparisons();
  const threads = useComparisonThreads(groups);
  const destinations = WORKSPACE_DESTINATIONS.filter(({ id }) =>
    ["changes", "preview", "terminal", "live", "requests", "projects"].includes(id),
  );
  return [
    ...destinations.map(({ id, group }) => {
      const copy = WORKSPACE_DESTINATION_COPY[id];
      const Icon = copy.icon;
      return {
        kind: "action" as const,
        value: `workspace:${id}`,
        title: id === "terminal" ? gt`Open terminal` : m(copy.title),
        icon: <Icon />,
        searchTerms: [m(copy.title), m(copy.hint), m(WORKSPACE_GROUP_TITLES[group])],
        run: async () => go(id),
      };
    }),
    {
      kind: "action",
      value: "workspace:shortcuts",
      title: gt`Keyboard shortcuts`,
      searchTerms: ["keybindings", "hotkeys", "settings"],
      icon: <KeyboardIcon />,
      run: async () => {
        await navigate({ to: "/settings/keybindings" });
      },
    },
    ...comparisonRows(groups, threads).map(({ key, title }) => ({
      kind: "action" as const,
      value: `comparison:${key}`,
      title: gt`Compare results`,
      description: title,
      searchTerms: [title],
      icon: <Columns2Icon />,
      run: async () => {
        showComparison(key);
      },
    })),
  ];
}
