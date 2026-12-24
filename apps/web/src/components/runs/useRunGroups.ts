import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { projectKey } from "@t3tools/client-runtime/state/entities";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useClientSettings } from "../../hooks/useSettings";
import {
  deriveProviderEntriesByEnvironment,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import {
  useEnvironmentIdentities,
  useEnvironmentProviders,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { previewVersionEnvironment } from "../../state/previewVersions";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import type { Comparison, ComparisonRun } from "../chat/modelComparison.logic";
import type { ComparisonShell } from "../chat/modelComparisonTypes";
import { groupPostcard } from "../sidebar/Postcard.logic";
import { buildRunGroups } from "./runGroups.logic";
import { runAttempts } from "./runAttempts.logic";
import type { RunGroup, RunProject } from "./types";

export function useRunGroups(comparisons: readonly Comparison[]) {
  const shells = useQuietThreadShells();
  const projects = useProjects();
  const labels = new Map(useEnvironmentIdentities().map((e) => [e.environmentId, e.label]));
  const groups = buildSidebarProjectSnapshots({
    projects,
    groupScratchProjects: true,
    settings: useClientSettings(selectProjectGroupingSettings),
    primaryEnvironmentId: usePrimaryEnvironmentId(),
    resolveEnvironmentLabel: (id) => labels.get(id) ?? null,
  });
  const catalog = new Map<string, RunProject>();
  for (const group of groups) {
    const artwork = groupPostcard(group);
    for (const { environmentId, id } of group.memberProjects) {
      catalog.set(projectKey(scopeProjectRef(environmentId, id)), {
        project: group.displayName,
        projectKey: group.projectKey,
        machine: labels.get(environmentId) ?? environmentId,
        artwork,
      });
    }
  }
  const providers = deriveProviderEntriesByEnvironment(useEnvironmentProviders());
  return buildRunGroups(
    shells,
    comparisons,
    (shell) => catalog.get(projectKey(shell)),
    (shell, id) => providers.get(shell.environmentId)?.get(id),
  );
}

class DetailKey extends Data.Class<{
  environmentId: EnvironmentId;
  projectId: ProjectId;
  threadIds: readonly ThreadId[];
}> {}

const detailsAtom = Atom.family(({ environmentId, projectId, threadIds }: DetailKey) =>
  Atom.make((get) =>
    threadIds.map((threadId) => {
      const ref = scopeThreadRef(environmentId, threadId);
      const live = get(environmentThreadShells.quietThreadShellAtom(ref));
      if (live && (live.projectId !== projectId || live.deletedAt)) return null;
      const thread = get(environmentThreadDetails.threadAtom(ref));
      if (
        !thread ||
        thread.environmentId !== environmentId ||
        thread.projection.thread.projectId !== projectId ||
        thread.projection.thread.deletedAt
      )
        return null;
      const { title, branch, worktreePath, runtimeMode, archivedAt } = thread.projection.thread;
      const shell: ComparisonShell = live ?? {
        environmentId,
        projectId,
        id: threadId,
        title,
        branch,
        worktreePath,
        runtimeMode,
        latestRun: null,
        archivedAt: archivedAt && DateTime.formatIso(archivedAt),
      };
      const listed = get(previewVersionEnvironment.list({ environmentId, input: { threadId } }));
      return {
        shell,
        projection: thread.projection,
        versions: Option.getOrNull(AsyncResult.value(listed))?.versions ?? [],
      };
    }),
  ).pipe(Atom.setIdleTTL(0)),
);

export function useRunDetails(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threadIds: readonly ThreadId[],
  seeds: readonly ComparisonRun[],
  entries: readonly ProviderInstanceEntry[],
) {
  const rows = useAtomValue(detailsAtom(new DetailKey({ environmentId, projectId, threadIds })));
  return rows.map((row) => {
    if (!row) return [];
    return runAttempts(
      row.shell,
      row.projection,
      seeds.find((seed) => seed.threadId === row.shell.id) ?? null,
      entries,
      row.versions,
    );
  });
}

export function useFocusedGroup(
  group: RunGroup,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  entries: readonly ProviderInstanceEntry[],
): RunGroup {
  const details = useRunDetails(
    environmentId,
    projectId,
    group.runs.map((item) => item.shell.id),
    group.comparison?.runs ?? [],
    entries,
  );
  const runs = group.runs.map((item, index) => {
    const attempts = details[index] ?? [];
    const current = attempts.at(-1);
    if (!current) return item;
    const { row, status, limited, resetAt } = current;
    return {
      ...item,
      attempts,
      current,
      status,
      limited,
      resetAt,
      entry: row.entry,
      agent: row.agent,
      model: row.model,
    };
  });
  return {
    ...group,
    runs,
    prompt: runs.find((run) => run.current?.row.result?.prompt)?.current?.row.result?.prompt ?? "",
  };
}
