import { createContext } from "react";

/**
 * True inside a pane whose tab bar already names the page and closes it, so the page leaves out its
 * own header, close button and version rail. Content that leaves the pane for the whole window has
 * no such bar over it and provides `false`.
 */
export const UnifiedPanelContext = createContext(false);
