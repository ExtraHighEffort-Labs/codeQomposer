import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { MessageId, NodeId, PlanId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  makeStreamingTimelineFixture,
  makeThreadFixture,
  makeThreadProjectionFixture,
} from "../../test-fixtures";
import { recoveryAccess, rowsNearStop, stopPoint, type StopRow } from "./InboxRecovery.logic";

const { threadId, runId, base, time } = makeStreamingTimelineFixture();
const { providerInstanceId, modelSelection } = makeThreadFixture({ id: threadId });

function stoppedRun(items: OrchestrationV2TurnItem[]): ThreadStructure {
  const projection = makeThreadProjectionFixture();
  const at = base("time", runId, 42).completedAt;
  return {
    ...projection,
    thread: { ...projection.thread, id: threadId },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("prompt"),
        rootNodeId: NodeId.make("root"),
        activeAttemptId: null,
        status: "failed",
        requestedAt: at,
        startedAt: at,
        completedAt: at,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    turnItems: items,
    visibleTurnItems: items.map((item, position) => ({
      position,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    })),
  };
}

type Status = "pending" | "running" | "completed";
const plan = (...steps: Status[]): OrchestrationV2TurnItem => ({
  ...base("plan", runId, 8),
  type: "todo_list",
  planId: PlanId.make("plan"),
  steps: steps.map((status, index) => ({ id: `s${index}`, text: `Step ${index}`, status })),
});
const command = (
  id: string,
  status: OrchestrationV2TurnItem["status"],
  exitCode = 0,
): OrchestrationV2TurnItem => ({
  ...base(id, runId, 9),
  type: "command_execution",
  input: "vp test run",
  status,
  exitCode,
});
const states = (rows: ReadonlyArray<StopRow> | undefined) => rows?.map(({ state }) => state);

it.each([
  ["an attempt under way", { phase: "reconnecting" }, { attempting: true }, "connecting"],
  ["the wait between attempts", { phase: "reconnecting" }, {}, "disconnected"],
  [
    "a host that still has to approve this device",
    { phase: "reconnecting", awaitingApproval: true },
    { attempting: true },
    "approval",
  ],
  ["a read-only session", { phase: "connected" }, { viewOnly: true }, "viewOnly"],
  ["a read-only session out of reach", { phase: "error" }, { viewOnly: true }, "disconnected"],
] as const)("reads %s", (_, connection, extra, expected) => {
  expect(recoveryAccess(connection, { attempting: false, viewOnly: false, ...extra })).toBe(
    expected,
  );
});

describe("stopPoint", () => {
  it.each<[string, Status[], number | null, StopRow["state"][]]>([
    ["during a step", ["completed", "running", "pending"], 2, ["done", "here", "next"]],
    ["between steps", ["completed", "pending"], null, ["done", "next"]],
    ["during several steps", ["running", "running"], null, ["here", "here"]],
  ])("marks only what the plan says was under way: %s", (_, steps, step, expected) => {
    const stop = stopPoint(
      stoppedRun([plan(...steps), command("a", "completed")]),
      runId,
      "showAll",
    );
    expect(stop?.plan).toEqual({
      done: steps.filter((status) => status === "completed").length,
      total: steps.length,
      step,
    });
    expect(states(stop?.rows)).toEqual(expected);
  });

  it("falls back to the last actions, and ends on one only if nothing finished after it", () => {
    const work = [
      command("a", "completed"),
      command("b", "interrupted"),
      command("c", "completed", 1),
      command("d", "completed"),
    ];
    const ended = stopPoint(stoppedRun(work), runId, "showAll");
    expect(ended?.plan).toBeNull();
    expect(states(ended?.rows)).toEqual(["done", "stopped", "failed", "done"]);

    const cut = stopPoint(stoppedRun([...work, command("e", "interrupted")]), runId, "showAll");
    expect(states(cut?.rows)).toEqual(["stopped", "failed", "done", "here"]);
    expect(stopPoint(stoppedRun([]), runId, "showAll")).toBeNull();
  });
});

it.each<[string, number, number, number]>([
  ["near the start", 1, 12, 0],
  ["in the middle", 7, 12, 3],
  ["at the end", 11, 12, 5],
  ["in a short plan", 3, 5, 0],
])("keeps a stop %s in view", (_, stop, total, start) => {
  const rows = Array.from({ length: total }, (__, index): StopRow => ({
    id: `s${index}`,
    text: time(index),
    state: index < stop ? "done" : index === stop ? "here" : "next",
  }));
  const near = rowsNearStop(rows, 7);
  expect(near.start).toBe(start);
  expect(near.rows).toHaveLength(Math.min(7, total));
  expect(near.rows).toContain(rows[stop]);
});
