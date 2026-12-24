import { useGT } from "gt-react";
import { ArrowUpRightIcon, ChevronDownIcon, FolderPlusIcon, LayersIcon } from "lucide-react";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { ProjectFavicon } from "../ProjectFavicon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProjectLandscape } from "./ProjectLandscape";

export function NavigatorIndex(props: {
  projects: readonly SidebarProjectSnapshot[];
  selected: SidebarProjectSnapshot | undefined;
  onSelect: (projectKey: string | null) => void;
  onOverview: (project: SidebarProjectSnapshot) => void;
  onAdd: () => void;
}) {
  const gt = useGT();
  return (
    <nav className="cq-project-index" aria-label={gt`Projects`}>
      <div className="cq-index-heading">
        <span>{gt`Projects`}</span>
        <Tooltip>
          <TooltipTrigger
            render={<button type="button" aria-label={gt`Add project`} onClick={props.onAdd} />}
          >
            <FolderPlusIcon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup>{gt`Add project`}</TooltipPopup>
        </Tooltip>
      </div>
      <div className="cq-index-list">
        <div className="cq-index-entry">
          <button type="button" aria-pressed={!props.selected} onClick={() => props.onSelect(null)}>
            <LayersIcon aria-hidden />
            <span>{gt`All projects`}</span>
          </button>
        </div>
        {props.projects.map((project) => {
          const overview = gt`Overview of ${{ project: project.displayName }}`;
          return (
            <div key={project.projectKey} className="cq-index-entry">
              <button
                type="button"
                aria-pressed={props.selected?.projectKey === project.projectKey}
                onClick={() => props.onSelect(project.projectKey)}
              >
                <ProjectFavicon project={project} className="size-5" />
                <span>{project.displayName}</span>
              </button>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="cq-index-open"
                      aria-label={overview}
                      onClick={() => props.onOverview(project)}
                    />
                  }
                >
                  <ArrowUpRightIcon aria-hidden />
                </TooltipTrigger>
                <TooltipPopup>{overview}</TooltipPopup>
              </Tooltip>
            </div>
          );
        })}
      </div>
      <div className="cq-index-compact">
        <label>
          <span>{props.selected?.displayName ?? gt`All projects`}</span>
          <ChevronDownIcon aria-hidden />
          <select
            aria-label={gt`Projects`}
            value={props.selected?.projectKey ?? ""}
            onChange={(event) => props.onSelect(event.currentTarget.value || null)}
          >
            <option value="">{gt`All projects`}</option>
            {props.projects.map((project) => (
              <option key={project.projectKey} value={project.projectKey}>
                {project.displayName}
              </option>
            ))}
          </select>
        </label>
        {props.selected && (
          <button
            type="button"
            aria-label={gt`Overview of ${{ project: props.selected.displayName }}`}
            onClick={() => {
              if (props.selected) props.onOverview(props.selected);
            }}
          >
            <ArrowUpRightIcon aria-hidden />
          </button>
        )}
      </div>
      <ProjectLandscape project={props.selected?.projectKey ?? ""} />
    </nav>
  );
}
