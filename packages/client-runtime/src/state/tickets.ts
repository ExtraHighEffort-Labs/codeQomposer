import {
  isSwarmOpen,
  type RunId,
  type ThreadId,
  type TicketBoards,
  type TicketState,
  WS_METHODS,
} from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export interface SwarmStart {
  /** The finished Swarm this one follows in the same chat. Absent for the chat's first. */
  readonly after?: RunId;
}

/** The Swarm a message from this chat can start, or null while it leads one that is unfinished. */
export function swarmStart(chat: {
  readonly leads: boolean;
  readonly sequential: boolean;
  /** Null while loading, which never counts as finished. */
  readonly board: Pick<
    TicketState,
    "runId" | "spec" | "tickets" | "reconciliation" | "closedAt"
  > | null;
}): SwarmStart | null {
  if (!chat.leads) return {};
  if (!chat.sequential || !chat.board || isSwarmOpen(chat.board)) return null;
  return { after: chat.board.runId };
}

/** A choice outlives its send, so it starts only the Swarm it was made for. */
export function choosesSwarm(start: SwarmStart | null, choice: SwarmStart | undefined) {
  return start !== null && choice !== undefined && choice.after === start.after;
}

/**
 * Which Swarm a chat's panel shows: the one a person picked, the chat's own open one, then the
 * shared one. A finished shared Swarm gives way to a newer one that is still open.
 */
export function visibleSwarm(
  { current, boards }: Pick<TicketBoards, "current" | "boards">,
  viewer: ThreadId,
  picked?: ThreadId | null,
) {
  const readable = boards.filter((board) => board.available);
  const own = readable.find((board) => board.threadId === viewer);
  const shared = readable.find((board) => board.threadId === current);
  return (
    readable.find((board) => board.threadId === picked) ??
    (own?.open ? own : undefined) ??
    (shared?.open ? shared : undefined) ??
    readable.find((board) => board.open && board.specVersion !== null) ??
    shared ??
    own ??
    readable[0] ??
    null
  );
}

export function createTicketAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const state = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:tickets:state",
    tag: WS_METHODS.ticketSubscribe,
    idleTtlMs: 0,
  });
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial",
    key: ({ environmentId, input }: Parameters<typeof state>[0]) =>
      JSON.stringify([environmentId, input.threadId]),
  } as const;

  return {
    state,
    boards: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:tickets:boards",
      tag: WS_METHODS.ticketBoards,
      idleTtlMs: 0,
    }),
    diff: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:tickets:diff",
      tag: WS_METHODS.ticketDiff,
      idleTtlMs: 0,
      refreshIntervalMs: 10_000,
      refreshTrigger: ({ environmentId, input }) =>
        state({ environmentId, input: { threadId: input.threadId } }),
    }),
    edit: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:edit",
      tag: WS_METHODS.ticketEdit,
      scheduler,
      concurrency,
    }),
    resume: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:resume",
      tag: WS_METHODS.ticketResume,
      scheduler,
      concurrency,
    }),
    steer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:steer",
      tag: WS_METHODS.ticketSteer,
      scheduler,
      concurrency,
    }),
    taskEdit: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:task-edit",
      tag: WS_METHODS.ticketTaskEdit,
      scheduler,
      concurrency,
    }),
    taskCancel: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:task-cancel",
      tag: WS_METHODS.ticketTaskCancel,
      scheduler,
      concurrency,
    }),
    integrate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:integrate",
      tag: WS_METHODS.ticketIntegrate,
      scheduler,
      concurrency,
    }),
    walkthrough: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:walkthrough",
      tag: WS_METHODS.ticketWalkthrough,
    }),
    share: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:share",
      tag: WS_METHODS.ticketShare,
      scheduler,
      concurrency,
    }),
    specAccess: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:spec-access",
      tag: WS_METHODS.ticketSpecAccess,
      scheduler,
      concurrency,
    }),
    transfer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:transfer",
      tag: WS_METHODS.ticketTransfer,
      scheduler,
      concurrency,
    }),
    close: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:close",
      tag: WS_METHODS.ticketClose,
      scheduler,
      concurrency,
    }),
    reviewer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:reviewer",
      tag: WS_METHODS.ticketReviewer,
      scheduler,
      concurrency,
    }),
  };
}
