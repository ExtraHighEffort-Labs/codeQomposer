import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react";

import { isElectron } from "../../env";
import { environmentThreadDetails, runningThreadKeepAliveAtom } from "../../state/threads";
import { createHeldThreadAtom, workingActivity } from "./PostcardWorking.logic";

// Only the desktop app holds every running conversation open. Reading its keep-alive in a browser
// would mount it there and open them all.
const heldThreadAtom = createHeldThreadAtom({
  heldAtom: isElectron
    ? runningThreadKeepAliveAtom
    : Atom.make(new Map()).pipe(Atom.withLabel("web-postcard-working:none-held")),
  detailAtom: environmentThreadDetails.quietThreadAtom,
});

/** What a running conversation is doing. Apart from the row, so a new step redraws this alone. */
export function WorkingActivityLabel({
  thread,
  active,
  nearViewport,
}: {
  thread: EnvironmentThreadShell;
  active: boolean;
  nearViewport: boolean;
}) {
  const m = useMessages();
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  // A browser subscribes only while the row is open or near the viewport.
  const detail = useAtomValue(
    active || (!isElectron && nearViewport)
      ? environmentThreadDetails.quietThreadAtom(ref)
      : heldThreadAtom(threadKey(ref)),
  );
  return <span dir="auto">{workingActivity(thread, detail?.projection ?? null, m).label}</span>;
}
