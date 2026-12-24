import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { type M, mSource } from "gt-react";

import { readThreadShell } from "../../state/entities";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { isClosedBySettling, UNSETTLE_FIRST } from "./settledComposer.logic";

/** Why a person's action may not start a turn, read from the live thread; null when it may. */
export function settledThreadRefusal(ref: ScopedThreadRef, m: M = mSource): string | null {
  return isClosedBySettling(readThreadShell(ref)) ? m(UNSETTLE_FIRST) : null;
}

/** For a command that follows an await, when another pane may have settled the thread meanwhile. */
export function settledThreadFailure(ref: ScopedThreadRef, m: M) {
  const refusal = settledThreadRefusal(ref, m);
  return refusal === null ? null : AsyncResult.failure(Cause.fail(new Error(refusal)));
}

/** Says why a click starts nothing in a settled thread; true when it did. */
export function refusedBySettling(ref: ScopedThreadRef, m: M): boolean {
  const refusal = settledThreadRefusal(ref, m);
  if (refusal !== null) {
    toastManager.add(stackedThreadToast({ type: "warning", title: refusal }));
  }
  return refusal !== null;
}
