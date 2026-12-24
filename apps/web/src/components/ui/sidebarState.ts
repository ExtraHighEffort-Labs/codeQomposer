export type ResponsiveSidebarState = "expanded" | "collapsed";

export interface SidebarOpenState {
  readonly open: boolean;
  /** Narrow windows start as a rail and never overwrite the saved desktop choice. */
  readonly openCompact: boolean;
  readonly openMobile: boolean;
}

export function desktopSidebarOpen(state: SidebarOpenState, compact: boolean) {
  return compact ? state.openCompact : state.open;
}

export function withDesktopSidebarOpen(
  state: SidebarOpenState,
  compact: boolean,
  open: boolean,
): SidebarOpenState {
  return compact ? { ...state, openCompact: open } : { ...state, open };
}

export function resolveSidebarState(input: {
  isMobile: boolean;
  open: boolean;
  openMobile: boolean;
}): ResponsiveSidebarState {
  return (input.isMobile ? input.openMobile : input.open) ? "expanded" : "collapsed";
}
