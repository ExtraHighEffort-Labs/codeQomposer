import { RunId, ThreadId, type TicketState } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { choosesSwarm, swarmStart, visibleSwarm } from "./tickets.ts";

const swarm = (id: string, open: boolean, available = true) => ({
  threadId: ThreadId.make(id),
  title: id,
  available,
  open,
  specVersion: 1,
  createdAt: "2026-12-30T00:00:00.000Z",
});
const product = ThreadId.make("product");

it.each([
  ["the shared one", [swarm("lead", true), swarm("old", true)], "lead", undefined, "lead"],
  ["its own open one", [swarm("lead", true), swarm("product", true)], "lead", undefined, "product"],
  [
    "the shared one over its own finished one",
    [swarm("lead", true), swarm("product", false)],
    "lead",
    undefined,
    "lead",
  ],
  [
    "an open one once the shared one finished",
    [swarm("lead", false), swarm("old", true)],
    "lead",
    undefined,
    "old",
  ],
  ["the picked one", [swarm("lead", true), swarm("old", false)], "lead", "old", "old"],
  [
    "another when the Lead's chat closed",
    [swarm("lead", true, false), swarm("old", false)],
    "lead",
    "lead",
    "old",
  ],
  ["nothing", [], null, undefined, undefined],
])("a chat shows %s", (_, boards, current, picked, expected) => {
  const shown = visibleSwarm(
    { boards, current: current === null ? null : ThreadId.make(current) },
    product,
    picked === undefined ? undefined : ThreadId.make(picked),
  );
  expect(shown?.threadId).toBe(expected);
});

it("starts another Swarm in the same chat only after a fresh choice on a finished one", () => {
  const settled = (run: string): Pick<TicketState, "runId" | "spec" | "tickets"> => ({
    runId: RunId.make(run),
    spec: { version: 1, content: "Spec" },
    tickets: [],
  });
  const lead = { leads: true, sequential: true };
  const first = swarmStart({ ...lead, leads: false, board: null });
  const kept = { ...first };
  expect(choosesSwarm(first, kept)).toBe(true);
  expect(choosesSwarm(first, undefined)).toBe(false);

  const second = swarmStart({ ...lead, board: settled("run-1") });
  expect(second).toEqual({ after: "run-1" });
  expect(choosesSwarm(second, kept)).toBe(false);
  expect(choosesSwarm(second, { ...second })).toBe(true);

  const third = swarmStart({ ...lead, board: settled("run-2") });
  expect(choosesSwarm(third, { ...second })).toBe(false);

  expect(swarmStart({ ...lead, board: null })).toBeNull();
  expect(swarmStart({ ...lead, board: { ...settled("run-2"), spec: null } })).toBeNull();
  expect(swarmStart({ ...lead, sequential: false, board: settled("run-1") })).toBeNull();
});
