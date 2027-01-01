import {
  DEFAULT_HEADROOM_SETTINGS,
  type HeadroomEntry,
  HeadroomError,
  type HeadroomSnapshot,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HostSlots from "./HostSlots.ts";
import { headroomLimits, type HeadroomLimits, type Occupancy, waitReason } from "./policy.ts";

const AGED_WAIT_MS = 30_000;
// A job takes a while to grow into its cap, and until then a reading shows memory it will use.
const WARM_UP_MS = 30_000;

type Work = Omit<HeadroomEntry, "reason">;
interface Lease {
  readonly release: Effect.Effect<void>;
  readonly limits: HeadroomLimits;
}
interface Waiter {
  readonly work: Work;
  readonly since: number;
  readonly ready: Deferred.Deferred<Lease>;
}

export class HeadroomService extends Context.Service<
  HeadroomService,
  {
    readonly acquire: (input: Work & { readonly admitted?: true }) => Effect.Effect<Lease>;
    readonly cancel: (id: string) => Effect.Effect<void>;
    readonly release: (id: string) => Effect.Effect<void>;
    readonly changes: (threadId: ThreadId) => Stream.Stream<HeadroomSnapshot>;
    readonly focus: (projectId: ProjectId) => Effect.Effect<void>;
    readonly runNow: (input: {
      threadId: ThreadId;
      id: string;
    }) => Effect.Effect<void, HeadroomError>;
  }
>()("t3/headroom/HeadroomService") {}

const make = Effect.gen(function* () {
  const host = yield* HostResources.HostResources;
  const slots = Option.getOrUndefined(yield* Effect.serviceOption(HostSlots.HostSlots));
  const settings = yield* ServerSettings.ServerSettingsService;
  const pending = new Map<string, Waiter>();
  const active = new Map<
    string,
    { owner: Waiter; charge: number; sampledAt: number; unlock: Effect.Effect<void> }
  >();
  const state = yield* SubscriptionRef.make<Required<HeadroomSnapshot>>({
    entries: [],
    activeHeavyJobs: 0,
  });
  const publish = Effect.fnUntraced(function* (entries: readonly HeadroomEntry[]) {
    let activeHeavyJobs = 0;
    for (const { owner } of active.values()) if (owner.work.kind === "heavy") activeHeavyJobs++;
    const next = { entries, activeHeavyJobs };
    if (!Equal.equals(next, yield* SubscriptionRef.get(state)))
      yield* SubscriptionRef.set(state, next);
  });
  const wake = yield* Queue.dropping<void>(1);
  const changed = Queue.offer(wake, undefined).pipe(Effect.asVoid);
  const mutex = yield* Semaphore.make(1);
  let focused: ProjectId | undefined;
  let latest: { limits: HeadroomLimits; sampledAt: number } | undefined;

  const release = Effect.fn("Headroom.release")(function* (id: string, owner?: Waiter) {
    const lease = active.get(id);
    if (!lease || (owner && owner !== lease.owner)) return;
    active.delete(id);
    yield* lease.unlock;
    yield* changed;
  });

  const cancel = Effect.fn("Headroom.cancel")(function* (id: string, owner?: Waiter) {
    const waiter = pending.get(id);
    if (!waiter || (owner && owner !== waiter)) return;
    pending.delete(id);
    yield* Deferred.interrupt(waiter.ready);
    yield* changed;
  });

  function grant(
    waiter: Waiter,
    limits: HeadroomLimits,
    sampledAt: number,
    unlock: Effect.Effect<void>,
  ) {
    const { id, kind } = waiter.work;
    pending.delete(id);
    active.set(id, {
      owner: waiter,
      charge: kind === "heavy" ? limits.memoryMiB : 128,
      sampledAt,
      unlock,
    });
    return Deferred.succeed(waiter.ready, { release: release(id, waiter), limits });
  }

  const update = Effect.fn("Headroom.update")(
    function* (override: Waiter | undefined) {
      if (pending.size === 0 && !override) {
        yield* publish([]);
        return;
      }
      const resources = yield* host.read;
      const config = yield* settings.getSettings.pipe(
        Effect.map((s) => s.headroom),
        Effect.orElseSucceed(() => DEFAULT_HEADROOM_SETTINGS),
      );
      const used: Occupancy = { agents: 0, heavy: 0, allocatedMiB: 0, freshMiB: 0 };
      for (const { owner, charge, sampledAt } of active.values()) {
        used[owner.work.kind === "agent" ? "agents" : "heavy"]++;
        used.allocatedMiB += charge;
        const warming = owner.work.kind === "heavy" && resources.sampledAt - sampledAt < WARM_UP_MS;
        if (warming || sampledAt >= resources.sampledAt) used.freshMiB += charge;
      }
      const { prioritizeActiveProject } = headroomLimits(config, resources, used);
      const now = yield* Clock.currentTimeMillis;
      if (override && pending.get(override.work.id) !== override) return;
      // Stable ordering within each group. A busy foreground project cannot starve older work.
      const aged = (request: Waiter) => now - request.since >= AGED_WAIT_MS;
      const priority = (request: Waiter) =>
        request === override
          ? 0
          : aged(request)
            ? 1
            : prioritizeActiveProject && request.work.projectId === focused
              ? 2
              : 3;
      const ordered = [...pending.values()].sort((a, b) => priority(a) - priority(b));
      const entries: HeadroomEntry[] = [];
      for (const request of ordered) {
        const { work } = request;
        if (pending.get(work.id) !== request) continue;
        const force = request === override;
        const limits = headroomLimits(config, resources, used, aged(request));
        latest = { limits, sampledAt: resources.sampledAt };
        const reason = config.enabled
          ? waitReason(work.kind, resources, limits, used, force)
          : undefined;
        const maximum =
          (work.kind === "heavy" ? limits.maxHeavyJobs : limits.maxAgents) + Number(force);
        const slot = !reason && slots ? yield* slots.tryAcquire(work.kind, maximum) : Effect.void;
        // Off still takes a free machine slot, so other servers count the work, but never waits for one.
        const unlock = config.enabled ? slot : (slot ?? Effect.void);
        if (pending.get(work.id) !== request) {
          if (unlock) yield* unlock;
          continue;
        }
        if (reason || !unlock) {
          const message =
            reason ?? "Waiting for a machine slot · starts automatically when one is free";
          if (force) return yield* new HeadroomError({ message });
          entries.push({ ...work, reason: message });
          continue;
        }
        used[work.kind === "agent" ? "agents" : "heavy"]++;
        used.allocatedMiB += work.kind === "heavy" ? limits.memoryMiB : 128;
        used.freshMiB += work.kind === "heavy" ? limits.memoryMiB : 128;
        yield* grant(request, limits, resources.sampledAt, unlock);
      }
      yield* publish(entries);
    },
    mutex.withPermit,
    Effect.uninterruptible,
  );

  // No timer or host reads while idle. A queued job also wakes when pressure subsides.
  yield* Effect.gen(function* () {
    if (pending.size) yield* Queue.take(wake).pipe(Effect.timeoutOption("2 seconds"));
    else yield* Queue.take(wake);
    yield* update(undefined).pipe(Effect.orDie);
  }).pipe(Effect.forever, Effect.forkScoped);
  yield* (yield* settings.subscribeChanges).pipe(
    Stream.runForEach(() => changed),
    Effect.forkScoped,
  );

  return HeadroomService.of({
    acquire: Effect.fn("Headroom.acquire")(function* ({ admitted, ...work }) {
      const ready = yield* Deferred.make<Lease>();
      const waiter: Waiter = { work, ready, since: yield* Clock.currentTimeMillis };
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (pending.has(work.id) || active.has(work.id)) return yield* Effect.interrupt;
          // A blocked parent is already running when it gets a reply, even if its child still holds a slot.
          if (admitted && latest) {
            const { limits, sampledAt } = latest;
            const unlock = slots
              ? yield* slots.tryAcquire(work.kind, limits.maxAgents + 1)
              : undefined;
            yield* grant(waiter, limits, sampledAt, unlock ?? Effect.void);
          } else {
            pending.set(work.id, waiter);
            yield* changed;
          }
          return yield* restore(Deferred.await(ready));
        }),
      ).pipe(
        Effect.onInterrupt(() =>
          cancel(work.id, waiter).pipe(Effect.andThen(release(work.id, waiter))),
        ),
      );
    }),
    cancel,
    release,
    focus: Effect.fn("Headroom.focus")(function* (projectId) {
      if (focused === projectId) return;
      focused = projectId;
      if (pending.size) yield* changed;
    }),
    runNow: Effect.fn("Headroom.runNow")(function* ({ threadId, id }) {
      const waiter = pending.get(id);
      // Starting one wait can start others, so a request that already left the queue is done.
      if (!waiter) return;
      if (waiter.work.threadId !== threadId) {
        return yield* new HeadroomError({ message: "This request is no longer waiting." });
      }
      yield* update(waiter);
    }),
    changes: (threadId) =>
      SubscriptionRef.changes(state).pipe(
        Stream.map(({ entries, activeHeavyJobs }) => ({
          activeHeavyJobs,
          entries: entries.filter(
            (entry) => entry.threadId === threadId || entry.parentThreadId === threadId,
          ),
        })),
        Stream.changesWith((a, b) => Equal.equals(a, b)),
      ),
  });
});
export const layer = Layer.effect(HeadroomService, make);
