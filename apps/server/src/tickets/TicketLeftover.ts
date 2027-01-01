import {
  allowsSwarm,
  isSwarmOpen,
  type OrchestrationV2Run,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { isActiveRun } from "../orchestration-v2/CommandPolicy.ts";
import type { TicketStore } from "../workflows/TicketStore.ts";

/**
 * Clears a board whose run was stopped, failed or lost its server before the agent started, when no
 * later turn led it either. Nobody began that Swarm, but its board would turn away the next one and
 * make every message lead it. Returns the board it cleared. Everything that decides whether a chat
 * leads a Swarm calls this first.
 */
export const clearLeftoverSwarm = Effect.fn("TicketLeftover.clear")(function* <E, R>(
  store: Pick<TicketStore["Service"], "read" | "abandon">,
  threadId: ThreadId,
  readRuns: Effect.Effect<readonly OrchestrationV2Run[], E, R>,
) {
  const board = yield* store.read(threadId);
  if (!board || !isSwarmOpen(board) || board.spec || board.tickets.length > 0) return null;
  const runs = yield* readRuns;
  const starter = runs.find(({ id }) => id === board.runId);
  if (!starter || starter.startedAt !== null || starter.status === "completed") return null;
  if (isActiveRun(starter)) return null;
  const led = runs.some(
    ({ ordinal, startedAt, design }) =>
      ordinal > starter.ordinal && startedAt !== null && allowsSwarm(design),
  );
  if (led) return null;
  yield* store.abandon({ threadId, runId: board.runId });
  return board;
});
