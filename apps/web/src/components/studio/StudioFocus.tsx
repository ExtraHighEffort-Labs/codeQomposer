import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { isPickableProjectMember } from "@t3tools/client-runtime/state/project-grouping";
import type { ProjectRole } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";

import { projectKeyToPath } from "~/sidebarProjectGrouping";
import { projectCheckoutKey } from "../project/ProjectOverviewPage.logic";
import { useProjectOverviewKey } from "../project/useProjectOverviewKey";
import { RoleAvatar } from "../roles/RoleIdentity";
import { Kbd } from "../ui/kbd";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { registerRoomEscape } from "./roomEscape";
import { useStudioView } from "./studioView";
import "./studio-focus.css";

interface StudioHomeProps {
  readonly project: EnvironmentProject;
  readonly role: ProjectRole;
}

/** The role at its desk, leading back to Team chat. */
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
      <span data-studio-home-art="" aria-hidden>
        <svg viewBox="0 0 80 64" aria-hidden focusable="false">
          <ellipse data-part="rug" cx="40" cy="54" rx="35" ry="8" />
          <path data-part="chair" d="M25 24q0-9 9-9h12q9 0 9 9v22H25z" />
        </svg>
        <span data-studio-home-role="">
          <RoleAvatar role={role} size="lg" />
        </span>
        <svg viewBox="0 0 80 64" aria-hidden focusable="false">
          <path data-part="hello" d="m57 13 4-5M60 18l6-2M52 10l1-6" />
          <path data-part="leg" d="M12 46h5v12h-5zM63 46h5v12h-5z" />
          <path data-part="desk" d="m13 38-6 7h66l-6-7z" />
          <path data-part="edge" d="M7 45h66v5H7z" />
          <path data-part="leaf" d="M15 33q-7-3-6-10 7 1 7 9 0-8 6-10 2 8-5 11z" />
          <path data-part="pot" d="M11 32h10l-1.5 9h-7z" />
          <path data-part="cup" d="M61 34h7v7h-7zm7 1.5h2.5v3.5H68" />
        </svg>
      </span>
      <ArrowLeftIcon aria-hidden className="size-3.5 shrink-0 rtl:rotate-180" />
      <span>{gt`Team chat`}</span>
    </SharedTooltipTrigger>
  );
}
