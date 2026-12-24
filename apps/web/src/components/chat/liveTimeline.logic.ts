import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import type { RunId } from "@t3tools/contracts";
import type { WorkLogEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export type LiveTab = "activity" | "files" | "checks";

export function liveClock(start: string, endMs: number): string | null {
  const elapsed = endMs - Date.parse(start);
  if (!Number.isFinite(elapsed)) return null;
  const seconds = Math.max(0, Math.floor(elapsed / 1000));
  const pairs = (n: number) => n.toString().padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}:${pairs(seconds % 60)}`
    : `${Math.floor(minutes / 60)}:${pairs(minutes % 60)}:${pairs(seconds % 60)}`;
}

const checkInvocations = [
  /^(?:bun|npm|pnpm|yarn|vp)(?:\.cmd)?\s+(?:run\s+)?(?:test|typecheck|lint|check)(?:[:.-][\w:-]+)?(?=\s|$)/i,
  /^(?:npx\s+|pnpm exec\s+)?(?:jest|vitest|pytest|eslint|tsc|tsgo|oxlint|ruff|mypy)(?=\s|$)/i,
  /^(?:(?:cargo|go|dotnet|deno)\s+test|cargo\s+check|node\s+--test|uv\s+run\s+pytest)(?=\s|$)/i,
  /^python3?\s+-m\s+(?:pytest|unittest)(?=\s|$)/i,
];
export function isCheckCommand(input: string) {
  const command = commandDisplayText(input);
  return checkInvocations.some((pattern) => pattern.test(command));
}

const checksByEntry = new WeakMap<WorkLogEntry, boolean>();

// The command record has no check flag. Count explicit invocations, never a mention in output.
export function isLiveCheck(entry: WorkLogEntry): boolean {
  if (entry.itemType !== "command_execution" || entry.structuredPayload?.toolNonExecutionKind)
    return false;
  const cached = checksByEntry.get(entry);
  if (cached !== undefined) return cached;
  const check = isCheckCommand(entry.rawCommand ?? entry.command ?? "");
  checksByEntry.set(entry, check);
  return check;
}

export function liveCheckPassed(entry: WorkLogEntry): boolean {
  const command = entry.structuredPayload;
  return (
    command?.type === "command_execution" &&
    command.status === "completed" &&
    command.exitCode === 0
  );
}

export function liveActivity(
  rows: MessagesTimelineRow[],
  runId: RunId | null,
  tab: LiveTab,
  folded: boolean,
) {
  let start = rows.findLastIndex((row) => row.kind === "working");
  const heading = rows[start];
  if (heading?.kind !== "working" || heading.compacting) return null;
  // A follow-up message can arrive before the running tool settles. Keep the controls on that run.
  const previous = rows[start - 1];
  if (
    runId &&
    previous?.kind === "message" &&
    previous.message.role === "user" &&
    previous.message.runId !== runId
  ) {
    const earlier = rows.findIndex(
      (row) => row.kind === "work-live" && row.active && row.entry.runId === runId,
    );
    if (earlier >= 0 && earlier < start) {
      const ordered = rows.slice();
      ordered.splice(start, 1);
      ordered.splice(earlier, 0, heading);
      rows = ordered;
      start = earlier;
    }
  }

  const logIds = new Set<string>();
  const files = new Set<string>();
  const seen = new Set<string>();
  let passed = 0;
  let checks = 0;
  let latest: WorkLogEntry | undefined;
  let first = start + 1;
  const introduction = rows[first];
  const leadWithReply =
    introduction?.kind === "message" &&
    introduction.message.role === "assistant" &&
    introduction.message.runId === runId;
  const output = leadWithReply || folded || tab !== "activity" ? rows.slice(0, start) : null;
  if (leadWithReply) {
    output?.push(introduction);
    first++;
  }
  output?.push(heading);
  for (let index = first; index < rows.length; index++) {
    const row = rows[index]!;
    const entries = "groupedEntries" in row ? row.groupedEntries : undefined;
    if (
      (!entries && row.kind !== "thinking") ||
      entries?.some(
        (entry) =>
          (entry.runId ?? null) !== runId ||
          (folded &&
            (entry.itemType === "reasoning" ||
              entry.structuredPayload?.toolNonExecutionKind ||
              entry.structuredPayload?.deferredWork)) ||
          entry.questionAnswer ||
          entry.itemType === "user_input_request" ||
          entry.itemType === "approval_request" ||
          entry.itemType === "error" ||
          entry.itemType === "system_notice" ||
          entry.itemType === "notification" ||
          entry.tone === "error" ||
          entry.sourceActivityKind === "runtime.warning",
      )
    ) {
      output?.push(row);
      continue;
    }
    if (!folded && tab === "activity") {
      logIds.add(row.id);
      output?.push(row);
    }
    if (row.kind === "work-live") latest = row.entry;
    for (const entry of entries ?? []) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      const change =
        entry.itemType === "file_change" &&
        !entry.structuredPayload?.toolNonExecutionKind &&
        (entry.toolLifecycleStatus === "completed" || entry.toolLifecycleStatus === "inProgress") &&
        Boolean(entry.changedFiles?.length);
      const check = isLiveCheck(entry);
      if (change) for (const file of entry.changedFiles ?? []) files.add(file);
      if (check) {
        checks++;
        if (liveCheckPassed(entry)) passed++;
      }
      if (folded || !((tab === "files" && change) || (tab === "checks" && check))) continue;
      const id = `live-${tab}:${entry.id}`;
      logIds.add(id);
      output?.push({
        kind: "work",
        id,
        createdAt: entry.createdAt,
        groupedEntries: [entry],
        isExpandedToolGroup: false,
        continuesWorkLog: true,
      });
    }
  }
  return {
    rows: output ?? rows,
    followsReply: leadWithReply && !introduction.showAssistantMeta,
    logIds,
    startedAt: heading.createdAt,
    tab,
    folded,
    files: files.size,
    checks,
    passed,
    latest,
  };
}
