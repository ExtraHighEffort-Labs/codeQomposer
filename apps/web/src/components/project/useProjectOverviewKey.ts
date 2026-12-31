import {
  buildProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useMessages } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";

/**
 * The key of the overview that shows a project, null while its folder is unknown. Grouped from
 * projects alone, so other conversations' activity does not reach a chat's header.
 */
export function useProjectOverviewKey(
  project: Pick<EnvironmentProject, "environmentId" | "id">,
): string | null {
  return (
    buildProjectGroups(
      {
        projects: useProjects(),
        groupScratchProjects: true,
        settings: useClientSettings(selectProjectGroupingSettings),
        preferredEnvironmentId: usePrimaryEnvironmentId(),
      },
      useMessages(),
    ).find((group) =>
      group.members.some(
        ({ project: member }) =>
          member.environmentId === project.environmentId && member.id === project.id,
      ),
    )?.key ?? null
  );
}
