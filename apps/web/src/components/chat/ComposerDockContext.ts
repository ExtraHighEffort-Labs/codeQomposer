import { createContext } from "react";

export const STOP_LANDED_CLICK_GUARD_MS = 500;

export const ComposerDockContext = createContext<{
  stopHost: HTMLDivElement | null;
  resumeInDock: boolean;
} | null>(null);
