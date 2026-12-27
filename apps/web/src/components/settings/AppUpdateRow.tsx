import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { managedUpdatesDenial } from "@t3tools/client-runtime/contract-labels";
import { desktopDownloadPage, desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import { displayedVersion } from "@t3tools/shared/releaseResource";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { useEnvironments } from "../../state/environments";
import { usePrimaryManagedPolicy } from "../../state/managedPolicy";
import {
  canCheckForUpdate,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateDisabledReason,
  getDesktopUpdateDownloadedVersion,
  isDesktopUpdateButtonDisabled,
  manualUpdateGuidance,
  resolveDesktopUpdateButtonAction,
} from "../desktopUpdate.logic";
import { useCheckProviderUpdates } from "../ProviderUpdatesAction";
import { useRestartedChats } from "../sidebar/restartedChats";
import { confirmAndInstallLocalUpdate, downloadLocalUpdate } from "../sidebar/SidebarUpdatePill";
import { collectRestartingMachines } from "../sidebar/updateEverything.logic";
import { isHostedByThisApp } from "../sidebar/useUpdateEverything";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";

/** Checks, downloads and installs this app's own updates. */
export function AppUpdateRow() {
  const gt = useGT();
  const messages = useMessages();
  const state = useDesktopUpdateState();
  const { environments } = useEnvironments();
  const checkProviderUpdates = useCheckProviderUpdates();
  const primaryPolicy = usePrimaryManagedPolicy();
  const [isActionPending, setIsActionPending] = useState(false);

  // The desktop updates this machine, whose policy the primary environment reports.
  const updatesDenial = window.desktopBridge
    ? managedUpdatesDenial(primaryPolicy, messages)
    : undefined;
  const action = state ? resolveDesktopUpdateButtonAction(state) : "none";
  const restartedChats = useRestartedChats(
    action === "install"
      ? collectRestartingMachines(
          environments.map((environment) => ({
            environmentId: environment.environmentId,
            serverConfig: environment.serverConfig,
            connected: environment.connection.phase === "connected",
            hostedByThisApp: isHostedByThisApp(environment),
          })),
          [],
          true,
        )
      : [],
  );

  const reportCheckFailure = (description: string) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not check for updates`,
        description,
      }),
    );

  const handleClick = () => {
    const bridge = window.desktopBridge;
    if (!bridge || isActionPending) return;
    if (action === "download") {
      void downloadLocalUpdate(bridge, { notifyDownloaded: false });
      return;
    }
    if (action === "install" && state) {
      setIsActionPending(true);
      void confirmAndInstallLocalUpdate(bridge, state, restartedChats).finally(() =>
        setIsActionPending(false),
      );
      return;
    }
    if (typeof bridge.checkForUpdate !== "function") return;
    void checkProviderUpdates();
    void bridge
      .checkForUpdate()
      .then((result) => {
        if (result.checked) return;
        reportCheckFailure(
          updatesDenial ??
            result.state.message ??
            gt`Automatic updates are not available in this build.`,
        );
      })
      .catch((error: unknown) =>
        reportCheckFailure(thrownErrorMessage(error, messages) ?? gt`Update check failed.`),
      );
  };

  const describe = (): ReactNode => {
    const disabledReason = getDesktopUpdateDisabledReason(state, updatesDenial, messages);
    const idle = gt`Looks for a newer release of this app.`;
    if (disabledReason !== null) return disabledReason;
    if (state === null) return idle;
    if (state.status === "manual" && state.availableVersion) {
      return (
        <>
          {gt`Update ${{ version: displayedVersion(state.availableVersion) }} available`}.{" "}
          {messages(manualUpdateGuidance)}{" "}
          <Button
            size="xs"
            variant="link"
            onClick={() =>
              void ensureLocalApi().shell.openExternal(desktopDownloadPage(state.channel))
            }
          >
            <T>Open downloads</T>
          </Button>
        </>
      );
    }
    if (!state.enabled) return messages(manualUpdateGuidance);
    const version = getDesktopUpdateDownloadedVersion(state);
    if (action === "none" || version === null) {
      if (state.status === "up-to-date") {
        return desktopUpdateChannelOf(state.currentVersion) === state.channel
          ? gt`codeQomposer ${{ version: displayedVersion(state.currentVersion) }} is up to date.`
          : getDesktopUpdateButtonTooltip(state, messages);
      }
      return state.status === "downloading" || state.status === "error"
        ? getDesktopUpdateButtonTooltip(state, messages)
        : idle;
    }
    if (state.errorContext !== null && state.message) return state.message;
    if (state.notAppliedVersion === version) return getDesktopUpdateButtonTooltip(state, messages);
    return action === "install"
      ? gt`${{ version: displayedVersion(version) }} is downloaded. Restart codeQomposer to install it.`
      : gt`${{ version: displayedVersion(version) }} is available. It installs only when you choose to restart.`;
  };

  const label =
    action === "download"
      ? gt`Download`
      : action === "install"
        ? gt`Restart to update`
        : state?.status === "checking"
          ? gt`Checking…`
          : state?.status === "downloading"
            ? gt`Downloading…`
            : gt`Check for updates`;
  const disabled =
    action === "none" ? !canCheckForUpdate(state) : isDesktopUpdateButtonDisabled(state);

  return (
    <SettingsRow
      title={gt`App updates`}
      description={<span role="status">{describe()}</span>}
      managed={updatesDenial}
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || isActionPending}
          onClick={handleClick}
        >
          {label}
        </Button>
      }
    />
  );
}
