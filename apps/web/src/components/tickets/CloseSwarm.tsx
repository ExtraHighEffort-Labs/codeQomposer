import { useAtomValue } from "@effect/atom-react";
import { isSwarmOpen, unfinishedTickets } from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { ticketEnvironment } from "~/state/tickets";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { BoardProps } from "./TicketsPanel.logic";

/** Ends the Swarm on screen. Absent once it is finished, and on servers that can't close one. */
export function CloseSwarm({ threadRef, board }: Pick<BoardProps, "threadRef" | "board">) {
  const gt = useGT();
  const resolve = useMessages();
  const { environmentId, threadId } = threadRef;
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.swarmClose === true,
  );
  const allowed = useAtomValue(ticketEnvironment.close.permissionAtom(environmentId));
  const close = useAtomCommand(ticketEnvironment.close, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  if (!supported || !allowed || !isSwarmOpen(board)) return null;
  const { runId } = board;
  const count = unfinishedTickets(board).length;

  async function confirmClose(button: HTMLButtonElement) {
    if (busy) return;
    if (count > 0) {
      const work = gt`${plural(
        { count },
        {
          one: part`${{ count }} unfinished task will be cancelled and its agent stopped.`,
          other: part`${{ count }} unfinished tasks will be cancelled and their agents stopped.`,
        },
      )}`;
      const kept = gt`You can't undo this. The spec, messages and changes stay here to read.`;
      const confirmed = await requestConfirmDialog(`${gt`Close this Swarm?`}\n${work} ${kept}`, {
        variant: "destructive",
        confirmLabel: gt`Close Swarm`,
        cancelLabel: gt`Keep open`,
      });
      if (!confirmed) return;
    }
    const next = button.parentElement?.querySelector<HTMLElement>("button:not([data-close-swarm])");
    setBusy(true);
    const result = await close({ environmentId, input: { threadId, runId } });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: formatEnvironmentQueryError(result.cause, resolve),
      });
      return;
    }
    const { activeElement, body } = button.ownerDocument;
    // This button leaves with the open Swarm, so the keyboard moves to the one beside it.
    if (!activeElement || activeElement === body || activeElement === button) next?.focus();
  }

  return (
    <Button
      size="compact"
      variant="destructive-outline"
      data-close-swarm=""
      aria-disabled={busy || undefined}
      onClick={({ currentTarget }) => void confirmClose(currentTarget)}
    >
      {busy ? gt`Closing…` : gt`Close Swarm`}
    </Button>
  );
}

export function SwarmClosedNote() {
  const gt = useGT();
  return (
    <p role="status" className="rounded-lg border bg-muted/30 px-3 py-2 text-xs">
      <strong className="font-medium">{gt`This Swarm is closed.`}</strong>{" "}
      <span className="text-muted-foreground">
        {gt`Its spec, tasks and messages stay here to read. You can start another Swarm at any time.`}
      </span>
    </p>
  );
}
