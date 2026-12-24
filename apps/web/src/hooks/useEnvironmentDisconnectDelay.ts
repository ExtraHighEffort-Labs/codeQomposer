import { deadlineAfter } from "@t3tools/client-runtime/clock";
import type { EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { useDeadlinePassed } from "./useDeadline";

const DISCONNECT_DELAY_MS = 20_000;
// A reconnect shorter than this is over before anyone could act on it.
const RECONNECT_GRACE_MS = 1_000;
const BACK_ONLINE_MS = 4_000;

export type ConnectionNotice = "none" | "lost" | "back";

export function useEnvironmentDisconnectDelay(unavailableEnvironmentId: EnvironmentId | null) {
  return useEnvironmentStateHeldFor(unavailableEnvironmentId, DISCONNECT_DELAY_MS);
}

/**
 * Whether `environmentId` has stayed the same non-null value for `delayMs`. Every change starts a
 * new delay, so leaving and returning to an id restarts it.
 */
function useEnvironmentStateHeldFor(environmentId: EnvironmentId | null, delayMs: number) {
  const [held, setHeld] = useState(() => ({
    environmentId,
    deadline: deadlineAfter(delayMs),
  }));
  if (held.environmentId !== environmentId) {
    setHeld({ environmentId, deadline: deadlineAfter(delayMs) });
  }
  const elapsed = useDeadlinePassed(held.environmentId === null ? null : held.deadline);
  return environmentId !== null && held.environmentId === environmentId && elapsed;
}

/**
 * What to tell the user about an environment's connection. "lost" holds until it reconnects, and
 * "back" follows briefly, only after a loss the user was told about.
 */
export function useConnectionNotice(
  environment: {
    readonly environmentId: EnvironmentId;
    readonly connection: EnvironmentConnectionPresentation;
  } | null,
): ConnectionNotice {
  const environmentId = environment?.environmentId ?? null;
  const phase = environment?.connection.phase ?? "connected";
  const retrying = phase === "connecting" || phase === "reconnecting";
  const graceElapsed = useEnvironmentStateHeldFor(
    retrying ? environmentId : null,
    RECONNECT_GRACE_MS,
  );
  const [stored, setStored] = useState<{
    readonly environmentId: EnvironmentId | null;
    readonly backUntil: number | null;
  } | null>(null);
  let told = stored?.environmentId === environmentId ? stored : null;
  const lost =
    phase !== "connected" &&
    (!retrying ||
      graceElapsed ||
      environment?.connection.awaitingApproval === true ||
      told?.backUntil === null);
  if (lost) {
    // A first connection is not a loss, so finishing one says nothing.
    if (phase === "reconnecting" || phase === "offline" || phase === "error") {
      if (told?.backUntil !== null) told = { environmentId, backUntil: null };
    }
  } else if (phase === "connected" && told?.backUntil === null) {
    told = { environmentId, backUntil: deadlineAfter(BACK_ONLINE_MS) };
  }
  if (told !== stored) setStored(told);
  const backPassed = useDeadlinePassed(told?.backUntil ?? null);
  if (lost) return "lost";
  return phase === "connected" && told !== null && !backPassed ? "back" : "none";
}
