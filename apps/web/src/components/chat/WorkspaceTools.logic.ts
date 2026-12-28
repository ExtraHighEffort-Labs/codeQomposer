import type { RightPanelSurface } from "../../rightPanelStore";

export type WorkspaceTool =
  | "design"
  | "knowledge"
  | "tickets"
  | "spec"
  | "role"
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
    case "role":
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

const CONTEXT_TOOLS = ["tickets", "knowledge", "role"] as const;
const EVERYDAY_TOOLS = ["preview", "files", "diff"] as const;
const SETTLED_TABS = 3;

/**
 * The few tools that get a tab, in strip order. The features in use come first and everyday tools
 * fill what is left of three. One more place, always last so the others hold still, goes to
 * `visited`: a tool opened from the overflow menu.
 */
export function workspaceTabs(
  available: ReadonlySet<WorkspaceTool>,
  visited: WorkspaceTool | null,
): readonly WorkspaceTool[] {
  const context = CONTEXT_TOOLS.filter((tool) => available.has(tool));
  // Preview is the first to give up its place.
  const everyday = EVERYDAY_TOOLS.filter((tool) => available.has(tool)).slice(
    context.length - SETTLED_TABS,
  );
  const settled: WorkspaceTool[] =
    context.length < SETTLED_TABS ? [...context, ...everyday] : [...context];
  return visited && available.has(visited) && !settled.includes(visited)
    ? [...settled, visited]
    : settled;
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
