import {
  CommandId,
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type ThreadId,
  TicketError,
  type TicketState,
  unfinishedTickets,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { childBusy } from "./TicketDispatch.ts";

type Threads = Pick<
  ThreadManagementService["Service"],
  "cancelDelegatedTask" | "dispatch" | "getThreadRecords" | "getThreadShell" | "stopDelegatedTasks"
>;

const unreadable = () =>
  new TicketError({
    message: "Could not check this Swarm's agents, so it stays open. Close it again.",
  });

/** A worker of an unfinished task, bound or not yet, or a reviewer this Swarm asked for. */
function worksFor(
  board: TicketState,
  unfinished: ReadonlySet<string>,
  { deletedAt, createdAt, lineage }: OrchestrationV2ThreadShell,
) {
  if (deletedAt !== null || lineage.parentThreadId !== board.threadId) return false;
  if (lineage.ticket) return unfinished.has(lineage.ticket.ticketId);
  return (
    lineage.swarmReview === true &&
    DateTime.isGreaterThanOrEqualTo(createdAt, DateTime.makeUnsafe(board.createdAt))
  );
}

/** Cancels each queued run of a thread whose message `drops` picks. A run that just started stays. */
const cancelQueued = Effect.fn("TicketClose.cancelQueued")(
  function* (
    threads: Threads,
    threadId: ThreadId,
    request: string,
    drops: (message: {
      readonly id: string;
      readonly createdBy: string;
      readonly senderThreadId?: ThreadId | undefined;
    }) => boolean,
  ) {
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
      runStatuses: ["queued"],
    });
    if (!runs.length) return;
    const { messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageIds: runs.map((run) => run.userMessageId),
    });
    for (const run of runs) {
      const message = messages.find(({ id }) => id === run.userMessageId);
      if (!message || !drops(message)) continue;
      yield* threads
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`${request}:queued:${run.id}`),
          threadId,
          runId: run.id,
        })
        .pipe(Effect.ignoreCause({ log: true }));
    }
  },
  // The agents have stopped, so a leftover message must not keep the Swarm open.
  (effect) => effect.pipe(Effect.ignoreCause({ log: true })),
);

/** Stops one agent the way `task_cancel` does, without the Lead's mode limits a person is above. */
const stopAgent = Effect.fn("TicketClose.stopAgent")(function* (
  threads: Threads,
  parentThreadId: ThreadId,
  shell: OrchestrationV2ThreadShell,
  tasks: readonly OrchestrationV2Subagent[],
  request: string,
) {
  const active = tasks.filter(({ status }) => isOrchestrationV2WorkActive(status));
  const reason = "The Swarm was closed.";
  // A person can start a finished worker again without a task of the Lead's.
  for (const task of active.length ? active : childBusy(shell) ? tasks.slice(0, 1) : []) {
    const commandId = CommandId.make(`${request}:stop:${task.id}`);
    yield* threads.cancelDelegatedTask({
      parentThreadId,
      taskId: task.id,
      command: {
        type: "thread.stop",
        commandId,
        threadId: shell.id,
        stopDelegatedTasks: false,
        reason,
      },
      stopDescendants: (remoteDispatch) =>
        threads.stopDelegatedTasks({ threadId: shell.id, commandId, reason, remoteDispatch }),
    });
  }
  for (const task of tasks) {
    const delivery = task.completionDelivery?.state;
    if (!active.includes(task) && delivery !== "pending" && delivery !== "claimed") continue;
    yield* threads.dispatch({
      type: "delegated_task.completion-delivery.dispose",
      commandId: CommandId.make(`${request}:dispose:${task.id}`),
      parentThreadId,
      taskId: task.id,
    });
  }
  // What a person typed into the worker's own chat waits there for them.
  yield* cancelQueued(
    threads,
    shell.id,
    request,
    ({ id, createdBy }) => createdBy !== "user" || id.startsWith("ticket-control:"),
  );
});

/**
 * Cancels every agent of the board's unfinished tasks and returns their threads. The caller holds
 * the Lead's lock, so no other agent can start meanwhile. This only takes thread locks.
 */
export const stopSwarmAgents = Effect.fn("TicketClose.stopSwarmAgents")(function* (
  threads: Threads,
  board: TicketState,
  request: string,
) {
  const { threadId } = board;
  const { subagents } = yield* threads
    .getThreadRecords(threadId, ["subagents"])
    .pipe(Effect.mapError(unreadable));
  const tasks = new Map<ThreadId, OrchestrationV2Subagent[]>();
  for (const task of subagents) {
    if (task.origin !== "app_owned" || task.childThreadId === null) continue;
    const known = tasks.get(task.childThreadId);
    if (known) known.push(task);
    else tasks.set(task.childThreadId, [task]);
  }
  const unfinished = new Set(unfinishedTickets(board).map(({ id }) => id));
  const stopped = new Set<ThreadId>();
  const running: string[] = [];
  for (const [childThreadId, owned] of tasks) {
    const shell = yield* threads.getThreadShell(childThreadId).pipe(Effect.mapError(unreadable));
    if (!shell || !worksFor(board, unfinished, shell)) continue;
    stopped.add(childThreadId);
    yield* stopAgent(threads, threadId, shell, owned, request).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not stop a Swarm agent", { childThreadId, error }).pipe(
          Effect.andThen(Effect.sync(() => running.push(shell.title))),
        ),
      ),
    );
  }
  if (running.length) {
    return yield* new TicketError({
      message: `Could not stop ${running.join(", ")}, so the Swarm stays open. Close it again.`,
    });
  }
  return stopped;
});

/** Drops what the closed Swarm still had queued for its Lead, so none of it starts a turn. */
export const dropLeadMessages = (
  threads: Threads,
  leadId: ThreadId,
  agents: ReadonlySet<ThreadId>,
  request: string,
) =>
  cancelQueued(
    threads,
    leadId,
    request,
    ({ id, senderThreadId }) =>
      id.startsWith("ticket-control:") ||
      id.startsWith("ticket-resume:") ||
      id.includes(":ticket-spec:") ||
      (senderThreadId !== undefined && agents.has(senderThreadId)),
  );
