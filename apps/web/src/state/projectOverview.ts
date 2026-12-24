import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";

import { buildAttentionItems, type AttentionItem } from "./attention";

/** How many results the overview keeps, newest first. */
const RECENT_RESULTS = 8;
/** A conversation's last finished run counts as a recent result for this long. */
const RESULT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const ACTIVE_RUN = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const NO_THREAD_KEYS: ReadonlySet<string> = new Set();

export interface OverviewEntry {
  readonly kind: "conversation";
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  /** At work now, waiting to start, or finished. */
  readonly state: "running" | "queued" | "finished";
  readonly at: string | null;
}

export interface ProjectOverview {
  /** The project's conversations, newest first. */
  readonly conversations: ReadonlyArray<EnvironmentThreadShell>;
  /** Exactly what Needs you lists for this project, in the same order. */
  readonly needsYou: ReadonlyArray<AttentionItem>;
  /** Conversations at work or waiting to start. */
  readonly working: ReadonlyArray<OverviewEntry>;
  readonly results: ReadonlyArray<OverviewEntry>;
}

const threadKey = (thread: { readonly environmentId: string; readonly id: string }) =>
  `${thread.environmentId}:${thread.id}`;

const newestFirst = (a: string | null, b: string | null) => (b ?? "").localeCompare(a ?? "");

export function buildProjectOverview(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** `${environmentId}:${projectId}` of every project in this overview. */
  readonly members: ReadonlySet<string>;
  /** Tasks shown under the thread that delegated them, by thread key, as the sidebar lists them. */
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly lastVisitedAt: (thread: EnvironmentThreadShell) => string | null | undefined;
  readonly now: number;
}): ProjectOverview {
  const inProject = input.threads.filter((thread) =>
    input.members.has(`${thread.environmentId}:${thread.projectId}`),
  );
  // The conversations the project's sidebar folder lists, by the same rule.
  const delegatedUnderParent = input.delegatedUnderParent ?? NO_THREAD_KEYS;
  const listed = inProject.filter(
    (thread) =>
      thread.archivedAt === null &&
      thread.deletedAt === null &&
      !isShownUnderParent(
        { environmentId: thread.environmentId, threadId: thread.id },
        thread.lineage,
        delegatedUnderParent,
      ),
  );
  const needsYou = buildAttentionItems(inProject, input.lastVisitedAt);
  const waiting = new Set(needsYou.map((item) => threadKey(item.thread)));
  const working: OverviewEntry[] = [];
  const results: OverviewEntry[] = [];
  for (const thread of listed) {
    // A conversation that waits for the person is already in Needs you.
    if (waiting.has(threadKey(thread))) continue;
    const key = `${threadKey(thread)}:conversation`;
    // Where the conversation stands now, read as the sidebar reads it: from its runtime, not its
    // latest run, which may be a follow-up queued behind the turn at work.
    const runtime = thread.runtime;
    if (runtime && ACTIVE_RUN.has(runtime.status)) {
      working.push({
        kind: "conversation",
        key,
        thread,
        state:
          runtime.status === "waiting" ||
          (runtime.status === "running" && thread.blockedOnThreadWait !== true)
            ? "running"
            : "queued",
        at: runtime.activityStartedAt ?? thread.latestRun?.startedAt ?? null,
      });
      continue;
    }
    const run = thread.latestRun;
    if (!run) continue;
    if (
      run.status === "completed" &&
      run.completedAt !== null &&
      input.now - Date.parse(run.completedAt) <= RESULT_WINDOW_MS
    ) {
      results.push({ kind: "conversation", key, thread, state: "finished", at: run.completedAt });
    }
  }
  return {
    conversations: listed.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    needsYou,
    // Running before queued, then the conversation most recently at work first.
    working: working.toSorted(
      (a, b) =>
        Number(isQueued(a)) - Number(isQueued(b)) ||
        b.thread.updatedAt.localeCompare(a.thread.updatedAt) ||
        a.key.localeCompare(b.key),
    ),
    results: results
      .toSorted((a, b) => newestFirst(a.at, b.at) || a.key.localeCompare(b.key))
      .slice(0, RECENT_RESULTS),
  };
}

function isQueued(entry: OverviewEntry) {
  return entry.state === "queued";
}
