import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";

/**
 * Conversations of a project that is being deleted. They go one by one before the project does,
 * and an open one is left only once the removal ends, so its page does not report it missing.
 */
export const removingThreadKeysAtom = Atom.make<ReadonlySet<string> | null>(null).pipe(
  Atom.keepAlive,
);

export function setRemovingThreadKeys(keys: ReadonlySet<string> | null) {
  appAtomRegistry.set(removingThreadKeysAtom, keys);
}
