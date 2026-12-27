import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

import { composerTargetKey } from "~/composerDraftStore";
import { useQuietThreadShellSelector } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { cancelHeldComposerSend } from "../chat/preparingComposerImages";

const selectMode = (shell: EnvironmentThreadShell | null) => shell?.design?.mode ?? "code";

/**
 * Puts the chat in Code before notes on the running app go out, and waits for the server to know:
 * it reads the mode when the message arrives. Answers why the switch failed and nothing may be sent,
 * or null.
 */
export function useDesignFeedbackMode(threadRef: ScopedThreadRef | null) {
  const gt = useGT();
  const m = useMessages();
  const mode = useQuietThreadShellSelector(threadRef, selectMode);
  const setDesign = useOrchestrationCommand(threadEnvironment.setDesign, { reportFailure: false });
  return async (): Promise<string | null> => {
    if (threadRef === null || mode === "code") return null;
    // A send waiting for its pictures was pressed in Design.
    cancelHeldComposerSend(composerTargetKey(threadRef));
    const result = await setDesign({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, design: { mode: "code" } },
    });
    if (result._tag === "Success") return null;
    const detail = isAtomCommandInterrupted(result)
      ? null
      : thrownErrorMessage(squashAtomCommandFailure(result), m);
    return detail ?? gt`Could not switch to Code`;
  };
}
