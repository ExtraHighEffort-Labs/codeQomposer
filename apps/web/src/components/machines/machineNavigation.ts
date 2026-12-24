import type { MachineHandoff } from "@t3tools/contracts";
import type { MachineTool, MachineView } from "./types";

declare module "@tanstack/react-router" {
  interface HistoryState {
    machineArrivalId?: MachineHandoff["id"];
  }
}

export interface MachineSearch {
  machine?: string | undefined;
  view?: MachineView | undefined;
  project?: string | undefined;
  checkout?: string | undefined;
  workspaceProject?: string | undefined;
  thread?: string | undefined;
  tool?: MachineTool | undefined;
  workspace?: "harbor" | "workspace" | undefined;
}

function identifier(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512
    ? value
    : undefined;
}

export function machineDetailsSearch({
  view,
  workspaceProject,
  thread,
  tool,
  workspace,
}: Record<string, unknown>): Pick<
  MachineSearch,
  "view" | "thread" | "tool" | "workspace" | "workspaceProject"
> {
  return {
    ...(view === "map" ||
    view === "pair" ||
    view === "routes" ||
    view === "access" ||
    view === "harbor" ||
    view === "workspace"
      ? { view }
      : {}),
    ...(identifier(workspaceProject) ? { workspaceProject: identifier(workspaceProject) } : {}),
    ...(identifier(thread) ? { thread: identifier(thread) } : {}),
    ...(workspace === "harbor" || workspace === "workspace" ? { workspace } : {}),
    ...(tool === "files" || tool === "terminal" || tool === "agent" || tool === "preview"
      ? { tool }
      : {}),
  } satisfies MachineSearch;
}

export function machineSearch(raw: Record<string, unknown>): MachineSearch {
  return {
    ...machineDetailsSearch({ ...raw, workspaceProject: raw.workspaceProject ?? raw.project }),
    machine: identifier(raw.machine),
  };
}

export function isMachineWorkspace(view: MachineView | undefined): view is "harbor" | "workspace" {
  return view === "harbor" || view === "workspace";
}

export function legacyConnectionWorkspace(search: MachineSearch) {
  if (
    !search.project ||
    search.checkout ||
    search.workspaceProject ||
    !(search.workspace || search.thread || isMachineWorkspace(search.view))
  )
    return null;
  return machineSearch({ ...search });
}

export function machineDestination(
  search: MachineSearch,
  machine: string | undefined,
  view: MachineView | undefined,
  machineArrivalId: MachineHandoff["id"] | undefined,
) {
  const sameHost = machine === search.machine;
  const fromWorkspace = isMachineWorkspace(search.view);
  const workspace = fromWorkspace ? search.view : search.workspace;
  const scope =
    sameHost && !fromWorkspace ? { project: search.project, checkout: search.checkout } : {};
  return {
    search: {
      ...scope,
      ...(sameHost ? machineDetailsSearch({ ...search, workspace }) : {}),
      machine,
      view,
    },
    state: sameHost && machine && machineArrivalId ? { machineArrivalId } : {},
  };
}

export function workspaceReturn(search: MachineSearch, machineArrivalId?: MachineHandoff["id"]) {
  const { machine, workspaceProject, thread, tool, workspace } = search;
  if (!machine || !workspaceProject || !thread) return null;
  return machineDestination(
    { machine, workspaceProject, thread, tool },
    machine,
    workspace ?? "harbor",
    machineArrivalId,
  );
}

export function connectionViewForAnchor(hash: string) {
  switch (hash) {
    case "authorized-clients":
    case "connect-devices":
    case "connections-environment":
    case "connection-permissions":
    case "network-access":
    case "tailscale-https":
    case "wsl-backend":
    case "preview-tunnel":
    case "browser-access":
      return "access";
    default:
      return undefined;
  }
}
