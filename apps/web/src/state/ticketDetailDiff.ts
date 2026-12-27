import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { ticketEnvironment } from "./tickets";

// The Diff panel polls the checkout. Its badge only needs a snapshot on open and status changes.
export const ticketDetailSnapshot = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:tickets:detail-snapshot",
  tag: WS_METHODS.ticketDiff,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    Atom.map(
      ticketEnvironment.state({ environmentId, input: { threadId: input.threadId } }),
      (state) =>
        state._tag === "Success"
          ? state.value?.tickets.find((ticket) => ticket.id === input.ticketId)?.status
          : null,
    ),
});
