import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { use } from "react";

import { useRightPanelStore } from "~/rightPanelStore";
import { useCanApprove } from "../GitApprove";
import { DesignStudioContext, useMainDesignStudio } from "../design/designStudio";

/**
 * Shows the Design tab from outside its provider. The main chat also switches to Design, as its
 * other controls do; a pop-out only shows the tab, which offers the switch itself.
 */
export function backToDesign(threadRef: ScopedThreadRef) {
  const { studio } = useMainDesignStudio.getState();
  if (studio && scopedThreadKey(studio.threadRef) === scopedThreadKey(threadRef))
    studio.backToDesign();
  else useRightPanelStore.getState().open(threadRef, "design");
}

/** Whether a design is built and its changes can go on to a commit, a push or a pull request. */
export function useCanApproveDesign() {
  const studio = use(DesignStudioContext);
  return useCanApprove() && studio?.build?.finished === true;
}
