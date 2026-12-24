import { createContext, useContext } from "react";

export interface SettingsFrame {
  /** Remounts the open page, so drafts in its fields do not outlive a restore. */
  readonly remountPage: () => void;
}

const SettingsFrameContext = createContext<SettingsFrame>({ remountPage: () => undefined });

export const SettingsFrameProvider = SettingsFrameContext.Provider;

export function useSettingsFrame(): SettingsFrame {
  return useContext(SettingsFrameContext);
}
