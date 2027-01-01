import {
  isManagedSettingPath,
  type ProjectId,
  type ServerConfig,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import {
  clearProjectSettingsOverrides,
  projectEntriesPatch,
  resolveProjectSettings,
} from "@t3tools/shared/projectSettings";

const KEY = "autoApproveRoleHandoffs";

export interface AutoCollaborateState {
  /** Whether handoffs between the project's roles go out without asking. */
  readonly on: boolean;
  /** Whether the project has its own choice instead of following the machine. */
  readonly overridden: boolean;
  readonly machineDefault: boolean;
  /** The organization that locked it, if any. */
  readonly managedBy: string | null;
}

/** Whether a server delivers handoffs by itself. Older ones would drop the choice. */
export function supportsAutoCollaborate(
  config: { readonly environment: Pick<ServerConfig["environment"], "capabilities"> } | null,
): boolean {
  const capabilities = config?.environment.capabilities;
  return capabilities?.agentRoles === true && capabilities.studioCollaboration === true;
}

/** Null where there is nothing to offer. With Agent Team off, it can only be turned off. */
export function resolveAutoCollaborate(
  config: Pick<ServerConfig, "environment" | "settings" | "managedPolicy"> | null,
  rolesEnabled: boolean,
  projectId: ProjectId,
): AutoCollaborateState | null {
  if (config === null || !supportsAutoCollaborate(config)) return null;
  const { settings, sources } = resolveProjectSettings(config.settings, projectId);
  const on = settings[KEY];
  if (!rolesEnabled && !on) return null;
  return {
    on,
    overridden: sources[KEY] === "project",
    machineDefault: config.settings[KEY],
    managedBy: isManagedSettingPath(config.managedPolicy, KEY)
      ? (config.managedPolicy?.organization ?? "")
      : null,
  };
}

/** Saves one project's choice, or with null makes it follow the machine again. */
export function autoCollaboratePatch(
  settings: ServerSettings,
  projectId: ProjectId,
  value: boolean | null,
): ServerSettingsPatch {
  const entry =
    value === null
      ? clearProjectSettingsOverrides(settings, projectId, [KEY])
      : { ...settings.projectSettingsOverrides[projectId], [KEY]: value };
  return projectEntriesPatch(settings, { [projectId]: entry }, [KEY]);
}
