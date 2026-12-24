import { MessageId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import { deriveMessagesTimelineRows, type MessagesTimelineRow } from "./MessagesTimeline.logic";
import { turnHeads } from "./timelineTurnHeads";

let clock = 0;
function said(
  id: string,
  role: "user" | "assistant",
  runId: string | null,
  text = `Text of ${id}`,
  streaming = false,
): TimelineEntry {
  const at = new Date(Date.UTC(2026, 10, 30, 0, 0, clock++)).toISOString();
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: at,
    message: {
      id: MessageId.make(id),
      role,
      text,
      runId: runId === null ? null : RunId.make(runId),
      createdAt: at,
      updatedAt: at,
      streaming,
    },
  };
}

const rowsOf = (entries: ReadonlyArray<TimelineEntry>): MessagesTimelineRow[] =>
  deriveMessagesTimelineRows({
    timelineEntries: [...entries],
    isWorking: false,
    activeTurnStartedAt: null,
    turnDiffSummaries: [],
    supportsConversationRollback: false,
  });

describe("turnHeads", () => {
  it("names each turn once, on its first row after the message that asked for it", () => {
    const heads = turnHeads(
      rowsOf([
        said("ask", "user", null),
        said("work", "assistant", "run-1"),
        said("answer", "assistant", "run-1"),
        said("again", "user", null),
        said("reply", "assistant", "run-2"),
      ]),
      null,
    );
    expect([...heads.values()]).toEqual([
      { runId: "run-1", role: undefined },
      { runId: "run-2", role: undefined },
    ]);
  });

  it("names another agent that takes over without a message of yours between", () => {
    const heads = turnHeads(
      rowsOf([
        said("harness-proposal:1", "user", null),
        said("first", "assistant", "run-1"),
        said("second", "assistant", "run-2"),
      ]),
      null,
    );
    expect([...heads.values()]).toEqual([
      { runId: "run-1", role: undefined },
      { runId: "run-2", role: undefined },
    ]);
  });

  it("names a steered turn once after the steer, however its work is folded", () => {
    const runId = RunId.make("run-1");
    const steer = said("steer", "user", "run-1");
    const worked = (id: string): TimelineEntry => {
      const at = new Date(Date.UTC(2026, 10, 30, 0, 0, clock++)).toISOString();
      return {
        kind: "work",
        id,
        createdAt: at,
        entry: { id, createdAt: at, runId, label: "Ran command", tone: "tool" },
      };
    };
    const rows = rowsOf([
      said("ask", "user", "run-1"),
      worked("before"),
      steer.kind === "message"
        ? { ...steer, message: { ...steer.message, inputIntent: "steer" as const } }
        : steer,
      worked("after"),
      said("answer", "assistant", "run-1"),
    ]);
    expect(rows.map((row) => row.kind)).toEqual([
      "message",
      "turn-fold",
      "message",
      "turn-fold",
      "message",
    ]);
    const heads = turnHeads(rows, null);
    expect(rows.map((row) => heads.has(row.id))).toEqual([false, true, false, true, false]);
  });

  it("says nothing for an answer whose run is unknown", () => {
    const rows = rowsOf([said("ask", "user", null), said("old", "assistant", null)]);
    expect(turnHeads(rows, null).size).toBe(0);
  });
});
