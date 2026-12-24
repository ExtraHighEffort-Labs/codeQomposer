import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

/**
 * Where an approved attempt is known to be finished, so what follows needs no open window:
 * - `completed`: the run settled and its checkpoint, with the workspace identity, is committed.
 * - `checksSettled`: no command check of that attempt is waiting or running any more.
 * Handlers return quickly (fork what is slow); a failing handler never reaches the publisher.
 */
export interface AttemptCompleted {
  readonly threadId: string;
  readonly runId: string;
  /** The planned-task approval the run was started for: the id of its user message. */
  readonly approvalId: string;
  readonly checkpointId: string;
  readonly cwd: string;
}
export interface AttemptStarting {
  readonly threadId: string;
  readonly runId: string;
  readonly approvalId: string;
  readonly cwd: string;
}
export interface ChecksSettled {
  readonly threadId: string;
  readonly approvalId: string;
  readonly revision: number;
  readonly runId: string;
  readonly attemptId: string;
  readonly checkpointId: string | null;
}

export interface Topic<E> {
  readonly subscribe: (
    handler: (event: E) => Effect.Effect<void>,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly publish: (event: E) => Effect.Effect<void>;
}
const makeTopic = <E>(): Topic<E> => {
  const handlers = new Set<(event: E) => Effect.Effect<void>>();
  return {
    subscribe: (handler) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          handlers.add(handler);
        }),
        () =>
          Effect.sync(() => {
            handlers.delete(handler);
          }),
      ),
    publish: (event) =>
      Effect.forEach([...handlers], (handler) => handler(event).pipe(Effect.ignoreCause), {
        discard: true,
      }),
  };
};

export interface AttemptHooksShape {
  /** A run is about to start its provider turn; handlers finish before the agent can edit anything. */
  readonly starting: Topic<AttemptStarting>;
  readonly completed: Topic<AttemptCompleted>;
  readonly checksSettled: Topic<ChecksSettled>;
  /** An automatic run of an attempt's command checks ended, whoever drives the attempt. */
  readonly autoChecksEnded: Topic<{ readonly threadId: string; readonly approvalId: string }>;
}
/** One instance per process unless a test provides its own. */
export const AttemptHooks = Context.Reference<AttemptHooksShape>(
  "t3/orchestration-v2/AttemptHooks",
  {
    defaultValue: () => ({
      starting: makeTopic(),
      completed: makeTopic(),
      checksSettled: makeTopic(),
      autoChecksEnded: makeTopic(),
    }),
  },
);
