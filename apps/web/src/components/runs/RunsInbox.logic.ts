import type { RunId } from "@t3tools/contracts";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ModelResultCheck } from "../chat/modelResult.logic";
import type { RunAttempt, RunFilter, RunGroup, RunItem, RunsStage, RunStatus } from "./types";

export type RunSortMode = "needs" | "recent";

export interface ProgressTicks {
  readonly total: number;
  readonly cappedTotal: number;
  readonly done: number;
  readonly filled: number;
  readonly currentIndex: number | null;
  readonly tone: "teal" | "amber" | "muted";
}

export interface CheckSummary {
  readonly passed: number;
  readonly failed: number;
  readonly unknown: number;
  readonly total: number;
}

export interface AccountSummary {
  readonly availability:
    | "available"
    | "limited"
    | "warning"
    | "error"
    | "signed_out"
    | "unavailable"
    | "not_installed"
    | "disabled";
  readonly planLabel: string | null;
  readonly activeCount: number;
  readonly peakPercent: number | null;
  readonly resetAt: string | null;
  readonly zeroSpendCap: boolean;
  readonly reason: string | null;
}

export interface FilteredGroup {
  readonly group: RunGroup;
  readonly runs: readonly RunItem[];
}

export interface ElsewhereEntry {
  readonly group: RunGroup;
  readonly run: RunItem;
}

export type LiveStatus = RunStatus | "failed";

export function liveRunRows(
  groups: readonly RunGroup[],
  query: string,
  projectKey: string,
  sort: RunSortMode,
) {
  const counts: Record<LiveStatus | "all", number> = {
    all: 0,
    working: 0,
    needs: 0,
    failed: 0,
    stopped: 0,
    ready: 0,
  };
  const rows = [];
  const projects = new Map<string, string>();
  const matches = runMatcher(query);
  for (const group of groups) {
    projects.set(group.projectKey, group.project);
    if (projectKey && group.projectKey !== projectKey) continue;
    for (const run of group.runs) {
      if (!matches(group, run)) continue;
      const status: LiveStatus =
        run.status === "stopped" &&
        (run.shell.runtime?.status ?? run.shell.latestRun?.status) === "failed"
          ? "failed"
          : run.status;
      counts[status]++;
      counts.all++;
      rows.push({ group, run, status, updatedAt: parseTimestamp(run.shell.updatedAt) });
    }
  }
  rows.sort(
    (a, b) =>
      (sort === "needs" ? runSortRank(a.run) - runSortRank(b.run) : 0) || b.updatedAt - a.updatedAt,
  );
  return { counts, rows, projects };
}

const MAX_DISPLAY_TICKS = 8;

const STATUS_SORT_RANK: Readonly<Record<RunStatus, number>> = {
  needs: 0,
  working: 2,
  ready: 3,
  stopped: 4,
};

function runSortRank(run: RunItem): number {
  if (run.status === "needs") return 0;
  if (run.picked) return 1;
  return STATUS_SORT_RANK[run.status];
}

export function isFocusedStage(stage: RunsStage): boolean {
  return stage === "follow" || stage === "account" || stage === "retry" || stage === "review";
}

function parseTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatShortClock(
  value: string | null | undefined,
  options?: { readonly locale?: string; readonly timeZone?: string },
): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  return new Intl.DateTimeFormat(options?.locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(options?.timeZone ? { timeZone: options.timeZone } : {}),
  }).format(new Date(parsed));
}

export function shortCommit(commit: string | undefined): string | null {
  const trimmed = commit?.trim();
  return trimmed ? trimmed.slice(0, 7) : null;
}

export function basenameOf(path: string): string {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

export function checkCounts(checks: readonly ModelResultCheck[]): CheckSummary {
  let passed = 0;
  let failed = 0;
  let unknown = 0;
  for (const check of checks) {
    if (check.status === "passed") passed += 1;
    else if (check.status === "failed") failed += 1;
    else unknown += 1;
  }
  return { passed, failed, unknown, total: checks.length };
}

export function attemptRunId(attempt: RunAttempt | null | undefined): RunId | undefined {
  return attempt?.row.result?.runId;
}

export function modelLabelForChoice(entry: ProviderInstanceEntry, modelSlug: string): string {
  const model = entry.models.find((candidate) => candidate.slug === modelSlug);
  return model?.shortName ?? model?.name ?? modelSlug;
}

function runSearchText(group: RunGroup, run: RunItem): string {
  const parts: string[] = [
    group.project,
    group.machine,
    group.title,
    group.prompt,
    group.comparison?.branch ?? "",
    group.comparison?.baseCommit ?? "",
    run.shell.title,
    run.shell.source.latestVisibleMessage?.text ?? "",
    run.agent,
    run.entry?.displayName ?? "",
    run.entry?.driverKind ?? "",
    run.model,
    run.shell.modelSelection.model,
    run.shell.branch ?? "",
  ];
  const modelMeta = run.entry?.models.find(
    (candidate) => candidate.slug === run.shell.modelSelection.model,
  );
  if (modelMeta) {
    parts.push(modelMeta.name, modelMeta.shortName ?? "");
  }
  const seenAttempts = new Set<RunAttempt>();
  for (const attempt of run.current ? [...run.attempts, run.current] : run.attempts) {
    if (seenAttempts.has(attempt)) continue;
    seenAttempts.add(attempt);
    parts.push(
      attempt.row.agent,
      attempt.row.model,
      attempt.row.entry?.displayName ?? "",
      attempt.row.entry?.driverKind ?? "",
      attempt.lastFile ?? "",
      attempt.row.result?.prompt ?? "",
    );
    for (const file of attempt.row.result?.files ?? []) {
      parts.push(file.path);
    }
  }
  return parts.filter(Boolean).join("\n").toLowerCase();
}

export function runMatcher(query: string) {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (group: RunGroup, run: RunItem) => {
    if (!tokens.length) return true;
    const haystack = runSearchText(group, run);
    return tokens.every((token) => haystack.includes(token));
  };
}

export function progressTicks(attempt: RunAttempt | null, status: RunStatus): ProgressTicks | null {
  if (!attempt) return null;
  const steps = attempt.steps;
  const hasExplicitPending = steps.some((step) => step.status === "pending");
  const total = steps.length + (hasExplicitPending ? 0 : attempt.pending.length);
  if (total <= 0) return null;
  const done = steps.filter((step) => step.status === "done").length;
  const hasWorking = steps.some((step) => step.status === "working");
  const hasFailed = steps.some((step) => step.status === "failed");
  const tone: ProgressTicks["tone"] =
    status === "needs" || attempt.limited ? "amber" : status === "stopped" ? "muted" : "teal";
  return stepTicks(
    done,
    total,
    tone,
    status === "working" || status === "needs" || hasWorking || hasFailed,
  );
}

export function stepTicks(
  done: number,
  total: number,
  tone: ProgressTicks["tone"],
  showCurrent: boolean,
): ProgressTicks | null {
  if (total <= 0) return null;
  const cappedTotal = Math.min(total, MAX_DISPLAY_TICKS);
  const filled =
    done >= total
      ? cappedTotal
      : Math.min(cappedTotal - 1, Math.round((done / total) * cappedTotal));
  return {
    total,
    cappedTotal,
    done,
    filled,
    currentIndex: showCurrent && done < total ? filled : null,
    tone,
  };
}

export function inboxRows(input: {
  groups: readonly RunGroup[];
  query: string;
  filter: RunFilter;
  sort: RunSortMode;
  focus: RunGroup | null;
  scopedToProject: boolean;
}) {
  const { groups, query, filter, sort, focus, scopedToProject } = input;
  const matches = runMatcher(query);
  const counts: Record<RunFilter, number> = { all: 0, needs: 0, working: 0, ready: 0, stopped: 0 };
  const listedGroups: (FilteredGroup & { rank: number; updatedAt: number })[] = [];
  const elsewhere: ElsewhereEntry[] = [];
  let visibleFocusedRuns: RunItem[] = [];
  let otherProjectMatches = 0;

  for (const group of groups) {
    const inScope = !scopedToProject || group.projectKey === focus?.projectKey;
    const found = group.runs.filter((run) => matches(group, run));
    if (!found.length) continue;
    const runs = filter === "all" ? found : found.filter((run) => run.status === filter);
    if (inScope) {
      counts.all += found.length;
      for (const run of found) counts[run.status]++;
    } else {
      otherProjectMatches += runs.length;
    }
    if (group.key === focus?.key) {
      visibleFocusedRuns = runs;
    } else if (inScope && runs.length) {
      runs.sort(
        (a, b) =>
          (sort === "needs" ? runSortRank(a) - runSortRank(b) : 0) ||
          parseTimestamp(b.shell.updatedAt) - parseTimestamp(a.shell.updatedAt),
      );
      const rank = sort === "needs" ? runSortRank(runs[0]!) : 0;
      const updatedAt = runs.reduce(
        (latest, run) => Math.max(latest, parseTimestamp(run.shell.updatedAt)),
        -Infinity,
      );
      listedGroups.push({ group, runs, rank, updatedAt });
    } else if (focus) {
      // A working run stays reachable even when a project or status filter hides its group.
      for (const run of found) if (run.status === "working") elsewhere.push({ group, run });
    }
  }
  listedGroups.sort((a, b) => a.rank - b.rank || b.updatedAt - a.updatedAt);
  elsewhere.sort(
    (a, b) => parseTimestamp(b.run.shell.updatedAt) - parseTimestamp(a.run.shell.updatedAt),
  );
  return { counts, listedGroups, visibleFocusedRuns, otherProjectMatches, elsewhere };
}

export function firstOtherRun(group: RunGroup, currentKey: string): RunItem | null {
  const others = group.runs.filter((run) => run.key !== currentKey);
  if (others.length === 0) return null;
  return others.sort((a, b) => runSortRank(a) - runSortRank(b))[0] ?? null;
}

export function latestStepTitle(run: RunItem): string | null {
  const steps = run.current?.steps;
  if (!steps || steps.length === 0) return null;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (steps[i]?.status === "working") return steps[i]!.title;
  }
  return steps.at(-1)?.title ?? null;
}

export function summarizeAccount(
  entry: ProviderInstanceEntry,
  groups: readonly RunGroup[],
  environmentId: string,
): AccountSummary {
  let activeCount = 0;
  let limitedFromRun = false;
  let runResetAt: string | null = null;
  for (const group of groups) {
    for (const run of group.runs) {
      if (run.shell.environmentId !== environmentId) continue;
      const runInstanceId = run.entry?.instanceId ?? run.shell.providerInstanceId;
      if (runInstanceId !== entry.instanceId) continue;
      if (run.status === "working") activeCount += 1;
      if (run.limited) {
        limitedFromRun = true;
        if (
          run.resetAt &&
          (!runResetAt || parseTimestamp(run.resetAt) > parseTimestamp(runResetAt))
        ) {
          runResetAt = run.resetAt;
        }
      }
    }
  }
  const summary = {
    planLabel: entry.snapshot.auth.label?.trim() || null,
    activeCount,
    peakPercent: null,
    resetAt: null,
    zeroSpendCap: false,
    reason: null,
  };
  if (!entry.enabled) return { ...summary, availability: "disabled" };
  if (!entry.installed) return { ...summary, availability: "not_installed" };
  if (!entry.isAvailable)
    return {
      ...summary,
      availability: "unavailable",
      reason: entry.snapshot.unavailableReason?.trim() || null,
    };
  if (entry.snapshot.auth.status === "unauthenticated")
    return { ...summary, availability: "signed_out" };
  const reason = entry.snapshot.message?.trim() || null;
  if (entry.status === "error") return { ...summary, availability: "error", reason };

  const limits = entry.snapshot.usageLimits;
  const zeroSpendCap = limits?.zeroSpendCap === true;
  const readableWindows = limits && !limits.unavailable ? limits.windows : [];
  let peakPercent: number | null = null;
  let windowLimitResetAt: string | null = null;
  let windowLimited = false;
  for (const window of readableWindows) {
    if (peakPercent === null || window.usedPercent > peakPercent) {
      peakPercent = window.usedPercent;
    }
    if (window.usedPercent >= 100) {
      windowLimited = true;
      if (
        window.resetsAt &&
        (!windowLimitResetAt ||
          parseTimestamp(window.resetsAt) > parseTimestamp(windowLimitResetAt))
      ) {
        windowLimitResetAt = window.resetsAt;
      }
    }
  }
  if (zeroSpendCap || windowLimited || limitedFromRun) {
    return {
      ...summary,
      availability: "limited",
      peakPercent,
      resetAt: windowLimitResetAt ?? runResetAt,
      zeroSpendCap,
    };
  }
  return entry.status === "warning"
    ? { ...summary, availability: "warning", peakPercent, reason }
    : { ...summary, availability: "available", peakPercent };
}
