/**
 * Whether a person just set a thread's interaction mode from a client. A provider adapter may
 * change a live session's permission mode in place only on that, or on an approved planned task.
 * Held in memory: a restart forgets it, along with the live sessions it could apply to.
 */
import type {
  CommandId,
  OrchestrationV2Command,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  ProviderInteractionMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface ClientModeChangesShape {
  /** The orchestrator applied this interaction-mode command, whoever sent it. */
  readonly noteApplied: (threadId: ThreadId, commandId: CommandId, changed: boolean) => void;
  /** A client sent this command. It counts only while it is still the last one applied. */
  readonly recordClient: (
    threadId: ThreadId,
    commandId: CommandId,
    mode: ProviderInteractionMode,
  ) => void;
  /** For one turn only: whether a client set the mode the thread now has. */
  readonly take: (threadId: ThreadId, currentMode: ProviderInteractionMode) => boolean;
}

export const make = (): ClientModeChangesShape => {
  const latest = new Map<
    ThreadId,
    { commandId: CommandId; changed: boolean; clientMode?: ProviderInteractionMode }
  >();
  return {
    noteApplied: (threadId, commandId, changed) => {
      latest.set(threadId, { commandId, changed });
    },
    recordClient: (threadId, commandId, mode) => {
      const applied = latest.get(threadId);
      if (applied?.commandId === commandId && applied.changed) applied.clientMode = mode;
    },
    take: (threadId, currentMode) => {
      const applied = latest.get(threadId);
      latest.delete(threadId);
      return applied?.clientMode !== undefined && applied.clientMode === currentMode;
    },
  };
};

export const ClientModeChanges = Context.Reference<ClientModeChangesShape>(
  "t3/orchestration-v2/ClientModeChanges",
  { defaultValue: make },
);

/**
 * Whether a run's durable record says it answers a message the person sent from a client. Not one:
 * anything an agent, the server, a schedule, a guest or a delegated task sent, and any
 * continuation, retry or restart of a run. A steer the server queued again keeps the person's
 * labels, so the caller has to rule that out as well.
 */
export const isPersonsOwnTurn = (turn: {
  readonly run: OrchestrationV2Run;
  readonly attempt: Pick<OrchestrationV2RunAttempt, "reason">;
  readonly message: OrchestrationV2ConversationMessage;
}): boolean => {
  const { run, attempt, message } = turn;
  return (
    attempt.reason === "initial" &&
    message.createdBy === "user" &&
    (message.creationSource === "web" || message.creationSource === "mobile") &&
    message.workflowScript !== true &&
    run.freshContext !== true &&
    [
      message.scheduledTaskId,
      message.senderThreadId,
      message.linkedSender,
      message.notification,
      message.delegatedCompletion,
      message.idleCompaction,
      message.context?.guest,
      run.restartContinuationOfRunId,
      run.manualContinuationOfRunId,
      run.usageLimitContinuationOfRunId,
      run.delegatedTaskId,
      run.delegatedCompletion,
    ].every((marker) => marker === undefined)
  );
};

/**
 * For the authenticated client command path only; nothing else may call it. A replayed command
 * changed nothing, so it records nothing.
 */
export const recordClientCommand = (
  command: OrchestrationV2Command,
  result: { readonly replayed?: boolean },
) =>
  command.type !== "thread.interaction-mode.set" || result.replayed === true
    ? Effect.void
    : Effect.gen(function* () {
        (yield* ClientModeChanges).recordClient(
          command.threadId,
          command.commandId,
          command.interactionMode,
        );
      });
