import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { isListedThreadLineage, type ScopedThreadRef } from "@t3tools/contracts";

/** What a conversation holds that a destination can open. */
export type ThreadSignal = "request" | "working";

/** What a destination looks for when a named project lends it one of its conversations. */
export function wantedSignal(destination: string): ThreadSignal | null {
  switch (destination) {
    case "requests":
      return "request";
    case "live":
      return "working";
    default:
      return null;
  }
}

export const isListedThread = (thread: EnvironmentThreadShell) =>
  thread.archivedAt === null && thread.deletedAt === null && isListedThreadLineage(thread.lineage);

/** Everything about one conversation a destination can tell from what this window already holds. */
export interface ThreadRecords {
  readonly thread: EnvironmentThreadShell | null;
}

export function threadSignals(records: ThreadRecords): ReadonlySet<ThreadSignal> {
  const { thread } = records;
  const signals = new Set<ThreadSignal>();
  const add = (signal: ThreadSignal, when: unknown) => {
    if (when) signals.add(signal);
  };
  add(
    "request",
    thread &&
      (thread.hasPendingApprovals ||
        thread.hasPendingUserInput ||
        thread.pendingSubagentRequest != null ||
        (thread.pendingGuestMessageCount ?? 0) > 0),
  );
  add("working", thread && threadRuntimeIsActive(thread.runtime));
  return signals;
}

/**
 * The conversation a destination opens in: the named one when it has what the destination shows
 * or no project is searched; else the searched project's most recent conversation that has it;
 * else the named one, or the project's most recent unless only a fitting one will do.
 */
export function chooseThread(input: {
  readonly wanted: ThreadSignal | null;
  readonly named: ScopedThreadRef | null;
  /** The searched project's listed conversations, most recent first. */
  readonly candidates: ReadonlyArray<ScopedThreadRef> | null;
  readonly has: (ref: ScopedThreadRef, signal: ThreadSignal) => boolean;
}): ScopedThreadRef | null {
  const { wanted, named, candidates, has } = input;
  if (candidates === null || (named && (wanted === null || has(named, wanted)))) return named;
  const match = wanted === null ? undefined : candidates.find((ref) => has(ref, wanted));
  const onlyFitting = wanted === "request" || wanted === "working";
  return match ?? named ?? (onlyFitting ? null : (candidates[0] ?? null));
}
