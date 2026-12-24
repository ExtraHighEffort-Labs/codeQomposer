import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { SearchMiddleware } from "@tanstack/react-router";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { ScopedSettingsTarget } from "./scopedSettings";
import type { SettingsScopeSearch } from "./settingsScope";

export interface ToolsSearch {
  env?: string | undefined;
  thread?: string | undefined;
}

export function validateToolsSearch(raw: Record<string, unknown>): ToolsSearch {
  const id = (value: unknown) =>
    typeof value === "string" ? value.trim() || undefined : undefined;
  return { env: id(raw.env), thread: id(raw.thread) };
}

// Settings clears the search highlight with a hash-only navigation.
export const retainToolConversation: SearchMiddleware<SettingsScopeSearch & ToolsSearch> = ({
  search,
  next,
}) => {
  const result = next(search);
  if (
    result.env ||
    result.thread ||
    ["machine", "project", "checkout", "environmentId"].some((key) => Object.hasOwn(result, key))
  )
    return result;
  return { ...result, env: search.env, thread: search.thread };
};

type ToolShell = Pick<
  EnvironmentThreadShell,
  | "id"
  | "projectId"
  | "environmentId"
  | "title"
  | "deletedAt"
  | "archivedAt"
  | "updatedAt"
  | "branch"
  | "latestRun"
>;

export function toolSources(
  shells: readonly ToolShell[],
  projects: readonly Pick<EnvironmentProject, "id" | "environmentId" | "title">[],
  targets: readonly Pick<ScopedSettingsTarget, "environmentId" | "projectId" | "label">[],
  hidden: ReadonlySet<string>,
) {
  const allowed = new Map<string, { project: string; machine: string }>();
  for (const project of projects) {
    const target = targets.find(
      (item) =>
        item.environmentId === project.environmentId &&
        (item.projectId === null || item.projectId === project.id),
    );
    if (target)
      allowed.set(projectKey({ environmentId: project.environmentId, projectId: project.id }), {
        project: project.title,
        machine: target.label,
      });
  }
  return shells
    .flatMap((shell) => {
      if (shell.archivedAt || shell.deletedAt) return [];
      const scope = allowed.get(projectKey(shell));
      const ref = scopeThreadRef(shell.environmentId, shell.id);
      if (!scope || hidden.has(threadKey(ref))) return [];
      return [{ ...scope, shell, key: scopedThreadKey(ref) }];
    })
    .sort((a, b) => b.shell.updatedAt.localeCompare(a.shell.updatedAt));
}

export type ToolSource = ReturnType<typeof toolSources>[number];

export function selectedToolSource(
  sources: readonly ToolSource[],
  { env, thread }: ToolsSearch,
  initialKey?: string,
) {
  if (thread)
    return sources.find(({ shell }) => shell.environmentId === env && shell.id === thread);
  if (initialKey)
    return sources.find(
      (item) => item.key === initialKey && (!env || item.shell.environmentId === env),
    );
  return sources.find((item) => !env || item.shell.environmentId === env);
}
