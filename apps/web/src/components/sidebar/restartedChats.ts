import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadShells } from "~/state/threads";
import type { RestartedChats, RestartingMachine } from "./updateEverything.logic";

const isRunning = (status: OrchestrationV2ThreadShell["status"] | null | undefined) =>
  status === "preparing" || status === "starting" || status === "running";

/**
 * A chat keeps working after its own turn ends while a subagent or awaited background work runs.
 * A subagent's work counts once, for the chat that started it.
 */
const isWorkingChat = (thread: OrchestrationV2ThreadShell) =>
  thread.archivedAt === null &&
  thread.lineage.relationshipToParent !== "subagent" &&
  (isRunning(thread.status) ||
    isRunning(thread.activityRunStatus) ||
    (thread.runningSubagentCount ?? 0) > 0 ||
    backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []));

export const workingChatCountAtom = Atom.family((environmentIds: string) =>
  Atom.make((get) =>
    environmentIds
      .split("\n")
      .filter((id) => id !== "")
      .reduce(
        (count, id) =>
          count +
          get(environmentThreadShells.environmentThreadsAtom(EnvironmentId.make(id))).filter(
            isWorkingChat,
          ).length,
        0,
      ),
  ).pipe(Atom.withLabel(`restarted-working-chats:${environmentIds}`)),
);

const idsKey = (restarts: ReadonlyArray<RestartingMachine>, continuesThreads: boolean) =>
  restarts
    .filter((machine) => machine.continuesThreads === continuesThreads)
    .map((machine) => machine.environmentId)
    .join("\n");

/** The chats working now on the machines a restart would stop. */
export function useRestartedChats(restarts: ReadonlyArray<RestartingMachine>): RestartedChats {
  return {
    stopped: useAtomValue(workingChatCountAtom(idsKey(restarts, false))),
    continuing: useAtomValue(workingChatCountAtom(idsKey(restarts, true))),
  };
}

/** `useRestartedChats` for an event handler. */
export const readRestartedChats = (restarts: ReadonlyArray<RestartingMachine>): RestartedChats => ({
  stopped: appAtomRegistry.get(workingChatCountAtom(idsKey(restarts, false))),
  continuing: appAtomRegistry.get(workingChatCountAtom(idsKey(restarts, true))),
});
