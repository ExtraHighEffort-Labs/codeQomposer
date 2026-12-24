import type { OrchestrationV2AppThread } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

/**
 * The `reopenedAt` for a thread a person brings back from Settled now. A linked pull request that
 * already finished stays covered when its host's clock runs ahead of this one.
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
