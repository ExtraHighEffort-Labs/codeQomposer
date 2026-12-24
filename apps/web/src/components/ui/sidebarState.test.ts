import { expect, it } from "vite-plus/test";

import { desktopSidebarOpen, resolveSidebarState, withDesktopSidebarOpen } from "./sidebarState";

it.each([true, false])(
  "keeps the desktop choice (open=%s) independent of a narrow window and phone drawer",
  (open) => {
    const initial = { open: !open, openCompact: false, openMobile: false };
    const desktop = withDesktopSidebarOpen(initial, false, open);
    const narrow = withDesktopSidebarOpen(desktop, true, !open);
    expect(desktopSidebarOpen(narrow, true)).toBe(!open);
    expect(resolveSidebarState({ ...narrow, isMobile: true })).toBe("collapsed");
    const phone = { ...narrow, openMobile: true };
    expect(resolveSidebarState({ ...phone, isMobile: true })).toBe("expanded");
    expect(desktopSidebarOpen(phone, false)).toBe(open);
  },
);
