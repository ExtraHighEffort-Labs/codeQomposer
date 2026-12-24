import { connectionStatusText } from "@t3tools/client-runtime/connection";
import { canCreateProjectInEnvironment } from "@t3tools/client-runtime/operations/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";

import {
  type EnvironmentOption,
  resolveEnvironmentOptionLabel,
} from "../components/BranchToolbar.logic";
import { getEnvironmentBrowsePlatform } from "../components/CommandPalette.logic";
import {
  type AddProjectMachine,
  type AddProjectPlace,
  groupAddProjectPlaces,
  wslDistributionOf,
} from "../components/ProjectFolderPicker.logic";
import { desktopLocalBackendId } from "../connection/desktopLocal";
import { useDesktopLocalBootstraps } from "../connection/useDesktopLocalBootstraps";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentsWithScope } from "../state/session";

export type AddProjectTarget = Pick<EnvironmentOption, "environmentId" | "label" | "machine">;

/**
 * Connected machines that do not have the project yet and can clone it.
 * `projectEnvironments` is the project's current machine list, from
 * `useLogicalProjectEnvironments`. Projects without a git remote get none.
 */
export function useAddProjectTargets(
  project: EnvironmentProject | null,
  projectEnvironments: readonly Pick<EnvironmentOption, "environmentId">[] | undefined,
): readonly AddProjectTarget[] {
  const { environments } = useEnvironments();
  const canClone = useEnvironmentsWithScope(environments, AuthSourceControlWriteScope);
  if (!project?.repositoryIdentity?.locator.remoteUrl) return [];
  const hasProject = new Set([
    project.environmentId,
    ...(projectEnvironments ?? []).map((env) => env.environmentId),
  ]);
  return environments
    .filter(
      (environment) =>
        !hasProject.has(environment.environmentId) &&
        canClone.has(environment.environmentId) &&
        canCreateProjectInEnvironment(environment.connection.phase) &&
        environment.serverConfig !== null,
    )
    .map((environment) => ({
      environmentId: environment.environmentId,
      label: environment.label,
      pinned: environment.pinned,
      machine: resolveEnvironmentMachineKind(environment.serverConfig),
    }))
    .toSorted((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return a.label.localeCompare(b.label) || a.environmentId.localeCompare(b.environmentId);
    });
}

function readPrimaryRunningDistro(): string | null {
  try {
    return (
      window.desktopBridge
        ?.getLocalEnvironmentBootstraps()
        .find((bootstrap) => bootstrap.id === PRIMARY_LOCAL_ENVIRONMENT_ID)?.runningDistro ?? null
    );
  } catch {
    return null;
  }
}

/**
 * Every machine a project can be added to, with the WSL distributions that run on the desktop
 * grouped under it. Offline and read-only places stay listed so the picker can say why.
 */
export function useAddProjectMachines(): ReadonlyArray<AddProjectMachine> {
  const messages = useMessages();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const bootstraps = useDesktopLocalBootstraps();
  const canAdd = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const canClone = useEnvironmentsWithScope(environments, AuthSourceControlWriteScope);
  const canBrowse = useEnvironmentsWithScope(environments, AuthFilesystemReadScope);
  const canSaveSettings = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const onDesktop = typeof window !== "undefined" && window.desktopBridge !== undefined;
  const primaryRunningDistro = onDesktop ? readPrimaryRunningDistro() : null;

  const places = environments.map((environment): AddProjectPlace => {
    const isPrimary = environment.entry.target._tag === "PrimaryConnectionTarget";
    const backendId = desktopLocalBackendId(environment.entry.target);
    const bootstrap =
      backendId === null
        ? null
        : (bootstraps.find((candidate) => candidate.httpBaseUrl === environment.displayUrl) ??
          null);
    const runningDistro = isPrimary ? primaryRunningDistro : (bootstrap?.runningDistro ?? null);
    const connected = canCreateProjectInEnvironment(environment.connection.phase);
    const settings = environment.serverConfig?.settings;
    return {
      environmentId: environment.environmentId,
      label: resolveEnvironmentOptionLabel(
        { isPrimary, environmentId: environment.environmentId, runtimeLabel: environment.label },
        messages,
      ),
      machine: resolveEnvironmentMachineKind(environment.serverConfig),
      platform: getEnvironmentBrowsePlatform(environment.serverConfig?.environment.platform.os),
      isPrimary,
      desktopInstanceId: bootstrap?.id ?? null,
      connected,
      statusText: connected ? null : connectionStatusText(environment.connection, messages),
      canAdd: canAdd.has(environment.environmentId),
      canClone: canClone.has(environment.environmentId) && canAdd.has(environment.environmentId),
      canBrowse: canBrowse.has(environment.environmentId),
      canSaveSettings: canSaveSettings.has(environment.environmentId),
      wslDistribution: wslDistributionOf(backendId, onDesktop ? runningDistro : null),
      baseDirectory: settings?.addProjectBaseDirectory ?? "",
      ghqCloneLayout: settings?.ghqCloneLayout === true,
      newProjectsRoot: environment.serverConfig?.newProjectsRoot ?? null,
      canChooseNewProjectFolder:
        environment.serverConfig?.environment.capabilities.namedProjectParentFolder === true,
    };
  });
  // WSL backends run on this desktop, whose own primary environment is the Windows side.
  const host = onDesktop ? (primaryEnvironmentId ?? null) : null;
  return groupAddProjectPlaces(places, host);
}
