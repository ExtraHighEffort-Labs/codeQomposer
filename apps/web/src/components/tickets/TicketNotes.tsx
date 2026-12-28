import { ticketHold, ticketOverlaps } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { HourglassIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { DetailProps } from "./TicketsPanel.logic";

export function TicketFiles({
  label,
  files,
}: {
  readonly label: string;
  readonly files: readonly string[];
}) {
  return (
    <details className="min-w-0 motion-disclosure">
      <summary className="cursor-pointer py-1 wrap-anywhere pointer-coarse:py-3">{label}</summary>
      <ul dir="ltr" className="grid grid-cols-1 gap-1 pb-1 font-mono text-muted-foreground">
        {Array.from(new Set(files), (file) => (
          <li key={file} className="wrap-anywhere">
            {file}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Note({
  waiting = false,
  children,
}: {
  readonly waiting?: boolean;
  readonly children: ReactNode;
}) {
  const Icon = waiting ? HourglassIcon : TriangleAlertIcon;
  return (
    <li className="flex min-w-0 items-start gap-2">
      <Icon
        aria-hidden="true"
        className={`mt-1.5 size-3.5 shrink-0 ${waiting ? "text-muted-foreground" : "text-warning-foreground"}`}
      />
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}

export function TicketNotes({ board, ticket }: Pick<DetailProps, "board" | "ticket">) {
  const gt = useGT();
  const hold = ticketHold(board.tickets, ticket);
  const overlaps = ticketOverlaps(board.tickets, ticket).filter(
    (overlap) => overlap.ticket.id !== hold?.ticket.id,
  );
  const integration = ticket.status === "cancelled" ? undefined : ticket.integration;
  const merged = ticket.status === "verified";
  const conflicts = (!merged && integration?.conflicts) || [];
  const shared = (!merged && integration?.overlaps) || [];
  const outside = integration?.outsideScope ?? [];
  const omitted = integration?.omitted ?? 0;
  if (!hold && !overlaps.length && !conflicts.length && !shared.length && !outside.length) {
    return null;
  }
  const pathText = (paths: readonly string[]) =>
    paths.map((path) => (path === "." ? gt`the whole repository` : path)).join(", ");
  return (
    <ul
      aria-label={gt`File overlaps`}
      className="grid max-h-40 shrink-0 grid-cols-1 gap-0.5 overflow-y-auto rounded-lg border bg-muted/30 px-3 py-1.5 text-xs"
    >
      {hold && (
        <Note waiting>
          <p className="py-1 wrap-anywhere">
            {gt`Waiting for ${{ ticketId: hold.ticket.id }}. Both tasks change ${{ paths: pathText(hold.paths) }}.`}
          </p>
        </Note>
      )}
      {overlaps.map((overlap) => (
        <Note key={overlap.ticket.id}>
          <p className="py-1 wrap-anywhere">
            {gt`Shares files with ${{ ticketId: overlap.ticket.id }}: ${{ paths: pathText(overlap.paths) }}`}
          </p>
        </Note>
      ))}
      {conflicts.length > 0 && (
        <Note>
          <TicketFiles
            label={gt`Conflicts with the Lead's checkout · ${{ count: conflicts.length }}`}
            files={conflicts}
          />
        </Note>
      )}
      {shared.map((overlap) => (
        <Note key={overlap.ticketId}>
          <TicketFiles
            label={gt`Files also changed by ${{ ticketId: overlap.ticketId }} · ${{ count: overlap.files.length }}`}
            files={overlap.files}
          />
        </Note>
      ))}
      {outside.length > 0 && (
        <Note>
          <TicketFiles
            label={gt`Changed outside the listed files · ${{ count: outside.length }}`}
            files={outside}
          />
        </Note>
      )}
      {omitted > 0 && (
        <li className="py-1 text-muted-foreground">{gt`More files not shown · ${{ count: omitted }}`}</li>
      )}
    </ul>
  );
}
