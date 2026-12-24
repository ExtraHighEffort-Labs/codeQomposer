export type WorkspaceGroupId = "project" | "development" | "preferences";

/** Every place the rail, the phone tabs and Explore workspace lead to, in Explore's order. */
export const WORKSPACE_DESTINATIONS = [
  { id: "home", group: "project" },
  { id: "chat", group: "project" },
  { id: "runs", group: "project" },
  { id: "tools", group: "project" },
  { id: "machines", group: "project" },
  { id: "automations", group: "project" },
  { id: "new", group: "project" },
  { id: "add-project", group: "project" },
  { id: "inbox", group: "project" },
  { id: "requests", group: "project" },
  { id: "live", group: "project" },
  { id: "changes", group: "development" },
  { id: "preview", group: "development" },
  { id: "terminal", group: "development" },
  { id: "pull", group: "development" },
  { id: "settings", group: "preferences" },
  { id: "projects", group: "preferences" },
] as const satisfies ReadonlyArray<{ id: string; group: WorkspaceGroupId }>;

export type WorkspaceDestinationId = (typeof WORKSPACE_DESTINATIONS)[number]["id"];

/** Arrow keys walk the results and wrap at either end; an empty list has nothing to highlight. */
export function stepWorkspaceHighlight(current: number, count: number, step: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return step === 1 ? 0 : count - 1;
  return (current + step + count) % count;
}

export function workspaceDestinationForLocation(location: {
  readonly pathname: string;
  readonly conversationOpen: boolean;
}): WorkspaceDestinationId | null {
  const { pathname } = location;
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return "settings";
  if (pathname === "/pull-requests" || pathname === "/issues") return "pull";
  if (pathname === "/runs") return "runs";
  if (pathname === "/tools") return "tools";
  if (pathname === "/machines") return "machines";
  if (pathname === "/automations") return "automations";
  if (location.conversationOpen) return "chat";
  if (pathname === "/" || pathname.startsWith("/projects/")) return "home";
  return null;
}
