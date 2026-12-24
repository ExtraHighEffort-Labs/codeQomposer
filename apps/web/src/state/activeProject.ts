import type { ScopedProjectRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

/**
 * The project on screen: the open conversation's or draft's, or the project page's. Null on every
 * other page, Settings and Usage included. `startActiveProjectTracking` keeps it current.
 */
export const activeProjectRefAtom = Atom.make<ScopedProjectRef | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-active-project-ref"),
);
