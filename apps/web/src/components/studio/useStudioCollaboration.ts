import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts";

import { deriveCanInterruptRunningThread } from "~/session-logic";
import { serverEnvironment } from "~/state/server";

/** Whether this client's Stop can end a chat's own turn. */
export const canInterruptTurn = (runtime: EnvironmentThreadShell["runtime"]) =>
  deriveCanInterruptRunningThread(true, runtime);

/** Whether the host delivers handoffs unasked and stops the whole team. Older hosts do neither. */
export function useStudioCollaboration(environmentId: EnvironmentId): boolean {
  return useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.studioCollaboration === true,
  );
}
