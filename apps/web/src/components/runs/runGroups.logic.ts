import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadRuntimeHasInterruptibleRun } from "@t3tools/client-runtime/state/thread-execution";
import type { ProviderInstanceId } from "@t3tools/contracts";
import { threadDisplayTitle } from "@t3tools/shared/localNaming";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { comparisonRows, type Comparison } from "../chat/modelComparison.logic";
import { getDisplayModelName } from "../chat/providerIconUtils";
import type { RunGroup, RunItem, RunProject, RunStatus } from "./types";

function shellRunStatus(shell: EnvironmentThreadShell): RunStatus {
  const state = shell.runtime?.status ?? shell.latestRun?.status;
  if (
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput ||
    shell.pendingSubagentRequest ||
    state === "waiting" ||
    (state === "failed" && shell.runtime?.lastErrorClass === "usage_limit")
  )
    return "needs";
  if (state === "completed" || (state === "idle" && !shell.pendingBackgroundTasks.length))
    return "ready";
  if (
    state === "failed" ||
    state === "cancelled" ||
    state === "interrupted" ||
    state === "rolled_back"
  )
    return "stopped";
  return "working";
}

function runKey(shell: EnvironmentThreadShell) {
  return scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id));
}

export function liveStopTarget(
  shown: EnvironmentThreadShell,
  current: EnvironmentThreadShell | null,
) {
  const runId = shown.runtime?.activeRunId;
  if (
    !runId ||
    !current ||
    current.id !== shown.id ||
    current.environmentId !== shown.environmentId ||
    current.projectId !== shown.projectId ||
    current.runtime?.activeRunId !== runId ||
    !threadRuntimeHasInterruptibleRun(current.runtime) ||
    shellRunStatus(current) !== "working" ||
    current.archivedAt ||
    current.deletedAt
  )
    return null;
  return { environmentId: current.environmentId, input: { threadId: current.id, runId } };
}

export function buildRunGroups(
  shells: readonly EnvironmentThreadShell[],
  comparisons: readonly Comparison[],
  projectFor: (shell: EnvironmentThreadShell) => RunProject | undefined,
  provider: (
    shell: EnvironmentThreadShell,
    id: ProviderInstanceId,
  ) => ProviderInstanceEntry | undefined,
): RunGroup[] {
  const visible = shells.filter((shell) => shell.archivedAt === null && shell.deletedAt === null);
  const groups: RunGroup[] = [];
  function makeItem(
    shell: EnvironmentThreadShell,
    picked: boolean,
    status = shellRunStatus(shell),
  ): RunItem {
    const id = shell.runtime?.providerInstanceId ?? shell.providerInstanceId;
    const entry = provider(shell, id);
    const slug = shell.modelSelection.model;
    const model = entry?.models.find((option) => option.slug === slug);
    return {
      key: runKey(shell),
      shell,
      agent: entry?.displayName ?? shell.runtime?.providerName ?? id,
      entry,
      model: model ? getDisplayModelName(model) : slug,
      status,
      picked,
      limited: status === "needs" && shell.runtime?.lastErrorClass === "usage_limit",
      resetAt: shell.runtime?.usageLimitResetAt ?? null,
      attempts: [],
      current: null,
    };
  }
  function add(key: string, comparison: Comparison | null, runs: RunItem[]) {
    const first = runs[0];
    if (!first) return;
    const project = projectFor(first.shell);
    if (!project) return;
    const title = threadDisplayTitle(first.shell.source);
    groups.push({ key, ...project, title, prompt: "", comparison, runs });
  }
  let standalone: Iterable<EnvironmentThreadShell> = visible;
  if (comparisons.length) {
    const pool = new Map(visible.map((shell) => [runKey(shell), shell]));
    for (const { key, group } of comparisonRows(comparisons, visible)) {
      const runs: RunItem[] = [];
      for (const seed of group.runs) {
        const target = scopedThreadKey(scopeThreadRef(group.environmentId, seed.threadId));
        const shell = pool.get(target);
        if (!shell) continue;
        runs.push(makeItem(shell, shell.id === group.picked));
        pool.delete(target);
      }
      add(key, group, runs);
    }
    standalone = pool.values();
  }
  for (const shell of standalone) {
    if (!shell.latestRun || shell.latestRun.status === "rolled_back") continue;
    const status = shellRunStatus(shell);
    if (
      status !== "working" &&
      status !== "needs" &&
      shell.settledAt !== null &&
      shell.settledOverride !== "active"
    )
      continue;
    const run = makeItem(shell, false, status);
    add(run.key, null, [run]);
  }
  return groups;
}

export function savedRunPick(groups: readonly RunGroup[], restored: string | null) {
  if (!restored) return null;
  const group = groups.find((candidate) => candidate.key === restored);
  const run = group?.runs.find((candidate) => candidate.picked);
  return group && run ? { group, run } : null;
}
