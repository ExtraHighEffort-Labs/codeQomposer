// Helper for scenarios that close a page of the side panel.
import type { Browser } from "@e2e-dev/web";

/**
 * Closes the page that is showing with the mouse, on the × its tab's icon turns into. That × is
 * hidden from the accessibility tree, where the Delete key closes a tab, so no role finds it.
 */
export const closeActiveTab = (browser: Browser) =>
  browser
    .locator('[data-right-panel-tab-list] [data-active-tab="true"] [data-panel-tab-close]')
    .tap();
