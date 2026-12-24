import {
  getCloneDestinationPath,
  getCloneDirectoryName,
  getCloneDirectoryPath,
  normalizePastedCloneUrl,
} from "@t3tools/client-runtime/operations/projects";
import {
  type EnvironmentId,
  type ProjectCloneSnapshot,
  type RepositoryIdentity,
  repositoryGroupingKeyOf,
} from "@t3tools/contracts";
import { isAbsolutePath } from "@t3tools/shared/path";

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** The clone URL a typed address resolves to, or null when it cannot name a repository. */
export function cloneRemoteUrl(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) return null;
  const remoteUrl = normalizePastedCloneUrl(trimmed);
  const hasHost = remoteUrl.includes("://") || /^[^/\\:]+@[^/\\:]+:/.test(remoteUrl);
  if (!hasHost || getCloneDirectoryName(remoteUrl).length === 0) return null;
  return remoteUrl;
}

/** The folder a clone gets below the chosen folder: `<repo>`, or `<host>/<owner>/<repo>` like ghq. */
export function defaultCloneFolder(remoteUrl: string | null, ghqCloneLayout: boolean): string {
  return remoteUrl ? getCloneDirectoryPath(remoteUrl, ghqCloneLayout) : "";
}

/** Repositories whose `owner/name` contains every typed word, in their listed order. */
export function matchingRepositories<T extends { readonly nameWithOwner: string }>(
  repositories: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return repositories;
  return repositories.filter((repository) => {
    const name = repository.nameWithOwner.toLowerCase();
    return words.every((word) => name.includes(word));
  });
}

/** Keys of the repositories this environment already has as projects. */
export function addedRepositoryKeys(
  projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
  }>,
  environmentId: EnvironmentId,
): ReadonlySet<string> {
  return new Set(
    projects.flatMap((project) =>
      project.environmentId === environmentId && project.repositoryIdentity
        ? [repositoryGroupingKeyOf(project.repositoryIdentity)]
        : [],
    ),
  );
}

export type CloneFolderProblem = "empty" | "path" | "characters" | "reserved";

/** A folder below the chosen one: nested `a/b` is fine, leaving it or naming a device is not. */
export function cloneFolderProblem(folder: string): CloneFolderProblem | null {
  const trimmed = folder.trim();
  if (trimmed.length === 0) return "empty";
  const segments = trimmed.split(/[\\/]+/);
  if (isAbsolutePath(trimmed) || trimmed.startsWith("~") || segments.some((s) => s === ".."))
    return "path";
  if (segments.some((s) => /[<>:"|?*]/.test(s))) return "characters";
  if (segments.some((s) => RESERVED.test(s.replace(/\..*$/, "")))) return "reserved";
  return null;
}

export function cloneDestination(parentPath: string, folder: string): string {
  return getCloneDestinationPath(parentPath, folder.trim().replace(/^[\\/]+|[\\/]+$/g, ""));
}

export type CloneProgressState =
  | { readonly kind: "starting" }
  | { readonly kind: "running"; readonly snapshot: ProjectCloneSnapshot }
  | { readonly kind: "done"; readonly snapshot: ProjectCloneSnapshot }
  | { readonly kind: "failed"; readonly snapshot: ProjectCloneSnapshot }
  | { readonly kind: "cancelled"; readonly snapshot: ProjectCloneSnapshot };

/**
 * A started clone's state. The server registers the project when the clone starts, so a project
 * row alone never means the clone succeeded: only the `done` phase does.
 */
export function cloneProgressState(snapshot: ProjectCloneSnapshot | null): CloneProgressState {
  if (snapshot === null) return { kind: "starting" };
  switch (snapshot.phase) {
    case "running":
      return { kind: "running", snapshot };
    case "done":
      return { kind: "done", snapshot };
    case "failed":
      return { kind: "failed", snapshot };
    case "cancelled":
      return { kind: "cancelled", snapshot };
  }
}

export interface CloneTarget {
  readonly environmentId: EnvironmentId;
  readonly remoteUrl: string;
  readonly destinationPath: string;
}

/** Whether a retry repeats the same clone, so it reuses the registered project instead of adding one. */
export function sameCloneTarget(a: CloneTarget | null, b: CloneTarget | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.environmentId === b.environmentId &&
    a.remoteUrl === b.remoteUrl &&
    a.destinationPath === b.destinationPath
  );
}
