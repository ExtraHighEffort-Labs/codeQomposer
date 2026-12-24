import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitForkIcon,
  MessageSquarePlusIcon,
} from "lucide-react";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { openAddProject } from "./AddProjectToMachineDialog";
import { isElectron } from "../env";
import { useScratchProject } from "../hooks/useScratchProject";
import { usePrimaryEnvironmentId } from "../state/environments";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { Panorama } from "./Panorama";
import type { EnvironmentId } from "@t3tools/contracts";

function StartChoices({
  environmentId,
  disabled = false,
  onScratch,
}: {
  environmentId: EnvironmentId | null;
  disabled?: boolean;
  onScratch: (() => void) | null;
}) {
  const gt = useGT();
  return (
    <div data-welcome-choices="">
      <div>
        <button
          type="button"
          disabled={disabled}
          onClick={() => openAddProject({ environmentId, method: "open" })}
        >
          <FolderOpenIcon aria-hidden />
          <ArrowUpRightIcon aria-hidden />
          <strong>{gt`Open a folder`}</strong>
          <span>{gt`Use a project that’s already on your machine.`}</span>
        </button>
        <button
          type="button"
          disabled={disabled || onScratch === null}
          onClick={() => onScratch?.()}
        >
          <MessageSquarePlusIcon aria-hidden />
          <ArrowUpRightIcon aria-hidden />
          <strong>{gt`Start without a project`}</strong>
          <span>
            {onScratch
              ? gt`Write a draft now. Attach a folder later.`
              : gt`This machine doesn’t offer a scratch folder. Choose a folder to start.`}
          </span>
        </button>
      </div>
      <div>
        <button
          type="button"
          disabled={disabled}
          className="cq-draft-link"
          onClick={() => openAddProject({ environmentId, method: "clone" })}
        >
          <GitForkIcon aria-hidden />
          {gt`Clone a repository`}
        </button>
        <button
          type="button"
          disabled={disabled}
          className="cq-draft-link"
          onClick={() => openAddProject({ environmentId, method: "create" })}
        >
          <FolderPlusIcon aria-hidden />
          {gt`Create a project`}
        </button>
      </div>
    </div>
  );
}

export function NoProjectsHero() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt`Home`);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const target = scratchEnvironmentId(primaryEnvironmentId);

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron}>{gt`Welcome`}</WorkspacePageHeader>
      <div data-start-page="" className="min-h-0 flex-1 overflow-y-auto">
        <Panorama>
          <p data-panorama-kicker="">codeQomposer</p>
          <h1>{gt`Welcome.`}</h1>
          <p data-panorama-meta="">{gt`Where would you like to start?`}</p>
        </Panorama>
        <StartChoices
          environmentId={primaryEnvironmentId}
          onScratch={target ? () => void startScratchThread(target) : null}
        />
        <section data-start-agents="">
          <h2>{gt`Your agents`}</h2>
          <p>{gt`You can explore your projects and write drafts before you sign in.`}</p>
          <Link className="cq-draft-link" to="/settings/providers">
            {gt`Providers & models`}
            <ArrowUpRightIcon aria-hidden />
          </Link>
        </section>
      </div>
    </SidebarInset>
  );
}
