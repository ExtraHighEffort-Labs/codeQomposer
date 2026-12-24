import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { MessageId, RuntimeMode, ScopedThreadRef } from "@t3tools/contracts";

// Only the client that sent a message can act on it. History sync and a second paired browser must never start a server.
const pending = new Map<string, { id: MessageId; fullAccess: boolean; claimed: boolean }>();
const turnKey = (ref: ScopedThreadRef, id: MessageId) => JSON.stringify([scopedThreadKey(ref), id]);

export function watchForFinishedSite(ref: ScopedThreadRef, id: MessageId, mode: RuntimeMode) {
  if (watchedSiteTurn(ref, id)) return;
  pending.set(turnKey(ref, id), {
    id,
    fullAccess: mode === "full-access",
    claimed: false,
  });
  if (pending.size > 64) pending.delete(pending.keys().next().value!);
}

export function watchedSiteTurn(ref: ScopedThreadRef, id: MessageId) {
  return pending.get(turnKey(ref, id));
}

export function claimSiteTurn(ref: ScopedThreadRef, id: MessageId) {
  const turn = watchedSiteTurn(ref, id);
  if (!turn || turn.claimed) return false;
  turn.claimed = true;
  return true;
}

/** Lets the conversation open a page the comparison screen was left before saving. */
export function releaseSiteTurn(turn: { claimed: boolean }) {
  turn.claimed = false;
}

export function finishSiteTurn(id: MessageId, ref?: ScopedThreadRef) {
  if (ref) {
    pending.delete(turnKey(ref, id));
    return;
  }
  // A cancelled send may have only its generated message id.
  const matches = [...pending].filter(([, turn]) => turn.id === id);
  if (matches.length === 1) pending.delete(matches[0]![0]);
}
