import type { OrchestrationV2AppThread } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

/**
 * The `reopenedAt` for a thread a person brings back from Settled now, never earlier than a linked
 * pull request's merge. Settlement no longer reads it; it stays recorded for compatibility.
 */
export function reopenedByPerson(
  thread: Pick<OrchestrationV2AppThread, "pullRequests">,
  now: DateTime.Utc,
): DateTime.Utc {
  let reopenedAtMs = DateTime.toEpochMillis(now);
  for (const { snapshot } of thread.pullRequests ?? []) {
    const finishedAtMs = Date.parse(snapshot?.mergedAt ?? "");
    if (finishedAtMs > reopenedAtMs) reopenedAtMs = finishedAtMs;
  }
  return DateTime.makeUnsafe(reopenedAtMs);
}
