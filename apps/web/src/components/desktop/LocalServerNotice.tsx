import { useGT } from "gt-react";
import { useEffect } from "react";

import { isLocalEnvironmentUnavailable } from "../../localEnvironment";
import { toastManager } from "../ui/toast";

/** The desktop sends this once this computer's server starts after the window opened without it. */
export const LOCAL_SERVER_READY_ACTION = "local-server.ready";

/**
 * A window opened from startup recovery works with saved connections only. It says so once, and
 * offers to load this computer's server when it starts, never reloading under the person.
 */
export function LocalServerNotice() {
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells, once per load, that this window runs without this computer's server, and listens for that server to start
  useEffect(() => {
    if (!isLocalEnvironmentUnavailable()) return;
    toastManager.add({
      type: "warning",
      title: gt`Working without this computer's server`,
      description: gt`It could not start. Saved connections work meanwhile, and codeQomposer keeps trying.`,
    });
    return window.desktopBridge?.onMenuAction((action) => {
      if (action !== LOCAL_SERVER_READY_ACTION) return;
      toastManager.add({
        type: "success",
        title: gt`This computer's server is ready`,
        description: gt`Reload to use it. Drafts and unsent notes stay as they are.`,
        timeout: 0,
        actionProps: { children: gt`Reload`, onClick: () => window.location.reload() },
      });
    });
  }, [gt]);
  return null;
}
