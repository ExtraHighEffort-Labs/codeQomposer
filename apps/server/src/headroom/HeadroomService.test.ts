import { assert, it } from "@effect/vitest";
import {
  CALM_HOST_PRESSURE,
  DEFAULT_HEADROOM_SETTINGS,
  type HeadroomEntry,
  type HeadroomSettings,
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
import { headroomLimits, waitReason } from "./policy.ts";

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
      assert.deepEqual(unrelated._tag === "Some" && unrelated.value, {
        activeHeavyJobs: 1,
        entries: [],
      });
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
      yield* slots.changes(lead).pipe(
        Stream.filter((s) => s.entries.length === 0 && s.activeHeavyJobs === 0),
        Stream.runHead,
      );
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
      // Run all can reach a wait that an earlier start already let through.
      yield* slots.runNow({ threadId: work("b").threadId, id: "b" });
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

// The 32 GB Windows desktop where Adaptive stalled a Swarm with 12.3 GiB free.
const desktop = { ...host, cpuCount: 16, totalMemoryBytes: 31_908 * 1024 ** 2 };

it("Adaptive never gives a job less because more memory is free", () => {
  for (const heavy of [0, 1, 2]) {
    const used = { agents: 0, heavy, allocatedMiB: 0, freshMiB: 0 };
    let previous = 0;
    for (let free = 0; free <= 31_908; free += 10) {
      const reading = { ...desktop, availableMemoryBytes: free * 1024 ** 2 };
      const { memoryMiB } = headroomLimits(DEFAULT_HEADROOM_SETTINGS, reading, used);
      assert.isAtLeast(memoryMiB, previous, `${free} MiB free, ${heavy} running`);
      previous = memoryMiB;
    }
  }
});

it.effect("Adaptive holds memory for new jobs, then lets settled and old waits through", () =>
  Effect.gen(function* () {
    const { slots, controls, sample, view } = yield* setup;
    yield* controls.updateSettings({ headroom: { preset: "adaptive" } });
    const free = (mib: number, sampledAt: number) =>
      Ref.set(sample, { ...desktop, sampledAt, availableMemoryBytes: mib * 1024 ** 2 });
    const heavy = (id: string) => slots.acquire(work(id, first, "heavy"));

    yield* free(12_577, 0);
    const one = yield* heavy("one");
    const two = yield* heavy("two");
    for (const { limits } of [one, two]) assert.isAtLeast(limits.memoryMiB, 4096);
    assert.isAtMost(one.limits.memoryMiB + two.limits.memoryMiB + one.limits.reservedMiB, 12_577);
    const queued = yield* heavy("three").pipe(Effect.forkChild);
    assert.include((yield* view(1))[0]!.reason, "3.6 GB available");
    // A newer reading still shows the memory the first two have yet to use.
    yield* free(12_400, 5_000);
    yield* TestClock.adjust("3 seconds");
    assert.include((yield* view(1))[0]!.reason, "3.5 GB available");
    yield* free(11_000, 30_000);
    yield* TestClock.adjust("3 seconds");
    const three = yield* Fiber.join(queued);
    for (const lease of [one, two, three]) yield* lease.release;
    yield* view(0);

    yield* free(5_120, 40_000);
    const small = yield* heavy("small");
    assert.equal(small.limits.memoryMiB, 3072);
    yield* free(4_096, 70_000);
    const old = yield* heavy("old").pipe(Effect.forkChild);
    assert.include((yield* view(1))[0]!.reason, "4.0 GB available, 6.0 GB required");
    yield* TestClock.adjust("32 seconds");
    const smaller = yield* Fiber.join(old);
    assert.equal(smaller.limits.memoryMiB, 2048);
    yield* small.release;
    yield* smaller.release;
    yield* view(0);

    yield* free(3_072, 110_000);
    const short = yield* heavy("short").pipe(Effect.forkChild);
    assert.include(
      (yield* view(1))[0]!.reason,
      "3.0 GB available, 3.5 GB required (2.0 GB reserve + 1.5 GB to start)",
    );
    yield* Fiber.interrupt(short);
  }),
);

it.effect("holds a fixed preset's whole cap while a new job warms up", () =>
  Effect.gen(function* () {
    const { slots, controls, sample, view } = yield* setup;
    yield* controls.updateSettings({ headroom: { preset: "performance" } });
    const free = (gib: number, sampledAt: number) =>
      Ref.set(sample, { ...desktop, sampledAt, availableMemoryBytes: gib * GiB });

    yield* free(12, 0);
    const one = yield* slots.acquire(work("one", first, "heavy"));
    assert.equal(one.limits.memoryMiB, 8192);
    const queued = yield* slots.acquire(work("two", first, "heavy")).pipe(Effect.forkChild);
    assert.include((yield* view(1))[0]!.reason, "4.0 GB available, 6.0 GB required");
    // A newer reading still shows memory the first job has yet to use.
    yield* free(11.5, 5_000);
    yield* TestClock.adjust("3 seconds");
    assert.include((yield* view(1))[0]!.reason, "3.5 GB available");
    yield* free(9, 30_000);
    yield* TestClock.adjust("3 seconds");
    const two = yield* Fiber.join(queued);
    yield* one.release;
    yield* two.release;
  }),
);

it.effect("starts everything while Headroom is off and gates again once it is back on", () =>
  Effect.gen(function* () {
    const { slots, controls, sample, view } = yield* setup;
    yield* Ref.set(sample, { ...host, availableMemoryBytes: GiB, cpuUtilization: 1 });
    const jobs = yield* Effect.forEach(["one", "two", "three"], (id) =>
      slots.acquire(work(id, first, "heavy")).pipe(Effect.forkChild),
    );
    yield* view(3);
    yield* controls.updateSettings({ headroom: { enabled: false } });
    const leases = yield* Effect.forEach(jobs, Fiber.join);
    // Off lifts the wait, not the ceiling on a runaway job.
    for (const { limits } of leases) assert.equal(limits.memoryMiB, 4096);
    yield* controls.updateSettings({ headroom: { enabled: true } });
    const gated = yield* slots.acquire(work("four", first, "heavy")).pipe(Effect.forkChild);
    assert.match((yield* view(1))[0]!.reason, /3\/1 heavy/);
    yield* Fiber.interrupt(gated);
    for (const lease of leases) yield* lease.release;
  }),
);

const idle = { agents: 0, heavy: 0, allocatedMiB: 0, freshMiB: 0 };
const withFree = (gib: number) => ({ ...desktop, availableMemoryBytes: gib * GiB });
const heavyWait = (
  preset: HeadroomSettings["preset"],
  gib: number,
  used = idle,
  overrides: Partial<HeadroomSettings> = {},
) => {
  const config = { ...DEFAULT_HEADROOM_SETTINGS, ...overrides, preset };
  const reading = withFree(gib);
  return waitReason("heavy", reading, headroomLimits(config, reading, used), used, false);
};

it("starts the first heavy job by its start size, never by its memory cap", () => {
  for (const preset of ["adaptive", "lightweight", "balanced", "performance", "custom"] as const) {
    for (const gib of [6, 8, 11.7, 12]) {
      assert.isUndefined(heavyWait(preset, gib), `${preset} with ${gib} GiB free`);
    }
    assert.match(heavyWait(preset, 3) ?? "", /free memory/, `${preset} under pressure`);
  }
  // Performance starts with less free than Balanced, and Balanced with less than Lightweight.
  assert.isUndefined(heavyWait("performance", 3.6));
  assert.isDefined(heavyWait("balanced", 3.6));
  assert.isUndefined(heavyWait("balanced", 4.6));
  assert.isDefined(heavyWait("lightweight", 4.6));
});

it("asks for more room before stacking heavy jobs", () => {
  const one = { ...idle, heavy: 1, allocatedMiB: 4096 };
  assert.include(heavyWait("balanced", 6, one) ?? "", "7.0 GB required");
  assert.include(heavyWait("performance", 5, one) ?? "", "6.0 GB required");
  assert.isUndefined(heavyWait("performance", 6, one));
  // Caps already promised cannot add up to more than the machine has.
  const full = { ...idle, heavy: 3, allocatedMiB: 3 * 8192 };
  assert.include(heavyWait("performance", 20, { ...full, allocatedMiB: 28_000 }) ?? "", "3.8 GB");
});
