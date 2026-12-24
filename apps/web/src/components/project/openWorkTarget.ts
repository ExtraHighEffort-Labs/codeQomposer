import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";

import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import { useRightPanelStore } from "../../rightPanelStore";

export function openWorkTarget(
  thread: { readonly environmentId: EnvironmentId; readonly id: ThreadId },
  navigateToThread: (ref: ScopedThreadRef) => unknown,
) {
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  return Promise.resolve(navigateToThread(ref)).then(() => {
    const panels = useRightPanelStore.getState();
    panels.setMaximized(ref, false);
    if (
      window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY).matches ||
      document.querySelector("[data-use-tool-sheet]") !== null
    )
      panels.close(ref);
  });
}
