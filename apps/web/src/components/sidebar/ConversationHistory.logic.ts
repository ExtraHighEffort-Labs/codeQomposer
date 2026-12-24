import {
  scopedProjectKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentThreadSearchMatch } from "@t3tools/client-runtime/state/thread-search";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId, MessageId, ScopedThreadRef } from "@t3tools/contracts";

import { searchWords } from "@t3tools/shared/searchRanking";
import { normalizeSearchText } from "../../lib/utils";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";

export type HistoryFilter = "all" | "settled" | "snoozed" | "archived";
export type HistoryRow = {
  key: string;
  ref: ScopedThreadRef;
  title: string;
  projectKey: string;
  project: string | undefined;
  host: string;
  timestamp: string;
  snippet: string;
  status: "settled" | "snoozed" | "archived" | "waiting" | "working" | "failed" | "ready";
  match?: { snippet: string; messageId?: MessageId; query?: string } | undefined;
};

export function historyScope(
  groups: readonly Pick<SidebarProjectSnapshot, "projectKey" | "memberProjectRefs">[],
  project: string | null,
  hosts: readonly EnvironmentId[],
) {
  // A saved project can be missing until its host reconnects. Never broaden it to all projects.
  const selected = groups.find((group) => group.projectKey === project);
  const refs = selected?.memberProjectRefs ?? [];
  const members = project === null ? null : new Set(refs.map(scopedProjectKey));
  const scopes = hosts
    .map((environmentId) => ({
      environmentId,
      projectIds:
        members === null
          ? null
          : refs.filter((ref) => ref.environmentId === environmentId).map((ref) => ref.projectId),
    }))
    .filter((scope) => scope.projectIds === null || scope.projectIds.length > 0);
  return { members, scopes, selected };
}

/** Settled threads the client holds. A snoozed one counts as Snoozed. */
export function loadedSettledCount(threads: readonly EnvironmentThreadShell[], now: string) {
  return threads.filter(
    (thread) =>
      thread.deletedAt === null &&
      thread.archivedAt === null &&
      thread.settledOverride === "settled" &&
      !effectiveSnoozed(thread, { now }),
  ).length;
}

export function historyRows(input: {
  threads: readonly EnvironmentThreadShell[];
  hosts: ReadonlyMap<EnvironmentId, string>;
  projects: ReadonlyMap<string, string>;
  filter: Exclude<HistoryFilter, "archived">;
  query: string;
  matches: readonly EnvironmentThreadSearchMatch[];
  now: string;
  isListed: (thread: EnvironmentThreadShell) => boolean;
  /** All lists settled threads, search results too, only when asked; the Settled filter always does. */
  showSettled: boolean;
}) {
  const words = searchWords(input.query);
  const hits = new Map<string, EnvironmentThreadSearchMatch>();
  for (const match of input.matches) {
    const key = scopedThreadKey(scopeThreadRef(match.environmentId, match.threadId));
    if (!hits.has(key)) hits.set(key, match);
  }
  const rows: HistoryRow[] = [];
  for (const thread of input.threads) {
    if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
    const snoozed = effectiveSnoozed(thread, { now: input.now });
    const settled = !snoozed && thread.settledOverride === "settled";
    if (input.filter === "snoozed" && !snoozed) continue;
    if (input.filter === "settled" && !settled) continue;
    const asked = input.showSettled || input.filter === "settled";
    // A search also finds settled threads the shelf has not reached yet.
    if (settled && !(asked && (words.length > 0 || input.isListed(thread)))) continue;
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(ref);
    const projectKey = scopedProjectKey(thread);
    const project = input.projects.get(projectKey);
    const host = input.hosts.get(thread.environmentId) ?? thread.environmentId;
    const latest = thread.source.latestVisibleMessage;
    const hit = hits.get(key);
    let match: HistoryRow["match"] = hit?.projectId === thread.projectId ? hit : undefined;
    if (words.length && !match) {
      const text = normalizeSearchText([thread.title, project, host, thread.branch].join(" "));
      if (!words.every((word) => text.includes(word))) {
        if (!latest) continue;
        const snippet = normalizeSearchText(latest.text);
        const terms = words.filter((word) => !text.includes(word));
        if (!terms.every((word) => snippet.includes(word))) continue;
        match = { snippet: latest.text, messageId: latest.id, query: terms.join(" ") };
      }
    }
    const waiting =
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest != null ||
      (thread.pendingGuestMessageCount ?? 0) > 0;
    rows.push({
      key,
      ref,
      projectKey,
      project,
      host,
      title: thread.title,
      timestamp: settled ? (thread.settledAt ?? thread.updatedAt) : thread.updatedAt,
      snippet: match?.snippet ?? latest?.text ?? thread.branch ?? "",
      match,
      status: snoozed
        ? "snoozed"
        : settled
          ? "settled"
          : waiting
            ? "waiting"
            : isThreadWorking(thread)
              ? "working"
              : thread.latestRun?.status === "failed"
                ? "failed"
                : "ready",
    });
  }
  return rows.sort((a, b) => b.timestamp.localeCompare(a.timestamp) || a.key.localeCompare(b.key));
}

export function historyPage(rows: readonly HistoryRow[], limit: number, oldest: boolean) {
  const page = oldest ? rows.slice(-limit).reverse() : rows.slice(0, limit);
  const days = new Map<number, HistoryRow[]>();
  for (const row of page) {
    const day = new Date(row.timestamp).setHours(0, 0, 0, 0);
    const entries = days.get(day);
    if (entries) entries.push(row);
    else days.set(day, [row]);
  }
  return days;
}
