import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { PencilIcon } from "lucide-react";
import { useId, useState } from "react";
import { flushSync } from "react-dom";

import { requestConfirmDialog } from "~/confirmDialog";
import { formatEnvironmentQueryError } from "~/state/query";
import { ticketEnvironment } from "~/state/tickets";
import { useAtomCommand } from "~/state/use-atom-command";
import { HeadroomRunNow } from "../headroom/HeadroomRunNow";
import { useTicketHeadroom } from "../headroom/useHeadroom";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { setTaskDraft, useTaskDraft } from "./TicketEditForm";
import {
  type DetailProps,
  cancelBlockers,
  openTaskDraft,
  planVersionOf,
  steerDraftKey,
} from "./TicketsPanel.logic";

function CancelTask(props: DetailProps & { readonly blockers: readonly string[] }) {
  const gt = useGT();
  const id = useId();
  const { ticket, threadRef, blockers } = props;
  const { environmentId, threadId } = threadRef;
  const resolve = useMessages();
  const cancel = useAtomCommand(ticketEnvironment.taskCancel, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const blocked = blockers.length > 0;

  async function confirmCancel(button: HTMLButtonElement) {
    if (busy || blocked) return;
    const confirmed = await requestConfirmDialog(
      gt`Cancel ${{ ticketId: ticket.id }}?\nIts agent never starts, and you can't undo this. The task stays on the board as cancelled.`,
      {
        variant: "destructive",
        confirmLabel: gt`Cancel task`,
        cancelLabel: gt`Keep task`,
      },
    );
    if (!confirmed) return;
    const detail = button.closest("[data-task-detail]");
    setBusy(true);
    const result = await cancel({
      environmentId,
      input: { threadId, ticketId: ticket.id, planVersion: planVersionOf(ticket) },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: formatEnvironmentQueryError(result.cause, resolve),
      });
      return;
    }
    setTaskDraft(steerDraftKey(props, ticket.id), null);
    const { activeElement, body } = button.ownerDocument;
    if (!activeElement || activeElement === body || activeElement === button) {
      detail?.querySelector("button")?.focus();
    }
  }

  return (
    <>
      <Button
        size="compact"
        variant="destructive-outline"
        aria-disabled={busy || blocked || undefined}
        aria-describedby={blocked ? id : undefined}
        onClick={({ currentTarget }) => void confirmCancel(currentTarget)}
      >
        {busy ? gt`Cancelling…` : gt`Cancel task`}
      </Button>
      {blocked && (
        <p id={id} className="order-last basis-full text-xs text-muted-foreground">
          {gt`To cancel this task, first remove it from the dependencies of ${{ tickets: blockers.join(", ") }}.`}
        </p>
      )}
    </>
  );
}

export function TicketActions(props: DetailProps) {
  const gt = useGT();
  const { ticket, threadRef, board } = props;
  const { environmentId } = threadRef;
  const canEdit = useAtomValue(ticketEnvironment.taskEdit.permissionAtom(environmentId));
  const canCancel = useAtomValue(ticketEnvironment.taskCancel.permissionAtom(environmentId));
  const draft = useTaskDraft(props);
  const wait = useTicketHeadroom(threadRef, ticket);
  const blockers = cancelBlockers(board.tickets, ticket);
  if (ticket.status === "cancelled") return null;
  return (
    <>
      {wait && <HeadroomRunNow environmentId={environmentId} entry={wait} />}
      {canEdit && !draft && (
        <Button
          size="compact"
          variant="outline"
          data-edit-task=""
          onClick={({ currentTarget }) => {
            const detail = currentTarget.closest("[data-task-detail]");
            flushSync(() => setTaskDraft(steerDraftKey(props, ticket.id), openTaskDraft(ticket)));
            detail?.querySelector<HTMLElement>('[name="title"]')?.focus();
          }}
        >
          <PencilIcon aria-hidden="true" />
          {gt`Edit task`}
        </Button>
      )}
      {canCancel && blockers && <CancelTask {...props} blockers={blockers} />}
    </>
  );
}
