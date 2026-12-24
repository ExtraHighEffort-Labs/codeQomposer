import type { ServerProcessSignal } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Asks a process to stop, or ends it at once. */
export function ProcessSignalActions({
  name,
  disabled,
  onSignal,
}: {
  name: string;
  disabled: boolean;
  onSignal: (signal: ServerProcessSignal) => void;
}) {
  const gt = useGT();
  return (
    <div className="mh-set-diag-actions">
      <SharedTooltipTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={disabled}
            aria-label={gt`Stop ${{ name }}`}
            onClick={() => onSignal("SIGINT")}
          >
            {gt({ context: "ask a process to stop" })`Stop`}
          </Button>
        }
        label={
          <T>
            Asks it to stop with <Var>{"SIGINT"}</Var>
          </T>
        }
      />
      <SharedTooltipTrigger
        render={
          <Button
            size="xs"
            variant="ghost-destructive"
            disabled={disabled}
            aria-label={gt`Force stop ${{ name }}`}
            onClick={() => onSignal("SIGKILL")}
          >
            <T>Force stop</T>
          </Button>
        }
        label={
          <T>
            Ends it at once with <Var>{"SIGKILL"}</Var>
          </T>
        }
      />
    </div>
  );
}
