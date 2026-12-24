import {
  getAddProjectInitialQuery,
  getCloneDestinationPath,
  getCloneDirectoryPath,
} from "@t3tools/client-runtime/operations/projects";
import {
  ensureBrowseDirectoryPath,
  isExplicitRelativeProjectPath,
  isWindowsPlatform,
  normalizeProjectPathForComparison,
} from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";
import { isAbsolutePath, isNetworkPath, isWindowsAbsolutePath } from "@t3tools/shared/path";

import { parseWslUncPath } from "../wslPaths";

/** One environment a project can be added to. A WSL distribution is its own environment. */
export interface AddProjectPlace {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machine: EnvironmentMachineKind;
  /** Browse platform string, as `getEnvironmentBrowsePlatform` returns it. */
  readonly platform: string;
  readonly isPrimary: boolean;
  /** The desktop pool id the native folder picker routes a desktop-local backend by. */
  readonly desktopInstanceId: string | null;
  readonly connected: boolean;
  readonly statusText: string | null;
  readonly canAdd: boolean;
  readonly canClone: boolean;
  readonly canBrowse: boolean;
  readonly canSaveSettings: boolean;
  /** Set for a WSL backend: its distribution name, or "" when it runs the unnamed default. */
  readonly wslDistribution: string | null;
  readonly baseDirectory: string;
  readonly ghqCloneLayout: boolean;
  readonly newProjectsRoot: string | null;
  /** Create project can go in another folder than `newProjectsRoot`. */
  readonly canChooseNewProjectFolder: boolean;
}

/** A machine and the WSL distributions that run on it. */
export interface AddProjectMachine {
  readonly host: AddProjectPlace;
  readonly distributions: ReadonlyArray<AddProjectPlace>;
}

/** The distribution a desktop backend id names, `wsl:<distro>`, preferring the one it reports running. */
export function wslDistributionOf(
  backendId: string | null,
  runningDistro: string | null,
): string | null {
  if (runningDistro) return runningDistro;
  if (!backendId?.startsWith("wsl:")) return null;
  const named = backendId.slice("wsl:".length);
  return named.toLowerCase() === "default" ? "" : named;
}

/**
 * Groups WSL backends under the desktop machine they run on, so the picker shows machine and
 * distribution together. Without a host (a WSL-only desktop) each distribution stands alone.
 */
export function groupAddProjectPlaces(
  places: ReadonlyArray<AddProjectPlace>,
  hostEnvironmentId: EnvironmentId | null,
): ReadonlyArray<AddProjectMachine> {
  const host = places.find(
    (place) => place.environmentId === hostEnvironmentId && place.wslDistribution === null,
  );
  const sorted = places.toSorted(
    (a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.label.localeCompare(b.label),
  );
  return sorted
    .filter((place) => !(host && place.wslDistribution !== null))
    .map((place) => ({
      host: place,
      distributions:
        place === host ? sorted.filter((candidate) => candidate.wslDistribution !== null) : [],
    }));
}

export function placeName(place: AddProjectPlace): string {
  return place.wslDistribution ? place.wslDistribution : place.label;
}

export function machineOfPlace(
  machines: ReadonlyArray<AddProjectMachine>,
  environmentId: EnvironmentId | null,
): { readonly machine: AddProjectMachine; readonly place: AddProjectPlace } | null {
  for (const machine of machines) {
    if (machine.host.environmentId === environmentId) return { machine, place: machine.host };
    const place = machine.distributions.find((d) => d.environmentId === environmentId);
    if (place) return { machine, place };
  }
  return null;
}

/** "Desktop · Ubuntu" for a WSL distribution, the machine name otherwise. */
export function describePlace(
  machines: ReadonlyArray<AddProjectMachine>,
  environmentId: EnvironmentId | null,
): string | null {
  const located = machineOfPlace(machines, environmentId);
  if (!located) return null;
  return located.place === located.machine.host
    ? located.place.label
    : `${located.machine.host.label} · ${placeName(located.place)}`;
}

/** The first place a project can be added to: connected, writable, primary first. */
export function defaultPlace(
  machines: ReadonlyArray<AddProjectMachine>,
  preferred: EnvironmentId | null,
): AddProjectPlace | null {
  const preferredPlace = machineOfPlace(machines, preferred)?.place;
  if (preferredPlace?.connected) return preferredPlace;
  const all = machines.flatMap((machine) => [machine.host, ...machine.distributions]);
  return (
    all.find((place) => place.connected && place.canAdd) ??
    all.find((place) => place.connected) ??
    all[0] ??
    null
  );
}

const SAMPLE_REMOTE = "https://github.com/owner/repo.git";

/** Where Add project starts on a place, and where a clone of owner/repo would land. */
export function defaultLocationPreview(baseDirectory: string, ghqCloneLayout: boolean) {
  const start = getAddProjectInitialQuery(baseDirectory);
  return {
    start,
    home: baseDirectory.trim().length === 0,
    clone: getCloneDestinationPath(start, getCloneDirectoryPath(SAMPLE_REMOTE, ghqCloneLayout)),
  };
}

export type DefaultLocationProblem = "windows-path" | "relative";

export function defaultLocationProblem(
  text: string,
  platform: string,
): DefaultLocationProblem | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  if (!isWindowsPlatform(platform) && (isWindowsAbsolutePath(trimmed) || parseWslUncPath(trimmed)))
    return "windows-path";
  if (isExplicitRelativeProjectPath(trimmed)) return "relative";
  return null;
}

const isHomePath = (text: string) =>
  text === "~" || text.startsWith("~/") || text.startsWith("~\\");

/** The browse server navigates `~/` but not `~\`. */
export function toBrowsePath(text: string): string {
  const trimmed = text.trim();
  return ensureBrowseDirectoryPath(trimmed.startsWith("~\\") ? `~/${trimmed.slice(2)}` : trimmed);
}

export type FolderProblem =
  | { readonly kind: "empty" }
  | { readonly kind: "relative" }
  | { readonly kind: "windows-path" }
  | { readonly kind: "wsl-path"; readonly linuxPath: string }
  | { readonly kind: "wsl-missing"; readonly distro: string }
  | {
      readonly kind: "wsl-redirect";
      readonly linuxPath: string;
      readonly redirects: ReadonlyArray<AddProjectPlace>;
    }
  | {
      readonly kind: "linux-path";
      readonly linuxPath: string;
      readonly redirects: ReadonlyArray<AddProjectPlace>;
    };

/** Why a typed path cannot open on `place`, with the distribution it belongs to when there is one. */
export function folderProblem(
  text: string,
  place: AddProjectPlace,
  machine: AddProjectMachine,
): FolderProblem | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { kind: "empty" };
  const windows = isWindowsPlatform(place.platform);
  const unc = parseWslUncPath(trimmed);
  if (unc) {
    if (!windows) return { kind: "wsl-path", linuxPath: unc.linuxPath };
    const redirects = machine.distributions.filter(
      (d) => d.wslDistribution?.toLowerCase() === unc.distro.toLowerCase(),
    );
    return redirects.length > 0
      ? { kind: "wsl-redirect", linuxPath: unc.linuxPath, redirects }
      : { kind: "wsl-missing", distro: unc.distro };
  }
  if (!windows && isWindowsAbsolutePath(trimmed)) return { kind: "windows-path" };
  if (windows && trimmed.startsWith("/")) {
    return {
      kind: "linux-path",
      linuxPath: trimmed,
      redirects: machine.distributions.filter((d) => d.connected),
    };
  }
  if (!isHomePath(trimmed) && !isAbsolutePath(trimmed)) return { kind: "relative" };
  return null;
}

export interface FolderDraft {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly typed: boolean;
}

export function folderListingPath(
  { place, machine }: { place: AddProjectPlace; machine: AddProjectMachine },
  draft: FolderDraft | null,
): string | null {
  const input = draft?.environmentId === place.environmentId ? draft : null;
  const text = input?.text.trim() || getAddProjectInitialQuery(place.baseDirectory);
  if (folderProblem(text, place, machine)) return null;
  // Typing a UNC prefix must not initiate a network sign-in.
  if (input?.typed && isNetworkPath(text)) return null;
  return toBrowsePath(text);
}

interface ProjectAtPath {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
}

/**
 * The registered project at this exact place and path, and the other places that hold a project
 * at the same path. A name never matches; a WSL distribution is a separate place.
 */
export function projectsAtPath<T extends ProjectAtPath>(
  projects: ReadonlyArray<T>,
  environmentId: EnvironmentId,
  paths: ReadonlyArray<string | null>,
): { readonly here: T | null; readonly elsewhere: ReadonlyArray<EnvironmentId> } {
  const keys = new Set(
    paths.flatMap((path) => {
      const key = path ? normalizeProjectPathForComparison(path) : "";
      return key.length > 0 && !isHomePath(key) ? [key] : [];
    }),
  );
  let here: T | null = null;
  const elsewhere = new Set<EnvironmentId>();
  if (keys.size === 0) return { here, elsewhere: [] };
  for (const project of projects) {
    if (!keys.has(normalizeProjectPathForComparison(project.workspaceRoot))) continue;
    if (project.environmentId === environmentId) here ??= project;
    else elsewhere.add(project.environmentId);
  }
  return { here, elsewhere: [...elsewhere] };
}

export interface BrowseCrumb {
  readonly label: string;
  readonly path: string;
}

export function browseCrumbs(path: string): ReadonlyArray<BrowseCrumb> {
  const trimmed = path.trim();
  if (trimmed.length === 0) return [];
  const drive = /^([A-Za-z]:)(?:[\\/]|$)/.exec(trimmed);
  if (drive || trimmed.startsWith("\\\\")) {
    const parts = trimmed.split(/[\\/]+/).filter(Boolean);
    const rootParts = drive ? 1 : 2;
    if (parts.length < rootParts) return [{ label: trimmed, path: trimmed }];
    const root = drive ? `${drive[1]}\\` : `\\\\${parts[0]}\\${parts[1]}\\`;
    const crumbs: BrowseCrumb[] = [{ label: root, path: root }];
    let acc = root;
    for (const part of parts.slice(rootParts)) {
      acc = acc.endsWith("\\") ? acc + part : `${acc}\\${part}`;
      crumbs.push({ label: part, path: acc });
    }
    return crumbs;
  }
  if (!trimmed.startsWith("/")) return [{ label: trimmed, path: trimmed }];
  const crumbs: BrowseCrumb[] = [{ label: "/", path: "/" }];
  let acc = "";
  for (const part of trimmed.split("/").filter(Boolean)) {
    acc += `/${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

/** Joins a browsed directory and an entry name with the directory's own separator. */
export function childPath(directory: string, name: string): string {
  const base = ensureBrowseDirectoryPath(directory);
  return `${base}${name}`;
}

/** A stable key for "this exact destination", so a repeat activation is recognised. */
export function destinationKey(environmentId: EnvironmentId, path: string): string {
  return `${environmentId}\n${normalizeProjectPathForComparison(path)}`;
}
