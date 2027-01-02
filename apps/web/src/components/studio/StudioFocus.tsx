import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { isPickableProjectMember } from "@t3tools/client-runtime/state/project-grouping";
import type { ProjectRole } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";

import { projectKeyToPath } from "~/sidebarProjectGrouping";
import { projectCheckoutKey } from "../project/ProjectOverviewPage.logic";
import { useProjectOverviewKey } from "../project/useProjectOverviewKey";
import { Kbd } from "../ui/kbd";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { registerRoomEscape } from "./roomEscape";
import { useStudioView } from "./studioView";
import "./studio-focus.css";

interface StudioHomeProps {
  readonly project: EnvironmentProject;
  readonly role: ProjectRole;
}

/** Go back to Team chat and focus the role's desk. */
export function StudioHome({ project, role }: StudioHomeProps) {
  const projectKey = useProjectOverviewKey(project);
  if (projectKey === null || !isPickableProjectMember(project)) return null;
  return <StudioHomeButton project={project} role={role} projectKey={projectKey} />;
}

function StudioHomeButton({
  project,
  role,
  projectKey,
}: StudioHomeProps & { readonly projectKey: string }) {
  const gt = useGT();
  const navigate = useNavigate();
  const [, setView] = useStudioView(projectKey);
  const back = () => {
    // The project's page may have been left on its Overview.
    setView("room");
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey: projectKeyToPath(projectKey) },
      state: {
        projectOverview: {
          projectKey,
          checkout: projectCheckoutKey(project),
          ...(role.archived ? {} : { desk: role.id }),
        },
      },
    });
  };
  return (
    <SharedTooltipTrigger
      side="bottom"
      align="start"
      label={
        <span className="flex items-center gap-1.5">
          {gt`Back to Team chat`}
          <Kbd>Esc</Kbd>
        </span>
      }
      render={
        <button
          ref={(button) => (button ? registerRoomEscape(button, back) : undefined)}
          type="button"
          id="homeBot"
          data-studio-home=""
          aria-label={gt`Team chat`}
          aria-keyshortcuts="Escape"
          onClick={back}
        />
      }
    >
      <ArrowLeftIcon aria-hidden className="size-3.5 shrink-0 rtl:rotate-180" />
      <span>{gt`Team chat`}</span>
    </SharedTooltipTrigger>
  );
}
