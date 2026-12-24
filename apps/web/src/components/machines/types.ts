import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { EnvironmentPresentation } from "../../state/environments";

export type MachineArtKind = "laptop" | "desktop" | "server" | "studio" | "ipad" | "ticket" | "wsl";
export type MachineView = "map" | "pair" | "routes" | "workspace" | "access" | "harbor";
export type MachineTool = "preview" | "files" | "terminal" | "agent";

export interface Machine {
  readonly id: EnvironmentId;
  readonly label: string;
  readonly environment: EnvironmentPresentation;
  readonly platform: string;
  readonly kind: MachineArtKind;
  readonly primary: boolean;
  readonly connected: boolean;
  readonly route: string;
  readonly running: number;
  readonly projects: readonly EnvironmentProject[];
  readonly threads: readonly EnvironmentThreadShell[];
}

export interface MachineProps {
  readonly machines: readonly Machine[];
  readonly primary: Machine | null;
  readonly machine: Machine;
  readonly onSelect: (id: EnvironmentId) => void;
  readonly onView: (view: MachineView) => void;
  readonly onAddRoute: (machine: Machine | null) => void;
  readonly onSettings: (view: "connections" | "access") => void;
  readonly onOpenProject: (project: EnvironmentProject, thread?: EnvironmentThreadShell) => void;
}

export interface ActiveRouteCheck {
  readonly key: string;
  readonly checkedAtMs: number;
  readonly latencyMs: number;
}

export interface MachineRoutesProps extends MachineProps {
  readonly onActiveCheck: (check: ActiveRouteCheck | null) => void;
}

export interface MachineWorkspaceProps extends MachineProps {
  readonly project: EnvironmentProject;
  readonly thread: EnvironmentThreadShell;
  readonly threadRef: ScopedThreadRef;
  readonly tool: MachineTool;
  readonly onTool: (tool: MachineTool) => void;
  readonly onChat: (tool?: MachineTool) => void;
}
