import { openCommandPalette } from "../../commandPaletteBus";
import { useCommandPaletteStore } from "../../commandPaletteStore";

export function useWorkspaceExplorerOpen() {
  return useCommandPaletteStore((state) => state.open && state.mode === "command");
}

export function openWorkspaceExplorer(): void {
  openCommandPalette();
}
