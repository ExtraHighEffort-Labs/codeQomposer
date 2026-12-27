import type { ScopedThreadRef } from "@t3tools/contracts";

import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";

export function openKnowledge(thread: ScopedThreadRef, noteId?: string) {
  useRightPanelStore.getState().openKnowledge(thread, noteId);
}

export function useKnowledgeNoteId(thread: ScopedThreadRef) {
  return useRightPanelStore(
    (state) =>
      selectThreadRightPanelState(state.byThreadKey, thread).surfaces.find(
        (surface) => surface.kind === "knowledge",
      )?.noteId,
  );
}
