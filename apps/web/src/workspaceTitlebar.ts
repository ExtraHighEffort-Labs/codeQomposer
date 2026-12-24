// Under 768px the sidebar's toggle sits over the header. Wider, a collapsed sidebar is a rail that
// carries it, and only macOS window controls reach past the rail. A drag moves the sidebar gap before
// pointer-up commits its visibility, so the inset follows the drag.
// A macOS thread pop-out has no sidebar, so its title bar starts after the native window buttons.
export const COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS =
  "[[data-popout-window-buttons]_&]:pl-[var(--desktop-window-controls-inset,90px)] md:[[data-sidebar-state=collapsed]:not([data-sidebar-drag-state=expanded])_&]:pl-[var(--workspace-rail-titlebar-left)] md:[[data-sidebar-drag-state=collapsed]_&]:pl-[var(--workspace-rail-titlebar-left)] max-md:[[data-sidebar-state]_&]:pl-[var(--workspace-titlebar-content-left)] [[data-sidebar-drag-state]_&]:transition-none!";
