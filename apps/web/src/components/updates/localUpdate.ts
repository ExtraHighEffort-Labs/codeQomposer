import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts";
import { getMessages, msg } from "gt-react";

import { ensureLocalApi } from "../../localApi";
import {
  getDesktopUpdateActionError,
  getDesktopUpdateDownloadedVersion,
  getDesktopUpdateInstallConfirmationMessage,
  installDesktopUpdate,
} from "../desktopUpdate.logic";
import { unsavedWorkWarning } from "../firstLight/useRestartReadiness";
import { type RestartedChats, restartedChatsWarning } from "../sidebar/updateEverything.logic";
import type { ReportLocalUpdateError } from "../sidebar/useUpdateEverything";
import { stackedThreadToast, toastManager } from "../ui/toast";

const toastUpdateError: ReportLocalUpdateError = (title, description) => {
  toastManager.add(stackedThreadToast({ type: "error", title, description }));
};

export async function downloadLocalUpdate(
  bridge: DesktopBridge,
  reportError: ReportLocalUpdateError,
): Promise<string | null> {
  try {
    const result = await bridge.downloadUpdate();
    const actionError = getDesktopUpdateActionError(result);
    if (actionError)
      reportError((await getMessages())(msg("Could not download update")), actionError);
    return result.completed ? getDesktopUpdateDownloadedVersion(result.state) : null;
  } catch (error) {
    const m = await getMessages();
    reportError(
      m(msg("Could not start update download")),
      thrownErrorMessage(error, m) ?? m(msg("An unexpected error occurred.")),
    );
    return null;
  }
}

export async function installLocalUpdate(
  bridge: DesktopBridge,
  expectedVersion: string,
  reportError: ReportLocalUpdateError = toastUpdateError,
): Promise<boolean> {
  try {
    const result = await installDesktopUpdate(bridge, expectedVersion);
    if (result.completed && result.accepted) return true;
    const m = await getMessages();
    const actionError = getDesktopUpdateActionError(result, expectedVersion, m);
    if (actionError) {
      reportError(m(msg("Could not install update")), actionError);
      return false;
    }
    return result.accepted;
  } catch (error) {
    const m = await getMessages();
    reportError(
      m(msg("Could not install update")),
      thrownErrorMessage(error, m) ?? m(msg("Install failed.")),
    );
    return false;
  }
}

export async function confirmLocalRestart(
  update: Pick<
    DesktopUpdateState,
    "availableVersion" | "downloadedVersion" | "currentVersion" | "rollbackUnavailable"
  >,
  chats: RestartedChats,
): Promise<boolean> {
  const m = await getMessages();
  try {
    const losses = [unsavedWorkWarning(m), restartedChatsWarning(chats, m)].filter(
      (loss) => loss !== null,
    );
    return await ensureLocalApi().dialogs.confirm(
      getDesktopUpdateInstallConfirmationMessage(update, losses, m),
      losses.length === 0
        ? { initialFocus: "confirm" }
        : { cancelLabel: m(msg("Wait")), confirmLabel: m(msg("Restart now")) },
    );
  } catch (error) {
    toastUpdateError(
      m(msg("Could not confirm update")),
      thrownErrorMessage(error, m) ?? m(msg("Update confirmation failed.")),
    );
    return false;
  }
}
