import { createPreviewVersionAtoms } from "@t3tools/client-runtime/state/preview-versions";

import { connectionAtomRuntime } from "../connection/runtime";
import { subscribeDocumentReturn } from "../lib/documentActivity";
import { environmentThreadShells } from "./threads";

export const previewVersionEnvironment = createPreviewVersionAtoms(connectionAtomRuntime, {
  subscribeWake: subscribeDocumentReturn,
  threadShellAtom: environmentThreadShells.threadShellAtom,
});
