import { useAtomValue } from "@effect/atom-react";
import { canWaitForHeadroom, ticketHeadroomEntry } from "@t3tools/client-runtime/state/headroom";
import {
  AuthOrchestrationReadScope,
  type HeadroomEntry,
  type ScopedThreadRef,
  type TicketRecord,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { headroomEnvironment } from "~/state/headroom";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";

const NO_ENTRIES: readonly HeadroomEntry[] = [];

/** What waits for resources in the thread and its direct children. Pass null while nothing can. */
export function useHeadroom(threadRef: ScopedThreadRef | null): readonly HeadroomEntry[] {
  const environmentId = threadRef?.environmentId ?? null;
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.headroom === true,
  );
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    threadRef && supported && allowed
      ? headroomEnvironment.state({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  return (query.isSuccess && query.data?.entries) || NO_ENTRIES;
}

/** The wait holding up a Swarm task, whether its agent or a heavy job inside it. */
export function useTicketHeadroom(
  threadRef: ScopedThreadRef,
  ticket: TicketRecord,
): HeadroomEntry | undefined {
  const entries = useHeadroom(canWaitForHeadroom(ticket) ? threadRef : null);
  return ticketHeadroomEntry(entries, threadRef.threadId, ticket);
}

/** Starts a waiting entry despite the limits, or null when this connection may not. */
export function useHeadroomRunNow(environmentId: ScopedThreadRef["environmentId"]) {
  const gt = useGT();
  const resolve = useMessages();
  const allowed = useAtomValue(headroomEnvironment.runNow.permissionAtom(environmentId));
  const send = useAtomCommand(headroomEnvironment.runNow, { reportFailure: false });
  const [starting, setStarting] = useState<string | null>(null);
  const [startingAll, setStartingAll] = useState(false);

  /** Resolves to why the server refused, or null once it started. */
  async function request({ threadId, id }: HeadroomEntry) {
    setStarting(id);
    const result = await send({ environmentId, input: { threadId, id } });
    return result._tag === "Failure" ? formatEnvironmentQueryError(result.cause, resolve) : null;
  }

  async function start(entry: HeadroomEntry) {
    if (starting !== null) return;
    const refusal = await request(entry);
    setStarting(null);
    if (refusal !== null) {
      toastManager.add({ type: "error", title: gt`Could not run now`, description: refusal });
    }
  }

  /** One at a time, because each start leaves less room for the next. */
  async function startAll(entries: readonly HeadroomEntry[]) {
    if (starting !== null) return;
    setStartingAll(true);
    const refusals: string[] = [];
    for (const entry of entries) {
      const refusal = await request(entry);
      if (refusal !== null) refusals.push(refusal);
    }
    setStarting(null);
    setStartingAll(false);
    if (refusals[0] !== undefined) {
      toastManager.add({
        type: "error",
        title: gt`${{ count: refusals.length }} of ${{ total: entries.length }} could not run now`,
        description: refusals[0],
      });
    }
  }

  return allowed ? { starting, startingAll, start, startAll } : null;
}
