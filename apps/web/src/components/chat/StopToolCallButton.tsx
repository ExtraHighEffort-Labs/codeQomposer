import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  canStopTurnItem,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Atom } from "effect/reactivity";
import { SquareIcon } from "lucide-react";
import { use, useState } from "react";

import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { stopToolCallName } from "./TimelineWorkEntryRow.logic";
import { TimelineRowCtx } from "./timelineRowContext";

const NOT_STOPPABLE = Atom.make(false);

/** Whether this connection may stop a running step on the environment. False without one. */
export const useCanStopToolCalls = (environmentId: EnvironmentId | null | undefined) =>
  useAtomValue(
    environmentId
      ? orchestrationEnvironment.stopToolCall.permissionAtom(environmentId)
      : NOT_STOPPABLE,
  );

/** The running step this row can stop on its own, or null. Read-only timelines get null. */
export function useStoppableToolCall(row: OrchestrationV2ProjectedTurnItem | undefined) {
  const { threadRef, activeThreadEnvironmentId } = use(TimelineRowCtx);
  const running = threadRef !== null && row !== undefined && canStopTurnItem(row.item);
  const permitted = useCanStopToolCalls(running ? activeThreadEnvironmentId : null);
  return running && permitted ? row : null;
}

/** Stops one running command. It goes away with the row's running state; the turn carries on. */
export function StopToolCallButton({
  environmentId,
  row,
  standalone = false,
}: {
  environmentId: EnvironmentId;
  row: OrchestrationV2ProjectedTurnItem;
  /** Away from its row, near the turn's own Stop, the label says what it stops. */
  standalone?: boolean;
}) {
  const gt = useGT();
  const stopToolCall = useAtomCommand(orchestrationEnvironment.stopToolCall, {
    reportFailure: false,
  });
  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    const result = await stopToolCall({
      environmentId,
      input: { threadId: row.sourceThreadId, turnItemId: row.sourceItemId },
    });
    setStopping(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not stop this step`,
        description: gt`It may have just finished. To end the whole turn, use Stop in the message box.`,
      });
    }
  };
  const name = stopToolCallName(row.item);
  const label = !standalone
    ? gt({ context: "verb, button that ends one running command" })`Stop`
    : row.item.type === "command_execution"
      ? gt`Stop command`
      : gt`Stop step`;
  return (
    <Button
      variant="ghost-destructive"
      size={standalone ? "xs" : "micro"}
      aria-label={
        name
          ? standalone
            ? gt`${{ action: label }}: ${{ name }}`
            : gt`Stop ${{ name }}`
          : gt`Stop this step`
      }
      // Not `disabled`, which would drop the keyboard focus before the step has ended.
      aria-disabled={stopping}
      onClick={(event) => {
        event.stopPropagation();
        void stop();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <SquareIcon aria-hidden className="fill-current" />
      {stopping ? gt`Stopping…` : label}
    </Button>
  );
}
