import {
  pullRequestProjectRefKey,
  pullRequestRepositoryKey,
  type AssignableProject,
} from "@t3tools/client-runtime/pull-request-list-merge";
import type {
  EnvironmentId,
  EnvironmentMachineKind,
  ProjectId,
  PullRequestRef,
} from "@t3tools/contracts";

export interface PickableEnvironment {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly label: string;
  readonly machine?: EnvironmentMachineKind;
}

export const checkoutKey = (choice: Pick<PickableEnvironment, "environmentId" | "projectId">) =>
  pullRequestProjectRefKey(choice.environmentId, choice.projectId);

export function resolvePickableEnvironments(
  current: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly workspaceRoot?: string;
  },
  projects: ReadonlyArray<AssignableProject & { readonly workspaceRoot: string }>,
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly machine?: EnvironmentMachineKind;
  }>,
  reference?: PullRequestRef,
): ReadonlyArray<PickableEnvironment> {
  const own = projects.find(
    (project) =>
      project.environmentId === current.environmentId && project.id === current.projectId,
  );
  if (own === undefined) return [];
  const root = current.workspaceRoot ?? own.workspaceRoot;
  // Only the server knows which repository belongs to a tracked folder.
  const key =
    root !== own.workspaceRoot && reference?.host?.toLowerCase() === "github.com"
      ? `github.com/${reference.repository.toLowerCase()}`
      : pullRequestRepositoryKey(own, reference);
  const ownEnvironment = environments.find(
    (environment) => environment.environmentId === current.environmentId,
  );
  if (!key || ownEnvironment === undefined) return [];
  const others = environments.flatMap((environment) =>
    projects
      .filter(
        (project) =>
          project !== own &&
          project.environmentId === environment.environmentId &&
          pullRequestRepositoryKey(project) === key,
      )
      .map((copy) => ({
        environmentId: environment.environmentId,
        projectId: copy.id,
        workspaceRoot: copy.workspaceRoot,
        label: environment.label,
        ...(environment.machine === undefined ? {} : { machine: environment.machine }),
      })),
  );
  if (others.length === 0) return [];
  return [
    {
      environmentId: current.environmentId,
      projectId: own.id,
      workspaceRoot: root,
      label: ownEnvironment.label,
      ...(ownEnvironment.machine === undefined ? {} : { machine: ownEnvironment.machine }),
    },
    ...others,
  ];
}
