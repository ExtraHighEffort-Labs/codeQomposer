import { isPickableProjectMember } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, WorkflowRun } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowRightIcon, FolderOpenIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { projectKeyToPath, type SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { projectToolTarget } from "../project/ProjectOverviewPage.logic";
import { isProjectRelease } from "../project/ProjectReleases.logic";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";

function useReleaseProjects(environmentId: EnvironmentId) {
  const groups = useSidebarProjectGroups();
  const navigate = useNavigate();
  const projects = groups.flatMap((group) =>
    group.memberProjects.filter(
      (project) => project.environmentId === environmentId && isPickableProjectMember(project),
    ),
  );
  const open = (project: SidebarProjectGroupMember, prepare: boolean) => {
    const target = projectToolTarget(groups, project);
    if (!target) return;
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey: projectKeyToPath(target.projectKey) },
      hash: prepare ? "releases" : "",
      state: { projectOverview: target },
    });
  };
  return { projects, open };
}

export function ReleaseRunActions({
  environmentId,
  run,
}: {
  environmentId: EnvironmentId;
  run: WorkflowRun;
}) {
  const { projects, open } = useReleaseProjects(environmentId);
  const project = projects.find((candidate) => isProjectRelease(candidate.id, run));
  if (!project) return null;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        aria-description={project.workspaceRoot}
        onClick={() => open(project, false)}
      >
        <FolderOpenIcon aria-hidden />
        <T>Open project</T>
      </Button>
      {run.endedAt !== null && (
        <Button size="sm" variant="outline" onClick={() => open(project, true)}>
          <RotateCcwIcon aria-hidden />
          <T>Run again</T>
        </Button>
      )}
    </>
  );
}

function ReleaseProjectPicker({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const { projects, open } = useReleaseProjects(environmentId);
  const [text, setText] = useState("");
  const term = text.toLowerCase().trim();
  const matches = projects.filter((project) =>
    [project.title, project.workspaceRoot].some((value) => value.toLowerCase().includes(term)),
  );
  return (
    <DialogPanel>
      <div className="space-y-3">
        {projects.length > 0 && (
          <Input
            type="search"
            aria-label={gt`Find a project`}
            placeholder={gt`Find a project`}
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
          />
        )}
        <div className="max-h-72 overflow-auto">
          {matches.length === 0 && (
            <p role="status" className="text-sm text-muted-foreground">
              {projects.length === 0
                ? gt`Add a project on this machine to prepare a release.`
                : gt`No matching projects.`}
            </p>
          )}
          {matches.map((project) => (
            <button
              key={project.id}
              type="button"
              onClick={() => open(project, true)}
              className="flex w-full cursor-pointer items-center gap-3 rounded-lg p-2 text-start text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <FolderOpenIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <bdi className="block truncate font-medium">{project.title}</bdi>
                <bdi className="block text-xs text-muted-foreground wrap-anywhere">
                  {project.workspaceRoot}
                </bdi>
              </span>
              <ArrowRightIcon aria-hidden className="size-4 text-muted-foreground" />
            </button>
          ))}
        </div>
      </div>
    </DialogPanel>
  );
}

export function NewWorkflowRun({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  return (
    <Dialog>
      <DialogTrigger render={<Button size="sm" aria-label={gt`New workflow run`} />}>
        <PlusIcon aria-hidden />
        <T>New run</T>
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>New workflow run</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Choose a project to prepare a release. You can review the version and stages before
              starting the run.
            </T>
          </DialogDescription>
        </DialogHeader>
        <ReleaseProjectPicker environmentId={environmentId} />
      </DialogPopup>
    </Dialog>
  );
}
