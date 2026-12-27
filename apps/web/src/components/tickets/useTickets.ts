import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { ticketEnvironment } from "~/state/tickets";
import type { TicketTarget } from "./TicketsPanel.logic";

export function useTickets(target: TicketTarget | null) {
  const allowed = useEnvironmentScope(
    target?.threadRef.environmentId ?? null,
    AuthOrchestrationReadScope,
  );
  const ref = allowed && !target?.draft ? target?.threadRef : null;
  const query = useEnvironmentQuery(
    ref
      ? ticketEnvironment.state({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId },
        })
      : null,
  );
  const board =
    ref &&
    query.isSuccess &&
    query.data?.threadId === ref.threadId &&
    query.data.projectId === target?.projectId
      ? query.data
      : null;
  return { allowed, query, board };
}
