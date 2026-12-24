import {
  reportedScheduledRunStatus,
  type ScheduledTask,
  type ScheduledTaskRunSummary,
} from "@t3tools/contracts";
import type { AlmanacStatus, AlmanacTask, AlmanacView } from "./AlmanacTypes";
import { mapRawStatusToAlmanac } from "./AlmanacOverview.logic";
import type { SettingsScopeSearch } from "../settings/settingsScope";

export function scheduledTaskDestination({
  environmentId,
  taskId,
  machine,
  project,
  checkout,
}: SettingsScopeSearch & { environmentId?: string | undefined; taskId?: string | undefined }) {
  const filter = machine ?? (project ? undefined : environmentId);
  return {
    project,
    checkout,
    machine: taskId ? (environmentId ?? filter) : filter,
    listMachine: taskId ? filter : undefined,
    task: taskId,
    editor: taskId ? ("edit" as const) : undefined,
  };
}

export function automationFilters(
  search: SettingsScopeSearch & {
    listMachine?: string | undefined;
    task?: string | undefined;
    editor?: string | undefined;
  },
): SettingsScopeSearch {
  return {
    machine: search.task || search.editor ? search.listMachine : search.machine,
    project: search.project,
    checkout: search.checkout,
  };
}

export function automationStatus(
  task: Pick<
    ScheduledTask,
    | "enabled"
    | "lastRunAt"
    | "lastRunStatus"
    | "lastRunQueued"
    | "lastRunInProgress"
    | "blockedByPolicy"
  >,
  latest: ScheduledTaskRunSummary | null,
): AlmanacStatus {
  const projected =
    latest && (latest.approvalCount ? "waiting" : mapRawStatusToAlmanac(latest.status));
  if (projected === "running" || projected === "waiting") return projected;
  if (!task.enabled || task.blockedByPolicy) return "paused";
  if (reportedScheduledRunStatus(task) === "running") return "running";
  const newerLaunch =
    task.lastRunAt && (!latest || Date.parse(task.lastRunAt) > Date.parse(latest.startedAt));
  if (newerLaunch || !projected) return task.lastRunStatus === "failed" ? "failed" : "ready";
  return projected;
}

export function almanacSelection(
  tasks: readonly AlmanacTask[],
  search: {
    environmentId?: string | undefined;
    task?: string | undefined;
    view?: AlmanacView | undefined;
    run?: string | undefined;
  },
) {
  const candidates = tasks.filter(
    (row) => !search.environmentId || row.environmentId === search.environmentId,
  );
  const selected = search.task
    ? candidates.find(
        (row) => row.task.id === search.task && row.environmentId === search.environmentId,
      )
    : (candidates.find((row) => row.status === "waiting") ??
      candidates.find((row) => row.status === "running") ??
      candidates[0]);
  if (!selected) return null;
  const schedule = selected.task.schedule.type;
  const view: AlmanacView =
    search.view === "inbox" ||
    search.view === "runs" ||
    search.view === "overview" ||
    (search.view === "schedule" && schedule === "fixed_time")
      ? search.view
      : schedule === "webhook"
        ? "webhook"
        : "overview";
  const run = search.run
    ? (selected.runs.find((item) => item.runId === search.run) ?? null)
    : selected.latest;
  if (search.run && !run) return null;
  return { selected, view, run };
}
