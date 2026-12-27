import type { EnvironmentId, ThreadDesign } from "@t3tools/contracts";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../state/server";

/**
 * The mode a draft's first message starts its thread in. Undefined for an ordinary thread, and on a
 * machine without Design Mode, where the draft may have moved since the choice.
 */
export function draftSendDesign(
  draftId: DraftId,
  environmentId: EnvironmentId,
): ThreadDesign | undefined {
  const design = useComposerDraftStore.getState().getDraftSession(draftId)?.design;
  return design?.mode === "design" &&
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
      .designMode === true
    ? design
    : undefined;
}
