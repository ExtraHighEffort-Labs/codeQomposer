/** The tools a side panel offers as tabs, in strip order. */
export const PANEL_TOOLS = [
  "design",
  "preview",
  "pull-request",
  "diff",
  "files",
  "tickets",
  "knowledge",
  "role",
] as const;
export type PanelTool = (typeof PANEL_TOOLS)[number];

const STUDIO_SURFACES = [
  "design",
  "preview",
  "snapshot",
  "pull-request",
  "diff",
  "files",
  "file",
  "knowledge",
] as const;

export type StudioPaneKind = (typeof STUDIO_SURFACES)[number];

export function isStudioPaneSurface<T extends { readonly kind: string }>(
  surface: T,
): surface is Extract<T, { readonly kind: StudioPaneKind }> {
  return STUDIO_SURFACES.some((kind) => kind === surface.kind);
}

export function studioBrowseKind(surface: string | undefined) {
  const tool = panelToolOf(surface);
  return tool === "design" || tool === "preview" || tool === "pull-request" ? tool : null;
}

/** The tool an open page belongs to. Null for one that only ever has a tab of its own. */
export function panelToolOf(kind: string | undefined): PanelTool | null {
  switch (kind) {
    case "snapshot":
      return "preview";
    case "file":
      return "files";
    default:
      return PANEL_TOOLS.find((tool) => tool === kind) ?? null;
  }
}

/** The tools that still need a tab to open them, since none of their pages is open. */
export function unopenedPanelTools(
  available: ReadonlySet<PanelTool>,
  openKinds: readonly string[],
): readonly PanelTool[] {
  const open = new Set(openKinds.map(panelToolOf));
  return PANEL_TOOLS.filter((tool) => available.has(tool) && !open.has(tool));
}

/** Where a key moves focus in a row of tabs, or null when it is not one that moves it. */
export function nextPanelTabIndex(
  key: string,
  index: number,
  count: number,
  rightToLeft: boolean,
): number | null {
  if (index < 0 || index >= count) return null;
  switch (key) {
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case "ArrowLeft":
    case "ArrowRight": {
      const step = (key === "ArrowRight") === rightToLeft ? -1 : 1;
      return (index + step + count) % count;
    }
    default:
      return null;
  }
}

const PANE = "studioPane";

/** The chat whose panel a history entry shows beside the Team chat. Saved state can hold anything. */
export function studioPaneOf(state: unknown): string | null {
  const thread =
    typeof state === "object" && state !== null ? (state as Record<string, unknown>)[PANE] : null;
  return typeof thread === "string" && thread !== "" ? thread : null;
}

export function withStudioPane<State extends object>(
  state: State,
  threadId: string | null,
): State & { readonly studioPane?: string } {
  const { [PANE]: _, ...rest } = state as State & { studioPane?: string };
  return (threadId === null ? rest : { ...rest, [PANE]: threadId }) as State & {
    readonly studioPane?: string;
  };
}

/**
 * How to close the panel a history entry shows. An entry is only ever added over the same page
 * without the panel, so stepping back closes it. An entry with nothing under it is replaced, since
 * stepping back from there would leave the app.
 */
export function studioPaneExit(state: unknown): "back" | "replace" | null {
  if (studioPaneOf(state) === null) return null;
  const index = (state as Record<string, unknown>).__TSR_index;
  return typeof index === "number" && index > 0 ? "back" : "replace";
}
