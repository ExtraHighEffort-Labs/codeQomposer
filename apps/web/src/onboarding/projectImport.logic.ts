import {
  findProjectByPath,
  normalizeProjectPathForComparison,
} from "@t3tools/client-runtime/state/projects";
import type { AgentSessionProjectCandidate, EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { WelcomeImportSelection } from "./welcomeState";

const RECENT_PROJECT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_SELECTION_MIN_THREADS = 3;

function uniqueFolders<T extends { readonly path: string; readonly environmentId?: string }>(
  candidates: readonly T[],
) {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = onboardingProjectKey(candidate.environmentId ?? "", candidate.path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Treat candidates missing git as repositories for servers predating git scans. */
export function partitionOnboardingProjects<T extends AgentSessionProjectCandidate>(
  candidates: ReadonlyArray<T>,
  now = Date.now(),
) {
  const cutoff = now - RECENT_PROJECT_WINDOW_MS;
  const available = uniqueFolders(candidates);

  return {
    available,
    recent: available.filter((candidate) => {
      if (candidate.git === null) return false;
      if (candidate.threadCount < DEFAULT_SELECTION_MIN_THREADS) return false;
      if (candidate.lastActiveAt === null) return false;
      const lastActiveAt = Date.parse(candidate.lastActiveAt);
      return lastActiveAt >= cutoff && lastActiveAt <= now;
    }),
  };
}

export interface OnboardingProjectGroup<T> {
  readonly key: string;
  readonly label: string;
  readonly repository: string | null;
  readonly candidates: ReadonlyArray<T>;
  readonly threadCount: number;
  readonly lastActiveAt: string | null;
}

function latestActivity(left: string | null, right: string | null): string | null {
  if (left === null) return right;
  if (right === null) return left;
  return left > right ? left : right;
}

export function groupOnboardingProjects<
  T extends Pick<
    AgentSessionProjectCandidate,
    "path" | "title" | "git" | "threadCount" | "lastActiveAt"
  > & { readonly environmentId?: string },
>(candidates: ReadonlyArray<T>) {
  const groups = new Map<string, OnboardingProjectGroup<T> & { candidates: Array<T> }>();
  const other: Array<T> = [];

  for (const candidate of uniqueFolders(candidates)) {
    if (candidate.git === null) {
      other.push(candidate);
      continue;
    }
    const git = candidate.git ?? { remoteKey: null, repository: null };
    const key =
      git.remoteKey === null
        ? `path:${onboardingProjectKey(candidate.environmentId ?? "", candidate.path)}`
        : `remote:${git.remoteKey}`;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, {
        key,
        label: git.repository ?? candidate.title,
        repository: git.repository,
        candidates: [candidate],
        threadCount: candidate.threadCount,
        lastActiveAt: candidate.lastActiveAt,
      });
      continue;
    }
    existing.candidates.push(candidate);
    groups.set(key, {
      ...existing,
      threadCount: existing.threadCount + candidate.threadCount,
      lastActiveAt: latestActivity(existing.lastActiveAt, candidate.lastActiveAt),
    });
  }

  const repositories = [...groups.values()].sort((left, right) => {
    if (left.lastActiveAt === right.lastActiveAt) return left.label.localeCompare(right.label);
    if (left.lastActiveAt === null) return 1;
    if (right.lastActiveAt === null) return -1;
    return right.lastActiveAt.localeCompare(left.lastActiveAt);
  });

  return { repositories, other };
}

/** The shell can lag a scan, or a cached scan can predate a replacement at the same root. */
export function resolveOnboardingProjectId(
  projects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly environmentId: EnvironmentId;
    readonly workspaceRoot: string;
    readonly updatedAt?: string;
  }>,
  environmentId: EnvironmentId,
  candidate: Pick<AgentSessionProjectCandidate, "path" | "projectId"> & {
    readonly scannedAt?: string;
  },
): ProjectId | null {
  const environmentProjects = projects.filter((project) => project.environmentId === environmentId);
  const currentRootMatch = findProjectByPath(environmentProjects, candidate.path);
  if (
    candidate.scannedAt &&
    currentRootMatch?.updatedAt &&
    Date.parse(currentRootMatch.updatedAt) > Date.parse(candidate.scannedAt)
  ) {
    return currentRootMatch.id;
  }
  return candidate.projectId ?? currentRootMatch?.id ?? null;
}

/**
 * The project a host already has at a folder it refused to add. The host's own answer to a new scan
 * counts even while this client's project list is behind it.
 */
export function findAddedProjectId(
  projects: Parameters<typeof resolveOnboardingProjectId>[0],
  environmentId: EnvironmentId,
  path: string,
  rescanned: ReadonlyArray<Parameters<typeof resolveOnboardingProjectId>[2]>,
): ProjectId | null {
  return resolveOnboardingProjectId(
    projects,
    environmentId,
    findProjectByPath(
      rescanned.map((candidate) => ({ ...candidate, workspaceRoot: candidate.path })),
      path,
    ) ?? { path },
  );
}

/**
 * Whether a candidate is not a project yet, by the same rules as `resolveOnboardingProjectId`.
 * It reads the project list once, so a long candidate list costs one pass, not one per candidate.
 */
export function isNewOnboardingProject(
  projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly workspaceRoot: string;
  }>,
) {
  const roots = new Set(
    projects.map(
      (project) =>
        `${project.environmentId}\u0000${normalizeProjectPathForComparison(project.workspaceRoot)}`,
    ),
  );
  return (
    environmentId: EnvironmentId,
    candidate: Pick<AgentSessionProjectCandidate, "path" | "projectId">,
  ) => {
    if (candidate.projectId !== undefined) return false;
    const path = normalizeProjectPathForComparison(candidate.path);
    return path.length === 0 || !roots.has(`${environmentId}\u0000${path}`);
  };
}

export function resolveOnboardingLandingProject<T>(
  selection: ReadonlyArray<string>,
  projectsWithImportedHistory: ReadonlyMap<string, T>,
  completedProjects: ReadonlyMap<string, T>,
): T | undefined {
  for (const path of selection) {
    const project = projectsWithImportedHistory.get(path);
    if (project !== undefined) return project;
  }
  for (const path of selection) {
    const project = completedProjects.get(path);
    if (project !== undefined) return project;
  }
  return undefined;
}

export function splitOnboardingProjectPath(path: string): {
  readonly name: string;
  readonly parent: string;
} {
  if (/^[A-Za-z]:[\\/]+$/.test(path) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]*$/.test(path)) {
    return { name: path, parent: "" };
  }
  const trimmed = path.replace(/[\\/]+$/, "");
  const separatorIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (trimmed.length === 0) return { name: path, parent: "" };
  if (separatorIndex < 0) return { name: trimmed, parent: "" };
  return { name: trimmed.slice(separatorIndex + 1), parent: trimmed.slice(0, separatorIndex + 1) };
}

export function onboardingProjectKey(environmentId: string, path: string): string {
  return JSON.stringify([environmentId, normalizeProjectPathForComparison(path)]);
}

const decodeProjectKey = Schema.decodeOption(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String])),
);

export function parseOnboardingProjectKey(key: string) {
  return Option.getOrNull(
    Option.map(decodeProjectKey(key), ([environmentId, path]) => ({ environmentId, path })),
  );
}

/**
 * The default picks so far this visit. One that left the scan stays, so its loss can be reported;
 * one still listed stays only while it is still a default.
 */
export function rememberDefaultPicks(
  remembered: ReadonlySet<string>,
  listedKeys: ReadonlySet<string>,
  defaultKeys: ReadonlySet<string>,
): ReadonlySet<string> {
  const next = new Set([...remembered].filter((key) => !listedKeys.has(key)));
  for (const key of defaultKeys) next.add(key);
  return next.size === remembered.size && [...next].every((key) => remembered.has(key))
    ? remembered
    : next;
}

/** Splits the user's picks into folders the scan lists and picks it no longer finds. */
export function resolveImportPicks({
  environmentId,
  listedKeys,
  defaultKeys,
  selection,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly listedKeys: ReadonlySet<string>;
  // Used for folders the user has not decided on, including ones that left the scan.
  readonly defaultKeys: ReadonlySet<string>;
  readonly selection: WelcomeImportSelection | null;
}): { readonly selectedKeys: ReadonlySet<string>; readonly missingKeys: ReadonlyArray<string> } {
  if (selection?.optedOut) return { selectedKeys: new Set(), missingKeys: [] };
  const knownKeys = new Set(selection?.knownKeys);
  const picked = new Set([
    ...(selection?.keys ?? []),
    ...[...defaultKeys].filter((key) => !knownKeys.has(key)),
  ]);
  return {
    selectedKeys: new Set([...picked].filter((key) => listedKeys.has(key))),
    missingKeys: [...picked].filter(
      (key) =>
        !listedKeys.has(key) && parseOnboardingProjectKey(key)?.environmentId === environmentId,
    ),
  };
}

/** Folders decided on earlier stay known, so one that leaves the scan and returns keeps its choice. */
export function changeImportSelection(
  selection: WelcomeImportSelection | null,
  shownKeys: Iterable<string>,
  keys: Iterable<string>,
  optedOut = false,
): WelcomeImportSelection {
  return {
    knownKeys: [...new Set([...(selection?.knownKeys ?? []), ...shownKeys])],
    keys: [...keys],
    optedOut,
  };
}

/** Folder names for a message, or full paths where two folders share a name. */
export function nameImportFolders(paths: ReadonlyArray<string>): ReadonlyArray<string> {
  const names = paths.map((path) => splitOnboardingProjectPath(path).name);
  return names.map((name, index) =>
    names.indexOf(name) === names.lastIndexOf(name) ? name : paths[index]!,
  );
}

/**
 * Why a typed repository folder cannot be tried yet, or null when it can. A relative path cannot
 * name a folder on another machine; the host still checks that the folder exists.
 */
export function welcomeFolderProblem(
  path: string,
  canAdd: boolean,
): "permission" | "relative" | null {
  const trimmed = path.trim();
  if (trimmed.length === 0) return null;
  if (!canAdd) return "permission";
  return /^(?:[a-zA-Z]:[\\/]|\/|\\\\)/.test(trimmed) ? null : "relative";
}

/**
 * A chosen folder's identity on Welcome: the machine plus the folder however it was spelled, or
 * null while there is none or it cannot be tried. The same name on another machine is another one.
 */
export function welcomeWorkspaceKey(
  environmentId: EnvironmentId,
  path: string,
  canAdd: boolean,
): string | null {
  if (path.trim().length === 0 || welcomeFolderProblem(path, canAdd) !== null) return null;
  return onboardingProjectKey(environmentId, path);
}
