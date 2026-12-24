/** Phones always use a sheet. Desktop also checks the space remaining after Projects. */
const RIGHT_PANEL_SHEET_MAX_WIDTH = 767;
export const RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY = `(max-width: ${RIGHT_PANEL_SHEET_MAX_WIDTH}px)`;
export const PREVIEW_PANEL_MIN_WIDTH = 360;
export const CHAT_COLUMN_MIN_WIDTH = 360;
export type ThreadPanelPresentation = "inline" | "popover";
