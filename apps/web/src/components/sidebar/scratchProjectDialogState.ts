import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "../../rpc/atomRegistry";

export const scratchProjectDialogAtom = Atom.make<ScopedThreadRef | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("scratch-project:dialog-thread"),
);

export function openScratchProjectDialog(threadRef: ScopedThreadRef) {
  appAtomRegistry.set(scratchProjectDialogAtom, threadRef);
}
