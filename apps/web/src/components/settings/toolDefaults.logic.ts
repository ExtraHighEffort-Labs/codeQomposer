import type {
  ProjectId,
  ProjectSettingsOverrides,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import { projectEntriesPatch } from "@t3tools/shared/projectSettings";

type McpServerName = keyof ServerSettings["mcpServers"];

function projectPatch<Key extends "mcpServers" | "disabledSkills">(
  settings: ServerSettings,
  projectId: ProjectId,
  key: Key,
  value: NonNullable<ProjectSettingsOverrides[Key]>,
): ServerSettingsPatch {
  const { [key]: _previous, ...entry } = settings.projectSettingsOverrides[projectId] ?? {};
  return projectEntriesPatch(
    settings,
    { [projectId]: Object.keys(value).length > 0 ? { ...entry, [key]: value } : entry },
    [key],
  );
}

/** Switches one MCP server for every session on the environment, or for one project's. */
export function mcpServerSwitchPatch(
  settings: ServerSettings,
  projectId: ProjectId | null,
  name: McpServerName,
  enabled: boolean,
): ServerSettingsPatch {
  const server = settings.mcpServers[name];
  if (projectId === null) {
    return server === undefined ? {} : { mcpServers: { [name]: { ...server, enabled } } };
  }
  const { [name]: own, ...others } = settings.projectSettingsOverrides[projectId]?.mcpServers ?? {};
  const inherits = own?.transport === undefined && server?.enabled === enabled;
  return projectPatch(
    settings,
    projectId,
    "mcpServers",
    inherits ? others : { ...others, [name]: { ...own, enabled } },
  );
}

/** Shows or hides one skill, whatever case its name was saved in. */
export function skillSwitchPatch(
  settings: ServerSettings,
  projectId: ProjectId | null,
  name: string,
  enabled: boolean,
): ServerSettingsPatch {
  const isOther = (candidate: string) => candidate.toLowerCase() !== name.toLowerCase();
  if (projectId === null) {
    const others = settings.disabledSkills.filter(isOther);
    return { disabledSkills: enabled ? others : [...others, name] };
  }
  const others = Object.fromEntries(
    Object.entries(settings.projectSettingsOverrides[projectId]?.disabledSkills ?? {}).filter(
      ([candidate]) => isOther(candidate),
    ),
  );
  const inherits = isSkillDisabled(settings.disabledSkills, name) === !enabled;
  return projectPatch(
    settings,
    projectId,
    "disabledSkills",
    inherits ? others : { ...others, [name]: !enabled },
  );
}

/** The scanned skills, plus hidden ones no agent reports, so those can be shown again. */
export function skillRows(
  scanned: ReadonlyArray<{ readonly name: string; readonly description?: string }>,
  disabledSkills: ReadonlyArray<string>,
) {
  const known = new Set(scanned.map((skill) => skill.name.toLowerCase()));
  return [
    ...scanned,
    ...disabledSkills
      .filter((name) => !known.has(name.toLowerCase()))
      .map((name): { readonly name: string; readonly description?: string } => ({ name })),
  ]
    .map((skill) => ({ ...skill, enabled: !isSkillDisabled(disabledSkills, skill.name) }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}
