import type { SidebarThreadSummary } from "../../types";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

export type PostcardRowTag = Exclude<ThreadListStatus, "ready"> | "unread" | "draft" | "stopped";

/** A row closes with one tag; null leaves the spot to the time of the last activity. */
export function resolvePostcardRowTag(row: {
  status: ThreadListStatus;
  isUnread: boolean;
  hasUnsentDraft: boolean;
  latestRun: Pick<NonNullable<SidebarThreadSummary["latestRun"]>, "status"> | null;
}): PostcardRowTag | null {
  if (row.status !== "ready") return row.status;
  if (row.isUnread) return "unread";
  if (row.hasUnsentDraft) return "draft";
  const run = row.latestRun?.status;
  return run === "interrupted" || run === "cancelled" ? "stopped" : null;
}
