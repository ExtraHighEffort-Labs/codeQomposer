import type { RightPanelSurface } from "../../rightPanelStore";

export type WorkspaceTool =
  | "design"
  | "knowledge"
  | "tickets"
  | "spec"
  | "preview"
  | "files"
  | "terminal"
  | "diff";

export function toolFor(surface: RightPanelSurface | undefined): WorkspaceTool | null {
  switch (surface?.kind) {
    case "file":
    case "files":
      return "files";
    case "snapshot":
    case "preview":
      return "preview";
    case "design":
    case "knowledge":
    case "tickets":
    case "spec":
    case "terminal":
    case "diff":
      return surface.kind;
    default:
      return null;
  }
}

export function workspaceTarget(
  surfaces: readonly RightPanelSurface[],
  tool: WorkspaceTool,
  last: string | undefined,
) {
  const matches = surfaces.filter((surface) => toolFor(surface) === tool);
  return (
    matches.find((surface) => surface.id === last) ??
    matches.findLast((surface) => surface.kind === tool && tool !== "files") ??
    matches.at(-1)
  );
}

export function defaultTabsVisible(
  surfaces: readonly RightPanelSurface[],
  active: RightPanelSurface | undefined,
) {
  if (active?.kind === "agent-run") return false;
  const tool = toolFor(active);
  return (
    !tool ||
    tool === "files" ||
    surfaces.some((surface) => surface !== active && toolFor(surface) === tool)
  );
}
