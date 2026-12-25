import type {
  ThreadStructure,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { isCompleteTurnItemRow } from "@t3tools/client-runtime/state/threads";
import { turnItemIsWorkspacePreparation } from "@t3tools/client-runtime/state/turn-item-presentation";
import {
  commandDisplayText,
  commandProgramName,
} from "@t3tools/client-runtime/work-log/command-label";
import {
  contextCompactionLabel,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupAction,
  workEntryDisplayIndicatesToolFailure,
  workEntryHiddenByToolCallVisibility,
  type ToolGroupAction,
  type WorkLogPresentationEntry,
} from "@t3tools/client-runtime/work-log/presentation";
import {
  canStopTurnItem,
  isOrchestrationV2WorkActive,
  type OrchestrationV2ProjectedTurnItem,
  type RunId,
} from "@t3tools/contracts";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import {
  createTurnAttemptResolver,
  deriveTimelineEntriesFromVisibleTurnItems,
} from "../../session-logic";
import {
  commandResultState,
  type CommandResultState,
} from "../terminal/TerminalCommandResult.logic";
import { isCheckCommand, type LiveTab } from "./liveTimeline.logic";

// Their next word names the job. After any other program it can already be a value.
const JOB_PROGRAMS = new Set(
  "bun bunx cargo deno docker dotnet gh git go just make npm npx pnpm turbo uv uvx vp yarn".split(
    " ",
  ),
);
const RUNS_NEXT_WORD = /^(?:run|exec|x|dlx)$/;
const JOB_WORD = /^[ \t]+([a-z][\w:.-]{0,39})(?=[\s;&|)]|$)/i;
// The first word of each command in a script, past any NAME=value before it.
const CALLS = /(?:^|[;&|(\n])\s*(?:[a-z_]\w*=[^\s;&|()]*\s+)*([^\s;&|()]+)/gi;

export interface CommandSummary {
  readonly text: string;
  /** The command is a check and nothing after it can change its exit code. */
  readonly decisive: boolean;
}

/** The program and its job. Arguments can hold secrets, so "…" stands for all of them. */
export function commandSummary(input: string): CommandSummary | null {
  const name = commandProgramName(input);
  if (name === null) return null;
  const words = [name.replace(/\.(?:exe|cmd|bat|ps1)$/i, "")];
  const script = commandDisplayText(input).slice(0, 2_000);
  const call = [...script.matchAll(CALLS)].find(
    (match) => match[1]!.split(/[\\/]/).at(-1) === name,
  );
  if (!call) return { text: `${words[0]} …`, decisive: false };

  let rest = script.slice(call.index + call[0].length);
  const check = isCheckCommand(name + rest);
  const takeWord = () => {
    const word = JOB_WORD.exec(rest);
    if (!word) return "";
    words.push(word[1]!);
    rest = rest.slice(word[0].length);
    return word[1]!;
  };
  if (JOB_PROGRAMS.has(words[0]!.toLowerCase()) && RUNS_NEXT_WORD.test(takeWord())) takeWord();
  const unseen = rest.replace(/\s*\d?>&\d/g, "").trim();
  return {
    text: unseen ? `${words.join(" ")} …` : words.join(" "),
    // In `lint | tail` or `lint || true` the exit code belongs to what follows the check.
    decisive: check && !/[|;&\n]/.test(unseen.replace(/&&|&>/g, "")),
  };
}

type Row = OrchestrationV2ProjectedTurnItem;

const WORK_TYPES: ReadonlySet<ThreadStructureTurnItem["type"]> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
  "compaction",
]);

// A row keeps its identity while its item is unchanged, so each is read once.
const entries = new WeakMap<Row, WorkLogPresentationEntry>();

function workEntry(row: Row): WorkLogPresentationEntry {
  const known = entries.get(row);
  if (known) return known;
  const { item } = row;
  const [derived] = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [row],
    optimisticMessages: [],
  });
  // The chat shows some finished tools as cards, which have no work entry of their own.
  const entry: WorkLogPresentationEntry =
    derived?.kind === "work"
      ? derived.entry
      : {
          id: item.id,
          createdAt: "",
          label: item.title ?? item.type,
          tone: "tool",
          itemType: item.type,
          toolLifecycleStatus: "completed",
          structuredPayload: item,
        };
  entries.set(row, entry);
  return entry;
}

function isHidden(row: Row, visibility: ToolCallVisibility): boolean {
  return (
    visibility !== "showAll" && workEntryHiddenByToolCallVisibility(workEntry(row), visibility)
  );
}

export interface LiveDockWork {
  /** Oldest first. */
  readonly rows: readonly Row[];
  readonly command: {
    readonly text: string | null;
    readonly state: CommandResultState;
    /** The exit code proves this check passed; other successes only finished. */
    readonly verified: boolean;
  } | null;
  /** The newest running step that Stop can end alone, also when Settings hides its row. */
  readonly stoppable: Row | null;
}

/** What the run's current attempt did, without the tool calls that Settings hides. */
export function liveDockWork(
  projection: ThreadStructure | null | undefined,
  runId: RunId | null | undefined,
  visibility: ToolCallVisibility,
): LiveDockWork {
  const run = projection?.runs.find((entry) => entry.id === runId);
  if (!projection || !run || run.status === "rolled_back")
    return { rows: [], command: null, stoppable: null };
  const resolveAttempt = run.activeAttemptId ? createTurnAttemptResolver(projection) : null;
  const all = projection.visibleTurnItems.filter((row): row is Row => {
    if (
      row.item.runId !== runId ||
      row.item.threadId !== projection.thread.id ||
      row.visibility !== "local" ||
      row.sourceThreadId !== projection.thread.id ||
      row.item.toolNonExecutionKind ||
      !WORK_TYPES.has(row.item.type) ||
      !isCompleteTurnItemRow(row) ||
      turnItemIsWorkspacePreparation(row.item)
    )
      return false;
    const attempt = resolveAttempt?.(row.item);
    return !attempt || attempt.id === run.activeAttemptId;
  });
  const last = all.findLast(({ item }) => item.type === "command_execution");
  let command: LiveDockWork["command"] = null;
  // When Settings hides the newest command, an older one would pass for the last.
  if (last?.item.type === "command_execution" && !isHidden(last, visibility)) {
    const summary = commandSummary(last.item.input);
    const state = commandResultState(last.item);
    command = {
      text: summary?.text ?? null,
      state,
      verified: state === "passed" && last.item.exitCode === 0 && summary?.decisive === true,
    };
  }
  return {
    rows: all.filter((row) => !isHidden(row, visibility)),
    command,
    stoppable: all.findLast(({ item }) => canStopTurnItem(item)) ?? null,
  };
}

const DOING: Partial<Record<ToolGroupAction, string>> = {
  read: msg("Reading files"),
  edit: msg("Editing files"),
  "code-search": msg("Searching the code"),
  search: msg("Searching the web"),
  browser: msg("Using the browser"),
  device: msg("Using a device"),
};

function doingLabel(row: Row, resolve: MessageResolver): string {
  const { item } = row;
  if (item.type === "subagent") return resolve(msg("Running a subagent"));
  if (item.type === "compaction") return contextCompactionLabel(item, resolve);
  if (item.type === "command_execution") {
    const program = commandSummary(item.input)?.text;
    return program ? resolve(msg`Running ${{ program }}`) : resolve(msg("Running a command"));
  }
  const entry = { ...workEntry(row), toolLifecycleStatus: "inProgress" as const };
  return (
    resolveWorkEntryToolPresentation(entry, undefined, resolve)?.displayName ??
    resolve(DOING[toolGroupAction(entry)] ?? msg("Using a tool"))
  );
}

/**
 * What the run's newest item is doing, for a run whose plan does not say. As in the chat, a finished
 * one counts until the next starts, except a command: the dock shows its result. Null when that item
 * failed, or Settings hides it.
 */
export function liveDockActivity(
  projection: ThreadStructure | null | undefined,
  runId: RunId | null | undefined,
  visibility: ToolCallVisibility,
  resolve: MessageResolver = mSource,
): string | null {
  const row = projection?.visibleTurnItems.findLast(
    ({ item, visibility: source, sourceThreadId }) =>
      source === "local" &&
      sourceThreadId === projection.thread.id &&
      item.threadId === projection.thread.id &&
      item.runId === runId &&
      (WORK_TYPES.has(item.type) || item.type === "reasoning" || item.type === "assistant_message"),
  );
  if (!row) return null;
  const active = isOrchestrationV2WorkActive(row.item.status);
  if (row.item.toolNonExecutionKind || (!active && row.item.status !== "completed")) return null;
  if (row.item.type === "reasoning") return resolve(msg("Thinking"));
  if (row.item.type === "assistant_message")
    return row.item.streaming ? resolve(msg("Writing a reply")) : null;
  if (
    !isCompleteTurnItemRow(row) ||
    turnItemIsWorkspacePreparation(row.item) ||
    isHidden(row, visibility) ||
    (!active && (row.item.type === "command_execution" || row.item.type === "compaction"))
  )
    return null;
  return doingLabel(row, resolve);
}

export interface LiveDockLogRow {
  readonly id: string;
  readonly label: string;
  readonly state: CommandResultState;
  readonly startedAt: number | null;
  /** Null while it runs, or when the provider did not time it. */
  readonly elapsedMs: number | null;
}

/** The chat keeps the whole log; this one redraws with every step. */
export const LIVE_DOCK_LOG_LIMIT = 100;

const GROUPED: ReadonlySet<ToolGroupAction> = new Set([
  "read",
  "edit",
  "code-search",
  "search",
  "browser",
  "device",
  "other",
]);

export function workState(row: Row): CommandResultState {
  const { item } = row;
  if (item.type === "command_execution") return commandResultState(item);
  if (isOrchestrationV2WorkActive(item.status)) return "running";
  if (item.status === "cancelled" || item.status === "interrupted") return "stopped";
  return item.status === "failed" || workEntryDisplayIndicatesToolFailure(workEntry(row))
    ? "failed"
    : "passed";
}

function doneLabel(rows: readonly Row[], resolve: MessageResolver): string {
  const { item } = rows[0]!;
  if (item.type === "compaction") return contextCompactionLabel(item, resolve);
  if (item.type === "command_execution") {
    const program = commandSummary(item.input)?.text;
    return program ? resolve(msg`Ran ${{ program }}`) : resolve(msg("Ran command"));
  }
  return summarizeToolGroup(rows.map(workEntry), resolve).summary;
}

/** The run's work, oldest first. Like steps in a row are one line, such as "Read 4 files". */
export function liveDockLog(
  work: readonly Row[],
  resolve: MessageResolver = mSource,
): { readonly rows: readonly LiveDockLogRow[]; readonly earlier: number } {
  const groups: { rows: Row[]; state: CommandResultState; action: ToolGroupAction | null }[] = [];
  for (const row of work.slice(-LIVE_DOCK_LOG_LIMIT)) {
    const { type } = row.item;
    const state = workState(row);
    const tool = type !== "command_execution" && type !== "subagent" && type !== "compaction";
    const action = tool ? toolGroupAction(workEntry(row)) : null;
    const previous = groups.at(-1);
    if (
      previous &&
      action !== null &&
      GROUPED.has(action) &&
      previous.action === action &&
      previous.state === state &&
      state !== "running"
    )
      previous.rows.push(row);
    else groups.push({ rows: [row], state, action });
  }
  return {
    earlier: Math.max(0, work.length - LIVE_DOCK_LOG_LIMIT),
    rows: groups.map(({ rows, state }) => {
      const { item } = rows[0]!;
      const starts = rows.flatMap((row) =>
        row.item.startedAt ? [DateTime.toEpochMillis(row.item.startedAt)] : [],
      );
      const ends = rows.flatMap((row) =>
        row.item.completedAt ? [DateTime.toEpochMillis(row.item.completedAt)] : [],
      );
      const timed = starts.length === rows.length && ends.length === rows.length;
      return {
        id: item.id,
        label:
          item.type === "subagent"
            ? formatSubagentDisplayTitle(item.title?.trim() || resolve(msg("Subagent")))
            : state === "running"
              ? doingLabel(rows[0]!, resolve)
              : doneLabel(rows, resolve),
        state,
        startedAt: starts.length > 0 ? Math.min(...starts) : null,
        elapsedMs:
          state !== "running" && timed
            ? Math.max(0, Math.max(...ends) - Math.min(...starts))
            : null,
      };
    }),
  };
}

const actionInfo = new WeakMap<
  Row,
  { state: CommandResultState; check: boolean; verified: boolean }
>();

function dockAction(row: Row) {
  const known = actionInfo.get(row);
  if (known) return known;
  const { item } = row;
  const state = workState(row);
  const check = item.type === "command_execution" && isCheckCommand(item.input);
  const verified =
    check &&
    state === "passed" &&
    item.exitCode === 0 &&
    commandSummary(item.input)?.decisive === true;
  const info = { state, check, verified };
  actionInfo.set(row, info);
  return info;
}

export function dockDetails(work: readonly Row[], tab: LiveTab | null, limit: number) {
  const paths = new Set<string>();
  const matches: Row[] = [];
  const failures: Row[] = [];
  const running: Row[] = [];
  let checks = 0;
  let passed = 0;
  let failedCheck = false;
  for (const row of work) {
    const { item } = row;
    const { state, check, verified } = dockAction(row);
    if (state === "failed") failures.push(row);
    if (tab === "activity" && state === "running") running.push(row);
    if (check) {
      checks++;
      if (verified) passed++;
      if (state === "failed") failedCheck = true;
    }
    const changed =
      item.type === "file_change" && (item.status === "completed" || item.status === "running");
    if (changed) {
      if (item.changes?.length) for (const file of item.changes) paths.add(file.path);
      else paths.add(item.fileName);
    }
    if (
      (tab === "activity" && state !== "running") ||
      (tab === "files" && changed) ||
      (tab === "checks" && check)
    )
      matches.push(row);
  }
  // Concurrent tools can finish in the opposite order to their launches.
  if (tab === "activity")
    matches.sort(
      (a, b) =>
        DateTime.toEpochMillis(a.item.completedAt ?? a.item.updatedAt) -
        DateTime.toEpochMillis(b.item.completedAt ?? b.item.updatedAt),
    );
  // Running work is always listed: until the first step ends there is nothing else to show.
  const visible = [...matches.slice(-limit), ...running];
  const shown = new Set(visible);
  return {
    visible,
    earlier: Math.max(0, matches.length - limit),
    failures: tab === "activity" ? failures.filter((row) => !shown.has(row)) : [],
    failed: failures.length,
    files: paths.size,
    checks,
    passed,
    failedCheck,
  };
}

export function dockActionLabel(row: Row, resolve: MessageResolver = mSource) {
  const { state, verified } = dockAction(row);
  return {
    state,
    verified,
    label:
      row.item.type === "subagent"
        ? formatSubagentDisplayTitle(row.item.title?.trim() || resolve(msg("Subagent")))
        : state === "running"
          ? doingLabel(row, resolve)
          : doneLabel([row], resolve),
  };
}

export interface StepSegment {
  readonly id: string;
  readonly state: "done" | "now" | "next";
  readonly size: number;
}

/** One mark per step, or one bar cut where the run stands once the marks would be too thin. */
export function stepSegments(completed: number, total: number, running: boolean): StepSegment[] {
  const now = running ? 1 : 0;
  if (total <= 12)
    return Array.from({ length: total }, (_, index) => ({
      id: `step-${index}`,
      state: index < completed ? "done" : index < completed + now ? "now" : "next",
      size: 1,
    }));
  return (
    [
      { id: "done", state: "done", size: completed },
      { id: "now", state: "now", size: now },
      { id: "next", state: "next", size: total - completed - now },
    ] satisfies StepSegment[]
  ).filter(({ size }) => size > 0);
}
