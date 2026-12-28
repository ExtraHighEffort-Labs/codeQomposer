import type { NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as HeadroomService from "../headroom/HeadroomService.ts";
import { withoutParentSpan } from "../serverActivation.ts";
import type { LaunchSlot } from "./DelegateLaunches.ts";
import type { EffectOutboxError } from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import { isTerminalRunStatus } from "./ThreadManagementService.ts";

/** A start that waits longer than this for its provider's quota gives its machine slot to others. */
const PROVIDER_WAIT_GRACE = Duration.seconds(5);

interface AgentRun {
  readonly runId: RunId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly parentThreadId?: ThreadId;
  readonly taskId?: NodeId;
  readonly ticketId?: string;
}

interface StartAdmission {
  /** Runs a wait for the provider, without keeping a machine slot through a long one. */
  readonly whileProviderWaits: <A, E, R>(
    wait: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | EffectOutboxError, R>;
}

type Lease = Effect.Success<ReturnType<HeadroomService.HeadroomService["Service"]["acquire"]>>;

interface Seat {
  readonly run: AgentRun;
  /** What the agent is blocked on. A blocked agent gives up its slot, so its children can start. */
  readonly blockers: Set<unknown>;
  readonly lock: Semaphore.Semaphore;
  lease: Lease | undefined;
  /** The start effect owns the lease until the agent is admitted. */
  queued: boolean;
  closed: boolean;
}

/**
 * Holds one Headroom slot for each delegated run, from its provider start until the run settles.
 * Ordinary chats never enter. Without Headroom every call passes straight through.
 */
export class AgentAdmission extends Context.Service<
  AgentAdmission,
  {
    /**
     * Waits for a slot. Closing the scope returns it unless `started` says the provider turn took
     * over, after which the run's own settlement returns it.
     */
    readonly admit: (
      run: AgentRun,
      slot: LaunchSlot,
      started: Effect.Effect<boolean>,
    ) => Effect.Effect<StartAdmission, EffectOutboxError, Scope.Scope>;
    /** Runs a tool call that blocks the thread's agent on other work, without keeping its slot. */
    readonly whileBlocked: <A, E, R>(
      threadId: ThreadId,
      wait: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
  }
>()("t3/orchestration-v2/AgentAdmission") {}

const passThrough = AgentAdmission.of({
  admit: Effect.fn("AgentAdmission.withoutGate")(() =>
    Effect.succeed<StartAdmission>({ whileProviderWaits: (wait) => wait }),
  ),
  whileBlocked: Effect.fn("AgentAdmission.withoutWait")(
    <A, E, R>(_threadId: ThreadId, wait: Effect.Effect<A, E, R>) => wait,
  ),
});

const make = Effect.gen(function* () {
  const service = yield* Effect.serviceOption(HeadroomService.HeadroomService);
  if (Option.isNone(service)) return passThrough;
  const headroom = service.value;
  const eventSink = yield* EventSink.EventSinkV2;
  const seats = new Map<RunId, Seat>();

  const take = (seat: Seat, admitted: boolean) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const { runId, ...run } = seat.run;
        const lease = yield* restore(
          headroom.acquire({
            ...run,
            id: `agent:${runId}`,
            kind: "agent",
            ...(admitted && { admitted: true as const }),
          }),
        );
        if (seat.closed) return yield* lease.release;
        seat.lease = lease;
        seat.queued = false;
      }),
    );

  const give = (seat: Seat) =>
    Effect.suspend(() => {
      const { lease } = seat;
      seat.lease = undefined;
      return lease?.release ?? Effect.void;
    });

  /** Matches the lease to the seat. Never waits: an agent that resumes is already running. */
  const settle = (seat: Seat) =>
    seat.lock
      .withPermits(1)(
        Effect.suspend(() => {
          if (seat.closed || seat.blockers.size > 0) return give(seat);
          return seat.queued || seat.lease ? Effect.void : take(seat, true);
        }),
      )
      .pipe(Effect.uninterruptible);

  const close = (seat: Seat) =>
    Effect.suspend(() => {
      seat.closed = true;
      if (seats.get(seat.run.runId) === seat) seats.delete(seat.run.runId);
      return settle(seat);
    });

  const block = (seat: Seat, blocker: unknown) =>
    Effect.suspend(() => {
      seat.blockers.add(blocker);
      return settle(seat);
    });

  const unblock = (seat: Seat, blocker: unknown) =>
    Effect.suspend(() => (seat.blockers.delete(blocker) ? settle(seat) : Effect.void));

  const seatOf = (threadId: ThreadId) =>
    seats.values().find((seat) => seat.run.threadId === threadId && !seat.queued);

  // Every way a run can end commits its status, so this returns slots that no caller is left to.
  let cursor = yield* eventSink.latestSequence().pipe(Effect.orDie);
  yield* Stream.suspend(() =>
    eventSink.stream({ afterSequence: cursor, reactor: "lifecycle" }),
  ).pipe(
    Stream.runForEach(({ event, sequence }) =>
      Effect.suspend(() => {
        cursor = sequence;
        if (event.type === "run.updated" && isTerminalRunStatus(event.payload.status)) {
          const seat = seats.get(event.payload.id);
          return seat ? close(seat) : Effect.void;
        }
        // The person or parent agent who answers can need this slot to run.
        if (
          event.type === "runtime-request.updated" &&
          event.payload.responseCapability.type === "live"
        ) {
          const seat = seatOf(event.threadId);
          if (!seat) return Effect.void;
          return event.payload.status === "pending"
            ? block(seat, event.payload.id)
            : unblock(seat, event.payload.id);
        }
        return Effect.void;
      }),
    ),
    Effect.tapError((cause) => Effect.logWarning("Agent admission lost its event stream", cause)),
    // oxlint-disable-next-line t3code/no-unbounded-retry -- a stopped reader would never return a slot, and it resumes from its cursor
    Effect.retry(Schedule.spaced(Duration.seconds(1))),
    withoutParentSpan,
    Effect.forkScoped,
  );

  return AgentAdmission.of({
    admit: Effect.fn("AgentAdmission.admit")(function* (run, slot, started) {
      const seat = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const previous = seats.get(run.runId);
          const next: Seat = {
            run,
            blockers: new Set(),
            lock: Semaphore.makeUnsafe(1),
            // A steered restart keeps the slot of the attempt it replaces.
            lease: previous?.lease,
            queued: previous?.lease === undefined,
            closed: false,
          };
          if (previous) {
            previous.lease = undefined;
            previous.closed = true;
          }
          seats.set(run.runId, next);
          return next;
        }),
        (seat) => Effect.flatMap(started, (kept) => (kept ? Effect.void : close(seat))),
      );
      const enter = Effect.gen(function* () {
        // The wait can be long. Free the worker, and don't spend a crash retry on it.
        if (slot.setResendWaiting) yield* slot.setResendWaiting(true);
        yield* slot.release;
        yield* take(seat, false);
        if (slot.setResendWaiting) yield* slot.setResendWaiting(false);
      });
      if (seat.queued) yield* enter;
      return {
        whileProviderWaits: Effect.fnUntraced(function* (wait) {
          const yielding = yield* Effect.sync(() => {
            seat.queued = true;
          }).pipe(
            Effect.andThen(give(seat)),
            Effect.uninterruptible,
            Effect.delay(PROVIDER_WAIT_GRACE),
            Effect.forkChild,
          );
          const result = yield* wait.pipe(Effect.ensuring(Fiber.interrupt(yielding)));
          if (seat.queued && !seat.closed) yield* enter;
          return result;
        }),
      };
    }),
    whileBlocked: Effect.fn("AgentAdmission.whileBlocked")(
      <A, E, R>(threadId: ThreadId, wait: Effect.Effect<A, E, R>) =>
        Effect.suspend(() => {
          const seat = seatOf(threadId);
          if (!seat) return wait;
          const blocker = Symbol("wait");
          return Effect.acquireUseRelease(
            block(seat, blocker),
            () => wait,
            () => unblock(seat, blocker),
          );
        }),
    ),
  });
});

export const layer: Layer.Layer<AgentAdmission, never, EventSink.EventSinkV2> = Layer.effect(
  AgentAdmission,
  make,
);
