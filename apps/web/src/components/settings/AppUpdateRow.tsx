import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { managedUpdatesDenial } from "@t3tools/client-runtime/contract-labels";
import { THIS_APP } from "@t3tools/client-runtime/state/host-update";
import { desktopDownloadPage, desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import { displayedVersion } from "@t3tools/shared/releaseResource";
import { T, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { ensureLocalApi } from "../../localApi";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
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
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { hostUpdates, useHostUpdateActions } from "../updates/hostUpdateState";
import { SettingsRow } from "./settingsLayout";

/** Checks, downloads and installs this app's own updates. */
export function AppUpdateRow() {
  const gt = useGT();
  const messages = useMessages();
  const state = useDesktopUpdateState();
  const offer = useAtomValue(hostUpdates.offersAtom).find(({ host }) => host === THIS_APP);
  const updates = useHostUpdateActions();
  const checkProviderUpdates = useCheckProviderUpdates();
  const primaryPolicy = usePrimaryManagedPolicy();
  // The banner or the sidebar can have started it too.
  const isActionPending = offer?.phase === "downloading" || offer?.phase === "installing";

  // The desktop updates this machine, whose policy the primary environment reports.
  const updatesDenial = window.desktopBridge
    ? managedUpdatesDenial(primaryPolicy, messages)
    : undefined;
  const action = state ? resolveDesktopUpdateButtonAction(state) : "none";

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
    if (action !== "none") {
      if (offer) void (action === "download" ? updates.download(offer) : updates.install(offer));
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
    if (offer?.problem?.message) return offer.problem.message;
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
      description={
        <>
          <span role="status">{describe()}</span>
          {offer ? (
            <>
              {" "}
              <Button size="xs" variant="link" onClick={() => updates.review(offer)}>
                <T>What’s new</T>
              </Button>
              {offer.snoozed ? (
                <Button size="xs" variant="link" onClick={() => updates.showAgain(offer)}>
                  <T>Show the notice again</T>
                </Button>
              ) : null}
            </>
          ) : null}
        </>
      }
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
