import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { isCodeQomposerServer } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  KeybindingCommand,
  KeybindingRule,
  KeybindingsConfig,
  ProjectId,
  ScopedProjectRef,
  ServerSettings,
} from "@t3tools/contracts";
import { type ProjectEntriesPatch, projectEntriesPatch } from "@t3tools/shared/projectSettings";
import { type M, mSource, msg } from "gt-react";

import type {
  SidebarProjectGroupMember,
  SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import type { planScopedSettingsPatch, ScopedSettingsTarget } from "./scopedSettings";
import type { ResolvedSettingsScope } from "./settingsScope";

type ScopedSettingsPlan = ReturnType<typeof planScopedSettingsPatch>;

interface ShortcutEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: { readonly phase: EnvironmentConnectionPhase };
  readonly serverConfig: {
    readonly settings: ServerSettings;
    readonly environment?: {
      readonly serverVersion?: string;
      readonly capabilities?: { readonly projectShortcutOverrides?: boolean };
    };
  } | null;
}

/** Older servers silently drop project shortcuts, so they never take a project write. */
export function supportsProjectShortcuts(environment: Pick<ShortcutEnvironment, "serverConfig">) {
  return environment.serverConfig?.environment?.capabilities?.projectShortcutOverrides === true;
}

export interface ShortcutProject {
  readonly projectKey: string;
  readonly label: string;
  /** Every checkout a save changes. */
  readonly members: readonly SidebarProjectGroupMember[];
  /** The checkout whose rules are shown. */
  readonly shown: SidebarProjectGroupMember;
}

type ShownTarget = Pick<ScopedSettingsTarget, "environmentId" | "projectId">;

/**
 * The project picked in the scope menu, else the chat's project on the picked machine. Null when
 * neither names one: a project save never falls back to another project or to global shortcuts.
 */
export function resolveShortcutProject(
  scope: ResolvedSettingsScope,
  groups: readonly SidebarProjectSnapshot[],
  chat: ScopedProjectRef | null,
  settings: { readonly target: ShownTarget | null; readonly targets: readonly ShownTarget[] },
): ShortcutProject | null {
  const isChat = (member: SidebarProjectGroupMember) =>
    member.environmentId === chat?.environmentId && member.id === chat.projectId;
  const picked = scope.kind === "project" || scope.kind === "checkout" ? scope : null;
  const group =
    picked?.group ??
    (scope.kind === "all" || scope.kind === "environment"
      ? groups.find((candidate) => candidate.memberProjects.some(isChat))
      : undefined);
  const members =
    picked?.members ??
    group?.memberProjects.filter(
      (member) => scope.kind !== "environment" || member.environmentId === scope.environmentId,
    ) ??
    [];
  const first = members[0];
  if (group === undefined || first === undefined) return null;
  const { target, targets } = settings;
  const prefer = (candidates: readonly SidebarProjectGroupMember[]) =>
    candidates.find(isChat) ??
    candidates.find(
      (member) => member.environmentId === target?.environmentId && member.id === target.projectId,
    ) ??
    candidates[0];
  // A checkout a save cannot reach would keep showing its old rules after the save.
  const reachable = members.filter((member) =>
    targets.some((candidate) => candidate.environmentId === member.environmentId),
  );
  return {
    projectKey: group.projectKey,
    label: group.displayName,
    members,
    shown: prefer(reachable) ?? prefer(members) ?? first,
  };
}

const NO_RULES: KeybindingsConfig = [];

export function projectShortcutRules(
  settings: Pick<ServerSettings, "projectSettingsOverrides"> | null | undefined,
  projectId: ProjectId | undefined,
): KeybindingsConfig {
  if (projectId === undefined) return NO_RULES;
  return settings?.projectSettingsOverrides[projectId]?.shortcutOverrides ?? NO_RULES;
}

/** The patch that gives one project's command `rule`, or no rule of its own. */
function projectShortcutPatch(
  settings: ServerSettings,
  projectId: ProjectId,
  command: KeybindingCommand,
  replacements: KeybindingsConfig,
): ProjectEntriesPatch {
  const { shortcutOverrides = NO_RULES, ...entry } =
    settings.projectSettingsOverrides[projectId] ?? {};
  const rules = [
    ...shortcutOverrides.filter((candidate) => candidate.command !== command),
    ...replacements,
  ];
  return projectEntriesPatch(settings, {
    [projectId]: rules.length > 0 ? { ...entry, shortcutOverrides: rules } : entry,
  });
}

/** One write per connected environment that keeps project shortcuts, from its own copy. */
export function planProjectShortcutSave(
  members: readonly ScopedProjectRef[],
  environments: readonly ShortcutEnvironment[],
  command: KeybindingCommand,
  rule: KeybindingRule | null,
  restoreFrom?: readonly Pick<ScopedSettingsTarget, "environmentId" | "settings">[],
  m: M = mSource,
): ScopedSettingsPlan {
  const byId = new Map(environments.map((environment) => [environment.environmentId, environment]));
  const writes = new Map<EnvironmentId, ScopedSettingsPlan["serverWrites"][number]>();
  for (const { environmentId, projectId } of members) {
    const environment = byId.get(environmentId);
    if (
      !environment?.serverConfig ||
      environment.connection.phase !== "connected" ||
      !supportsProjectShortcuts(environment)
    ) {
      continue;
    }
    const settings = environment.serverConfig.settings;
    // A grouped project's checkouts can each have different keys before the edit.
    const original = restoreFrom?.find((target) => target.environmentId === environmentId);
    if (restoreFrom && !original) continue;
    const replacements = original
      ? projectShortcutRules(original.settings, projectId).filter((row) => row.command === command)
      : rule === null
        ? []
        : [rule];
    const patch = projectShortcutPatch(settings, projectId, command, replacements);
    const existing = writes.get(environmentId)?.patch;
    writes.set(environmentId, {
      environmentId,
      label: environment.label,
      serverVersion: environment.serverConfig.environment?.serverVersion,
      ...(isCodeQomposerServer(environment.serverConfig.environment)
        ? { serverBranded: true as const }
        : {}),
      previous: settings,
      patch: {
        projectSettingsOverrides: {
          ...existing?.projectSettingsOverrides,
          ...patch.projectSettingsOverrides,
        },
        projectSettingsBase: { ...existing?.projectSettingsBase, ...patch.projectSettingsBase },
      },
    });
  }
  const serverWrites = [...writes.values()];
  return {
    clientPatch: {},
    hasClientWrite: false,
    serverWrites,
    unavailableReason:
      serverWrites.length > 0
        ? null
        : m(
            msg(
              "Connect the selected checkouts, or update their environments, to save a project override.",
            ),
          ),
  };
}
