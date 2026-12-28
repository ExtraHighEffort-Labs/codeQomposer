import type { EnvironmentId, ModelSelection, ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useRoleModel } from "./useRoleModel";

export function useRoleModelLabel(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  selection: ModelSelection | null,
) {
  const gt = useGT();
  const { name, effort, model, ready } = useRoleModel(environmentId, projectId, selection);
  return [
    name,
    effort,
    (!ready || !model) && gt`Model unavailable`,
    selection === null && gt`Project default`,
  ]
    .filter(Boolean)
    .join(" · ");
}
