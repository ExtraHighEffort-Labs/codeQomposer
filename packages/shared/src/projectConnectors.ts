import type { ProjectId, ProjectSettingsOverrides, ServerSettings } from "@t3tools/contracts";

import type { ProjectEntriesPatch } from "./projectSettings.ts";

type ProjectOverrides = Pick<ServerSettings, "projectSettingsOverrides">;

/** `unset` means off: nobody chose, as in projects older than the setting for new projects. */
export type ProjectConnectorState = "allowed" | "off" | "unset";

export function projectConnectorState(
  settings: ProjectOverrides,
  projectId: ProjectId,
): ProjectConnectorState {
  const allowed = settings.projectSettingsOverrides[projectId]?.workflow?.allowExternalConnectors;
  if (allowed === undefined) return "unset";
  return allowed ? "allowed" : "off";
}

/**
 * The patch that records one choice for projects. `seen` is the choice it replaces: the server keeps
 * one made since, except that turning connectors off from `true` always applies. An answer for
 * projects nobody chose for passes `undefined`, so it never replaces a choice.
 */
export function projectConnectorsPatch(
  settings: ProjectOverrides,
  projectIds: ReadonlyArray<ProjectId>,
  allowExternalConnectors: boolean,
  seen: boolean | undefined,
): ProjectEntriesPatch {
  const edited: Record<ProjectId, ProjectSettingsOverrides> = {};
  const base: Record<ProjectId, ProjectSettingsOverrides> = {};
  for (const projectId of projectIds) {
    const entry = settings.projectSettingsOverrides[projectId];
    const { allowExternalConnectors: _current, ...workflow } = entry?.workflow ?? {};
    edited[projectId] = { ...entry, workflow: { ...workflow, allowExternalConnectors } };
    base[projectId] = {
      ...entry,
      workflow: seen === undefined ? workflow : { ...workflow, allowExternalConnectors: seen },
    };
  }
  return { projectSettingsOverrides: edited, projectSettingsBase: base };
}
