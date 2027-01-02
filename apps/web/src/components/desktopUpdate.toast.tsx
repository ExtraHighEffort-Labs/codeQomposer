import { getMessages, msg } from "gt-react";

import { ensureLocalApi } from "../localApi";
import { toastManager } from "./ui/toast";

export async function openDesktopUpdateReleaseNotes(releaseUrl: string): Promise<void> {
  try {
    await ensureLocalApi().shell.openExternal(releaseUrl);
  } catch {
    toastManager.add({
      type: "error",
      title: (await getMessages())(msg("Unable to open release notes")),
    });
  }
}
