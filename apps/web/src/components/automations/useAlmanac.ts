import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ScheduledTaskId,
  type ScheduledTaskRunSummary,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { useContext, useEffect } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useProjects } from "../../state/entities";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useEnvironments } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useEnvironmentsWithScope } from "../../state/session";
import { matchesScheduledTaskScope, scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import type { ResolvedSettingsScope } from "../settings/settingsScope";
import { automationStatus } from "./Almanac.logic";
import type { AlmanacMachine, AlmanacTask } from "./AlmanacTypes";

const liveAtom = environmentAtomList("almanac-tasks", (environmentId) =>
  serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);
const activityAtom = environmentAtomList("almanac-history", (environmentId) =>
  serverEnvironment.scheduledTasksActivity({ environmentId, input: {} }),
);
const editAtom = environmentAtomList(
  "almanac-edit",
  serverEnvironment.upsertScheduledTask.permissionAtom,
);
const runAtom = environmentAtomList(
  "almanac-run",
  serverEnvironment.runScheduledTaskNow.permissionAtom,
);
const providerAtom = environmentAtomList("almanac-providers", serverEnvironment.providersValueAtom);

// Bound automations run with the conversation's account, which can change after scheduling.
const boundAccountsAtom = environmentAtomList(
  "almanac-bound-accounts",
  Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const result = get(serverEnvironment.scheduledTasksLive({ environmentId, input: {} }));
      const accounts = new Map<ScheduledTaskId, string>();
      if (result._tag === "Success") {
        for (const task of result.value.tasks) {
          if (!task.threadId) continue;
          const shell = get(
            environmentThreadShells.quietThreadShellAtom({
              environmentId,
              threadId: task.threadId,
            }),
          );
          if (shell?.modelSelection) accounts.set(task.id, shell.modelSelection.instanceId);
        }
      }
      return accounts;
    }),
  ),
);

function deliveriesQuery(environmentId: EnvironmentId, id: ScheduledTaskId) {
  return serverEnvironment.scheduledTaskWebhookDeliveries({
    environmentId,
    input: { id, acceptAnyOutcome: true },
  });
}

const deliveriesAtom = Atom.family((key: string) => {
  const pairs = JSON.parse(key) as readonly [EnvironmentId, ScheduledTaskId][];
  return Atom.make((get) =>
    pairs.map(([environmentId, id]) => get(deliveriesQuery(environmentId, id))),
  );
});

export function useAlmanac(scope: ResolvedSettingsScope, includeDeliveries: boolean) {
  const gt = useGT();
  const messages = useMessages();
  const registry = useContext(RegistryContext);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { environments, isReady } = useEnvironments();
  const connected = environments.filter(
    (env) =>
      scope.environmentIds.includes(env.environmentId) &&
      env.connection.phase === "connected" &&
      env.serverConfig !== null,
  );
  const readable = useEnvironmentsWithScope(connected, AuthOrchestrationReadScope);
  const sources = connected.filter((env) => readable.has(env.environmentId));
  const key = environmentIdsKey(sources.map((env) => env.environmentId));
  const projects = useProjects();
  const live = useAtomValue(liveAtom(key));
  const activity = useAtomValue(activityAtom(key));
  const editable = useAtomValue(editAtom(key));
  const runnable = useAtomValue(runAtom(key));
  const providers = useAtomValue(providerAtom(key));
  const boundAccounts = useAtomValue(boundAccountsAtom(key));
  const machines: AlmanacMachine[] = [];
  const tasks: AlmanacTask[] = [];
  const errors: string[] = [];
  let loading = !isReady;
  if (isReady && connected.length > 0 && !sources.length)
    errors.push(gt`You need permission to read automations on this machine.`);
  const stamps = new Map<string, AlmanacTask["stamp"]>();
  for (const [index, source] of sources.entries()) {
    const { environmentId, label } = source;
    const list = live[index]!;
    const history = activity[index]!;
    const data = AsyncResult.getOrElse(list, () => null);
    const canEdit = editable[index] === true;
    const machine: AlmanacMachine = {
      environmentId,
      name: label,
      canEdit,
      timeZone: data?.timeZone ?? "",
      projects: projects
        .filter(
          (p) =>
            p.environmentId === environmentId &&
            matchesScheduledTaskScope(scope, environmentId, p.id),
        )
        .map((p) => ({ id: p.id, name: p.title })),
    };
    machines.push(machine);
    for (const result of [list, history]) {
      if (result._tag === "Failure")
        errors.push(`${label} · ${formatEnvironmentQueryError(result.cause, messages)}`);
      if (result._tag === "Initial") loading = true;
    }
    const histories = new Map<ScheduledTaskId, ScheduledTaskRunSummary[]>();
    if (history._tag === "Success") {
      for (const run of history.value.runs) {
        const group = histories.get(run.taskId) ?? [];
        group.push(run);
        histories.set(run.taskId, group);
      }
    }
    for (const task of data?.tasks ?? []) {
      if (!matchesScheduledTaskScope(scope, environmentId, task.projectId)) continue;
      const runs = histories.get(task.id)?.toSorted((a, b) => b.number - a.number) ?? [];
      const latest = runs[0] ?? null;
      const account = task.threadId
        ? boundAccounts[index]?.get(task.id)
        : task.modelSelection.instanceId;
      const provider = providers[index]?.find((p) => p.instanceId === account);
      const projectKey = JSON.stringify([environmentId, task.projectId]);
      const stamp = stamps.get(projectKey) ?? (["np", "gh", "fj"] as const)[stamps.size % 3]!;
      stamps.set(projectKey, stamp);
      tasks.push({
        key: JSON.stringify([environmentId, task.id]),
        environmentId,
        task,
        machine: label,
        stamp,
        project:
          machine.projects.find((p) => p.id === task.projectId)?.name ?? gt`Unavailable project`,
        agent: provider?.displayName ?? account ?? gt`Conversation account unavailable`,
        timeZone:
          (task.schedule.type === "fixed_time" ? task.schedule.timeZone : undefined) ??
          data?.timeZone ??
          new Intl.DateTimeFormat().resolvedOptions().timeZone,
        runs,
        latest,
        canEdit,
        canRun:
          runnable[index] === true &&
          task.schedule.type !== "webhook" &&
          !task.blockedByPolicy &&
          task.lastRunStatus !== "running",
        status: automationStatus(task, latest),
        scheduleLabel: scheduleLabel(
          task.schedule,
          timestampFormat,
          data?.timeZone,
          task.nextRunAt,
          messages,
        ),
      });
    }
  }
  const webhookRows = includeDeliveries
    ? tasks.filter((row) => row.canEdit && row.task.schedule.type === "webhook")
    : [];
  const webhookKey = JSON.stringify(webhookRows.map((row) => [row.environmentId, row.task.id]));
  const webhookQueries = useAtomValue(deliveriesAtom(webhookKey));
  const deliveries = webhookRows.map((row, index) => {
    const request = webhookQueries[index]!;
    if (request._tag === "Failure")
      errors.push(`${row.task.title} · ${formatEnvironmentQueryError(request.cause, messages)}`);
    return { row, items: AsyncResult.getOrElse(request, () => null)?.deliveries ?? [] };
  });
  const refresh = useStableCallback(() => {
    for (const { environmentId } of sources) {
      registry.refresh(serverEnvironment.scheduledTasksActivity({ environmentId, input: {} }));
      const subscription = serverEnvironment.scheduledTasksLive({ environmentId, input: {} });
      if (registry.get(subscription)._tag === "Failure") registry.refresh(subscription);
    }
    for (const row of webhookRows)
      registry.refresh(deliveriesQuery(row.environmentId, row.task.id));
  });
  const revision = JSON.stringify(
    tasks.map(({ key: taskKey, task }) => [
      taskKey,
      task.lastRunAt,
      task.lastRunStatus,
      task.runCount,
    ]),
  );
  const active = tasks.some((row) => row.status === "running" || row.status === "waiting");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- launches stream with task metadata, but run completions and webhook attempts have separate snapshots
  useEffect(() => {
    if (!key || revision === "[]") return;
    const update = () => {
      if (document.visibilityState === "visible") refresh();
    };
    update();
    const timer = window.setInterval(update, active ? 5000 : 30000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [key, revision, active, refresh]);
  return { machines, tasks, loading, errors, deliveries, refresh };
}
