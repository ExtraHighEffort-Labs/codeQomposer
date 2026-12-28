import { ticketHold, type TicketRecord, type TicketState } from "@t3tools/contracts";

/** The only place that decides which of the tasks ready to start may start now, in this order. */
export function admitTickets(
  board: TicketState,
  ready: readonly TicketRecord[],
): readonly TicketRecord[] {
  let tickets = board.tickets;
  return ready.filter((ticket) => {
    if (ticketHold(tickets, ticket)) return false;
    // It counts as running for the rest of the batch. The Lead's id stands in for its child's.
    const { rework: _rework, ...started } = { ...ticket, childThreadId: board.threadId };
    tickets = tickets.map((item) => (item.id === ticket.id ? started : item));
    return true;
  });
}
