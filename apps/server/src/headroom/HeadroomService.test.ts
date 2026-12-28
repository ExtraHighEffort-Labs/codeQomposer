import { assert, it } from "@effect/vitest";
import {
  CALM_HOST_PRESSURE,
  DEFAULT_HEADROOM_SETTINGS,
  type HeadroomEntry,
  type HostResourcesSnapshot,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Headroom from "./HeadroomService.ts";

const GiB = 1024 ** 3;
const host: HostResourcesSnapshot = {
  sampledAt: 10,
  cpuCount: 8,
  cpuUtilization: 0.1,
  availableMemoryBytes: 26 * GiB,
  totalMemoryBytes: 32 * GiB,
};
const first = ProjectId.make("one");
const other = ProjectId.make("two");
const lead = ThreadId.make("lead");
const work = (id: string, projectId = first, kind: HeadroomEntry["kind"] = "agent") => ({
  id,
  kind,
  projectId,
  threadId: ThreadId.make("child-" + id),
  parentThreadId: lead,
});
const setup = Effect.gen(function* () {
  const sample = yield* Ref.make(host);
  const service = Layer.succeed(HostResources.HostResources, {
    read: Ref.get(sample),
    pressure: Stream.never,
    readPressure: Effect.succeed(CALM_HOST_PRESSURE),
  });
  const settings = ServerSettings.layerTest({
    headroom: { ...DEFAULT_HEADROOM_SETTINGS, preset: "custom", maxAgents: 1, maxHeavyJobs: 1 },
  });
  const context = yield* Layer.build(
    Headroom.layer.pipe(Layer.provideMerge(settings), Layer.provide(service)),
  );
  const slots = yield* Effect.provide(Headroom.HeadroomService, context);
  const controls = yield* Effect.provide(ServerSettings.ServerSettingsService, context);
  const view = (count: number) =>
    slots.changes(lead).pipe(
      Stream.filter((s) => s.entries.length === count),
      Stream.runHead,
      Effect.map((s) => (s._tag === "Some" ? s.value.entries : [])),
    );
  return { sample, slots, controls, view };
});

it.effect(
  "gates across projects, lends a separate heavy slot, and drops disconnected requests",
  () =>
    Effect.gen(function* () {
      const { slots, view } = yield* setup;
      const agent = yield* slots.acquire(work("active"));
      const job = yield* slots.acquire(work("build", first, "heavy"));
      const waiting = yield* slots.acquire(work("next", other)).pipe(Effect.forkChild);
      const cancelled = yield* slots.acquire(work("lint", first, "heavy")).pipe(Effect.forkChild);
      const entries = yield* view(2);
      assert.sameMembers(
        entries.map((e) => e.id),
        ["next", "lint"],
      );
      assert.match(entries.find((e) => e.kind === "heavy")!.reason, /1\/1 heavy/);
      const unrelated = yield* slots.changes(ThreadId.make("unrelated")).pipe(Stream.runHead);
      assert.deepEqual(unrelated._tag === "Some" && unrelated.value.entries, []);
      yield* Fiber.interrupt(cancelled);
      assert.equal((yield* view(1))[0]?.id, "next");
      yield* job.release;
      const reused = yield* slots.acquire(work("build", first, "heavy"));
      yield* job.release;
      const queued = yield* slots.acquire(work("test", other, "heavy")).pipe(Effect.forkChild);
      yield* view(2);
      yield* slots.cancel("test");
      yield* Fiber.await(queued);
      yield* reused.release;
      yield* agent.release;
      yield* (yield* Fiber.join(waiting)).release;
      yield* view(0);
    }),
);

it.effect(
  "prioritizes the focused project, guards a one-job override and applies live preset changes",
  () =>
    Effect.gen(function* () {
      const { slots, controls, view } = yield* setup;
      const active = yield* slots.acquire(work("a"));
      const earlier = yield* slots.acquire(work("b")).pipe(Effect.forkChild);
      yield* view(1);
      const later = yield* slots.acquire(work("c", other)).pipe(Effect.forkChild);
      yield* view(2);
      yield* slots.focus(other);
      yield* active.release;
      const preferred = yield* Fiber.join(later);
      assert.equal((yield* view(1))[0]!.id, "b");
      yield* Effect.flip(slots.runNow({ threadId: lead, id: "b" }));
      yield* slots.runNow({ threadId: work("b").threadId, id: "b" });
      const extra = yield* Fiber.join(earlier);
      yield* Effect.flip(slots.runNow({ threadId: work("b").threadId, id: "b" }));
      const third = yield* slots.acquire(work("d")).pipe(Effect.forkChild);
      yield* view(1);
      yield* Effect.flip(slots.runNow({ threadId: work("d").threadId, id: "d" }));
      const updated = yield* controls.updateSettings({ headroom: { preset: "balanced" } });
      assert.equal(updated.headroom.maxAgents, 1);
      const balanced = yield* Fiber.join(third);
      assert.equal(balanced.limits.maxAgents, 6);
      yield* preferred.release;
      yield* extra.release;
      yield* balanced.release;
    }),
);

it.effect("Adaptive holds a heavy job under pressure and admits it on a fresh host sample", () =>
  Effect.gen(function* () {
    const { slots, controls, sample, view } = yield* setup;
    yield* controls.updateSettings({ headroom: { preset: "adaptive" } });
    yield* Ref.set(sample, { ...host, cpuUtilization: 0.98 });
    const run = yield* slots.acquire(work("check", first, "heavy")).pipe(Effect.forkChild);
    assert.match((yield* view(1))[0]!.reason, /CPU/);
    yield* Ref.set(sample, { ...host, availableMemoryBytes: 256 * 1024 * 1024 });
    yield* TestClock.adjust("3 seconds");
    assert.match((yield* view(1))[0]!.reason, /memory/);
    yield* Effect.flip(slots.runNow({ threadId: work("check").threadId, id: "check" }));
    yield* Ref.set(sample, host);
    yield* TestClock.adjust("3 seconds");
    const admitted = yield* Fiber.join(run);
    assert.equal(admitted.limits.maxHeavyJobs, 2);
    yield* admitted.release;
    yield* view(0);
  }),
);
