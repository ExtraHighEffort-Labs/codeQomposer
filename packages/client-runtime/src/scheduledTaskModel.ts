import type { ModelSelection, ProjectId, ServerProvider } from "@t3tools/contracts";
import { normalizeSelectionOptions } from "@t3tools/shared/model";
import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@t3tools/shared/projectSettings";
import {
  firstVisibleModelSelection,
  type ProjectModelSource,
  runnableProjectProviders,
} from "@t3tools/shared/usageLimits";

export type ScheduledTaskModelSource = ProjectModelSource;

/** A saved selection can name a model by an alias, such as Antigravity's default. */
function findModel(provider: ServerProvider, model: string) {
  return (
    provider.models.find((candidate) => candidate.slug === model) ??
    provider.models.find((candidate) => candidate.aliases?.includes(model))
  );
}

/**
 * The model a new scheduled task starts on: the project's default, then the environment's, then
 * the first model the picker lists (its default first). Each must be one the task can run.
 */
export function scheduledTaskDefaultModel(
  source: ScheduledTaskModelSource | null,
  project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | null,
): ModelSelection | null {
  if (!source) return null;
  const { settings } = source;
  const projectId = project?.id ?? null;
  const providers = runnableProjectProviders(source, projectId);

  const configured = resolveProjectSettings(settings, projectId, project).settings
    .defaultModelSelection;
  for (const selection of [configured, settings.defaultModelSelection]) {
    if (!selection) continue;
    const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
    if (!provider) continue;
    const model = findModel(provider, selection.model);
    if (model?.isLegacy || (!model && provider.driver === "antigravity")) continue;
    return normalizeSelectionOptions(selection, provider.driver, model?.capabilities);
  }

  return firstVisibleModelSelection(settings, providers);
}
