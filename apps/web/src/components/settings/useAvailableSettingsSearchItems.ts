import { useMessages } from "gt-react";
import { supportsAutoCollaborate } from "@t3tools/client-runtime/state/auto-collaborate";
import { hasFeatureFlag } from "@t3tools/client-runtime/state/server";
import { AuthEnvironmentMaintainScope } from "@t3tools/contracts";

import { usePrimaryCloudLinkState } from "~/cloud/cloudLinkState";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { isElectron } from "~/env";
import { isLocalEnvironmentTurnedOff } from "~/localEnvironment";
import { desktopWslStateAtom } from "~/state/desktopWslState";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { usePeerLinkHosts } from "~/state/peerLinks";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useFeatureKeys } from "../features/useFeatureControls";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { isWslSettingsRowVisible } from "./ConnectionsSettings.logic";
import { isProviderSettingsEnvironmentAvailable } from "./ProviderSettingsPanel.logic";
import {
  filterAvailableSettingsSearchItems,
  isThreadAutoSettlementEnvironment,
} from "./settingsSearch";

/** Any environment whose server enables secret providers; gates the Secrets page, its link and search. */
export function useHasSecretProvidersEnvironment() {
  const { environments } = useEnvironments();
  return environments.some((environment) =>
    hasFeatureFlag(environment.serverConfig, "secretProviders"),
  );
}

/** Whether any environment sends telemetry somewhere; without a receiver there is no level to set. */
export function useHasTelemetryReceiver() {
  const { environments } = useEnvironments();
  return environments.some(
    ({ serverConfig }) => serverConfig?.environment.capabilities.telemetryTiers === true,
  );
}

export function useAvailableSettingsSearchItems() {
  const { environments } = useEnvironments();
  const supportedFeatures = useFeatureKeys(useOptionalSettingsScope()?.environment?.environmentId);
  // Explicit booleans keep flags out of the filter cache so environment updates do not rebuild the list.
  const hasEnvironment = environments.some(({ serverConfig }) => serverConfig !== null) === true;
  const hasProviderSettingsEnvironment =
    environments.some(({ connection, serverConfig }) =>
      isProviderSettingsEnvironmentAvailable({
        connectionPhase: connection.phase,
        hasServerConfig: serverConfig !== null,
      }),
    ) === true;
  // Any machine that offers it; the row then shows for a settings scope where all selected ones do.
  const hasFastWorktreeCheckoutEnvironment =
    environments.some(
      ({ connection, serverConfig }) =>
        connection.phase === "connected" &&
        serverConfig?.environment.capabilities.fastWorktreeCheckout === true,
    ) === true;
  const hasDeleteOldToolCallsEnvironment =
    environments.some(
      (environment) =>
        environment.connection.phase === "connected" &&
        environment.serverConfig?.environment.capabilities.deleteOldToolCalls === true,
    ) === true;
  const hasAgentFeedbackEnvironment =
    environments.some(
      (environment) =>
        environment.connection.phase === "connected" &&
        environment.serverConfig?.environment.capabilities.agentFeedback === true,
    ) === true;
  const hasAutoCollaborateEnvironment =
    environments.some(
      ({ connection, serverConfig }) =>
        connection.phase === "connected" && supportsAutoCollaborate(serverConfig),
    ) === true;
  const hasTelemetryReceiver = useHasTelemetryReceiver();
  const hasTextGeneratorsEnvironment =
    environments.some(
      ({ serverConfig }) =>
        serverConfig !== null &&
        serverConfig.managedPolicy?.limits?.providers?.allowedDrivers === undefined,
    ) === true;
  const hasSecretProvidersEnvironment = useHasSecretProvidersEnvironment();
  const hasThreadAutoSettlement = environments.some(isThreadAutoSettlementEnvironment) === true;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const canMaintain = useEnvironmentScope(primaryEnvironmentId, AuthEnvironmentMaintainScope);
  const hasWebPush =
    !isElectron &&
    environments.some(
      ({ environmentId, serverConfig }) =>
        environmentId === primaryEnvironmentId &&
        serverConfig?.environment.capabilities.webPush === true,
    );
  const hasPeerLinkHost = usePeerLinkHosts().length > 0;
  const cloudLinkState = usePrimaryCloudLinkState().data;
  // Same fallback as the Connections row: older servers imply a tunnel from `linked`.
  const managedTunnelActive =
    cloudLinkState?.linkRevoked !== true &&
    (cloudLinkState?.managedTunnelActive ?? cloudLinkState?.linked ?? false) === true;
  const localEnvironmentDisabled = isLocalEnvironmentTurnedOff();
  const canManageLocalBackend = !localEnvironmentDisabled && canMaintain;
  const desktopWsl = useEnvironmentQuery(
    isElectron && canManageLocalBackend ? desktopWslStateAtom : null,
    useMessages(),
  );
  const cloudPublicConfig = hasCloudPublicConfig() === true;
  const wslSettingsRowVisible =
    isWslSettingsRowVisible({ state: desktopWsl.data, error: desktopWsl.error }) === true;

  // codeQomposer does not offer upstream's device and simulator tools.
  return filterAvailableSettingsSearchItems({
    supportedFeatures,
    localEnvironmentDisabled,
    hasCloudPublicConfig: cloudPublicConfig,
    hasEnvironment,
    hasProviderSettingsEnvironment,
    canManageLocalBackend,
    isWslSettingsRowVisible: wslSettingsRowVisible,
    hasThreadAutoSettlement,
    managedTunnelActive,
    hasPeerLinkHost,
    hasFastWorktreeCheckoutEnvironment,
    hasDeleteOldToolCallsEnvironment,
    hasAgentFeedbackEnvironment,
    hasAutoCollaborateEnvironment,
    hasTelemetryReceiver,
    hasTextGeneratorsEnvironment,
    hasPrimaryEnvironment: primaryEnvironmentId !== null,
    hasSecretProvidersEnvironment,
    hasWebPush,
  }).filter((item) => item.to !== "/settings/devices" && item.id !== "simlock-hosts");
}
