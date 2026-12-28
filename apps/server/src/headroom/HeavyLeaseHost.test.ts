import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import type { runHeavyJob } from "../process/heavyJob.ts";
import type * as HeadroomService from "./HeadroomService.ts";
import { acquireHeavyLease, runHeavyCommand } from "./HeavyLeaseClient.ts";
import { makeHeavyLeaseHost } from "./HeavyLeaseHost.ts";

type Acquire = HeadroomService.HeadroomService["Service"]["acquire"];
type Limits = Effect.Success<ReturnType<Acquire>>["limits"];

const owner = { projectId: ProjectId.make("project-1"), threadId: ThreadId.make("thread-1") };

/** One slot, with every outcome reported on `events`. */
const makeOneSlot = Effect.gen(function* () {
  const slot = yield* Semaphore.make(1);
  const events = yield* Queue.unbounded<string>();
  const owners: Array<Parameters<Acquire>[0]> = [];
  const acquire: Acquire = (input) =>
    Effect.sync(() => void owners.push(input)).pipe(
      Effect.andThen(Queue.offer(events, "requested")),
      Effect.andThen(slot.take(1)),
      Effect.onInterrupt(() => Queue.offer(events, "cancelled")),
      Effect.as({
        limits: { memoryMiB: 512, cpuCount: 2 } as Limits,
        release: slot
          .release(1)
          .pipe(Effect.andThen(Queue.offer(events, "released")), Effect.asVoid),
      }),
    );
  return { acquire, owners, next: Queue.take(events) };
});

const request = (env: Readonly<Record<string, string>>, onWaiting = () => {}) => {
  const controller = new AbortController();
  const lease = acquireHeavyLease({
    address: env.T3_HEAVY_ADDRESS!,
    capability: env.T3_HEAVY_CAPABILITY!,
    signal: controller.signal,
    onWaiting,
  });
  return { lease, cancel: () => controller.abort() };
};

/** Handles the rejection at once, since a test may read the outcome later. */
const outcome = (lease: Promise<unknown>) => {
  const settled = lease.then(
    () => "granted",
    (error: Error) => error.message,
  );
  return Effect.promise(() => settled);
};

it.live("queues heavy commands, and frees the slot on cancel or disconnect", () =>
  Effect.gen(function* () {
    const headroom = yield* makeOneSlot;
    const host = yield* makeHeavyLeaseHost(headroom);
    const env = yield* host.environment({ ...owner, ticketId: "CQ-1" });

    const first = yield* Effect.promise(() => request(env).lease);
    assert.deepStrictEqual(first.limits, { memoryMiB: 512, cpuCount: 2 });
    assert.strictEqual(yield* headroom.next, "requested");
    assert.include(headroom.owners[0], { ...owner, ticketId: "CQ-1", kind: "heavy" });

    const waiting = Promise.withResolvers<void>();
    const cancelled = request(env, waiting.resolve);
    assert.strictEqual(yield* headroom.next, "requested");
    yield* Effect.promise(() => waiting.promise);
    cancelled.cancel();
    assert.include(yield* outcome(cancelled.lease), "cancelled");
    assert.strictEqual(yield* headroom.next, "cancelled");

    const next = request(env);
    assert.strictEqual(yield* headroom.next, "requested");
    first.release();
    assert.strictEqual(yield* headroom.next, "released");
    assert.strictEqual(yield* outcome(next.lease), "granted");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "closing a provider's scope ends its lease, wait and access, but not another provider's",
  () =>
    Effect.gen(function* () {
      const headroom = yield* makeOneSlot;
      const host = yield* makeHeavyLeaseHost(headroom);
      const provider = yield* Scope.make();
      const env = yield* host.environment(owner).pipe(Scope.provide(provider));
      const other = yield* host.environment(owner);

      const held = yield* Effect.promise(() => request(env).lease);
      const lost = yield* Deferred.make<void>();
      held.lost.addEventListener("abort", () => Deferred.doneUnsafe(lost, Effect.void));
      yield* Scope.close(provider, Exit.void);
      yield* Deferred.await(lost);

      assert.include(yield* outcome(request(env).lease), "access has ended");
      assert.lengthOf(headroom.owners, 1);
      assert.strictEqual(yield* outcome(request(other).lease), "granted");
      assert.strictEqual(yield* headroom.next, "requested");
      assert.strictEqual(yield* headroom.next, "released");
      assert.strictEqual(yield* headroom.next, "requested");

      const waitingProvider = yield* Scope.make();
      const waitingEnv = yield* host.environment(owner).pipe(Scope.provide(waitingProvider));
      const queued = outcome(request(waitingEnv).lease);
      assert.strictEqual(yield* headroom.next, "requested");
      yield* Scope.close(waitingProvider, Exit.void);
      assert.strictEqual(yield* headroom.next, "cancelled");
      assert.include(yield* queued, "closed the heavy command queue");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("runs the command only under a lease, without passing its access on", () =>
  Effect.gen(function* () {
    const headroom = yield* makeOneSlot;
    const host = yield* makeHeavyLeaseHost(headroom);
    const jobs: Array<Omit<Parameters<typeof runHeavyJob>[0], "signal">> = [];
    const errors: Array<string> = [];
    const run = (argv: ReadonlyArray<string>, env: NodeJS.ProcessEnv) =>
      Effect.promise(() =>
        runHeavyCommand(argv, {
          env,
          runJob: async ({ signal: _signal, ...job }) => {
            jobs.push(job);
            return 7;
          },
          writeError: (text) => void errors.push(text),
        }),
      );

    assert.strictEqual(yield* run(["--", "build"], {}), 1);
    assert.lengthOf(jobs, 0);
    assert.lengthOf(errors, 1);

    const env: NodeJS.ProcessEnv = { ...(yield* host.environment(owner)), KEPT: "yes" };
    const argv = ["--", "build", "--flag", "a b", "--", "%PATH%"];
    const job = {
      command: "build",
      args: ["--flag", "a b", "--", "%PATH%"],
      memoryMiB: 512,
      cpuCount: 2,
    };
    assert.strictEqual(yield* run(argv, env), 7);
    assert.strictEqual(yield* headroom.next, "requested");
    assert.strictEqual(yield* headroom.next, "released");
    assert.strictEqual(env.KEPT, "yes");
    assert.isUndefined(env.T3_HEAVY_ADDRESS);
    assert.isUndefined(env.T3_HEAVY_CAPABILITY);

    // The command's environment, as a nested heavy command sees it.
    assert.strictEqual(yield* run(argv, env), 7);
    assert.deepStrictEqual(jobs, [job, job]);
    assert.lengthOf(headroom.owners, 1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
