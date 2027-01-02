import { studioBrowseKind } from "@t3tools/client-runtime/state/panel-navigation";
import type { EnvironmentId, ProjectId, StudioPost } from "@t3tools/contracts";
import type { ReactNode } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { roleEnvironment } from "~/state/roles";
import { useProjectShells } from "../roles/useRoleChats";
import { useRoles } from "../roles/useRoles";
import { StudioWorkContext } from "./StudioWorkContext";
import { useStudioBrowse } from "./useStudioBrowse";
import { useStudioPane } from "./useStudioPane";

const NO_POSTS: readonly StudioPost[] = [];

/**
 * Shares one list of the project's work and one open panel between the page's bar and the Room.
 * Each `useStudioPane` steps the browser's history by itself, so a page has only this one.
 */
export function StudioWorkProvider({
  environmentId,
  projectId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly children: ReactNode;
}) {
  const { team } = useRoles({ environmentId, projectId });
  const shells = useProjectShells(environmentId, projectId);
  const room = useEnvironmentQuery(
    team ? roleEnvironment.studio({ environmentId, input: { projectId } }) : null,
  );
  const posts = room.isSuccess && room.data?.projectId === projectId ? room.data.posts : NO_POSTS;
  const items = useStudioBrowse({ environmentId, projectId, shells, team, posts });
  const pane = useStudioPane(environmentId);
  const current = studioBrowseKind(pane.beside?.surface.kind);
  return <StudioWorkContext value={{ items, current, pane }}>{children}</StudioWorkContext>;
}
