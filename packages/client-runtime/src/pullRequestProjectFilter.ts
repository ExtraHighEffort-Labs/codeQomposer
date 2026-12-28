import type { EnvironmentId, ProjectId, RepositoryIdentity } from "@t3tools/contracts";
import { codeQomposerFork, isCodeQomposerUpstream } from "@t3tools/shared/sourceControl";

interface FilterProject {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly repositoryIdentity?:
    | Partial<Pick<RepositoryIdentity, "canonicalKey" | "origin">>
    | null
    | undefined;
  readonly trackedFolders?: readonly unknown[] | undefined;
  readonly title: string;
  readonly workspaceRoot: string;
}

export function pullRequestInboxRepositoryKey(project: Pick<FilterProject, "repositoryIdentity">) {
  const key = project.repositoryIdentity?.canonicalKey?.toLowerCase();
  if (!key || !isCodeQomposerUpstream(key)) return key;
  return codeQomposerFork(project.repositoryIdentity)?.canonicalKey ?? null;
}

function distinguishTitles<Project extends FilterProject>(
  projects: ReadonlyArray<Project>,
  suffix: (project: Project) => string,
) {
  const counts = new Map<string, number>();
  for (const project of projects) {
    counts.set(project.title, (counts.get(project.title) ?? 0) + 1);
  }
  return projects.map((project) =>
    (counts.get(project.title) ?? 0) > 1
      ? { ...project, title: `${project.title} · ${suffix(project)}` }
      : project,
  );
}

export function pullRequestFilterProjects<Project extends FilterProject>(
  projects: ReadonlyArray<Project>,
  environmentLabels: ReadonlyMap<EnvironmentId, string>,
  selectedProject?: Pick<FilterProject, "id" | "environmentId">,
) {
  const byRepository = new Map<string, Project>();
  const forks = new Set(
    projects.map((project) => codeQomposerFork(project.repositoryIdentity)?.canonicalKey),
  );
  for (const project of projects) {
    const repository = pullRequestInboxRepositoryKey(project);
    if (repository === null && !project.trackedFolders?.length) continue;
    const key = JSON.stringify([
      project.environmentId,
      repository && !forks.has(repository) ? ["repository", repository] : ["project", project.id],
    ]);
    const selected =
      project.id === selectedProject?.id && project.environmentId === selectedProject.environmentId;
    if (!byRepository.has(key) || selected) byRepository.set(key, project);
  }

  const byServer = distinguishTitles(
    [...byRepository.values()],
    (project) => environmentLabels.get(project.environmentId) ?? project.environmentId,
  );
  const byPath = distinguishTitles(byServer, (project) => project.workspaceRoot);
  const byEnvironment = distinguishTitles(byPath, (project) => project.environmentId);
  return distinguishTitles(byEnvironment, (project) => project.id).sort((left, right) =>
    left.title.localeCompare(right.title),
  );
}
