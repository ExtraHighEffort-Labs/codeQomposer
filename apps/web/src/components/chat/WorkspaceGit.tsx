import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { ComponentProps } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useProject, useQuietThreadShell, useServerConfigs } from "~/state/entities";
import GitActionsControl from "../GitActionsControl";

type WorkspaceGitProps = Pick<
  ComponentProps<typeof GitActionsControl>,
  "gitCwd" | "activeThreadRef" | "workspaceMutationId"
>;

export function WorkspaceGit(props: WorkspaceGitProps) {
  const { activeThreadRef, gitCwd } = props;
  const thread = useQuietThreadShell(activeThreadRef);
  const draftProjectId = useComposerDraftStore((store) =>
    activeThreadRef ? store.getDraftThreadByRef(activeThreadRef)?.projectId : null,
  );
  const projectId = thread?.projectId ?? draftProjectId;
  const project = useProject(
    activeThreadRef && projectId ? scopeProjectRef(activeThreadRef.environmentId, projectId) : null,
  );
  const configs = useServerConfigs();
  const config = activeThreadRef && configs.get(activeThreadRef.environmentId);
  if (
    !activeThreadRef ||
    !gitCwd ||
    !config ||
    !project ||
    isScratchProject(project, config.scratchWorkspaceRoot)
  )
    return null;

  return (
    <GitActionsControl
      key={activeThreadRef.threadId}
      {...props}
      name={project.title}
      showChanges={false}
      workspaceProject={project}
    />
  );
}
