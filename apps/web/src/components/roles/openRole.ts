import type { ScopedThreadRef } from "@t3tools/contracts";

import { useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";

/** Shows the thread's Role tab. False, changing nothing, while Agent Team is turned off. */
export function openRole(threadRef: ScopedThreadRef): boolean {
  if (!appAtomRegistry.get(serverEnvironment.featuresAtom(threadRef.environmentId)).roles) {
    return false;
  }
  useRightPanelStore.getState().open(threadRef, "role");
  return true;
}
