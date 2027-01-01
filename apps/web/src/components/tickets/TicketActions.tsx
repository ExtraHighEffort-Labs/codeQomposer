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
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { setTaskDraft, useTaskDraft } from "./TicketEditForm";
import {
  type DetailProps,
  cancelBlockers,
  mergeState,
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

function MergeTask({ ticket, threadRef, board }: DetailProps) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const resolve = useMessages();
  const allowed = useAtomValue(ticketEnvironment.integrate.permissionAtom(environmentId));
  const integrate = useAtomCommand(ticketEnvironment.integrate, { reportFailure: false });
  const id = useId();
  const [busy, setBusy] = useState(false);
  const state = mergeState(board, ticket);
  if (!state) return null;

  async function merge() {
    if (busy || state?.type !== "ready") return;
    const { expectedVersion, headSha, leadSha } = state;
    setBusy(true);
    const result = await integrate({
      environmentId,
      input: { threadId, ticketId: ticket.id, expectedVersion, headSha, leadSha },
    });
    setBusy(false);
    toastManager.add(
      result._tag === "Success"
        ? {
            type: "success",
            title: gt`${{ ticketId: ticket.id }} is in the lead's branch`,
            description: gt`The lead still has to check and verify it.`,
          }
        : { type: "error", title: formatEnvironmentQueryError(result.cause, resolve) },
    );
  }

  return (
    <>
      {allowed && state.type === "ready" && (
        <Button
          size="compact"
          variant="outline"
          aria-disabled={busy || undefined}
          aria-describedby={id}
          onClick={() => void merge()}
        >
          <PullRequestGlyph.merged aria-hidden="true" />
          {busy ? gt`Merging…` : gt`Merge into lead`}
        </Button>
      )}
      <p
        id={id}
        role="status"
        className="order-last basis-full text-xs text-muted-foreground wrap-anywhere"
      >
        {state.type === "ready"
          ? gt`Checks passed on ${{ commit: state.headSha.slice(0, 7) }}: ${{ commands: state.checks.join(", ") }}`
          : state.type === "merged"
            ? gt`In the lead's branch at ${{ commit: state.commit.slice(0, 7) }}. Waiting for the lead to check and verify it.`
            : state.type === "failed"
              ? gt`${{ command: state.command }} failed on this commit. Ask the worker to fix it or run it again.`
              : state.type === "unchecked"
                ? gt`The worker has to run its tests, lint or type checks on this commit before you can merge it here.`
                : gt`This worktree can't be merged automatically. Ask the lead to integrate it.`}
      </p>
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
  if (ticket.status === "cancelled" || board.closedAt !== undefined) return null;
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
      <MergeTask {...props} />
      {canCancel && blockers && <CancelTask {...props} blockers={blockers} />}
    </>
  );
}
